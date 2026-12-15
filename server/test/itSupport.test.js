import { after, before, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createFakeSupabase } from './helpers/fakeSupabase.js';

process.env.NODE_ENV = 'test';
delete process.env.RENDER;
process.env.PAYMENT_PROVIDER = 'mock';
process.env.PAYMENT_ENCRYPTION_KEY = 'd'.repeat(64);
process.env.ADMIN_EMAILS = 'admin@vantaro.test';
process.env.IT_SUPPORT_EMAILS = 'support@vantaro.test';

const lib = (name) => new URL(`../src/lib/${name}`, import.meta.url).href;
const { db, client } = createFakeSupabase();

// Auth admin calls the console makes; attribute changes are applied so tests can assert them.
client.auth.admin.updateUserById = async (id, attrs) => {
  const user = db.users.get(id);
  if (!user) return { data: { user: null }, error: { message: 'not found' } };
  if (attrs.user_metadata) user.user_metadata = structuredClone(attrs.user_metadata);
  if (attrs.app_metadata) user.app_metadata = structuredClone(attrs.app_metadata);
  if (attrs.email) user.email = attrs.email;
  if (attrs.ban_duration === 'none') user.banned_until = null;
  else if (attrs.ban_duration) user.banned_until = '2999-01-01T00:00:00Z';
  return { data: { user: structuredClone(user) }, error: null };
};
client.auth.admin.listUsers = async () => ({ data: { users: [...db.users.values()].map((user) => structuredClone(user)) }, error: null });
client.auth.admin.deleteUser = async (id) => {
  db.users.delete(id);
  return { error: null };
};

mock.module(lib('supabase.js'), {
  namedExports: {
    supabase: client,
    supabaseAuth: client,
    supabaseConfig: { url: 'http://db.test', configured: true, serviceRoleKey: 'x', anonKey: 'y' },
    pingDatabase: async () => ({ ok: true }),
  },
});

const { default: express } = await import('express');
const { default: itSupportRouter } = await import('../src/routes/itSupport/index.js');
const { getUserRole } = await import('../src/lib/roles.js');

function addUser({ email, role = 'berater', metadata = {} }) {
  const user = {
    id: crypto.randomUUID(),
    email,
    app_metadata: { role },
    user_metadata: { email_verified: true, first_name: email.split('@')[0], last_name: 'Test', ...metadata },
    created_at: new Date().toISOString(),
  };
  db.users.set(user.id, user);
  const token = crypto.randomBytes(12).toString('hex');
  db.tokens.set(token, user);
  return { user, token };
}

const support = addUser({ email: 'support@vantaro.test', role: 'berater' });
const admin = addUser({ email: 'admin@vantaro.test', role: 'admin' });
const berater = addUser({ email: 'berater@vantaro.test', role: 'berater', metadata: { vertical: 'insurance', onboarding_complete: false } });

let server;
let baseUrl;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/it-support', itSupportRouter);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, path, { token = support.token, body, lang = 'de' } = {}) {
  const response = await fetch(`${baseUrl}/api/it-support${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Accept-Language': lang,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

function lead(overrides = {}) {
  const row = {
    id: crypto.randomUUID(),
    first_name: 'Lea',
    last_name: 'Lead',
    email: 'lea@example.test',
    status: 'neu',
    contact_status: null,
    assigned_to: null,
    assigned_at: null,
    request_id: null,
    refunded_at: null,
    broker_notes: null,
    source: 'manual',
    vertical: 'insurance',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
  db.tables.leads.push(row);
  return row;
}

const auditRows = () => db.tables.it_support_audit_log || [];

beforeEach(() => {
  db.tables.leads = [];
  db.tables.lead_complaints = [];
  db.tables.lead_requests = [];
  db.tables.lead_payments = [];
  db.tables.payment_audit_log = [];
  db.tables.berater_discounts = [];
  db.tables.system_events = [];
  db.tables.it_support_audit_log = [];
});

describe('role', () => {
  test('IT_SUPPORT_EMAILS grants the role; user_metadata can never grant a staff role', () => {
    assert.equal(getUserRole({ email: 'Support@Vantaro.test', app_metadata: { role: 'berater' } }), 'it_support');
    assert.equal(getUserRole({ email: 'x@vantaro.test', app_metadata: { role: 'it_support' } }), 'it_support');
    assert.equal(getUserRole({ email: 'x@vantaro.test', user_metadata: { role: 'admin' } }), 'berater');
    assert.equal(getUserRole({ email: 'x@vantaro.test', user_metadata: { role: 'it_support' } }), 'berater');
  });
});

describe('access', () => {
  test('a Berater is refused', async () => {
    const result = await call('GET', '/system/activity', { token: berater.token });
    assert.equal(result.status, 403);
    assert.equal(result.body.code, 'not_it_support');
    assert.match(result.body.error, /berater@vantaro.test/);
  });

  test('only IT Support is allowed, admins are not', async () => {
    assert.equal((await call('GET', '/system/activity')).status, 200);
    const asAdmin = await call('GET', '/system/activity', { token: admin.token });
    assert.equal(asAdmin.status, 403);
    assert.equal(asAdmin.body.code, 'not_it_support');
  });

  test('changes are refused while the activity log table is missing', async () => {
    delete db.tables.it_support_audit_log;
    const row = lead({ status: 'zugewiesen' });
    const result = await call('POST', `/leads/${row.id}/fix`, { body: { checkId: 'assigned_status_without_berater' } });
    assert.equal(result.status, 503);
    assert.equal(result.body.code, 'audit_log_missing');
    assert.equal(db.tables.leads[0].status, 'zugewiesen');
  });
});

describe('leads', () => {
  test('unassign needs a reason, returns the lead to the pool and logs who did it', async () => {
    const row = lead({
      status: 'zugewiesen',
      assigned_to: berater.user.id,
      assigned_at: new Date().toISOString(),
      contact_status: 'termin',
      appointment_at: new Date(Date.now() + 3600e3).toISOString(),
      broker_notes: 'private note',
    });

    const missing = await call('POST', `/leads/${row.id}/unassign`, { body: {} });
    assert.equal(missing.status, 400);
    assert.equal(db.tables.leads[0].assigned_to, berater.user.id);

    const result = await call('POST', `/leads/${row.id}/unassign`, { body: { reason: 'Falscher Berater (Ticket 42)' } });
    assert.equal(result.status, 200);
    const stored = db.tables.leads[0];
    assert.equal(stored.assigned_to, null);
    assert.equal(stored.status, 'neu');
    assert.equal(stored.contact_status, null);
    assert.equal(stored.appointment_at, null);
    assert.equal(stored.broker_notes, null);

    const [entry] = auditRows();
    assert.equal(entry.action, 'lead.unassign');
    assert.equal(entry.actor_email, 'support@vantaro.test');
    assert.equal(entry.actor_role, 'it_support');
    assert.equal(entry.target_id, row.id);
    assert.equal(entry.reason, 'Falscher Berater (Ticket 42)');
    assert.equal(entry.before.assignedTo, berater.user.id);
    assert.ok(!JSON.stringify(entry).includes('private note'), 'Berater notes must not be copied into the log');
  });

  test('one-click fix corrects an inconsistent lead', async () => {
    const row = lead({ status: 'zugewiesen' });
    const result = await call('POST', `/leads/${row.id}/fix`, { body: { checkId: 'assigned_status_without_berater' } });
    assert.equal(result.status, 200);
    assert.equal(db.tables.leads[0].status, 'neu');
    assert.equal(auditRows()[0].action, 'lead.fix');
  });

  test('a delivered lead is only deleted with explicit force', async () => {
    const row = lead({ status: 'zugewiesen', assigned_to: berater.user.id });
    const refused = await call('DELETE', `/leads/${row.id}`, { body: { reason: 'Testdaten entfernen' } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'delivery_locked');
    assert.equal(db.tables.leads.length, 1);

    const forced = await call('DELETE', `/leads/${row.id}`, { body: { reason: 'Testdaten entfernen', force: true } });
    assert.equal(forced.status, 200);
    assert.equal(db.tables.leads.length, 0);
    const [entry] = auditRows();
    assert.equal(entry.action, 'lead.delete');
    assert.equal(entry.before.email, 'lea@example.test');
  });

  test('a lead with an open complaint cannot be deleted', async () => {
    const row = lead();
    db.tables.lead_complaints.push({ id: crypto.randomUUID(), lead_id: row.id, status: 'pending' });
    const result = await call('DELETE', `/leads/${row.id}`, { body: { reason: 'Dublette', force: true } });
    assert.equal(result.status, 409);
    assert.equal(db.tables.leads.length, 1);
  });
});

describe('users', () => {
  test('staff accounts are protected', async () => {
    const result = await call('POST', `/users/${admin.user.id}/block`, { body: { reason: 'Versuch' } });
    assert.equal(result.status, 403);
    assert.equal(db.users.get(admin.user.id).banned_until, undefined);
  });

  test('blocking a Berater is applied and logged', async () => {
    const result = await call('POST', `/users/${berater.user.id}/block`, { body: { reason: 'Kompromittiertes Konto' } });
    assert.equal(result.status, 200);
    assert.equal(result.body.user.blocked, true);
    assert.equal(auditRows()[0].action, 'user.block');

    const unblock = await call('POST', `/users/${berater.user.id}/unblock`, { body: {} });
    assert.equal(unblock.status, 200);
    assert.equal(unblock.body.user.blocked, false);
  });

  test('a confirmation code can be created for a user who gets no email; only its hash is kept', async () => {
    const { user } = addUser({ email: `no-mail-${crypto.randomUUID()}@vantaro.test`, metadata: { email_verified: false } });

    const noNote = await call('POST', `/users/${user.id}/verification-code`, { body: {}, lang: 'en' });
    assert.equal(noNote.status, 400);
    assert.match(noNote.body.error, /^Please enter a reason/);

    const before = Date.now();
    const result = await call('POST', `/users/${user.id}/verification-code`, { body: { reason: 'Ticket 42: email never arrives', hours: 24 } });
    assert.equal(result.status, 200);
    assert.match(result.body.code, /^\d{6}$/);
    const hours = (new Date(result.body.expiresAt).getTime() - before) / 3_600_000;
    assert.ok(hours > 23.9 && hours <= 24.01, `valid for ${hours} h`);
    assert.equal(result.body.user.verificationMethod, 'manual');

    const stored = db.users.get(user.id).user_metadata.email_verification;
    assert.equal(stored.method, 'manual');
    assert.ok(!JSON.stringify(stored).includes(result.body.code), 'code must not be stored in plain text');

    const [entry] = auditRows();
    assert.equal(entry.action, 'user.verification_code');
    assert.equal(entry.reason, 'Ticket 42: email never arrives');
    assert.ok(!JSON.stringify(entry).includes(result.body.code), 'code must not be in the activity log');

    // The user enters it on /verify-email like an emailed code.
    const { verifyUserCode } = await import('../src/lib/verification.js');
    await verifyUserCode(db.users.get(user.id), result.body.code);
    assert.equal(db.users.get(user.id).user_metadata.email_verified, true);
  });

  test('IT Support can delete an advisor account without business data', async () => {
    const { user } = addUser({ email: `delete-me-${crypto.randomUUID()}@vantaro.test` });
    const result = await call('DELETE', `/users/${user.id}`, { body: { reason: 'Testkonto entfernen', confirmEmail: user.email } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(db.users.has(user.id), false);
    assert.equal(auditRows()[0].action, 'user.delete');
  });

  test('no confirmation code for confirmed, staff or unknown-duration requests', async () => {
    const verified = await call('POST', `/users/${berater.user.id}/verification-code`, { body: { reason: 'Kein Zugriff' } });
    assert.equal(verified.status, 400);
    const staff = await call('POST', `/users/${admin.user.id}/verification-code`, { body: { reason: 'Kein Zugriff' } });
    assert.equal(staff.status, 403);
    const { user } = addUser({ email: `odd-${crypto.randomUUID()}@vantaro.test`, metadata: { email_verified: false } });
    const odd = await call('POST', `/users/${user.id}/verification-code`, { body: { reason: 'Kein Zugriff', hours: 9999 } });
    assert.equal(odd.status, 400);
    assert.equal(db.users.get(user.id).user_metadata.email_verification, undefined);
    assert.equal(auditRows().length, 0);
  });
});

describe('payments', () => {
  test('an abandoned checkout is closed without counting against the Berater', async () => {
    const id = crypto.randomUUID();
    db.tables.lead_payments.push({
      id,
      berater_id: berater.user.id,
      status: 'pending',
      invoice_number: 'RE-TEST-1',
      gross_cents: 50000,
      created_at: new Date(Date.now() - 3 * 3600e3).toISOString(),
    });
    const result = await call('POST', `/payments/${id}/mark-failed`, { body: { reason: 'Checkout abgebrochen' } });
    assert.equal(result.status, 200);
    assert.equal(db.tables.lead_payments[0].status, 'failed');
    assert.equal(db.tables.lead_payments[0].pg_status, 'support_cancelled');
    assert.equal(auditRows()[0].action, 'payment.mark_failed');
  });

  test('only pending payments can be closed', async () => {
    const id = crypto.randomUUID();
    db.tables.lead_payments.push({ id, berater_id: berater.user.id, status: 'paid', invoice_number: 'RE-TEST-2', created_at: new Date().toISOString() });
    const result = await call('POST', `/payments/${id}/mark-failed`, { body: { reason: 'Versehen' } });
    assert.equal(result.status, 400);
    assert.equal(db.tables.lead_payments[0].status, 'paid');
  });
});

describe('console language', () => {
  test('messages follow Accept-Language and the log keeps both languages', async () => {
    const row = lead({ status: 'zugewiesen', assigned_to: berater.user.id });

    const english = await call('POST', `/leads/${row.id}/unassign`, { body: {}, lang: 'en' });
    assert.equal(english.status, 400);
    assert.match(english.body.error, /^Please enter a reason/);

    const german = await call('POST', `/leads/${row.id}/unassign`, { body: {}, lang: 'de' });
    assert.match(german.body.error, /^Bitte eine Begründung angeben/);

    const done = await call('POST', `/leads/${row.id}/unassign`, { body: { reason: 'Wrong advisor' }, lang: 'en' });
    assert.equal(done.status, 200);
    const [entry] = auditRows();
    assert.match(entry.summary, /Zuweisung an .* aufgehoben/);
    assert.match(entry.summary_en, /^Unassigned from /);
  });

  test('German messages from shared platform code are translated for the English console', async () => {
    const row = lead({ status: 'zugewiesen' });
    const result = await call('PATCH', `/leads/${row.id}`, { body: { firstName: '' }, lang: 'en' });
    assert.equal(result.status, 400);
    assert.equal(result.body.error, 'First name is required.');
  });

  test('data check labels come back in the requested language', async () => {
    const row = lead({ status: 'zugewiesen' });
    const english = await call('GET', `/leads/${row.id}`, { lang: 'en' });
    assert.equal(english.body.problems[0].label, 'Status "Assigned" but no advisor');
    const german = await call('GET', `/leads/${row.id}`, { lang: 'de' });
    assert.equal(german.body.problems[0].label, 'Status „Zugewiesen“, aber kein Berater');
  });
});

describe('IT Support schema check', () => {
  // Answers the check's SELECT ... LIMIT 0 probes like PostgREST would for the given schema.
  async function schemaWith(absent) {
    const realFrom = client.from;
    client.from = (table) => ({
      select: (columns) => ({
        limit: async () => {
          if (absent.has(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}'` } };
          const column = String(columns).split(',').find((name) => absent.has(`${table}.${name}`));
          if (column) return { data: null, error: { code: '42703', message: `column ${table}.${column} does not exist` } };
          return { data: [], error: null };
        },
      }),
    });
    try {
      const { checkSchema } = await import('../src/routes/itSupport/integrations.js');
      const result = await checkSchema('en');
      return Object.fromEntries(result.scripts.map((script) => [script.file.replace('server/supabase/', ''), script]));
    } finally {
      client.from = realFrom;
    }
  }

  test('energy_portal.sql is not reported for the parts unify_leads.sql removed on purpose', async () => {
    const scripts = await schemaWith(new Set([
      'energy_complaints', 'energy_delivery_lines', 'energy_billing_profiles', 'leads.energy_status', 'berater_discounts.expires_at',
    ]));
    assert.equal(scripts['energy_portal.sql'].ok, true);
    assert.equal(scripts['unify_leads.sql'].ok, true);
    assert.deepEqual(scripts['berater_discounts_expires.sql'].missing, ['berater_discounts.expires_at']);
  });

  test('unify_leads.sql is reported while removed energy tables still exist', async () => {
    const scripts = await schemaWith(new Set(['energy_delivery_lines', 'energy_billing_profiles', 'leads.energy_status']));
    assert.equal(scripts['unify_leads.sql'].ok, false);
    assert.deepEqual(scripts['unify_leads.sql'].missing, ['table energy_complaints still exists']);
    assert.equal(scripts['energy_portal.sql'].ok, true);
  });
});

describe('empty database errors', () => {
  // Supabase answers a failed count-only (HEAD) query without a body: { message: '' }.
  const EMPTY = { data: null, count: null, status: 503, error: { message: '', code: '', details: '', hint: '' } };

  async function withFailingTable(table, run) {
    const realFrom = client.from;
    const chain = new Proxy({}, { get: (_target, prop) => (prop === 'then' ? (resolve) => resolve(EMPTY) : () => chain) });
    client.from = (name) => (name === table ? chain : realFrom.call(client, name));
    try {
      return await run();
    } finally {
      client.from = realFrom;
    }
  }

  async function loggedEvents() {
    const { flushSystemEvents } = await import('../src/lib/systemEvents.js');
    await flushSystemEvents();
    return db.tables.system_events.filter((row) => row.source === 'it_support');
  }

  test('an API error without text is logged readably, with the route that failed', async () => {
    const result = await withFailingTable('leads', () => call('GET', `/leads/${crypto.randomUUID()}`));
    assert.equal(result.status, 500);
    const [event] = await loggedEvents();
    assert.match(event.message, /^IT support API error: Empty error from the database/);
    assert.deepEqual(event.context, { route: 'GET /api/it-support/leads/:id' });
  });

  test('a failing data check does not take the overview down', async () => {
    const result = await withFailingTable('leads', () => call('GET', '/overview', { lang: 'en' }));
    assert.equal(result.status, 200);
    const check = result.body.checks.find((entry) => entry.id === 'assigned_status_without_berater');
    assert.equal(check.count, null);
    const warning = (await loggedEvents()).find((row) => row.message.includes('"assigned_status_without_berater" failed'));
    assert.equal(warning.level, 'warning');
    assert.equal(warning.context.httpStatus, 503);
  });
});

const { resetRelationsCache, HIDDEN } = await import('../src/routes/itSupport/database.js');

describe('database explorer', () => {

  const fk = (name, table, column, refTable, onDelete, refColumn = 'id') => ({
    name, table, columns: [column], ref_table: refTable, ref_columns: [refColumn], on_delete: onDelete,
  });
  const cols = (...names) => names.map((name) => ({ name, type: 'text', nullable: true, default: null }));
  const RELATIONS = {
    foreign_keys: [
      fk('leads_assigned_to_fkey', 'leads', 'assigned_to', 'auth.users', 'SET NULL'),
      fk('lead_requests_berater_id_fkey', 'lead_requests', 'berater_id', 'auth.users', 'CASCADE'),
      fk('lead_payments_berater_id_fkey', 'lead_payments', 'berater_id', 'auth.users', 'CASCADE'),
      fk('lead_payments_request_id_fkey', 'lead_payments', 'request_id', 'lead_requests', 'SET NULL'),
      fk('lead_complaints_lead_id_fkey', 'lead_complaints', 'lead_id', 'leads', 'CASCADE'),
    ],
    delete_triggers: [],
    checks: [],
    tables: [
      { table: 'leads', primary_key: ['id'], estimated_rows: 0, rls: true, comment: null, columns: cols('id', 'first_name', 'assigned_to', 'broker_notes', 'created_at') },
      { table: 'lead_requests', primary_key: ['id'], estimated_rows: 0, rls: true, comment: null, columns: cols('id', 'berater_id', 'created_at') },
      { table: 'lead_payments', primary_key: ['id'], estimated_rows: 0, rls: true, comment: null, columns: cols('id', 'berater_id', 'request_id', 'pg_order_password', 'created_at') },
      { table: 'lead_complaints', primary_key: ['id'], estimated_rows: 0, rls: true, comment: null, columns: cols('id', 'lead_id', 'created_at') },
      { table: 'it_support_audit_log', primary_key: ['id'], estimated_rows: 0, rls: true, comment: null, columns: cols('id', 'target_type', 'target_id', 'created_at') },
    ],
  };
  let rpcResult;

  beforeEach(() => {
    resetRelationsCache();
    rpcResult = { data: structuredClone(RELATIONS), error: null };
    client.rpc = async (name) => (name === 'it_support_relations' ? rpcResult : { data: null, error: { message: 'unknown' } });
  });

  test('says which SQL file to run when the map function is missing', async () => {
    rpcResult = { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.it_support_relations' } };
    const result = await call('GET', '/database/relations', { lang: 'en' });
    assert.equal(result.status, 503);
    assert.equal(result.body.code, 'schema_map_missing');
    assert.match(result.body.error, /it_support_schema_map\.sql/);
  });

  test('relations come with exact row counts, including logins', async () => {
    lead();
    lead();
    const result = await call('GET', '/database/relations');
    assert.equal(result.status, 200);
    assert.equal(result.body.counts.leads, 2);
    assert.equal(result.body.counts['auth.users'], db.users.size);
    assert.equal(result.body.relations.foreign_keys.length, RELATIONS.foreign_keys.length);
  });

  test('user data has one section per foreign key to auth.users, with secrets and private notes hidden', async () => {
    lead({ assigned_to: berater.user.id, broker_notes: 'private' });
    lead({ assigned_to: admin.user.id });
    db.tables.lead_payments.push({ id: crypto.randomUUID(), berater_id: berater.user.id, pg_order_password: 'secret', created_at: new Date().toISOString() });
    db.tables.it_support_audit_log.push({ id: crypto.randomUUID(), target_type: 'user', target_id: berater.user.id, created_at: new Date().toISOString() });

    const result = await call('GET', `/database/users/${berater.user.id}`);
    assert.equal(result.status, 200);
    const section = (key) => result.body.sections.find((entry) => entry.key === key);
    assert.equal(section('leads.assigned_to').total, 1);
    assert.equal(section('leads.assigned_to').onDelete, 'SET NULL');
    assert.equal(section('leads.assigned_to').rows[0].broker_notes, '(private, 7 characters)');
    assert.equal(section('lead_payments.berater_id').rows[0].pg_order_password, HIDDEN);
    assert.equal(section('lead_requests.berater_id').total, 0);
    assert.equal(section('it_support_audit_log.target_id').total, 1);
    assert.equal(result.body.user.email, 'berater@vantaro.test');
    assert.equal(result.body.user.role, 'berater');
  });

  test('a row comes with live counts of the rows that point at it', async () => {
    const row = lead({ assigned_to: berater.user.id });
    db.tables.lead_complaints.push({ id: crypto.randomUUID(), lead_id: row.id }, { id: crypto.randomUUID(), lead_id: row.id });
    const result = await call('GET', `/database/record?table=leads&key=${encodeURIComponent(JSON.stringify({ id: row.id }))}`);
    assert.equal(result.status, 200);
    assert.equal(result.body.row.id, row.id);
    const complaints = result.body.incoming.find((entry) => entry.table === 'lead_complaints');
    assert.equal(complaints.count, 2);
    assert.equal(complaints.on_delete, 'CASCADE');

    const login = await call('GET', `/database/record?table=auth.users&key=${encodeURIComponent(JSON.stringify({ id: berater.user.id }))}`);
    assert.equal(login.status, 200);
    assert.equal(login.body.incoming.find((entry) => entry.table === 'leads').count, 1);
  });

  test('linked rows can only be filtered by a foreign-key column, and the API stays read-only', async () => {
    lead({ assigned_to: berater.user.id });
    const ok = await call('GET', `/database/rows?table=leads&column=assigned_to&value=${berater.user.id}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.total, 1);
    const refused = await call('GET', '/database/rows?table=leads&column=first_name&value=Lea');
    assert.equal(refused.status, 400);
    const write = await call('POST', '/database/record', { body: { table: 'leads' } });
    assert.equal(write.status, 404);
  });

  test('only IT Support can read the map', async () => {
    const result = await call('GET', '/database/relations', { token: berater.token });
    assert.equal(result.status, 403);
  });
});
