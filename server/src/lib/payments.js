import crypto from 'node:crypto';
import { supabase, supabaseConfig } from './supabase.js';
import { publicUser } from './auth.js';
import { ROLES } from './roles.js';
import { listDirectoryUsers } from './users.js';
import { tableMissing } from './leads.js';
import { createLeadRequest } from './leadRequests.js';
import {
  isItTestPackageId,
  itTestPackageById,
  MIN_LEAD_PACK,
  packageById,
  packTotalCents,
} from './packages.js';
import { getClientOrigin, getApiOrigin } from './clientOrigin.js';
import { buildInvoicePdf, invoiceDownloadName } from './invoice.js';
import { hasCustomMailer, sendPaymentConfirmationEmail } from './mailer.js';
import {
  classifyOrderStatus,
  createPurchaseOrder,
  getOrderDetails,
  getProcreditConfig,
} from './paymentGateway.js';
import {
  consumeReservedForPayment,
  quoteCheckoutDiscounts,
  releaseReservedForPayment,
  reserveOneTimeForPayment,
} from './discounts.js';
import { decryptSecret, encryptSecret } from './paymentCrypto.js';
import { logPaymentEvent } from './paymentAudit.js';
import { assertPaymentsAllowed, evaluateFailedPaymentLock } from './paymentSecurity.js';

const TAX_RATE = 0;

/**
 * Version ("Stand") of the AGB + Erstattungsrichtlinie the customer must accept before the bank redirect
 * (ProCredit requirement). Bump it whenever client/src/pages/AGB.jsx or Erstattung.jsx change materially;
 * the accepted version is recorded per checkout in payment_audit_log.
 */
export const CHECKOUT_TERMS_VERSION = '2026-11-25';

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function requireDb() {
  if (!supabaseConfig.configured || !supabase) {
    throw fail('Supabase ist nicht konfiguriert.', 503);
  }
}

export function paymentTableMissing(error) {
  const message = String(error?.message || error?.code || '');
  return tableMissing(error)
    || /lead_payments/i.test(message)
    || /invoice_number/i.test(message)
    || /card_last4/i.test(message)
    || /pg_order_id/i.test(message)
    || /return_token/i.test(message)
    || /list_cents/i.test(message)
    || /discount_cents/i.test(message)
    || /discount_snapshot/i.test(message);
}

function parseDiscountSnapshot(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function toPublicPayment(row, extras = {}) {
  if (!row) return null;
  return {
    id: row.id,
    beraterId: row.berater_id,
    requestId: row.request_id || null,
    packageId: row.package_id,
    packageLabel: row.package_label,
    scope: row.scope,
    leadType: row.lead_type || 'PKV',
    leadCount: Number(row.lead_count) || 0,
    territory: row.territory || null,
    desiredTimeframe: row.desired_timeframe || null,
    netCents: Number(row.net_cents) || 0,
    taxCents: Number(row.tax_cents) || 0,
    grossCents: Number(row.gross_cents) || 0,
    listCents: row.list_cents != null ? Number(row.list_cents) : Number(row.net_cents) || 0,
    discountCents: Number(row.discount_cents) || 0,
    discountSnapshot: parseDiscountSnapshot(row.discount_snapshot),
    invoiceNumber: row.invoice_number,
    status: row.status || 'pending',
    method: row.method || 'card',
    cardBrand: row.card_brand || null,
    cardLast4: row.card_last4 || null,
    cardHolder: row.card_holder || null,
    cardExpMonth: row.card_exp_month || null,
    cardExpYear: row.card_exp_year || null,
    billingName: row.billing_name || null,
    billingEmail: row.billing_email || null,
    billingCompany: row.billing_company || null,
    testMode: row.test_mode !== false,
    itTest: isItTestPackageId(row.package_id),
    pgStatus: row.pg_status || null,
    pgOrderId: row.pg_order_id || null,
    approvalCode: row.pg_approval_code || null,
    transactionAt: row.pg_tran_time || null,
    paidAt: row.paid_at || (row.status === 'paid' ? row.created_at : null),
    createdAt: row.created_at,
    ...extras,
  };
}

function makeInvoiceNumber(at = new Date()) {
  const d = new Date(at);
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const suffix = String(d.getTime()).slice(-4);
  return `RE-${stamp}-${suffix}`;
}

/** Fallback when territory columns are missing: label · Gebiet · Zeitraum */
function parseEnergyTerritory(packageLabel) {
  const parts = String(packageLabel || '').split(' · ').map((part) => part.trim()).filter(Boolean);
  return parts.length >= 3 ? parts[parts.length - 2] : null;
}

function parseEnergyTimeframe(packageLabel) {
  const parts = String(packageLabel || '').split(' · ').map((part) => part.trim()).filter(Boolean);
  return parts.length >= 3 ? parts[parts.length - 1] : null;
}

function clientIp(req) {
  const forwarded = String(req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req?.ip || req?.socket?.remoteAddress || '127.0.0.1';
}

function browserFromRequest(req, browser = {}) {
  return {
    javaEnabled: Boolean(browser.javaEnabled),
    jsEnabled: browser.jsEnabled !== false,
    acceptHeader: browser.acceptHeader || req?.headers?.accept || 'application/json,text/html;q=0.9,*/*;q=0.8',
    ip: browser.ip || clientIp(req),
    colorDepth: browser.colorDepth || '24',
    screenW: browser.screenW || '1920',
    screenH: browser.screenH || '1080',
    tzOffset: browser.tzOffset ?? '0',
    language: browser.language || req?.headers?.['accept-language']?.split(',')[0] || 'de-DE',
    userAgent: browser.userAgent || req?.headers?.['user-agent'] || 'Mozilla/5.0',
  };
}

async function paymentsByRequestId(ids) {
  const map = new Map();
  const requestIds = [...new Set((ids || []).filter(Boolean))];
  if (!requestIds.length) return map;
  const { data, error } = await supabase
    .from('lead_payments')
    .select('*')
    .in('request_id', requestIds)
    .order('created_at', { ascending: false });
  if (error) {
    if (paymentTableMissing(error)) return map;
    throw error;
  }
  for (const row of data || []) {
    if (!map.has(row.request_id)) map.set(row.request_id, toPublicPayment(row));
  }
  return map;
}

export async function attachPaymentsToRequests(requests) {
  const list = Array.isArray(requests) ? requests : [];
  const map = await paymentsByRequestId(list.map((entry) => entry?.id));
  return list.map((entry) => (
    entry ? { ...entry, payment: map.get(entry.id) || entry.payment || null } : entry
  ));
}

export async function attachPaymentsToPipelines(beraters) {
  const list = Array.isArray(beraters) ? beraters : [];
  const nested = list.flatMap((entry) => entry?.requests || []);
  const mapped = await attachPaymentsToRequests(nested);
  const byId = new Map(mapped.filter(Boolean).map((entry) => [entry.id, entry]));
  return list.map((berater) => ({
    ...berater,
    requests: (berater.requests || []).map((entry) => byId.get(entry.id) || entry),
    request: berater.request ? (byId.get(berater.request.id) || berater.request) : null,
  }));
}

export async function listMyPayments(beraterId) {
  requireDb();
  const { data, error } = await supabase
    .from('lead_payments')
    .select('*')
    .eq('berater_id', beraterId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []).map((row) => toPublicPayment(row));
}

function invoicePartyFromUser(user) {
  const profile = user?.profile || {};
  const address = profile.billingAddress || profile.businessAddress || {};
  return {
    customerNumber: user?.customerNumber || '',
    billingName: [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim()
      || user?.fullName
      || '',
    billingEmail: user?.email || '',
    billingCompany: profile.company || '',
    billingStreet: address.street || '',
    billingZip: address.zip || '',
    billingCity: address.city || '',
    language: user?.settings?.language === 'en' ? 'en' : 'de',
  };
}

async function loadInvoiceParty(user, beraterId, isOwner) {
  if (isOwner) return invoicePartyFromUser(user);
  try {
    const { data, error } = await supabase.auth.admin.getUserById(beraterId);
    if (error || !data?.user) return {};
    return invoicePartyFromUser(publicUser(data.user));
  } catch {
    return {};
  }
}

export async function getPaymentForViewer(user, paymentId) {
  requireDb();
  const row = await loadPaymentById(paymentId);
  if (!row) throw fail('Rechnung nicht gefunden.', 404);
  const isOwner = row.berater_id === user?.id;
  const isAdmin = user?.role === ROLES.ADMIN;
  if (!isOwner && !isAdmin) throw fail('Rechnung nicht gefunden.', 404);
  const party = await loadInvoiceParty(user, row.berater_id, isOwner);
  return withInvoiceParty(row, party);
}

export async function listAllPayments() {
  requireDb();
  const directory = await listDirectoryUsers();
  const users = new Map(directory.users.map((user) => [user.id, user]));
  const { data, error } = await supabase
    .from('lead_payments')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  // IT Support test payments live in the IT console only, not in the admin revenue view.
  return (data || []).filter((row) => !isItTestPackageId(row.package_id)).map((row) => ({
    ...toPublicPayment(row),
    berater: users.get(row.berater_id) || null,
  }));
}

async function loadPaymentById(paymentId) {
  const { data, error } = await supabase
    .from('lead_payments')
    .select('*')
    .eq('id', paymentId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function loadPaymentByReturnToken(token) {
  const { data, error } = await supabase
    .from('lead_payments')
    .select('*')
    .eq('return_token', token)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

export function extractCardHints(order) {
  // ProCredit: masked PAN in srcToken.displayName, brand under srcToken.card.
  const src = order?.srcToken;
  if (src) {
    const last4 = String(src.displayName || '').replace(/\D/g, '').slice(-4) || null;
    const brand = src.card?.brand || src.paymentSystem || null;
    const holder = src.owner?.name || src.card?.holder || null;
    // expiration is "MMYY", e.g. "0427"
    const exp = String(src.card?.expiration || '').replace(/\D/g, '');
    const expMonth = exp.length === 4 ? Number(exp.slice(0, 2)) : null;
    const expYear = exp.length === 4 ? 2000 + Number(exp.slice(2)) : null;
    return { last4, brand, holder, expMonth, expYear };
  }
  const card = order?.card || order?.panMask || order?.source || order?.token || {};
  const last4 = String(card.last4 || card.panLast4 || card.maskedPan || '')
    .replace(/\D/g, '')
    .slice(-4) || null;
  const brand = card.brand || card.paymentSystem || card.system || null;
  const holder = card.holder || card.cardHolder || card.name || null;
  return { last4, brand, holder };
}

/** Approval code + time of the purchase transaction (required on the customer receipt). */
export function extractReceipt(order) {
  const trans = Array.isArray(order?.trans) ? order.trans : [];
  const tran = trans.find((t) => t?.approvalCode && !t.isReversal) || order?.tran || {};
  return {
    approvalCode: tran.approvalCode ? String(tran.approvalCode) : null,
    tranTime: tran.regTime ? String(tran.regTime) : null,
  };
}

function receiptColumnMissing(error) {
  return /pg_approval_code|pg_tran_time|confirmation_sent_at/i.test(String(error?.message || ''));
}

function withInvoiceParty(row, party = {}) {
  const payment = toPublicPayment(row);
  return {
    ...payment,
    customerNumber: party.customerNumber || payment.customerNumber || '',
    billingName: payment.billingName || party.billingName || '',
    billingEmail: payment.billingEmail || party.billingEmail || '',
    billingCompany: payment.billingCompany || party.billingCompany || '',
    billingStreet: party.billingStreet || '',
    billingZip: party.billingZip || '',
    billingCity: party.billingCity || '',
    language: party.language === 'en' ? 'en' : 'de',
  };
}

/** Bank requirement: email the customer a confirmation with the invoice once paid. */
async function sendPaymentConfirmation(row) {
  if (!hasCustomMailer()) {
    console.warn(`Payment ${row.id}: Zahlungsbestätigung nicht gesendet (RESEND_API_KEY/EMAIL_FROM fehlt).`);
    return;
  }
  const party = await loadInvoiceParty(null, row.berater_id, false);
  const payment = withInvoiceParty(row, party);
  if (!payment.billingEmail) {
    console.warn(`Payment ${row.id}: keine E-Mail-Adresse für die Zahlungsbestätigung.`);
    return;
  }
  await sendPaymentConfirmationEmail({
    to: payment.billingEmail,
    payment,
    pdf: buildInvoicePdf(payment),
    pdfName: invoiceDownloadName(payment),
    dashboardUrl: `${getClientOrigin().replace(/\/$/, '')}/dashboard/paket`,
  });
  const { error } = await supabase
    .from('lead_payments')
    .update({ confirmation_sent_at: new Date().toISOString() })
    .eq('id', row.id);
  if (error && !receiptColumnMissing(error)) throw error;
}

/**
 * Sync payment status with ProCredit Get Order Details.
 * Creates the lead_request only when the order is paid.
 */
export async function finalizePaymentFromGateway(row, { beraterUser = null, req = null } = {}) {
  requireDb();
  if (!row) throw fail('Zahlung nicht gefunden.', 404);
  if (row.status === 'paid') {
    await consumeReservedForPayment(row.id);
    return { payment: toPublicPayment(row), outcome: 'paid', alreadyFinalized: true };
  }
  if (row.status === 'refunded') {
    return { payment: toPublicPayment(row), outcome: 'refunded', alreadyFinalized: true };
  }
  if (row.status === 'failed') {
    await releaseReservedForPayment(row.id);
    return { payment: toPublicPayment(row), outcome: 'failed', alreadyFinalized: true };
  }
  if (!row.pg_order_id || !row.pg_order_password) {
    throw fail('Für diese Zahlung fehlt die ProCredit-Order-Referenz.', 409);
  }

  const order = await getOrderDetails(row.pg_order_id, decryptSecret(row.pg_order_password));
  const outcome = classifyOrderStatus(order);
  const now = new Date().toISOString();
  const cardHints = extractCardHints(order);
  const receipt = extractReceipt(order);
  const pgStatus = order?.status ? String(order.status) : outcome;

  if (outcome === 'paid') {
    // IT Support test payments only check the bank flow: no lead order, no admin notification.
    const request = isItTestPackageId(row.package_id) ? null : await createLeadRequest(row.berater_id, {
      requestedCount: row.lead_count,
      leadType: row.lead_type || 'PKV',
      scope: row.scope,
      territory: row.territory || parseEnergyTerritory(row.package_label),
      desiredTimeframe: row.desired_timeframe || parseEnergyTimeframe(row.package_label),
      notes: `${row.package_label} · ${row.invoice_number}`,
      createdBy: beraterUser?.id || row.berater_id,
      notifyAdmins: true,
    });
    const cancelRequest = () => (request
      ? supabase.from('lead_requests').update({ status: 'cancelled', cancelled_at: now }).eq('id', request.id)
      : null);

    const paidUpdate = {
      status: 'paid',
      request_id: request?.id || null,
      pg_status: pgStatus,
      card_brand: cardHints.brand || row.card_brand,
      card_last4: cardHints.last4 || row.card_last4,
      card_holder: cardHints.holder || row.card_holder,
      card_exp_month: cardHints.expMonth || row.card_exp_month,
      card_exp_year: cardHints.expYear || row.card_exp_year,
      pg_approval_code: receipt.approvalCode,
      pg_tran_time: receipt.tranTime,
      paid_at: now,
    };
    const markPaid = (patch) => supabase
      .from('lead_payments')
      .update(patch)
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    let { data, error } = await markPaid(paidUpdate);
    if (error && receiptColumnMissing(error)) {
      console.error('lead_payments_receipt.sql fehlt — Genehmigungscode wird nicht gespeichert.');
      delete paidUpdate.pg_approval_code;
      delete paidUpdate.pg_tran_time;
      ({ data, error } = await markPaid(paidUpdate));
    }

    if (error) {
      await cancelRequest();
      throw error;
    }

    if (!data) {
      await cancelRequest();
      const latest = await loadPaymentById(row.id);
      if (latest?.status === 'paid') await consumeReservedForPayment(row.id);
      return {
        payment: toPublicPayment(latest || row),
        outcome: latest?.status === 'paid' ? 'paid' : (latest?.status || 'pending'),
        alreadyFinalized: true,
      };
    }

    await consumeReservedForPayment(data.id);
    logPaymentEvent('payment_paid', {
      userId: data.berater_id,
      paymentId: data.id,
      req,
      metadata: { pgStatus, grossCents: data.gross_cents, invoiceNumber: data.invoice_number },
    });
    // Don't hold up the customer's redirect; a mail failure must not undo the payment.
    sendPaymentConfirmation(data).catch((mailError) => {
      console.error(`Payment ${data.id}: Zahlungsbestätigung fehlgeschlagen:`, mailError.message);
    });
    return {
      payment: toPublicPayment(data),
      request: request ? { ...request, payment: toPublicPayment(data) } : null,
      outcome: 'paid',
      alreadyFinalized: false,
    };
  }

  if (outcome === 'failed') {
    const { data, error } = await supabase
      .from('lead_payments')
      .update({
        status: 'failed',
        pg_status: pgStatus,
      })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      const latest = await loadPaymentById(row.id);
      if (latest?.status === 'failed') await releaseReservedForPayment(row.id);
      return {
        payment: toPublicPayment(latest || row),
        outcome: latest?.status || 'failed',
        alreadyFinalized: true,
      };
    }
    await releaseReservedForPayment(data.id);
    await logPaymentEvent('payment_failed', {
      userId: data.berater_id,
      paymentId: data.id,
      req,
      metadata: { pgStatus, grossCents: data.gross_cents },
    });
    // Too many declines → suspicious_activity, admin email, 429 on further checkouts.
    // Declined IT Support tests (e.g. 0.01 € below the bank minimum) are expected and don't count.
    if (!isItTestPackageId(data.package_id)) await evaluateFailedPaymentLock(data.berater_id, { req });
    return { payment: toPublicPayment(data), outcome: 'failed', alreadyFinalized: false };
  }

  const { data, error } = await supabase
    .from('lead_payments')
    .update({ pg_status: pgStatus })
    .eq('id', row.id)
    .select('*')
    .single();
  if (error) throw error;
  return { payment: toPublicPayment(data), outcome: 'pending', alreadyFinalized: false };
}

export async function checkoutLeadPackage(user, {
  packageId,
  requestedCount,
  territory,
  desiredTimeframe,
  browser,
  useOneTimeId,
  use_one_time_id,
  useOneTimeDiscountId,
  acceptedTerms,
} = {}, req = null) {
  requireDb();
  if (user?.role !== ROLES.BERATER) {
    throw fail('Nur Berater können Leads kaufen.', 403);
  }
  // Bank requirement: AGB + Erstattungsrichtlinie must be accepted before the HPP redirect.
  if (acceptedTerms !== true) {
    throw fail('Bitte akzeptieren Sie die AGB und die Erstattungsrichtlinie, bevor Sie zur Zahlung weitergehen.');
  }
  await assertPaymentsAllowed(user.id, { req });

  const config = getProcreditConfig();
  if (!config.configured) {
    const missing = config.missing.length
      ? ` Fehlt noch: ${config.missing.join(', ')}.`
      : '';
    throw fail(
      `ProCredit-Zahlung ist noch nicht vollständig konfiguriert.${missing}`,
      503,
    );
  }

  const pkg = packageById(packageId);
  if (!pkg) throw fail('Paket wurde nicht gefunden.');

  const count = Number(requestedCount);
  if (!Number.isInteger(count) || count < MIN_LEAD_PACK || count % 5 !== 0) {
    throw fail(`Mindestabnahme ${MIN_LEAD_PACK} Leads (in 5er-Schritten: 10, 15, 20, …).`);
  }

  const area = String(territory || '').trim();
  const timeframe = String(desiredTimeframe || '').trim();
  if (pkg.vertical === 'energy') {
    if (!area) throw fail('Gebiet oder PLZ ist erforderlich.');
    if (!timeframe) throw fail('Gewünschter Zeitraum ist erforderlich.');
  }

  const listCents = packTotalCents(pkg, count);
    const quoted = await quoteCheckoutDiscounts({
    beraterId: user.id,
    packageId: pkg.id,
    leadType: pkg.leadType,
    count,
    listCents,
    useOneTimeId: useOneTimeId || use_one_time_id || useOneTimeDiscountId,
  });
  const netCents = quoted.netCents;
  const taxCents = 0;
  const grossCents = netCents;
  const invoiceNumber = makeInvoiceNumber();
  const returnToken = crypto.randomBytes(24).toString('hex');
  const billingName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
    || user.fullName
    || null;

  const insertRow = {
    berater_id: user.id,
    request_id: null,
    package_id: pkg.id,
    package_label: pkg.label,
    scope: pkg.scope,
    lead_type: pkg.leadType,
    lead_count: count,
    list_cents: quoted.listCents,
    discount_cents: quoted.discountCents,
    discount_snapshot: quoted.snapshot,
    net_cents: netCents,
    tax_cents: taxCents,
    gross_cents: grossCents,
    invoice_number: invoiceNumber,
    status: 'pending',
    method: 'card',
    billing_name: billingName,
    billing_email: user.email || null,
    billing_company: user.profile?.company || null,
    test_mode: config.testMode,
    return_token: returnToken,
    paid_at: null,
  };
  if (pkg.vertical === 'energy') {
    insertRow.territory = area;
    insertRow.desired_timeframe = timeframe;
  }

  let pending;
  {
    const { data, error: insertError } = await supabase
      .from('lead_payments')
      .insert(insertRow)
      .select('*')
      .single();
    if (insertError) {
      // Older DBs without territory columns — retry without them (energy will fail at request create if missing)
      if (pkg.vertical === 'energy' && /territory|desired_timeframe/i.test(String(insertError.message || ''))) {
        delete insertRow.territory;
        delete insertRow.desired_timeframe;
        insertRow.package_label = `${pkg.label} · ${area} · ${timeframe}`;
        const retry = await supabase.from('lead_payments').insert(insertRow).select('*').single();
        if (retry.error) throw retry.error;
        pending = retry.data;
      } else if (/list_cents|discount_cents|discount_snapshot/i.test(String(insertError.message || ''))) {
        delete insertRow.list_cents;
        delete insertRow.discount_cents;
        delete insertRow.discount_snapshot;
        const retry = await supabase.from('lead_payments').insert(insertRow).select('*').single();
        if (retry.error) throw retry.error;
        pending = retry.data;
      } else {
        throw insertError;
      }
    } else {
      pending = data;
    }
  }

  if (quoted.oneTime?.discount?.id) {
    const reserved = await reserveOneTimeForPayment(quoted.oneTime.discount.id, pending.id);
    if (!reserved) {
      await supabase.from('lead_payments').update({ status: 'failed', pg_status: 'discount_reserve_failed' }).eq('id', pending.id);
      throw fail('Der Einmal-Rabatt konnte nicht reserviert werden. Bitte erneut versuchen.');
    }
  }

  return startBankOrder(pending, {
    user,
    req,
    browser,
    description: `Lead package ${pkg.scope} x${count}`,
    metadata: {
      packageId: pkg.id,
      leadCount: count,
      grossCents,
      discountCents: quoted.discountCents,
      testMode: config.testMode,
      termsAccepted: true,
      termsVersion: CHECKOUT_TERMS_VERSION,
    },
  });
}

/** Create the ProCredit order for a pending lead_payments row and return the HPP redirect. */
async function startBankOrder(pending, { user, req, browser, description, metadata }) {
  const hppRedirectUrl = `${getApiOrigin()}/api/payments/return?token=${encodeURIComponent(pending.return_token)}`;

  try {
    const order = await createPurchaseOrder({
      amountCents: pending.gross_cents,
      description,
      hppRedirectUrl,
      browser: browserFromRequest(req, browser),
    });

    const { data: updated, error: updateError } = await supabase
      .from('lead_payments')
      .update({
        pg_order_id: order.orderId,
        // Needed for Get Order Details; encrypted at rest (AES-256-GCM).
        pg_order_password: encryptSecret(order.password),
        pg_status: order.status,
        hpp_url: order.hppUrl,
      })
      .eq('id', pending.id)
      .select('*')
      .single();

    if (updateError) throw updateError;

    logPaymentEvent('checkout_created', {
      userId: user.id,
      paymentId: updated.id,
      req,
      metadata: { ...metadata, pgOrderId: order.orderId },
    });

    return {
      payment: toPublicPayment(updated),
      paymentId: updated.id,
      redirectUrl: order.redirectUrl,
    };
  } catch (error) {
    await releaseReservedForPayment(pending.id);
    await supabase
      .from('lead_payments')
      .update({
        status: 'failed',
        pg_status: 'create_order_failed',
      })
      .eq('id', pending.id);
    throw error;
  }
}

/**
 * IT Support only: real-money test payment (1,00 € or 0,01 €) through the live bank flow.
 * Billed to the staff account itself (invoice + confirmation email go to them); creates no lead order.
 */
export async function checkoutItTestPayment(user, { packageId, browser } = {}, req = null) {
  requireDb();
  if (user?.role !== ROLES.IT_SUPPORT) {
    throw fail('Nur IT-Support kann Testzahlungen starten.', 403);
  }
  const pkg = itTestPackageById(packageId);
  if (!pkg) throw fail('Testpaket wurde nicht gefunden.');

  const config = getProcreditConfig();
  if (!config.configured) {
    const missing = config.missing.length ? ` Fehlt noch: ${config.missing.join(', ')}.` : '';
    throw fail(`ProCredit-Zahlung ist noch nicht vollständig konfiguriert.${missing}`, 503);
  }

  const billingName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
    || user.fullName
    || null;
  const { data: pending, error } = await supabase
    .from('lead_payments')
    .insert({
      berater_id: user.id,
      request_id: null,
      package_id: pkg.id,
      package_label: pkg.label,
      scope: 'deutschlandweit',
      lead_type: 'IT_TEST',
      lead_count: 1,
      net_cents: pkg.totalCents,
      tax_cents: 0,
      gross_cents: pkg.totalCents,
      invoice_number: makeInvoiceNumber(),
      status: 'pending',
      method: 'card',
      billing_name: billingName,
      billing_email: user.email || null,
      billing_company: 'VANTARO IT-Support',
      test_mode: config.testMode,
      return_token: crypto.randomBytes(24).toString('hex'),
      paid_at: null,
    })
    .select('*')
    .single();
  if (error) throw error;

  return startBankOrder(pending, {
    user,
    req,
    browser,
    description: 'VANTARO IT test payment',
    metadata: {
      packageId: pkg.id,
      grossCents: pkg.totalCents,
      testMode: config.testMode,
      itSupportTest: true,
    },
  });
}

export async function syncMyPayment(user, paymentId, req = null) {
  requireDb();
  if (user?.role !== ROLES.BERATER) {
    throw fail('Nur Berater können Zahlungen prüfen.', 403);
  }
  const row = await loadPaymentById(paymentId);
  if (!row || row.berater_id !== user.id) {
    throw fail('Zahlung nicht gefunden.', 404);
  }
  await assertPaymentsAllowed(user.id, { req });
  const result = await finalizePaymentFromGateway(row, { beraterUser: user, req });
  logPaymentEvent('payment_synced', {
    userId: user.id,
    paymentId: row.id,
    req,
    metadata: { outcome: result.outcome, alreadyFinalized: Boolean(result.alreadyFinalized) },
  });
  return result;
}

const RETURN_TOKEN = /^[0-9a-f]{48}$/i;

/**
 * Bank HPP return. Only the unguessable return_token identifies the payment;
 * a bare payment id is not accepted because this route has no session.
 */
export async function completePaymentReturn({ token, req = null } = {}) {
  requireDb();
  const value = String(token || '');
  const wellFormed = RETURN_TOKEN.test(value);
  const row = wellFormed ? await loadPaymentByReturnToken(value) : null;
  if (!row) {
    // Never log the token itself, only its shape.
    await logPaymentEvent('return_invalid_token', {
      req,
      metadata: { length: value.length, wellFormed },
    });
    throw fail('Zahlung nicht gefunden.', 404);
  }

  const result = await finalizePaymentFromGateway(row, { req });
  const frontend = getClientOrigin().replace(/\/$/, '');
  const status = result.outcome === 'paid'
    ? 'success'
    : result.outcome === 'failed'
      ? 'failed'
      : 'pending';
  const redirectTo = isItTestPackageId(row.package_id)
    ? `${frontend}/it-support/payments?id=${encodeURIComponent(row.id)}&payment=${status}`
    : `${frontend}/dashboard/paket?payment=${status}&invoice=${encodeURIComponent(row.invoice_number || '')}`;
  return { ...result, redirectTo };
}
