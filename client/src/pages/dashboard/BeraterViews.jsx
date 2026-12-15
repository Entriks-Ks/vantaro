import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, ArrowRight, BadgeCheck, Bell, Building2, Calendar as CalendarIcon, CalendarClock, Camera, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CircleCheck, CircleX, Clock, Cookie, CreditCard, Download, Eye, EyeOff, FileCheck2, FileText, Filter, Flag, Globe, GraduationCap, KeyRound, LayoutGrid, List, Lock, LogOut, Mail, MapPin, MessageCircle, Paperclip, Pencil, Phone, Printer, Receipt, Save, Search, Send, Settings, Shield, ShieldCheck, Sparkles, StickyNote, Trash2, User, UserPlus, Users, Wand2, X } from 'lucide-react';
import AddressAutocomplete from '../../components/AddressAutocomplete';
import AddressMap from '../../components/AddressMap';
import BootScreen from '../../components/BootScreen';
import PhoneField, { formatPhoneDisplay, isValidMobile } from '../../components/PhoneField';
import { useAuth } from '../../hooks/useAuth';
import { useBroker } from '../../hooks/useBroker';
import { didGoogleMapsAuthFail, geocodeAddress, hasGoogleMapsKey, isInGermany, reverseGeocode } from '../../lib/googleMaps';
import { readStoredSession } from '../../lib/auth';
import { apiUrl } from '../../lib/api';
import { L, locale } from '../../lib/i18n';
import {
  fetchMyRequests,
} from '../../lib/berater';
import {
  COMPLAINT_COMMENT_MIN,
  canAmendComplaint,
  complaintNeedsInfo,
  complaintReasonsFor,
  complaintReasonLabel,
  complaintStatusLabel,
  contactStatusLabel,
  creditedComplaintBeraterNote,
  isComplaintBlockedLead,
  isComplaintFlowLead,
  isOpenComplaint,
  isReplacementPending,
  reportLead,
} from '../../lib/complaints';
import {
  employmentLabel,
  fetchLead,
  fetchMyLeads,
  formatLeadAddress,
  formatLeadDate,
  formatPremium,
  INSURANCE_OPTIONS,
  leadBriefing,
  listLabels,
  updateLead,
} from '../../lib/leads';
import { LEGAL_FORMS, fileToAvatarDataUrl, generatePassword, validatePassword } from '../../lib/profile';
import { ENERGY_PACKAGES, energyLeadTypeOf, energyTypeLabel, verticalOrInsurance } from '../../lib/vertical';
import ThemeMode from '../../components/ThemeMode';
import { accountSetupGaps, displayName, firstName, formatDate, formatDateTime, formatEuroExact, initials } from './helpers';
import { MIN_LEAD_PACK, PACKAGES, packageById, packTotalCents } from './packages';
import { connectEnergyCalendar, disconnectEnergyCalendar, fetchCalendarStatus } from '../../lib/energy';
import { CopyableAction, EnergyLeadFacts } from './EnergyLeadFacts';
import { OneTimeDiscountOffer, oneTimePickFor, visibleOneTimeOffers } from './OneTimeDiscountOffer';
import { PartnerLeadActions } from './EnergyOps';
import { SelectDropdown, useDropdownDismiss } from './SelectDropdown';
import { returnTo, returnLabel } from './LeadDetail';
import {
  checkoutLeadPackage,
  collectBrowserPaymentMeta,
  downloadPaymentInvoice,
  fetchMyPayments,
  formatCardMask,
  openPaymentInvoice,
  paymentStatusLabel,
  syncMyPayment,
} from '../../lib/payments';
import {
  fetchMyDiscounts,
  matchingOneTimes,
  quoteForPackage,
  remainingTimeLabel,
  shopPriceUnits,
} from '../../lib/discounts';
import {
  readBrokerSettings,
  subscribeBrokerSettings,
  writeBrokerSettings,
} from '../../lib/brokerSettings';
import { applyConsent, CONSENT_STORAGE_KEY, DEFAULT_PREFS, readStoredConsent } from '../../lib/analytics';
import CheckoutConfirmModal from '../../components/CheckoutConfirmModal';
import useBackForwardCacheRestore from '../../hooks/useBackForwardCacheRestore';
import {
  CLOSE_OUTCOMES,
  LEAD_STATUSES,
  PRODUCT_FILTERS,
  VIEW_MODES,
  closeOutcomeLabel,
  closeOutcomeOf,
  formatDistance,
  leadPriceCents,
  leadProductCode,
  leadQualityLabel,
  pipelineStatusOf,
  contactUpdatePayload,
  shortLeadId,
  statusLabel,
} from './leads';

function leadProduct(lead) {
  const code = leadProductCode(lead);
  if (['PV_LEAD', 'PV_APPOINTMENT', 'HP_LEAD', 'HP_APPOINTMENT'].includes(code)) {
    return energyTypeLabel(code);
  }
  const filter = PRODUCT_FILTERS.find((option) => option.id === code);
  return filter?.label || code;
}

const DELIVERY_FILTERS = [
  { id: 'all', label: L('Alle', 'All') },
  { id: 'lead', label: L('Leads', 'Leads') },
  { id: 'appointment', label: L('Termine', 'Appointments') },
];

function withPipeline(lead, leadStatuses) {
  const status = pipelineStatusOf(lead, leadStatuses);
  return {
    ...lead,
    status,
    productCode: leadProductCode(lead),
    product: leadProduct(lead),
    quality: leadQualityLabel(lead),
    priceCents: leadPriceCents(lead),
    address: formatLeadAddress(lead),
    name: lead.fullName,
  };
}

function leadInitials(lead) {
  const first = String(lead?.firstName || '').trim();
  const last = String(lead?.lastName || '').trim();
  if (first || last) return `${first[0] || ''}${last[0] || ''}`.toUpperCase() || 'L';
  const name = String(lead?.fullName || lead?.name || '').trim();
  if (!name) return 'L';
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('') || 'L';
}

function leadCoverageShort(lead) {
  const circle = Array.isArray(lead?.coverageCircle) ? lead.coverageCircle : [];
  if (circle.includes('familie')) return L('Familie', 'Family');
  if (circle.includes('kinder')) return L('Kinder', 'Children');
  if (circle.includes('partner')) return L('Partner', 'Partner');
  if (circle.includes('allein')) return L('Allein', 'Single');
  return '';
}

function leadProductShort(lead) {
  const insurance = Array.isArray(lead?.insuranceStatus) ? lead.insuranceStatus : [];
  if (insurance.includes('zusatz') && !insurance.includes('pkv_voll')) return L('Zusatz', 'Supplementary');
  return lead.productCode || leadProductCode(lead);
}

function leadPreviewLine(lead) {
  const brief = leadBriefing(lead);
  return [leadProductShort(lead), brief.age, leadCoverageShort(lead)]
    .filter(Boolean)
    .join(' • ');
}

function leadScheduleOf(lead, now = Date.now()) {
  const status = lead?.status || lead?.contactStatus;
  let kind = null;
  let at = null;
  if (status === 'termin' && lead?.appointmentAt) {
    kind = 'termin';
    at = lead.appointmentAt;
  } else if (status === 'wiedervorlage' && lead?.followUpAt) {
    kind = 'wiedervorlage';
    at = lead.followUpAt;
  }
  if (!kind) return null;
  const due = new Date(at).getTime();
  return {
    kind,
    at,
    label: formatScheduleLabel(at),
    overdue: Number.isFinite(due) && due < now,
    urgency: scheduleUrgencyOf(at, now),
  };
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function toDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function splitDateTimeLocal(value) {
  if (!value) return { date: '', time: '' };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  return { date: toDateKey(date), time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}` };
}

function combineDateAndTime(dateStr, timeStr) {
  if (!dateStr || !timeStr) return '';
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hours, minutes] = timeStr.split(':').map(Number);
  const next = new Date(year, month - 1, day, hours || 0, minutes || 0, 0, 0);
  if (Number.isNaN(next.getTime())) return '';
  return next.toISOString();
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function isPastDateTime(dateStr, timeStr) {
  const iso = combineDateAndTime(dateStr, timeStr);
  if (!iso) return true;
  return new Date(iso).getTime() <= Date.now() - 30_000;
}

function defaultTimeForDate(dateKey) {
  const now = new Date();
  if (dateKey !== toDateKey(now)) return '09:00';
  const next = new Date(now.getTime() + 60 * 60 * 1000);
  next.setMinutes(0, 0, 0);
  if (toDateKey(next) !== dateKey) {
    return `${pad2(Math.min(23, now.getHours()))}:${pad2(Math.min(59, now.getMinutes() + 5))}`;
  }
  return `${pad2(next.getHours())}:00`;
}

function addDays(date, amount) {
  const next = new Date(date);
  next.setDate(next.getDate() + amount);
  return next;
}

function schedulePresets() {
  const now = new Date();
  const atNine = (date) => {
    const next = new Date(date);
    next.setHours(9, 0, 0, 0);
    return next;
  };
  const inHour = new Date(now.getTime() + 60 * 60 * 1000);
  inHour.setSeconds(0, 0);
  inHour.setMilliseconds(0);
  return [
    { id: 'hour', label: L('In 1 Stunde', 'In 1 hour'), at: inHour },
    { id: 'tomorrow', label: L('Morgen 09:00 Uhr', 'Tomorrow 09:00'), at: atNine(addDays(now, 1)) },
    { id: 'three', label: L('In 3 Tagen 09:00 Uhr', 'In 3 days 09:00'), at: atNine(addDays(now, 3)) },
    { id: 'week', label: L('Nächste Woche 09:00 Uhr', 'Next week 09:00'), at: atNine(addDays(now, 7)) },
  ];
}

function formatScheduleLabel(value) {
  if (!value) return '';
  const text = formatDateTime(value).replace(',', ' · ');
  return /uhr/i.test(text) ? text : L(`${text} Uhr`, text);
}

const MS_HOUR = 60 * 60 * 1000;
const MS_DAY = 24 * MS_HOUR;
const SCHEDULE_CLOCK_MS = 30 * 1000;

function scheduleUrgencyOf(at, now = Date.now()) {
  const due = new Date(at).getTime();
  if (!Number.isFinite(due)) return 'ok';
  const remaining = due - now;
  if (remaining <= 2 * MS_HOUR) return 'critical';
  if (remaining <= 6 * MS_HOUR) return 'urgent';
  if (remaining <= 24 * MS_HOUR) return 'soon';
  if (remaining <= 3 * MS_DAY) return 'near';
  return 'ok';
}

function formatScheduleParts(value) {
  if (!value) return { dateLabel: '', timeLabel: '', label: '' };
  const date = new Date(value);
  return {
    dateLabel: new Intl.DateTimeFormat(locale(), {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(date),
    timeLabel: new Intl.DateTimeFormat(locale(), {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(date),
    label: formatScheduleLabel(value),
  };
}

let scheduleClockTimer = null;
const scheduleClockListeners = new Set();

function subscribeScheduleClock(listener) {
  scheduleClockListeners.add(listener);
  if (scheduleClockTimer == null && typeof window !== 'undefined') {
    scheduleClockTimer = window.setInterval(() => {
      const now = Date.now();
      scheduleClockListeners.forEach((fn) => fn(now));
    }, SCHEDULE_CLOCK_MS);
  }
  return () => {
    scheduleClockListeners.delete(listener);
    if (!scheduleClockListeners.size && scheduleClockTimer != null) {
      window.clearInterval(scheduleClockTimer);
      scheduleClockTimer = null;
    }
  };
}

function useScheduleClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => subscribeScheduleClock(setNow), []);
  return now;
}

function LeadScheduleBlock({ kind = 'wiedervorlage', at, compact = false }) {
  const now = useScheduleClock();
  const parts = formatScheduleParts(at);
  const urgency = scheduleUrgencyOf(at, now);
  const overdue = new Date(at).getTime() < now;
  const isTermin = kind === 'termin';
  const Icon = isTermin ? CalendarClock : Clock;

  return (
    <div
      className={`broker-lead-when is-${urgency}${overdue ? ' is-overdue' : ''}${compact ? ' is-compact' : ''}`}
      aria-label={`${isTermin ? L('Termin', 'Appointment') : L('Wiedervorlage', 'Follow-up')} ${parts.label}`}
    >
      <Icon className="broker-lead-when-icon" size={compact ? 15 : 18} aria-hidden="true" />
      <span className="broker-lead-when-date">{parts.dateLabel}</span>
      <strong className="broker-lead-when-time">{parts.timeLabel}</strong>
    </div>
  );
}

const TIME_HOURS = Array.from({ length: 24 }, (_, index) => pad2(index));
const TIME_MINUTES = ['00', '15', '30', '45'];

function GermanTimeSelect({ id, value, disabled, onChange }) {
  const [rawHour = '09', rawMinute = '00'] = String(value || '09:00').split(':');
  const hour = pad2(Number.parseInt(rawHour, 10) || 0);
  const minute = pad2(Number.parseInt(rawMinute, 10) || 0);
  const minutes = TIME_MINUTES.includes(minute) ? TIME_MINUTES : [...TIME_MINUTES, minute].sort();

  function emit(nextHour, nextMinute) {
    onChange(`${nextHour}:${nextMinute}`);
  }

  return (
    <div className="broker-calendar-time-de" role="group" aria-labelledby={id}>
      <select
        id={id}
        aria-label={L('Stunde', 'Hour')}
        value={hour}
        disabled={disabled}
        onChange={(event) => emit(event.target.value, minute)}
      >
        {TIME_HOURS.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
      <span className="broker-calendar-time-de__sep" aria-hidden="true">:</span>
      <select
        aria-label={L('Minute', 'Minute')}
        value={minute}
        disabled={disabled}
        onChange={(event) => emit(hour, event.target.value)}
      >
        {minutes.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
      <span className="broker-calendar-time-de__unit">{L('Uhr', '')}</span>
    </div>
  );
}

function monthCells(year, month) {
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const count = new Date(year, month + 1, 0).getDate();
  return [...Array(offset).fill(null), ...Array.from({ length: count }, (_, index) => index + 1)];
}

function LeadSchedulePicker({ kind, value, saving, locked, onSave, variant = 'sidebar' }) {
  const saved = splitDateTimeLocal(value);
  const [cursor, setCursor] = useState(() => {
    const base = saved.date || toDateKey(new Date());
    const [year, month] = base.split('-').map(Number);
    return { year, month: month - 1 };
  });
  const [date, setDate] = useState(saved.date);
  const [time, setTime] = useState(saved.time || '09:00');

  useEffect(() => {
    const next = splitDateTimeLocal(value);
    setDate(next.date);
    setTime(next.time || '09:00');
    if (next.date) {
      const [year, month] = next.date.split('-').map(Number);
      setCursor({ year, month: month - 1 });
    }
  }, [value, kind]);

  const todayKey = toDateKey(new Date());
  const monthLabel = new Date(cursor.year, cursor.month, 1).toLocaleDateString(locale(), {
    month: 'long',
    year: 'numeric',
  });
  const iso = combineDateAndTime(date, time);
  const past = date && time ? isPastDateTime(date, time) : false;
  const canSave = Boolean(date && time && iso && !past && !saving && !locked);
  const isTermin = kind === 'termin';
  const Icon = isTermin ? CalendarClock : Clock;
  const savedLabel = formatScheduleLabel(value);
  const isModal = variant === 'modal';

  function selectDay(day) {
    if (!day) return;
    const key = `${cursor.year}-${pad2(cursor.month + 1)}-${pad2(day)}`;
    if (startOfDay(new Date(cursor.year, cursor.month, day)) < startOfDay(new Date())) return;
    setDate(key);
    if (!time || (key === todayKey && isPastDateTime(key, time))) {
      setTime(defaultTimeForDate(key));
    }
  }

  function applyPreset(at) {
    setDate(toDateKey(at));
    setTime(`${pad2(at.getHours())}:${pad2(at.getMinutes())}`);
    setCursor({ year: at.getFullYear(), month: at.getMonth() });
  }

  const fields = (
    <>
      {savedLabel ? (
        <p className="broker-calendar-saved">
          <Check size={16} aria-hidden="true" />
          {isTermin ? L('Termin', 'Appointment') : L('Wiedervorlage', 'Follow-up')} {L('am', 'on')} {savedLabel}
        </p>
      ) : null}

      <div className="broker-calendar-presets">
        {schedulePresets().map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="broker-calendar-preset"
            disabled={locked}
            onClick={() => applyPreset(preset.at)}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="broker-calendar">
        <div className="broker-calendar-nav">
          <button
            type="button"
            className="broker-calendar-nav-btn"
            aria-label={L('Voriger Monat', 'Previous month')}
            disabled={locked}
            onClick={() => setCursor((current) => (
              current.month === 0
                ? { year: current.year - 1, month: 11 }
                : { year: current.year, month: current.month - 1 }
            ))}
          >
            <ChevronLeft size={16} />
          </button>
          <strong>{monthLabel}</strong>
          <button
            type="button"
            className="broker-calendar-nav-btn"
            aria-label={L('Nächster Monat', 'Next month')}
            disabled={locked}
            onClick={() => setCursor((current) => (
              current.month === 11
                ? { year: current.year + 1, month: 0 }
                : { year: current.year, month: current.month + 1 }
            ))}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="broker-calendar-weekdays">
          {(L('Mo|Di|Mi|Do|Fr|Sa|So', 'Mon|Tue|Wed|Thu|Fri|Sat|Sun')).split('|').map((day) => (
            <span key={day}>{day}</span>
          ))}
        </div>
        <div className="broker-calendar-grid">
          {monthCells(cursor.year, cursor.month).map((day, index) => {
            if (!day) {
              return <span key={`empty-${index}`} className="broker-calendar-day is-empty" />;
            }
            const key = `${cursor.year}-${pad2(cursor.month + 1)}-${pad2(day)}`;
            const pastDay = startOfDay(new Date(cursor.year, cursor.month, day)) < startOfDay(new Date());
            return (
              <button
                key={key}
                type="button"
                className={[
                  'broker-calendar-day',
                  pastDay ? 'is-past' : '',
                  key === todayKey ? 'is-today' : '',
                  key === date ? 'is-selected' : '',
                ].filter(Boolean).join(' ')}
                disabled={pastDay || locked}
                onClick={() => selectDay(day)}
              >
                {day}
              </button>
            );
          })}
        </div>
      </div>

      <div className="broker-calendar-time">
        <label htmlFor={`lead-schedule-time-${kind}`}>
          <Clock size={14} aria-hidden="true" />
          {L('Uhrzeit', 'Time')}
        </label>
        <GermanTimeSelect
          id={`lead-schedule-time-${kind}`}
          value={time}
          disabled={locked}
          onChange={setTime}
        />
      </div>
      {past ? (
        <p className="broker-calendar-hint">{L('Bitte eine Uhrzeit in der Zukunft wählen.', 'Please choose a time in the future.')}</p>
      ) : !date ? (
        <p className="broker-calendar-hint">{L('Bitte zuerst ein Datum wählen.', 'Please choose a date first.')}</p>
      ) : null}

      <button
        type="button"
        className="btn btn-primary broker-calendar-save"
        disabled={!canSave}
        onClick={() => onSave(iso)}
      >
        <Save size={16} aria-hidden="true" />
        {saving ? L('Wird gespeichert…', 'Saving…') : isTermin ? L('Termin speichern', 'Save appointment') : L('Wiedervorlage speichern', 'Save follow-up')}
      </button>
    </>
  );

  if (isModal) {
    return <div className="broker-schedule-modal__picker">{fields}</div>;
  }

  return (
    <div className={`broker-detail-side-block broker-detail-wiedervorlage${value ? ' is-active' : ''}`}>
      <div className="broker-detail-wiedervorlage-head">
        <span className="broker-detail-wiedervorlage-icon" aria-hidden="true">
          <Icon size={18} />
        </span>
        <div>
          <h3>{isTermin ? L('Termin legen', 'Schedule appointment') : L('Wiedervorlage legen', 'Schedule follow-up')}</h3>
          <p>
            {isTermin
              ? L('Datum und Uhrzeit für das Gespräch mit dem Kunden.', 'Date and time for the meeting with the customer.')
              : L('Datum und Uhrzeit, wann Sie den Lead wieder anrufen. Sie erhalten dann eine E-Mail.', 'Date and time when you will call the lead again. You will then receive an e-mail.')}
          </p>
        </div>
      </div>
      {fields}
    </div>
  );
}

function LeadScheduleSummary({ kind = 'wiedervorlage', value, locked, onEdit }) {
  const isTermin = kind === 'termin';
  const Icon = isTermin ? CalendarClock : Clock;
  const label = formatScheduleLabel(value);
  return (
    <div className={`broker-detail-side-block broker-detail-schedule-summary${value ? ' is-active' : ''}`}>
      <div className="broker-detail-wiedervorlage-head">
        <span className="broker-detail-wiedervorlage-icon" aria-hidden="true">
          <Icon size={18} />
        </span>
        <div>
          <h3>{isTermin ? L('Termin', 'Appointment') : L('Wiedervorlage', 'Follow-up')}</h3>
          <p>{label ? L(`Am ${label}`, `On ${label}`) : L('Noch kein Zeitpunkt gewählt', 'No time selected yet')}</p>
        </div>
      </div>
      <button type="button" className="btn btn-outline broker-calendar-save" disabled={locked} onClick={onEdit}>
        {label ? L('Ändern', 'Change') : L('Zeitpunkt wählen', 'Choose time')}
      </button>
    </div>
  );
}

function CloseOutcomeMark({ outcome, compact = false }) {
  if (outcome === 'erfolgreich') {
    return (
      <span className={`broker-close-outcome is-erfolgreich${compact ? ' is-compact' : ''}`}>
        <CircleCheck size={compact ? 11 : 12} aria-hidden="true" />
        {L('Erfolgreich', 'Successful')}
      </span>
    );
  }
  if (outcome === 'fehlgeschlagen') {
    return (
      <span className={`broker-close-outcome is-fehlgeschlagen${compact ? ' is-compact' : ''}`}>
        <CircleX size={compact ? 11 : 12} aria-hidden="true" />
        {L('Nicht erfolgreich', 'Not successful')}
      </span>
    );
  }
  return (
    <span className={`broker-close-outcome is-pending${compact ? ' is-compact' : ''}`}>
      {L('Ergebnis wählen', 'Choose outcome')}
    </span>
  );
}

export function LeadCloseOutcomeModal({ leadName, value, saving, onSave, onClose }) {
  const titleId = 'lead-close-outcome-modal-title';

  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape' && !saving) onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose]);

  return (
    <div className="broker-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button type="button" className="broker-modal__backdrop" aria-label={L('Schließen', 'Close')} onClick={saving ? undefined : onClose} />
      <div className="broker-modal__panel broker-schedule-modal broker-close-outcome-modal">
        <div className="broker-modal__top">
          <h2 id={titleId}>{L('Vorgang abschließen', 'Close case')}</h2>
          <button type="button" className="broker-modal__close" aria-label={L('Schließen', 'Close')} disabled={saving} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <p className="broker-schedule-modal__lede">
          {leadName ? `${leadName} · ` : ''}
          {L('Wurde aus dem Gespräch ein Kunde, oder nicht?', 'Did the conversation result in a customer or not?')}
        </p>
        <div className="broker-close-outcome-choices">
          {CLOSE_OUTCOMES.map((option) => {
            const Icon = option.id === 'erfolgreich' ? CircleCheck : CircleX;
            const isSelected = value === option.id;
            return (
              <button
                key={option.id}
                type="button"
                className={`broker-close-outcome-choice is-${option.id}${isSelected ? ' is-active' : ''}`}
                disabled={saving}
                onClick={() => onSave(option.id)}
              >
                <span className="broker-close-outcome-choice-icon" aria-hidden="true">
                  <Icon size={22} />
                </span>
                <span>
                  <strong>{option.label}</strong>
                  <small>{option.hint}</small>
                </span>
              </button>
            );
          })}
        </div>
        {saving ? <p className="broker-calendar-hint">{L('Wird gespeichert…', 'Saving…')}</p> : null}
      </div>
    </div>
  );
}

export function LeadScheduleModal({ kind, value, saving, locked, leadName, onSave, onClose }) {
  const isTermin = kind === 'termin';
  const titleId = 'lead-schedule-modal-title';

  useEffect(() => {
    function onKey(event) {
      if (event.key === 'Escape' && !saving) onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saving, onClose]);

  return (
    <div className="broker-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button type="button" className="broker-modal__backdrop" aria-label={L('Schließen', 'Close')} onClick={saving ? undefined : onClose} />
      <div className="broker-modal__panel broker-schedule-modal">
        <div className="broker-modal__top">
          <h2 id={titleId}>{isTermin ? L('Termin legen', 'Schedule appointment') : L('Wiedervorlage legen', 'Schedule follow-up')}</h2>
          <button type="button" className="broker-modal__close" aria-label={L('Schließen', 'Close')} disabled={saving} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <p className="broker-schedule-modal__lede">
          {leadName ? `${leadName} · ` : ''}
          {isTermin
            ? L('Datum und Uhrzeit für das Gespräch mit dem Kunden.', 'Date and time for the meeting with the customer.')
            : L('Wann Sie den Lead wieder anrufen. Sie erhalten dann eine E-Mail.', 'When you will call the lead again. You will then receive an e-mail.')}
        </p>
        <LeadSchedulePicker
          kind={kind}
          value={value}
          saving={saving}
          locked={locked}
          variant="modal"
          onSave={onSave}
        />
      </div>
    </div>
  );
}

function inProgressHint(stats) {
  const bits = [
    stats.kontaktiert ? L(`${stats.kontaktiert} In Kontakt`, `${stats.kontaktiert} in contact`) : '',
    stats.termin ? `${stats.termin} ${stats.termin === 1 ? L('Termin', 'appointment') : L('Termine', 'appointments')}` : '',
    stats.wiedervorlage ? L(`${stats.wiedervorlage} Wiedervorlage`, `${stats.wiedervorlage} follow-up${stats.wiedervorlage === 1 ? '' : 's'}`) : '',
  ].filter(Boolean);
  return bits.join(' · ') || L('Noch ohne Fortschritt', 'No progress yet');
}

const PIPELINE_ICONS = {
  neu: Sparkles,
  kontaktiert: Phone,
  termin: CalendarClock,
  wiedervorlage: Clock,
  abgeschlossen: CircleCheck,
};

function complaintTone(status) {
  if (status === 'approved' || status === 'refunded') return 'gutgeschrieben';
  if (status === 'partial' || status === 'teilweise') return 'teilweise';
  if (status === 'declined' || status === 'rejected') return 'abgelehnt';
  if (status === 'info_needed' || status === 'infos_noetig') return 'infos_noetig';
  return 'in_pruefung';
}

function ComplaintStatusIcon({ status, size = 18 }) {
  if (status === 'approved' || status === 'refunded' || status === 'partial') return <Check size={size} />;
  if (status === 'declined' || status === 'rejected') return <X size={size} />;
  if (status === 'info_needed' || status === 'infos_noetig') return <MessageCircle size={size} />;
  return <Flag size={size} />;
}

function LeadStatusMark({ lead, large = false, placement = 'list' }) {
  const reviewing = isOpenComplaint(lead?.complaint);
  const blocked = isComplaintBlockedLead(lead);
  const Icon = PIPELINE_ICONS[lead.status] || Sparkles;
  const compact = placement === 'home';
  const outcome = closeOutcomeOf(lead);
  const showOutcome = lead.status === 'abgeschlossen';
  const reviewMark = blocked ? (
    <span className={`broker-status is-blocked${large ? ' broker-status--lg' : ''}${compact ? ' is-compact' : ''}`}>
      <Lock size={compact ? 11 : large ? 14 : 12} aria-hidden="true" />
      {isReplacementPending(lead.complaint) ? (compact ? L('Ersatz', 'Replacement') : L('Gesperrt · Ersatz', 'Locked · Replacement')) : (compact ? L('Gesperrt', 'Locked') : L('Gesperrt', 'Locked'))}
    </span>
  ) : reviewing ? (
    <span className={`broker-status is-reported${large ? ' broker-status--lg' : ''}${compact ? ' is-compact' : ''}`}>
      <Flag size={compact ? 11 : large ? 14 : 12} aria-hidden="true" />
      {compact ? L('Prüfung', 'Review') : L('In Prüfung', 'Under review')}
    </span>
  ) : null;

  return (
    <span className={`broker-status-stack${large ? ' is-large' : ''}${placement === 'kanban' ? ' is-kanban' : ''}${compact ? ' is-home' : ''}`}>
      {placement === 'kanban' ? (
        showOutcome ? <CloseOutcomeMark outcome={outcome} compact /> : null
      ) : (
        <span className={`broker-status-iconic${large ? ' is-large' : ''}`}>
          <Icon size={large ? 15 : 14} aria-hidden="true" />
          {statusLabel(lead.status)}
        </span>
      )}
      {showOutcome && placement !== 'kanban' ? <CloseOutcomeMark outcome={outcome} compact={compact} /> : null}
      {reviewMark}
    </span>
  );
}

export function LeadStatusDropdown({
  lead,
  status,
  onSelectStatus,
  disabled = false,
  saving = false,
}) {
  const [open, setOpen] = useState(false);
  const dropdownRef = useRef(null);
  const reviewing = isOpenComplaint(lead?.complaint);
  const blocked = isComplaintBlockedLead(lead);
  const reviewMark = blocked ? (
    <span className="broker-status is-blocked broker-status--lg">
      <Lock size={14} aria-hidden="true" />
      {L('Gesperrt', 'Locked')}
    </span>
  ) : reviewing ? (
    <span className="broker-status is-reported broker-status--lg">
      <Flag size={14} aria-hidden="true" />
      {L('In Prüfung', 'Under review')}
    </span>
  ) : null;
  const CurrentIcon = PIPELINE_ICONS[status] || Sparkles;
  const outcome = closeOutcomeOf(lead);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(event) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setOpen(false);
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div className="broker-status-dropdown-wrap" ref={dropdownRef}>
      <div className="broker-status-stack is-large">
        <button
          type="button"
          className={`broker-status-trigger-btn broker-status-trigger-btn--${status}${open ? ' is-open' : ''}${saving ? ' is-saving' : ''}`}
          onClick={() => {
            if (!disabled && !saving) setOpen((prev) => !prev);
          }}
          disabled={disabled || saving}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={disabled ? L('Status nicht bearbeitbar', 'Status cannot be edited') : L('Status ändern', 'Change status')}
        >
          <span className="broker-status-iconic is-large">
            <CurrentIcon size={15} aria-hidden="true" />
            <span>{statusLabel(status)}</span>
            {status === 'abgeschlossen' ? <CloseOutcomeMark outcome={outcome} compact /> : null}
          </span>
          <ChevronDown size={14} className={`broker-status-chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
        </button>

        {reviewMark}
      </div>

      {open && (
        <div className="broker-status-dropdown-menu" role="listbox" aria-label={L('Status auswählen', 'Select status')}>
          <div className="broker-status-dropdown-menu-header">
            <strong>{L('Gesprächsstatus', 'Conversation status')}</strong>
            <p>{L('Tippen Sie, wo der Lead gerade steht', 'Tap where the lead currently stands')}</p>
          </div>
          <div className="broker-status-dropdown-menu-items">
            {LEAD_STATUSES.map((option) => {
              const Icon = PIPELINE_ICONS[option.id] || Sparkles;
              const isSelected = status === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  className={`broker-status-dropdown-item broker-status-dropdown-item--${option.id}${isSelected ? ' is-active' : ''}`}
                  onClick={() => {
                    setOpen(false);
                    onSelectStatus(option.id);
                  }}
                  role="option"
                  aria-selected={isSelected}
                  disabled={disabled || saving}
                >
                  <span className={`broker-status-picker-icon broker-kanban-icon--${option.id}`} aria-hidden="true">
                    <Icon size={16} />
                  </span>
                  <span className="broker-status-dropdown-copy">
                    <strong>{option.label}</strong>
                    <small>
                      {option.id === 'abgeschlossen' && outcome
                        ? `${option.hint} · ${L('aktuell', 'currently')} ${closeOutcomeLabel(outcome)}`
                        : option.hint}
                    </small>
                  </span>
                  {isSelected ? (
                    <Check size={16} className="broker-status-dropdown-check" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function DetailFact({ label, children, wide = false }) {
  const empty = children == null || children === '' || children === '—';
  return (
    <div className={`broker-detail-fact${wide ? ' is-wide' : ''}${empty ? ' is-empty' : ''}`}>
      <span>{label}</span>
      <strong>{empty ? L('Nicht hinterlegt', 'Not provided') : children}</strong>
    </div>
  );
}

const PROOF_MAX_BYTES = 1_200_000;
const SUPPORT_ATTACH_MAX = 3;

function readProofFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      resolve(null);
      return;
    }
    const okType = /^(image\/(jpeg|jpg|png|webp|gif)|application\/pdf)$/i.test(file.type);
    if (!okType) {
      reject(new Error(L('Nachweis bitte als PDF oder Bild (JPG, PNG, WebP) hochladen.', 'Please upload the proof as a PDF or image (JPG, PNG, WebP).')));
      return;
    }
    if (file.size > PROOF_MAX_BYTES) {
      reject(new Error(L('Der Nachweis ist zu groß. Maximal 1,2 MB.', 'The proof file is too large. Maximum 1.2 MB.')));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: String(reader.result || '') });
    reader.onerror = () => reject(new Error(L('Datei konnte nicht gelesen werden.', 'The file could not be read.')));
    reader.readAsDataURL(file);
  });
}

function ComplaintFacts({ lead, notes, contactStatus }) {
  const brief = leadBriefing(lead);
  const employment = lead?.employmentStatus === 'sonstiges' && lead?.employmentOther
    ? lead.employmentOther
    : employmentLabel(lead?.employmentStatus);
  const energy = verticalOrInsurance(lead?.vertical) === 'energy';
  const talk = (energy
    ? [
      lead?.phone,
      lead?.email,
      formatLeadAddress(lead),
      lead?.appointmentAt ? `${L('Termin', 'Appointment')} ${formatDateTime(lead.appointmentAt)}` : '',
    ]
    : [
      lead?.phone,
      lead?.email,
      employment,
      brief.insurance,
    ]).filter((value) => value && value !== '—').join(' · ') || L('Keine Gesprächsdaten hinterlegt', 'No conversation details provided');
  const brokerNotes = String(notes || lead?.brokerNotes || '').trim();
  const stockNotes = String(lead?.notes || '').trim();

  return (
    <dl className="broker-report-facts">
      <div>
        <dt>{L('Lead-ID', 'Lead ID')}</dt>
        <dd title={lead?.id || ''}>{shortLeadId(lead?.id)}</dd>
      </div>
      <div>
        <dt>{L('Übergabezeitpunkt', 'Handover time')}</dt>
        <dd>{formatDateTime(lead?.assignedAt)}</dd>
      </div>
      <div>
        <dt>{L('Kaufpreis', 'Purchase price')}</dt>
        <dd>{formatEuroExact(leadPriceCents(lead))}</dd>
      </div>
      <div>
        <dt>{L('Kontaktversuche', 'Contact attempts')}</dt>
        <dd>{contactStatusLabel(contactStatus)}</dd>
      </div>
      <div className="is-wide">
        <dt>{L('Gesprächsdaten', 'Conversation details')}</dt>
        <dd>{talk}</dd>
      </div>
      <div className="is-wide">
        <dt>{L('Vorhandene Notizen', 'Existing notes')}</dt>
        <dd>
          {brokerNotes || stockNotes || L('Keine Notizen', 'No notes')}
          {brokerNotes && stockNotes && brokerNotes !== stockNotes ? (
            <small>{L('Bestand', 'Original')}: {stockNotes}</small>
          ) : null}
        </dd>
      </div>
    </dl>
  );
}

function LeadReportPanel({ lead, notes, contactStatus, onReported }) {
  const complaint = lead?.complaint;
  const openComplaint = isOpenComplaint(complaint);
  const canAmend = canAmendComplaint(complaint);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(1);
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const [proof, setProof] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const panelRef = useRef(null);
  const detailRef = useRef(null);

  function closeModal() {
    setOpen(false);
    setStep(1);
    setError('');
    setComment('');
    setReason('');
    setProof(null);
  }

  useEffect(() => {
    if (!open) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !saving) closeModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, saving]);

  useEffect(() => {
    if (open && step === 2) {
      detailRef.current?.focus();
    }
  }, [open, step]);

  async function handleProof(file) {
    setError('');
    try {
      setProof(await readProofFile(file));
    } catch (err) {
      setProof(null);
      setError(err.message);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    if (step === 1) {
      if (!reason) {
        setError(L('Bitte einen akzeptierten Stornierungsgrund wählen.', 'Please choose an accepted cancellation reason.'));
        return;
      }
      setStep(2);
      return;
    }
    const detail = comment.trim();
    if (!reason) {
      setStep(1);
      setError(L('Bitte einen akzeptierten Stornierungsgrund wählen.', 'Please choose an accepted cancellation reason.'));
      return;
    }
    if (detail.length < COMPLAINT_COMMENT_MIN) {
      setError(L(`Bitte die Begründung mit mindestens ${COMPLAINT_COMMENT_MIN} Zeichen beschreiben.`, `Please describe the reason in at least ${COMPLAINT_COMMENT_MIN} characters.`));
      return;
    }
    setSaving(true);
    try {
      await reportLead(lead.id, {
        reason,
        comment: detail,
        proofName: proof?.name,
        proofData: proof?.data,
        contactStatus,
        notes,
      });
      closeModal();
      onReported?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  const modal = open ? (
    <ReportModal
      lead={lead}
      notes={notes}
      contactStatus={contactStatus}
      step={step}
      setStep={setStep}
      reason={reason}
      setReason={setReason}
      comment={comment}
      setComment={setComment}
      proof={proof}
      onProof={handleProof}
      error={error}
      saving={saving}
      onClose={closeModal}
      onSubmit={handleSubmit}
      panelRef={panelRef}
      detailRef={detailRef}
    />
  ) : null;

  if (complaint) {
    return (
      <div className="broker-detail-side-block broker-detail-report-block is-submitted">
        <div className={`broker-detail-report-done broker-detail-report-done--${complaintTone(complaint.status)}`}>
          <span className="broker-detail-report-done-icon" aria-hidden="true">
            <ComplaintStatusIcon status={complaint.status} size={16} />
          </span>
          <div className="broker-detail-report-done-body">
            <strong>{complaintStatusLabel(complaint.status)}</strong>
            <span>{complaintReasonLabel(complaint.reason, verticalOrInsurance(lead.vertical))}</span>
            {complaint.refundCents != null ? (
              <span>{L('Gutschrift', 'Credit')}: {formatEuroExact(complaint.refundCents)}</span>
            ) : null}
            {complaint.comment ? <em>{L('Reklamation', 'Complaint')}: {complaint.comment}</em> : null}
            {complaint.adminNote ? (
              <p className="broker-detail-report-done-reply">
                <b>{L('Antwort VANTARO', 'Reply from VANTARO')}</b>
                {complaint.adminNote}
              </p>
            ) : null}
            <small>{formatDate(complaint.createdAt)}</small>
          </div>
        </div>
        {canAmend ? (
          <button type="button" className="broker-detail-report-again" onClick={() => setOpen(true)}>
            {complaint.status === 'info_needed' || complaint.status === 'infos_noetig'
              ? L('Angaben ergänzen', 'Add details')
              : L('Erneut reklamieren', 'Submit complaint again')}
          </button>
        ) : openComplaint ? (
          <p className="broker-muted-note">{L('VANTARO prüft den Fall. Sie sehen das Ergebnis hier.', 'VANTARO is reviewing the case. You will see the result here.')}</p>
        ) : complaint.status === 'approved' || complaint.status === 'partial' || complaint.status === 'refunded' ? (
          <p className="broker-muted-note">{creditedComplaintBeraterNote(complaint)}</p>
        ) : null}
        {modal}
      </div>
    );
  }

  return (
    <>
      <div className="broker-detail-side-block broker-detail-report-block">
        <button type="button" className="broker-report-trigger" onClick={() => setOpen(true)}>
          <span className="broker-report-trigger-icon" aria-hidden="true">
            <Flag size={18} />
          </span>
          <span className="broker-report-trigger-copy">
            <strong>{L('Reklamation einreichen', 'Submit complaint')}</strong>
            <small>{L('Standardgrund, Begründung und optional Nachweis', 'Standard reason, explanation and optional proof')}</small>
          </span>
          <ChevronRight size={16} className="broker-report-trigger-caret" aria-hidden="true" />
        </button>
      </div>
      {modal}
    </>
  );
}

function ReportModal({
  lead,
  notes,
  contactStatus,
  step,
  setStep,
  reason,
  setReason,
  comment,
  setComment,
  proof,
  onProof,
  error,
  saving,
  onClose,
  onSubmit,
  panelRef,
  detailRef,
}) {
  const reasons = complaintReasonsFor(verticalOrInsurance(lead.vertical));
  const selectedReason = reasons.find((option) => option.id === reason);
  const detailLen = comment.trim().length;
  const canContinue = Boolean(reason);
  const canSubmit = Boolean(reason && detailLen >= COMPLAINT_COMMENT_MIN);
  const titleId = `report-modal-title-${lead.id}`;
  const proofId = `report-proof-${lead.id}`;
  const modal = (
    <div className="broker-modal broker-report-modal-wrap" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <button type="button" className="broker-modal__backdrop" aria-label={L('Schließen', 'Close')} onClick={saving ? undefined : onClose} disabled={saving} />
      <form
        ref={panelRef}
        className={`broker-modal__panel broker-report-modal${step === 2 ? ' is-step-2' : ''}`}
        onSubmit={onSubmit}
      >
        <div className="broker-report-modal__head">
          <div className="broker-report-modal__intro">
            <span className="broker-report-modal__badge">{L('Reklamation', 'Complaint')}</span>
            <h2 id={titleId}>{L('Reklamation einreichen', 'Submit complaint')}</h2>
            {lead.fullName ? <p className="broker-report-modal__lead">{lead.fullName}</p> : null}
            <p className="broker-report-modal__hint">
              {L('Nur bei akzeptierten Stornierungsgründen. VANTARO prüft den Fall und entscheidet über die Gutschrift.', 'Only for accepted cancellation reasons. VANTARO reviews the case and decides on the credit.')}
            </p>
            <div className="broker-report-progress" aria-label={L(`Schritt ${step} von 2`, `Step ${step} of 2`)}>
              <span className={step === 1 ? 'is-current' : 'is-done'}>
                <span>1</span>
                {L('Grund', 'Reason')}
              </span>
              <span aria-hidden="true" className={`broker-report-progress__rail${step > 1 ? ' is-done' : ''}`} />
              <span className={step === 2 ? 'is-current' : undefined}>
                <span>2</span>
                {L('Angaben', 'Details')}
              </span>
            </div>
          </div>
          <button type="button" className="broker-report-close" onClick={onClose} aria-label={L('Schließen', 'Close')}>
            <X size={18} />
          </button>
        </div>

        <div className="broker-report-modal__body">
          {error ? <div className="broker-alert">{error}</div> : null}

          {step === 1 ? (
            <section className="broker-report-step">
              <div className="broker-report-step__copy">
                <h3>{L('Grund wählen', 'Choose reason')}</h3>
                <p>{L('Akzeptierte Stornierungsgründe laut Vantaro-Richtlinie', 'Accepted cancellation reasons under the Vantaro policy')}</p>
              </div>
              <div className="broker-report-reasons" role="radiogroup" aria-label={L('Grund der Reklamation', 'Reason for the complaint')}>
                {reasons.map((option) => {
                  const selected = reason === option.id;
                  return (
                    <label
                      key={option.id}
                      className={selected ? 'is-selected' : undefined}
                      onDoubleClick={() => {
                        setReason(option.id);
                        setStep(2);
                      }}
                    >
                      <input
                        type="radio"
                        className="broker-report-reason-input"
                        name={`report-grund-${lead.id}`}
                        value={option.id}
                        checked={selected}
                        disabled={saving}
                        onChange={() => setReason(option.id)}
                      />
                      <span className="broker-report-reason-card">
                        <span className="broker-report-reason-check" aria-hidden="true">
                          {selected ? <Check size={14} strokeWidth={2.5} /> : null}
                        </span>
                        <span className="broker-report-reason-copy">
                          <strong>{option.label}</strong>
                          <small>{option.hint}</small>
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </section>
          ) : (
            <section className="broker-report-step">
              <div className="broker-report-step__copy">
                <h3>{L('Angaben zur Reklamation', 'Complaint details')}</h3>
                <p>{L('Diese Lead-Daten werden automatisch mitgeschickt. Ergänzen Sie eine kurze Begründung.', 'This lead data is sent automatically. Add a short explanation.')}</p>
              </div>
              {selectedReason ? (
                <button
                  type="button"
                  className="broker-report-chosen"
                  onClick={() => setStep(1)}
                  disabled={saving}
                >
                  <span>
                    <small>{L('Gewählter Grund', 'Selected reason')}</small>
                    <strong>{selectedReason.label}</strong>
                  </span>
                  <em>{L('Ändern', 'Change')}</em>
                </button>
              ) : null}

              <ComplaintFacts lead={lead} notes={notes} contactStatus={contactStatus} />

              <label className="broker-report-detail-field" htmlFor={`report-detail-${lead.id}`}>
                <span>{L('Kurze Begründung', 'Short explanation')}</span>
                <textarea
                  ref={detailRef}
                  id={`report-detail-${lead.id}`}
                  className="broker-report-detail"
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  placeholder={selectedReason?.placeholder || L('Beschreiben Sie den Mangel möglichst konkret…', 'Describe the problem as specifically as possible…')}
                  rows={5}
                  disabled={saving}
                  required
                />
                <span className={`broker-report-detail-meta${detailLen < COMPLAINT_COMMENT_MIN ? ' is-short' : ' is-ok'}`}>
                  <strong>{detailLen}</strong>
                  <span>/</span>
                  <span>{COMPLAINT_COMMENT_MIN}</span>
                  <em>{L('Zeichen min.', 'characters min.')}</em>
                </span>
              </label>

              <div className="broker-report-proof">
                <span className="broker-report-proof__label">{L('Nachweis (falls erforderlich)', 'Proof (if required)')}</span>
                <label className="broker-report-proof__btn" htmlFor={proofId}>
                  <Paperclip size={16} aria-hidden="true" />
                  {proof ? L('Datei ersetzen', 'Replace file') : L('PDF oder Bild anhängen', 'Attach PDF or image')}
                  <input
                    id={proofId}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf"
                    disabled={saving}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) onProof(file);
                    }}
                  />
                </label>
                {proof ? (
                  <span className="broker-report-proof-chip">
                    <FileCheck2 size={14} aria-hidden="true" />
                    {proof.name}
                    <button type="button" onClick={() => onProof(null)} disabled={saving}>
                      {L('Entfernen', 'Remove')}
                    </button>
                  </span>
                ) : (
                  <span className="broker-report-proof-chip">{L('Optional · max. 1,2 MB', 'Optional · max. 1.2 MB')}</span>
                )}
              </div>
            </section>
          )}
        </div>

        <div className="broker-report-modal__footer">
          <div className={`broker-report-actions${step === 2 ? ' is-split' : ''}`}>
            {step === 1 ? (
              <button type="button" className="btn btn-outline" onClick={onClose} disabled={saving}>
                {L('Abbrechen', 'Cancel')}
              </button>
            ) : (
              <button type="button" className="btn btn-outline" onClick={() => setStep(1)} disabled={saving}>
                {L('Zurück', 'Back')}
              </button>
            )}
            {step === 1 ? (
              <button type="submit" className="btn btn-primary" disabled={!canContinue || saving}>
                {L('Weiter', 'Next')}
              </button>
            ) : (
              <button type="submit" className="btn btn-primary" disabled={!canSubmit || saving}>
                {saving ? L('Wird gesendet…', 'Sending…') : L('Reklamation einreichen', 'Submit complaint')}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );

  const host = typeof document !== 'undefined' ? document.querySelector('.broker') : null;
  return host ? createPortal(modal, host) : modal;
}

export function BeraterHome() {
  const { user } = useAuth();
  const location = useLocation();
  const { leadStatuses } = useBroker();
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchMyLeads()
      .then((payload) => {
        if (!active) return;
        setLeads(payload.leads || []);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const pipelineLeads = useMemo(
    () => leads
      .filter((lead) => !isComplaintFlowLead(lead))
      .map((lead) => withPipeline(lead, leadStatuses)),
    [leads, leadStatuses],
  );

  const stats = useMemo(() => {
    const byStatus = Object.fromEntries(LEAD_STATUSES.map((status) => [status.id, 0]));
    let erfolgreich = 0;
    let fehlgeschlagen = 0;
    pipelineLeads.forEach((lead) => {
      byStatus[lead.status] = (byStatus[lead.status] || 0) + 1;
      const outcome = closeOutcomeOf(lead);
      if (outcome === 'erfolgreich') erfolgreich += 1;
      else if (outcome === 'fehlgeschlagen') fehlgeschlagen += 1;
    });
    return {
      total: pipelineLeads.length,
      neu: byStatus.neu || 0,
      kontaktiert: byStatus.kontaktiert || 0,
      termin: byStatus.termin || 0,
      wiedervorlage: byStatus.wiedervorlage || 0,
      erfolgreich,
      fehlgeschlagen,
    };
  }, [pipelineLeads]);

  const recent = pipelineLeads
    .filter((lead) => closeOutcomeOf(lead) !== 'fehlgeschlagen')
    .slice(0, 3);
  const inProgress = stats.kontaktiert + stats.termin + stats.wiedervorlage;
  const pipelineTotal = Math.max(stats.total - stats.fehlgeschlagen, 1);
  const pipelineColors = {
    neu: '#56d3c4',
    kontaktiert: '#7aa2ff',
    termin: '#f0b45a',
    wiedervorlage: '#c4a0ff',
    abgeschlossen: '#9ad67a',
  };

  return (
    <div className="broker-page">
      <div className="broker-heading">
        <div>
          <div className="eyebrow">{L('Ihr Tag', 'Your day')}</div>
          <h1>{L('Willkommen zurück, ', 'Welcome back, ')}<em>{displayName(user)}</em></h1>
          <p className="lede">{L('Schön, dass Sie da sind. Hier sehen Sie, welche Gespräche als Nächstes warten.', 'Good to see you. Here you can see which conversations are up next.')}</p>
        </div>
      </div>

      {error ? <div className="broker-alert">{error}</div> : null}

      <div className="broker-home-metrics broker-home-metrics--leads">
        <article className="broker-home-metric is-signal">
          <div className="broker-home-metric-body">
            <span>{L('Im Bestand', 'In portfolio')}</span>
            <strong>{loading ? '—' : stats.total}</strong>
            <small>{L('Aktive Leads', 'Active leads')}</small>
          </div>
          <span className="broker-home-metric-icon" aria-hidden="true">
            <Users size={22} />
          </span>
        </article>
        <article className="broker-home-metric">
          <div className="broker-home-metric-body">
            <span>{L('Neu', 'New')}</span>
            <strong>{loading ? '—' : stats.neu}</strong>
            <small>{L('Noch nicht kontaktiert', 'Not yet contacted')}</small>
          </div>
          <span className="broker-home-metric-icon" aria-hidden="true">
            <UserPlus size={22} />
          </span>
        </article>
        <article className="broker-home-metric">
          <div className="broker-home-metric-body">
            <span>{L('In Bearbeitung', 'In progress')}</span>
            <strong>{loading ? '—' : inProgress}</strong>
            <small>{loading ? '—' : inProgressHint(stats)}</small>
          </div>
          <span className="broker-home-metric-icon" aria-hidden="true">
            <MessageCircle size={22} />
          </span>
        </article>
        <article className="broker-home-metric">
          <div className="broker-home-metric-body">
            <span>{L('Abgeschlossen', 'Closed')}</span>
            <strong>{loading ? '—' : stats.erfolgreich}</strong>
            <small>{L('Verträge abgeschlossen', 'Contracts signed')}</small>
          </div>
          <span className="broker-home-metric-icon" aria-hidden="true">
            <FileCheck2 size={22} />
          </span>
        </article>
      </div>

      <section className="broker-panel broker-home-pipeline">
        <div className="broker-panel-header">
          <div>
            <div className="eyebrow">{L('Trichter-Übersicht', 'Funnel overview')}</div>
            <h2>Pipeline</h2>
            <p>{L('Echtzeit-Verteilung Ihrer Leads nach aktuellem Bearbeitungsstand', 'Real-time distribution of your leads by current stage')}</p>
          </div>
          <Link to="/dashboard/leads" className="broker-pipeline-open">
            <span>{L('Board öffnen', 'Open board')}</span>
            <ArrowRight size={14} strokeWidth={2.25} aria-hidden="true" />
          </Link>
        </div>

        <div className="broker-pipeline-stack" aria-hidden={loading}>
          {LEAD_STATUSES.map((status) => {
            const value = status.id === 'abgeschlossen' ? stats.erfolgreich : (stats[status.id] || 0);
            const pct = loading || value <= 0 ? 0 : Math.max((value / pipelineTotal) * 100, 3);
            if (value <= 0) return null;
            return (
              <span
                key={status.id}
                className="broker-pipeline-seg"
                style={{ width: `${pct}%`, background: pipelineColors[status.id] }}
                title={L(`${status.label}: ${value} Leads`, `${status.label}: ${value} ${value === 1 ? 'lead' : 'leads'}`)}
              />
            );
          })}
        </div>

        <div className="broker-pipeline-cards">
          {LEAD_STATUSES.map((status) => {
            const value = status.id === 'abgeschlossen' ? stats.erfolgreich : (stats[status.id] || 0);
            const pct = loading || pipelineTotal <= 0 ? 0 : Math.round((value / pipelineTotal) * 100);
            const Icon = PIPELINE_ICONS[status.id] || Sparkles;
            const color = pipelineColors[status.id] || '#56d3c4';
            return (
              <Link
                key={status.id}
                className="broker-pipeline-card"
                to="/dashboard/leads"
                style={{ '--stage-color': color }}
              >
                <div className="broker-pipeline-card-top">
                  <span className="broker-pipeline-card-icon" style={{ color, background: `${color}18`, borderColor: `${color}35` }}>
                    <Icon size={18} />
                  </span>
                  <span className="broker-pipeline-card-pct">{loading ? '0%' : `${pct}%`}</span>
                </div>
                <div className="broker-pipeline-card-main">
                  <strong>{loading ? '—' : value}</strong>
                  <span className="broker-pipeline-card-label">{status.label}</span>
                </div>
                <div className="broker-pipeline-card-bar" style={{ background: color, width: `${Math.min(100, Math.max(6, pct))}%` }} />
              </Link>
            );
          })}
        </div>
      </section>

      <section className="broker-panel broker-home-recent">
        <div className="broker-panel-header">
          <div>
            <h2>{L('Aktuelle Leads', 'Recent leads')}</h2>
            <p>{L('Neue Chancen in Ihrem Bestand', 'New opportunities in your portfolio')}</p>
          </div>
          <Link to="/dashboard/leads" state={{ from: location.pathname + location.search }} className="broker-text-btn">{L('Alle anzeigen', 'Show all')}</Link>
        </div>
        {loading ? (
          <div className="broker-empty">
            <strong>{L('Leads werden geladen', 'Loading leads')}</strong>
            <p>{L('Einen Moment bitte.', 'One moment please.')}</p>
          </div>
        ) : recent.length ? (
          <ul className="broker-home-lead-list">
            {recent.map((lead) => {
              const preview = leadPreviewLine(lead);
              const schedule = leadScheduleOf(lead);
              return (
                <li key={lead.id}>
                  <Link to={`/dashboard/leads/${lead.id}`} state={{ from: location.pathname + location.search }}>
                    <span className="broker-home-lead-person">
                      <span className="broker-home-lead-avatar" aria-hidden="true">
                        {leadInitials(lead)}
                      </span>
                      <span className="broker-home-lead-copy">
                        <strong>{lead.name || L('Ohne Namen', 'No name')}</strong>
                        {preview ? <small>{preview}</small> : null}
                        {schedule ? (
                          <small className={`broker-home-lead-schedule${schedule.overdue ? ' is-overdue' : ''}`}>
                            {schedule.label}
                          </small>
                        ) : null}
                      </span>
                    </span>
                    <span className={`broker-home-lead-phone${lead.phone ? '' : ' is-empty'}`}>
                      {lead.phone ? (
                        <>
                          <Phone size={15} aria-hidden="true" />
                          {lead.phone}
                        </>
                      ) : null}
                    </span>
                    <span className={`broker-home-lead-email${lead.email ? '' : ' is-empty'}`}>
                      {lead.email ? (
                        <>
                          <Mail size={15} aria-hidden="true" />
                          {lead.email}
                        </>
                      ) : null}
                    </span>
                    <LeadStatusMark lead={lead} placement="home" />
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="broker-empty">
            <strong>{L('Noch keine Leads', 'No leads yet')}</strong>
            <p>{L('Sobald wir Ihnen Chancen zuteilen, finden Sie sie hier und unter Meine Leads.', 'As soon as we assign opportunities to you, you will find them here and under My leads.')}</p>
          </div>
        )}
      </section>
    </div>
  );
}

function LeadCard({ lead, onOpen, dragging = false, onDragStart, onDragEnd }) {
  const distance = formatDistance(lead.distanceKm);
  const skipClick = useRef(false);
  const schedule = leadScheduleOf(lead);
  const needsSchedule = lead.status === 'termin' || lead.status === 'wiedervorlage';
  const place = [lead.zip, lead.city].filter(Boolean).join(' ') || lead.address;
  const isAppointment = (lead.deliveryType || lead.delivery_type) === 'appointment';

  return (
    <article
      className={`broker-panel broker-lead-card is-clickable is-compact${dragging ? ' is-dragging' : ''}`}
      role="button"
      tabIndex={0}
      draggable="true"
      onDragStart={(event) => {
        skipClick.current = true;
        event.dataTransfer.setData('text/plain', lead.id);
        event.dataTransfer.effectAllowed = 'move';
        onDragStart?.(lead.id);
      }}
      onDragEnd={() => {
        onDragEnd?.();
        window.setTimeout(() => {
          skipClick.current = false;
        }, 0);
      }}
      onClick={() => {
        if (skipClick.current) {
          skipClick.current = false;
          return;
        }
        onOpen(lead.id);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen(lead.id);
        }
      }}
    >
      <div className="broker-lead-top">
        <div className="broker-lead-name" title={lead.name}>{lead.name || L('Ohne Namen', 'No name')}</div>
        {lead.status === 'abgeschlossen' ? <CloseOutcomeMark outcome={closeOutcomeOf(lead)} compact /> : null}
      </div>
      {place ? (
        <div className="broker-lead-place" title={lead.address}>
          <MapPin size={12} aria-hidden="true" />
          <span>{place}</span>
          {distance ? <em>· {distance}</em> : null}
        </div>
      ) : null}
      {schedule ? (
        <LeadScheduleBlock kind={schedule.kind} at={schedule.at} compact />
      ) : needsSchedule ? (
        <div className="broker-lead-when is-missing is-compact">{L('Datum wählen', 'Choose date')}</div>
      ) : null}
      <div className="broker-lead-tags">
        <span>{lead.product || lead.productCode || leadProductCode(lead)}</span>
        {isAppointment ? <span>{L('Termin', 'Appointment')}</span> : lead.quality ? <span>{lead.quality}</span> : null}
        {lead.notes ? (
          <StickyNote size={13} className="broker-lead-note-icon" aria-label={L('Notiz vorhanden', 'Note available')} />
        ) : null}
      </div>
    </article>
  );
}

function LeadListRow({ lead, onOpen }) {
  const schedule = leadScheduleOf(lead);
  return (
    <button type="button" className="broker-list-row" onClick={() => onOpen(lead.id)}>
      <span className="broker-list-name">
        <strong>{lead.name}</strong>
        <small>{lead.address}</small>
        {schedule ? (
          <LeadScheduleBlock kind={schedule.kind} at={schedule.at} compact />
        ) : null}
      </span>
      <span className="broker-list-meta">{lead.productCode || leadProductCode(lead)}</span>
      <span className="broker-list-meta">{lead.quality}</span>
      <LeadStatusMark lead={lead} />
    </button>
  );
}

function complaintChipLabel(complaint) {
  const tone = complaintTone(complaint?.status);
  if (tone === 'gutgeschrieben' || tone === 'teilweise') {
    return isReplacementPending(complaint) ? L('Ersatz ausstehend', 'Replacement pending') : L('Ersetzt', 'Replaced');
  }
  if (tone === 'infos_noetig') return L('Infos nötig', 'Info needed');
  return L('In Prüfung', 'Under review');
}

function ComplaintLeadRow({ lead, onOpen }) {
  const complaint = lead.complaint;
  const tone = complaintTone(complaint.status);
  const needsInfo = complaintNeedsInfo(complaint);
  const blocked = isComplaintBlockedLead(lead);
  return (
    <button
      type="button"
      className={`broker-list-row broker-complaint-row${needsInfo ? ' is-action' : ''}${blocked ? ' is-blocked' : ''}`}
      onClick={() => onOpen(lead.id)}
    >
      <span className="broker-list-name">
        <strong>{lead.name}</strong>
        <small>{lead.address}</small>
      </span>
      <span className="broker-list-meta" title={complaintReasonLabel(complaint.reason, verticalOrInsurance(lead.vertical))}>
        {complaintReasonLabel(complaint.reason, verticalOrInsurance(lead.vertical))}
      </span>
      <span className="broker-list-meta">{formatDate(complaint.createdAt)}</span>
      <span className="broker-complaint-status">
        <span className={`broker-complaint-chip broker-complaint-chip--${tone}`}>
          <ComplaintStatusIcon status={complaint.status} size={12} />
          {complaintChipLabel(complaint)}
        </span>
        {needsInfo ? <small>{L('Aktion nötig', 'Action needed')}</small> : blocked ? <small>{L('Gesperrt', 'Locked')}</small> : null}
      </span>
      <span className="broker-list-meta broker-complaint-credit">
        {complaint.refundCents != null ? formatEuroExact(complaint.refundCents) : '—'}
      </span>
    </button>
  );
}

function KanbanColumn({
  column,
  items,
  dropStatus,
  draggingId,
  onOpen,
  onDrop,
  onDragOver,
  onDragLeave,
  onDragStart,
  onDragEnd,
}) {
  const Icon = PIPELINE_ICONS[column.id] || Sparkles;
  const active = dropStatus === column.id;

  return (
    <section
      className={`broker-kanban-column${column.id === 'abgeschlossen' ? ' is-closed' : ''}${active ? ' is-drop-target' : ''}`}
      onDragOver={(event) => onDragOver(column.id, event)}
      onDragLeave={onDragLeave}
      onDrop={(event) => onDrop(column.id, event)}
    >
      <header>
        <span className={`broker-kanban-icon broker-kanban-icon--${column.id}`} aria-hidden="true">
          <Icon size={16} />
        </span>
        <div className="broker-kanban-title">
          <strong tabIndex={0} aria-describedby={`kanban-hint-${column.id}`}>{column.label}</strong>
          <small id={`kanban-hint-${column.id}`} role="tooltip">{column.hint}</small>
        </div>
        <span className="broker-count">{items.length}</span>
      </header>
      <div className={`broker-kanban-stack${active ? ' is-drop-target' : ''}`}>
        {items.length ? items.map((lead) => (
          <LeadCard
            key={lead.id}
            lead={lead}
            onOpen={onOpen}
            dragging={draggingId === lead.id}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
          />
        )) : (
          <div className="broker-kanban-empty">{L('Hierhin ziehen', 'Drag here')}</div>
        )}
      </div>
    </section>
  );
}

function FilterDropdown({ label, options, selected, counts, onToggle, onClear }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const chosen = options.filter((option) => selected.includes(option.id));
  const summary = !chosen.length
    ? L('Alle', 'All')
    : chosen.length === 1 ? chosen[0].label : L(`${chosen.length} ausgewählt`, `${chosen.length} selected`);

  useDropdownDismiss(open, setOpen, wrapRef);

  return (
    <div className="broker-filter-start">
      <div className="broker-filter-dd" ref={wrapRef}>
        <button
          type="button"
          className={`broker-filter-dd__trigger${chosen.length ? ' is-active' : ''}${open ? ' is-open' : ''}`}
          aria-haspopup="true"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <Filter size={15} strokeWidth={2.1} aria-hidden="true" />
          <span className="broker-filter-dd__label">{label}</span>
          <span className="broker-filter-dd__value">{summary}</span>
          <ChevronDown size={14} className={`broker-filter-dd__chevron${open ? ' is-open' : ''}`} aria-hidden="true" />
        </button>
        {open ? (
          <div className="broker-filter-dd__panel" role="group" aria-label={label}>
            <div className="broker-filter-dd__options">
              {options.map((option) => {
                const checked = selected.includes(option.id);
                return (
                  <label key={option.id} className={`broker-filter-dd__option${checked ? ' is-checked' : ''}`}>
                    <input type="checkbox" checked={checked} onChange={() => onToggle(option.id)} />
                    <span className="broker-filter-dd__box" aria-hidden="true">
                      {checked ? <Check size={12} strokeWidth={3} /> : null}
                    </span>
                    <span className="broker-filter-dd__text">{option.label}</span>
                    {counts ? <span className="broker-filter-dd__count">{counts[option.id] || 0}</span> : null}
                  </label>
                );
              })}
            </div>
            <div className="broker-filter-dd__foot">
              <button type="button" className="broker-filter-dd__reset" disabled={!chosen.length} onClick={onClear}>
                {L('Zurücksetzen', 'Reset')}
              </button>
              <button type="button" className="broker-filter-dd__done" onClick={() => setOpen(false)}>
                {L('Fertig', 'Done')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {chosen.map((option) => (
        <button
          key={option.id}
          type="button"
          className="broker-filter-chip"
          onClick={() => onToggle(option.id)}
          aria-label={L(`Filter ${option.label} entfernen`, `Remove filter ${option.label}`)}
        >
          {option.label}
          <X size={12} strokeWidth={2.5} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

function leadMatchesInsurance(lead, selected) {
  if (!selected.length) return true;
  const statuses = Array.isArray(lead?.insuranceStatus) ? lead.insuranceStatus : [];
  const values = statuses.length ? statuses : ['unbekannt'];
  return selected.some((id) => values.includes(id));
}

function leadMatchesEnergyPackage(lead, selected) {
  if (!selected.length) return true;
  return selected.includes(leadProductCode(lead));
}

export function BeraterLeads() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const energy = verticalOrInsurance(user?.vertical) === 'energy';
  const { leadStatuses, setLeadStatus, showToast } = useBroker();
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [insurance, setInsurance] = useState([]);
  const [packages, setPackages] = useState([]);
  const [delivery, setDelivery] = useState('all');
  const [view, setView] = useState('kanban');
  const [searchParams, setSearchParams] = useSearchParams();
  const segment = searchParams.get('ansicht') === 'reklamiert' ? 'complaints' : 'active';
  const [page, setPage] = useState(1);
  const [draggingId, setDraggingId] = useState('');
  const [dropStatus, setDropStatus] = useState('');
  const [scheduleTarget, setScheduleTarget] = useState(null);
  const [outcomeTarget, setOutcomeTarget] = useState(null);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const pageSize = 8;

  useEffect(() => {
    let active = true;
    fetchMyLeads()
      .then((payload) => {
        if (!active) return;
        setLeads(payload.leads || []);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const pipeline = useMemo(() => (
    leads
      .map((lead) => withPipeline(lead, leadStatuses))
      .filter((lead) => (
        energy
          ? leadMatchesEnergyPackage(lead, packages)
          : leadMatchesInsurance(lead, insurance)
      ))
  ), [leads, leadStatuses, insurance, packages, energy]);

  const activePipeline = useMemo(() => pipeline.filter((lead) => !isComplaintFlowLead(lead)), [pipeline]);
  const complaintPipeline = useMemo(() => pipeline.filter(isComplaintFlowLead), [pipeline]);
  const segmentPipeline = segment === 'complaints' ? complaintPipeline : activePipeline;
  const complaintsNeedInfo = useMemo(
    () => complaintPipeline.filter((lead) => complaintNeedsInfo(lead.complaint)).length,
    [complaintPipeline],
  );
  const showSegments = complaintPipeline.length > 0 || segment === 'complaints';
  const filterCounts = useMemo(() => {
    const base = leads.filter((lead) => (segment === 'complaints') === isComplaintFlowLead(lead));
    const options = energy ? ENERGY_PACKAGES : INSURANCE_OPTIONS;
    return Object.fromEntries(options.map((option) => [
      option.id,
      base.filter((lead) => (
        energy ? leadMatchesEnergyPackage(lead, [option.id]) : leadMatchesInsurance(lead, [option.id])
      )).length,
    ]));
  }, [leads, segment, energy]);

  const deliveryCounts = useMemo(() => ({
    all: segmentPipeline.length,
    lead: segmentPipeline.filter((lead) => (lead.deliveryType || 'lead') === 'lead').length,
    appointment: segmentPipeline.filter((lead) => lead.deliveryType === 'appointment').length,
  }), [segmentPipeline]);

  const visible = useMemo(() => (
    energy && delivery !== 'all'
      ? segmentPipeline.filter((lead) => (lead.deliveryType || 'lead') === delivery)
      : segmentPipeline
  ), [segmentPipeline, energy, delivery]);
  const complaintGroups = useMemo(() => {
    if (segment !== 'complaints') return { open: [], done: [] };
    const byNewest = (a, b) => String(b.complaint?.createdAt || '').localeCompare(String(a.complaint?.createdAt || ''));
    const open = visible
      .filter((lead) => lead.complaint.status === 'pending' || complaintNeedsInfo(lead.complaint))
      .sort((a, b) => (
        Number(complaintNeedsInfo(b.complaint)) - Number(complaintNeedsInfo(a.complaint)) || byNewest(a, b)
      ));
    const done = visible
      .filter((lead) => !open.includes(lead))
      .sort(byNewest);
    return { open, done };
  }, [visible, segment]);
  const totalPages = Math.max(1, Math.ceil(visible.length / pageSize));

  function setSegment(next) {
    setSearchParams(next === 'complaints' ? { ansicht: 'reklamiert' } : {}, { replace: true });
  }

  useEffect(() => {
    setPage(1);
  }, [insurance, packages, delivery, view, segment]);

  useEffect(() => {
    setPage((current) => Math.min(current, totalPages));
  }, [totalPages]);

  const pageItems = useMemo(() => {
    const start = (page - 1) * pageSize;
    return visible.slice(start, start + pageSize);
  }, [visible, page, pageSize]);

  const openLead = (id) => navigate(`/dashboard/leads/${id}`, { state: { from: location.pathname + location.search } });

  const handleDrop = (statusId, event) => {
    event.preventDefault();
    const id = event.dataTransfer.getData('text/plain') || draggingId;
    const current = leads.find((entry) => String(entry.id) === String(id));
    if (current && isComplaintFlowLead(current)) {
      setDraggingId('');
      setDropStatus('');
      return;
    }
    if (id && (statusId === 'wiedervorlage' || statusId === 'termin') && current) {
      setScheduleTarget({ lead: current, kind: statusId });
      setDraggingId('');
      setDropStatus('');
      return;
    }
    if (id && statusId === 'abgeschlossen' && current) {
      const alreadyClosed = pipelineStatusOf(current, leadStatuses) === 'abgeschlossen' && closeOutcomeOf(current);
      if (alreadyClosed) {
        setDraggingId('');
        setDropStatus('');
        return;
      }
      setOutcomeTarget(current);
      setDraggingId('');
      setDropStatus('');
      return;
    }
    if (id && statusId) {
      setLeadStatus(id, statusId);
      updateLead(id, contactUpdatePayload(statusId, {
        followUpAt: current?.followUpAt,
        appointmentAt: current?.appointmentAt,
      }))
        .then((payload) => {
          setLeads((list) => list.map((entry) => (
            String(entry.id) === String(id)
              ? { ...entry, ...payload.lead, complaint: entry.complaint }
              : entry
          )));
        })
        .catch((err) => setError(err.message));
    }
    setDraggingId('');
    setDropStatus('');
  };

  async function saveKanbanOutcome(outcomeId) {
    const current = outcomeTarget;
    if (!current) return;
    setSavingSchedule(true);
    setError('');
    try {
      const payload = await updateLead(current.id, contactUpdatePayload('abgeschlossen', {
        closeOutcome: outcomeId,
      }));
      setLeadStatus(current.id, 'abgeschlossen');
      setLeads((list) => list.map((entry) => (
        String(entry.id) === String(current.id)
          ? { ...entry, ...payload.lead, complaint: entry.complaint }
          : entry
      )));
      setOutcomeTarget(null);
      showToast(
        outcomeId === 'erfolgreich'
          ? L('Lead als erfolgreich gespeichert.', 'Lead saved as successful.')
          : L('Lead als nicht erfolgreich gespeichert.', 'Lead saved as not successful.'),
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingSchedule(false);
    }
  }

  async function saveKanbanSchedule(iso) {
    const current = scheduleTarget?.lead;
    const kind = scheduleTarget?.kind;
    if (!current || (kind !== 'wiedervorlage' && kind !== 'termin')) return;
    setSavingSchedule(true);
    setError('');
    try {
      const payload = await updateLead(current.id, contactUpdatePayload(kind, {
        followUpAt: kind === 'wiedervorlage' ? iso : null,
        appointmentAt: kind === 'termin' ? iso : null,
      }));
      setLeadStatus(current.id, kind);
      setLeads((list) => list.map((entry) => (
        String(entry.id) === String(current.id)
          ? { ...entry, ...payload.lead, complaint: entry.complaint }
          : entry
      )));
      setScheduleTarget(null);
      showToast(
        kind === 'termin'
          ? L('Termin gespeichert.', 'Appointment saved.')
          : L('Wiedervorlage gespeichert. Wir erinnern Sie per E-Mail.', 'Follow-up saved. We will remind you by e-mail.'),
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingSchedule(false);
    }
  }

  function toggleInsurance(id) {
    setInsurance((current) => (
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id]
    ));
  }

  function togglePackage(id) {
    setPackages((current) => (
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id]
    ));
  }

  const kanbanProps = {
    dropStatus,
    draggingId,
    onOpen: openLead,
    onDrop: handleDrop,
    onDragOver: (statusId, event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setDropStatus(statusId);
    },
    onDragLeave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setDropStatus('');
    },
    onDragStart: setDraggingId,
    onDragEnd: () => {
      setDraggingId('');
      setDropStatus('');
    },
  };

  const filterActive = energy ? packages.length || delivery !== 'all' : insurance.length;
  const complaintsView = segment === 'complaints';

  return (
    <div className="broker-page broker-page--wide broker-page--fit">
      <div className="broker-heading">
        <div>
          <div className="eyebrow">{L('Ihr Bestand', 'Your portfolio')}</div>
          <h1>{L('Meine Leads', 'My leads')}</h1>
          <p className="lede">
            {complaintsView
              ? L('Reklamierte Leads prüft VANTARO. Sie zählen nicht zu Ihren aktiven Chancen.', 'VANTARO reviews leads under complaint. They do not count towards your active opportunities.')
              : energy
                ? L('Karten in die passende Spalte ziehen — Termine erscheinen direkt unter Termin.', 'Drag cards into the matching column — appointments appear directly under Appointment.')
                : L('Karten in die passende Spalte ziehen — oder in der Liste öffnen.', 'Drag cards into the matching column — or open them in the list.')}
          </p>
        </div>
      </div>

      {error ? <div className="broker-alert">{error}</div> : null}

      <div className="broker-filterbar">
        {energy ? (
          <FilterDropdown
            label={L('Paket', 'Package')}
            options={ENERGY_PACKAGES}
            selected={packages}
            counts={loading ? null : filterCounts}
            onToggle={togglePackage}
            onClear={() => setPackages([])}
          />
        ) : (
          <FilterDropdown
            label={L('Versicherungsstatus', 'Insurance status')}
            options={INSURANCE_OPTIONS}
            selected={insurance}
            counts={loading ? null : filterCounts}
            onToggle={toggleInsurance}
            onClear={() => setInsurance([])}
          />
        )}

        <div className="broker-filterbar-end">
          {showSegments ? (
            <SelectDropdown
              label={L('Bereich', 'Section')}
              value={segment}
              onChange={setSegment}
              options={[
                { id: 'active', label: L('Aktiv', 'Active'), icon: Sparkles, count: loading ? null : activePipeline.length },
                {
                  id: 'complaints',
                  label: L('Reklamiert', 'Under complaint'),
                  icon: Flag,
                  count: loading ? null : complaintPipeline.length,
                  alert: complaintsNeedInfo,
                  title: complaintsNeedInfo ? L('Mindestens eine Reklamation braucht weitere Angaben', 'At least one complaint needs more details') : undefined,
                },
              ]}
            />
          ) : null}
          {energy ? (
            <SelectDropdown
              label={L('Anzeigen', 'Show')}
              icon={CalendarClock}
              value={delivery}
              onChange={setDelivery}
              options={DELIVERY_FILTERS.map((option) => ({
                ...option,
                count: loading ? null : deliveryCounts[option.id],
              }))}
            />
          ) : null}
          {complaintsView ? null : (
            <SelectDropdown
              label={L('Ansicht', 'View')}
              value={view}
              onChange={setView}
              options={VIEW_MODES.map((mode) => ({
                ...mode,
                icon: mode.id === 'kanban' ? LayoutGrid : List,
              }))}
            />
          )}
        </div>
      </div>

      {loading ? (
        <div className="broker-panel broker-empty">
          <span className="broker-inline-loader" aria-hidden="true" />
          <strong>{L('Leads werden geladen', 'Loading leads')}</strong>
          <p>{L('Einen Moment bitte.', 'One moment please.')}</p>
        </div>
      ) : !visible.length ? (
        <div className="broker-panel broker-empty">
          <strong>
            {filterActive
              ? L('Keine Leads für diesen Filter', 'No leads for this filter')
              : complaintsView ? L('Keine reklamierten Leads', 'No leads under complaint') : L('Noch keine Leads', 'No leads yet')}
          </strong>
          <p>
            {filterActive
              ? (energy
                ? L('Anderes Paket oder „Alle“ wählen, um den gesamten Bestand zu sehen.', 'Choose another package or “All” to see your entire portfolio.')
                : L('Andere Versicherungsstatus wählen — oder alle Häkchen entfernen, um den gesamten Bestand zu sehen.', 'Choose a different insurance status — or clear all checkboxes to see your entire portfolio.'))
              : complaintsView
                ? L('Reklamationen reichen Sie direkt im Lead ein. Sie erscheinen dann hier, bis VANTARO entschieden hat.', 'Submit complaints directly in the lead. They will appear here until VANTARO has decided.')
                : L('Sobald wir Ihnen Chancen zuteilen, erscheinen sie hier.', 'As soon as we assign opportunities to you, they will appear here.')}
          </p>
        </div>
      ) : complaintsView ? (
        <div className="broker-complaint-groups">
          {[
            { id: 'open', title: L('Offen', 'Open'), hint: L('VANTARO prüft den Fall. Bei „Infos nötig“ bitte im Lead ergänzen.', 'VANTARO is reviewing the case. If “Info needed” is shown, please add details in the lead.'), items: complaintGroups.open },
            { id: 'done', title: L('Erledigt', 'Done'), hint: L('Gutschrift erteilt. Der Lead bleibt gesperrt; Ersatz folgt oder wurde gesendet.', 'Credit issued. The lead stays locked; a replacement will follow or has been sent.'), items: complaintGroups.done },
          ].filter((group) => group.items.length).map((group) => (
            <section key={group.id} className="broker-panel broker-list-panel broker-complaint-group">
              <header className="broker-complaint-group__head">
                <strong>{group.title}</strong>
                <span className="broker-count">{group.items.length}</span>
                <small>{group.hint}</small>
              </header>
              <div className="broker-list-head broker-complaint-row" aria-hidden="true">
                <span>{L('Kontakt', 'Contact')}</span>
                <span>{L('Grund', 'Reason')}</span>
                <span>{L('Eingereicht', 'Submitted')}</span>
                <span>{L('Status', 'Status')}</span>
                <span>{L('Gutschrift', 'Credit')}</span>
              </div>
              <div className="broker-list-body">
                {group.items.map((lead) => (
                  <ComplaintLeadRow key={lead.id} lead={lead} onOpen={openLead} />
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : view === 'list' ? (
        <>
          <div className="broker-panel broker-list-panel">
            <div className="broker-list-head" aria-hidden="true">
              <span>{L('Kontakt', 'Contact')}</span>
              <span>{energy ? L('Paket', 'Package') : L('Produkt', 'Product')}</span>
              <span>{energy ? L('Art', 'Type') : L('Qualität', 'Quality')}</span>
              <span>{L('Status', 'Status')}</span>
              <span>{energy ? L('Gebiet', 'Area') : L('Preis', 'Price')}</span>
            </div>
            <div className="broker-list-body">
              {pageItems.map((lead) => (
                energy ? (
                  <button key={lead.id} type="button" className="broker-list-row" onClick={() => openLead(lead.id)}>
                    <span className="broker-list-name">
                      <strong>{lead.name}</strong>
                      <small>{lead.address}</small>
                    </span>
                    <span className="broker-list-meta">{lead.product}</span>
                    <span className="broker-list-meta">
                      {(lead.deliveryType || lead.delivery_type) === 'appointment' ? L('Termin', 'Appointment') : L('Lead', 'Lead')}
                    </span>
                    <LeadStatusMark lead={lead} />
                    <span className="broker-list-meta">{[lead.zip, lead.city].filter(Boolean).join(' ') || '—'}</span>
                  </button>
                ) : (
                  <LeadListRow key={lead.id} lead={lead} onOpen={openLead} />
                )
              ))}
            </div>
          </div>
          {visible.length > pageSize ? (
            <div className="broker-pagination">
              <button
                type="button"
                className="btn btn-outline"
                disabled={page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                {L('Zurück', 'Back')}
              </button>
              <span>
                {L(`Seite ${page} von ${totalPages}`, `Page ${page} of ${totalPages}`)}
              </span>
              <button
                type="button"
                className="btn btn-outline"
                disabled={page >= totalPages}
                onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
              >
                {L('Weiter', 'Next')}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <div className="broker-kanban">
          {LEAD_STATUSES.map((column) => (
            <KanbanColumn
              key={column.id}
              column={column}
              items={visible.filter((lead) => lead.status === column.id)}
              {...kanbanProps}
            />
          ))}
        </div>
      )}
      {scheduleTarget ? (
        <LeadScheduleModal
          kind={scheduleTarget.kind}
          value={scheduleTarget.kind === 'termin' ? scheduleTarget.lead.appointmentAt : scheduleTarget.lead.followUpAt}
          saving={savingSchedule}
          locked={false}
          leadName={scheduleTarget.lead.fullName || scheduleTarget.lead.name}
          onSave={saveKanbanSchedule}
          onClose={() => {
            if (!savingSchedule) setScheduleTarget(null);
          }}
        />
      ) : null}
      {outcomeTarget ? (
        <LeadCloseOutcomeModal
          leadName={outcomeTarget.fullName || outcomeTarget.name}
          value={closeOutcomeOf(outcomeTarget)}
          saving={savingSchedule}
          onSave={saveKanbanOutcome}
          onClose={() => {
            if (!savingSchedule) setOutcomeTarget(null);
          }}
        />
      ) : null}
    </div>
  );
}

function getCalendarMonthGrid(year, month) {
  const firstDay = new Date(year, month, 1);
  const startOffset = (firstDay.getDay() + 6) % 7; // 0=Mo, 6=So
  const daysInCurrentMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();
  
  const cells = [];
  
  // Previous month trailing days
  for (let i = startOffset - 1; i >= 0; i--) {
    const dayNum = daysInPrevMonth - i;
    const dateObj = new Date(year, month - 1, dayNum);
    cells.push({
      day: dayNum,
      date: dateObj,
      dateKey: toDateKey(dateObj),
      isCurrentMonth: false,
      isPrevMonth: true,
      year: dateObj.getFullYear(),
      month: dateObj.getMonth(),
    });
  }
  
  // Current month days
  for (let d = 1; d <= daysInCurrentMonth; d++) {
    const dateObj = new Date(year, month, d);
    cells.push({
      day: d,
      date: dateObj,
      dateKey: toDateKey(dateObj),
      isCurrentMonth: true,
      year,
      month,
    });
  }
  
  // Next month leading days
  const minCells = cells.length > 35 ? 42 : 35;
  const needed = minCells - cells.length;
  for (let d = 1; d <= needed; d++) {
    const dateObj = new Date(year, month + 1, d);
    cells.push({
      day: d,
      date: dateObj,
      dateKey: toDateKey(dateObj),
      isCurrentMonth: false,
      isNextMonth: true,
      year: dateObj.getFullYear(),
      month: dateObj.getMonth(),
    });
  }
  
  return cells;
}

function getWeekDays(referenceDate) {
  const date = new Date(referenceDate);
  const day = (date.getDay() + 6) % 7; // 0=Mo, 6=So
  const monday = new Date(date);
  monday.setDate(date.getDate() - day);
  monday.setHours(0, 0, 0, 0);

  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    days.push({
      date: d,
      dateKey: toDateKey(d),
      dayName: d.toLocaleDateString(locale(), { weekday: 'short' }),
      dayNumber: d.getDate(),
      formatted: d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' }),
    });
  }
  return days;
}

function formatRelativeSchedule(isoStr) {
  if (!isoStr) return '';
  const target = new Date(isoStr);
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetMidnight = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  
  const diffDays = Math.round((targetMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
  const timeStr = target.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) + L(' Uhr', '');

  if (diffDays === 0) return L(`Heute um ${timeStr}`, `Today at ${timeStr}`);
  if (diffDays === 1) return L(`Morgen um ${timeStr}`, `Tomorrow at ${timeStr}`);
  if (diffDays === 2) return L(`Übermorgen um ${timeStr}`, `The day after tomorrow at ${timeStr}`);
  if (diffDays === -1) return L(`Gestern um ${timeStr}`, `Yesterday at ${timeStr}`);
  if (diffDays < -1) return L(`Vor ${Math.abs(diffDays)} Tagen um ${timeStr}`, `${Math.abs(diffDays)} days ago at ${timeStr}`);
  return L(`In ${diffDays} Tagen (${target.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })}) um ${timeStr}`, `In ${diffDays} days (${target.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' })}) at ${timeStr}`);
}

function calAvatarInitials(name = '') {
  const parts = String(name).trim().split(/\s+/);
  if (!parts[0]) return 'L';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function BeraterCalendar() {
  const { leadStatuses, setLeadStatus, showToast } = useBroker();
  const { user } = useAuth();
  const energy = user?.vertical === 'energy';
  const fieldRep = energy && (user?.energyRole || 'main') === 'field_rep';
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(searchParams.get('calendar') === 'error' ? L('Google Kalender konnte nicht verbunden werden.', 'Google Calendar could not be connected.') : '');
  const [calendarLink, setCalendarLink] = useState(null);
  
  const now = new Date();
  const todayKey = toDateKey(now);
  
  const [cursor, setCursor] = useState({ year: now.getFullYear(), month: now.getMonth() });
  const [viewMode, setViewMode] = useState('month'); // 'month' | 'week' | 'agenda'
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'termin' | 'wiedervorlage' | 'overdue'
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef(null);
  const searchExpanded = searchOpen || Boolean(searchQuery);
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [dayModalEvents, setDayModalEvents] = useState(null);
  const [scheduleTarget, setScheduleTarget] = useState(null);
  const [savingSchedule, setSavingSchedule] = useState(false);

  useEffect(() => {
    let active = true;
    fetchMyLeads()
      .then((payload) => {
        if (!active) return;
        setLeads(payload.leads || []);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!fieldRep) return undefined;
    fetchCalendarStatus().then(setCalendarLink).catch(() => {});
    return undefined;
  }, [fieldRep]);

  const pipelineLeads = useMemo(
    () => leads.map((lead) => withPipeline(lead, leadStatuses)),
    [leads, leadStatuses],
  );

  // Extract all appointment and follow-up events from leads
  const allEvents = useMemo(() => {
    const list = [];
    pipelineLeads.forEach((lead) => {
      const product = energy
        ? (energyTypeLabel(energyLeadTypeOf(lead)) || L('Energie', 'Energy'))
        : (leadProduct(lead) || lead.product || L('Versicherung', 'Insurance'));
      if (lead.appointmentAt) {
        const at = lead.appointmentAt;
        const d = new Date(at);
        list.push({
          id: `${lead.id}-termin`,
          lead,
          kind: 'termin',
          at,
          dateKey: toDateKey(d),
          timeStr: d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) + L(' Uhr', ''),
          label: formatScheduleLabel(at),
          relative: formatRelativeSchedule(at),
          overdue: d.getTime() < Date.now(),
          leadName: lead.name || lead.fullName || L('Ohne Namen', 'No name'),
          phone: lead.phone || '',
          email: lead.email || '',
          product,
        });
      }
      if (lead.followUpAt) {
        const at = lead.followUpAt;
        const d = new Date(at);
        list.push({
          id: `${lead.id}-wiedervorlage`,
          lead,
          kind: 'wiedervorlage',
          at,
          dateKey: toDateKey(d),
          timeStr: d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) + L(' Uhr', ''),
          label: formatScheduleLabel(at),
          relative: formatRelativeSchedule(at),
          overdue: d.getTime() < Date.now(),
          leadName: lead.name || lead.fullName || L('Ohne Namen', 'No name'),
          phone: lead.phone || '',
          email: lead.email || '',
          product,
        });
      }
    });
    return list.sort((a, b) => new Date(a.at) - new Date(b.at));
  }, [pipelineLeads, energy]);

  // Apply filters & search query
  const filteredEvents = useMemo(() => {
    let result = allEvents;
    if (typeFilter === 'termin') {
      result = result.filter((e) => e.kind === 'termin');
    } else if (typeFilter === 'wiedervorlage') {
      result = result.filter((e) => e.kind === 'wiedervorlage');
    } else if (typeFilter === 'overdue') {
      result = result.filter((e) => e.overdue);
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter((e) =>
        e.leadName.toLowerCase().includes(q) ||
        e.phone.toLowerCase().includes(q) ||
        e.email.toLowerCase().includes(q) ||
        e.product.toLowerCase().includes(q)
      );
    }
    return result;
  }, [allEvents, typeFilter, searchQuery]);

  // Map of events by date key
  const byDay = useMemo(() => {
    const map = {};
    filteredEvents.forEach((entry) => {
      if (!map[entry.dateKey]) map[entry.dateKey] = [];
      map[entry.dateKey].push(entry);
    });
    return map;
  }, [filteredEvents]);

  // Overall counts for toolbar stats
  const countStats = useMemo(() => {
    const termin = allEvents.filter((e) => e.kind === 'termin').length;
    const wv = allEvents.filter((e) => e.kind === 'wiedervorlage').length;
    const overdue = allEvents.filter((e) => e.overdue).length;
    const today = allEvents.filter((e) => e.dateKey === todayKey).length;
    const upcoming = allEvents.filter((e) => !e.overdue).length;
    return { all: allEvents.length, termin, wv, overdue, today, upcoming };
  }, [allEvents, todayKey]);

  // Month navigation & cells
  const monthLabel = new Date(cursor.year, cursor.month, 1).toLocaleDateString(locale(), {
    month: 'long',
    year: 'numeric',
  });
  const cells = useMemo(() => getCalendarMonthGrid(cursor.year, cursor.month), [cursor.year, cursor.month]);

  // Week reference date & week days
  const [weekCursorDate, setWeekCursorDate] = useState(() => new Date());
  const weekDays = useMemo(() => getWeekDays(weekCursorDate), [weekCursorDate]);
  const weekLabel = useMemo(() => {
    if (!weekDays.length) return '';
    const start = weekDays[0].date.toLocaleDateString(locale(), { day: 'numeric', month: 'short' });
    const end = weekDays[6].date.toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });
    return `${start} – ${end}`;
  }, [weekDays]);

  // Handlers
  const handlePrev = () => {
    if (viewMode === 'week') {
      const next = new Date(weekCursorDate);
      next.setDate(next.getDate() - 7);
      setWeekCursorDate(next);
      setCursor({ year: next.getFullYear(), month: next.getMonth() });
    } else {
      setCursor((c) => (c.month === 0 ? { year: c.year - 1, month: 11 } : { year: c.year, month: c.month - 1 }));
    }
  };

  const handleNext = () => {
    if (viewMode === 'week') {
      const next = new Date(weekCursorDate);
      next.setDate(next.getDate() + 7);
      setWeekCursorDate(next);
      setCursor({ year: next.getFullYear(), month: next.getMonth() });
    } else {
      setCursor((c) => (c.month === 11 ? { year: c.year + 1, month: 0 } : { year: c.year, month: c.month + 1 }));
    }
  };

  const handleToday = () => {
    const t = new Date();
    setCursor({ year: t.getFullYear(), month: t.getMonth() });
    setWeekCursorDate(t);
  };

  async function handleSaveSchedule(iso) {
    if (!scheduleTarget) return;
    const { lead, kind } = scheduleTarget;
    setSavingSchedule(true);
    setError('');
    try {
      const payload = await updateLead(lead.id, contactUpdatePayload(kind, {
        followUpAt: kind === 'wiedervorlage' ? iso : null,
        appointmentAt: kind === 'termin' ? iso : null,
      }));
      if (setLeadStatus) {
        setLeadStatus(lead.id, kind);
      }
      setLeads((prev) =>
        prev.map((l) => (String(l.id) === String(lead.id) ? { ...l, ...payload.lead, complaint: l.complaint } : l)),
      );
      setScheduleTarget(null);
      if (showToast) {
        showToast(kind === 'termin' ? L('Termin erfolgreich aktualisiert.', 'Appointment updated successfully.') : L('Wiedervorlage aktualisiert.', 'Follow-up updated.'));
      }
    } catch (err) {
      setError(err.message || L('Fehler beim Speichern', 'Error while saving'));
    } finally {
      setSavingSchedule(false);
    }
  }

  // Grouped events for Agenda view
  const groupedAgenda = useMemo(() => {
    const groups = {};
    filteredEvents.forEach((event) => {
      if (!groups[event.dateKey]) groups[event.dateKey] = [];
      groups[event.dateKey].push(event);
    });
    return Object.entries(groups).map(([dKey, items]) => {
      const [y, m, d] = dKey.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);
      let dayTitle = dateObj.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      if (dKey === todayKey) dayTitle = `${L('Heute', 'Today')} · ${dayTitle}`;
      return { dateKey: dKey, title: dayTitle, items };
    });
  }, [filteredEvents, todayKey]);

  return (
    <div className="broker-page broker-gcal-page">
      {/* Top Heading */}
      <div className="broker-heading">
        <div>
          <div className="eyebrow">{L('Terminplaner', 'Scheduler')}</div>
          <h1>{L('Kalender', 'Calendar')}</h1>
          <p className="lede">
            {L('Alle Beratungstermine und Wiedervorlagen im Überblick.', 'All advisory appointments and follow-ups at a glance.')}
          </p>
        </div>
        {fieldRep ? (
          <button
            type="button"
            className="btn btn-outline"
            onClick={async () => {
              try {
                if (calendarLink?.syncStatus === 'connected') {
                  setCalendarLink(await disconnectEnergyCalendar());
                  return;
                }
                const payload = await connectEnergyCalendar();
                window.location.assign(payload.url);
              } catch (err) {
                setError(err.message);
              }
            }}
          >
            {calendarLink?.syncStatus === 'connected' ? L('Google Kalender trennen', 'Disconnect Google Calendar') : L('Google Kalender verbinden', 'Connect Google Calendar')}
          </button>
        ) : null}
      </div>

      {error ? <div className="broker-alert">{error}</div> : null}
      {energy && searchParams.get('calendar') === 'connected' ? (
        <div className="broker-alert broker-alert--ok">{L('Google Kalender ist verbunden. Ein Testtermin wurde angelegt.', 'Google Calendar is connected. A test appointment has been created.')}</div>
      ) : null}

      <div className="broker-gcal-header">
        <div className="broker-gcal-nav-row">
          <div className="broker-gcal-nav">
            <button
              type="button"
              className="broker-gcal-today-btn"
              onClick={handleToday}
            >
              {L('Heute', 'Today')}
            </button>
            <div className="broker-gcal-nav-arrows">
              <button
                type="button"
                className="broker-gcal-arrow-btn"
                aria-label={L('Zurück', 'Back')}
                onClick={handlePrev}
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                className="broker-gcal-arrow-btn"
                aria-label={L('Weiter', 'Next')}
                onClick={handleNext}
              >
                <ChevronRight size={18} />
              </button>
            </div>
            <h2 className="broker-gcal-period-title">
              {viewMode === 'week' ? weekLabel : monthLabel}
            </h2>
          </div>

          <div className="broker-gcal-tools">
            <div className={`broker-gcal-search${searchExpanded ? ' is-open' : ''}`}>
              <button
                type="button"
                className="broker-gcal-search-toggle"
                aria-label={L('Termine durchsuchen', 'Search appointments')}
                aria-expanded={searchExpanded}
                title={L('Suchen', 'Search')}
                onClick={() => {
                  setSearchOpen(true);
                  window.requestAnimationFrame(() => searchInputRef.current?.focus());
                }}
              >
                <Search size={16} aria-hidden="true" />
              </button>
              <input
                ref={searchInputRef}
                type="text"
                className="broker-gcal-search-input"
                placeholder={L('Lead oder Sparte…', 'Lead or line of business…')}
                aria-label={L('Lead oder Sparte suchen', 'Search lead or line of business')}
                tabIndex={searchExpanded ? 0 : -1}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onBlur={() => {
                  if (!searchQuery) setSearchOpen(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    setSearchOpen(false);
                    e.currentTarget.blur();
                  }
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="broker-gcal-search-clear"
                  aria-label={L('Suche leeren', 'Clear search')}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setSearchQuery('');
                    searchInputRef.current?.focus();
                  }}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>

            <div className="broker-cal-view-modes" role="tablist" aria-label={L('Ansicht wählen', 'Choose view')}>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'month'}
                className={`broker-cal-view-btn${viewMode === 'month' ? ' is-active' : ''}`}
                onClick={() => setViewMode('month')}
              >
                <CalendarIcon size={14} />
                <span>{L('Monat', 'Month')}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'week'}
                className={`broker-cal-view-btn${viewMode === 'week' ? ' is-active' : ''}`}
                onClick={() => setViewMode('week')}
              >
                <LayoutGrid size={14} />
                <span>{L('Woche', 'Week')}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'agenda'}
                className={`broker-cal-view-btn${viewMode === 'agenda' ? ' is-active' : ''}`}
                onClick={() => setViewMode('agenda')}
              >
                <List size={14} />
                <span>{L('Agenda', 'Agenda')}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Full-Width Main Calendar Area */}
      <div className="broker-gcal-container">
        {loading ? (
          <div className="broker-cal-loading">
            <span className="broker-inline-loader" aria-hidden="true" />
            <span>{L('Lade Termine…', 'Loading appointments…')}</span>
          </div>
        ) : viewMode === 'month' ? (
          /* Google Calendar Month View */
          <div className="broker-gcal-month">
            {/* Weekday Row */}
            <div className="broker-gcal-weekdays">
              {(L('MO|DI|MI|DO|FR|SA|SO', 'MON|TUE|WED|THU|FRI|SAT|SUN')).split('|').map((d) => (
                <div key={d} className="broker-gcal-weekday-col">{d}</div>
              ))}
            </div>

            {/* 35/42 Grid */}
            <div className="broker-gcal-grid">
              {cells.map((cell) => {
                const isToday = cell.dateKey === todayKey;
                const dayEvents = byDay[cell.dateKey] || [];
                const maxVisible = 2;
                const visibleEvents = dayEvents.slice(0, maxVisible);
                const hasMore = dayEvents.length > maxVisible;

                return (
                  <div
                    key={cell.dateKey}
                    className={`broker-gcal-cell${cell.isCurrentMonth ? '' : ' is-other-month'}${isToday ? ' is-today' : ''}`}
                    onClick={() => {
                      if (!cell.isCurrentMonth) {
                        setCursor({ year: cell.year, month: cell.month });
                      }
                    }}
                  >
                    <div className="broker-gcal-cell-top">
                      <span className={`broker-gcal-day-badge${isToday ? ' is-today' : ''}`}>
                        {cell.day}
                      </span>
                    </div>

                    <div className="broker-gcal-chips-stack">
                      {visibleEvents.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          className={`broker-gcal-event-chip is-${ev.kind}${ev.overdue ? ' is-overdue' : ''}`}
                          title={`${ev.timeStr} • ${ev.leadName} (${ev.product})`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedEvent(ev);
                          }}
                        >
                          <span className="broker-gcal-chip-dot" />
                          <span className="broker-gcal-chip-time">{ev.timeStr.replace(' Uhr', '')}</span>
                          <span className="broker-gcal-chip-title">{ev.leadName}</span>
                        </button>
                      ))}

                      {hasMore ? (
                        <button
                          type="button"
                          className="broker-gcal-more-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDayModalEvents({
                              dateKey: cell.dateKey,
                              title: cell.date.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
                              events: dayEvents,
                            });
                          }}
                        >
                          +{dayEvents.length - maxVisible} {L('weitere', 'more')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : viewMode === 'week' ? (
          /* Google Calendar Week View */
          <div className="broker-gcal-week">
            <div className="broker-gcal-week-track">
              {weekDays.map((col) => {
                const isToday = col.dateKey === todayKey;
                const colEvents = byDay[col.dateKey] || [];

                return (
                  <div
                    key={col.dateKey}
                    className={`broker-gcal-week-col${isToday ? ' is-today' : ''}`}
                  >
                    <div className="broker-gcal-week-header">
                      <span className="broker-gcal-week-dayname">{col.dayName}</span>
                      <span className={`broker-gcal-week-daynum${isToday ? ' is-today' : ''}`}>
                        {col.dayNumber}
                      </span>
                    </div>

                    <div className="broker-gcal-week-body">
                      {colEvents.length ? (
                        colEvents.map((ev) => (
                          <div
                            key={ev.id}
                            className={`broker-gcal-week-card is-${ev.kind}${ev.overdue ? ' is-overdue' : ''}`}
                            onClick={() => setSelectedEvent(ev)}
                          >
                            <div className="broker-gcal-week-card-time">{ev.timeStr}</div>
                            <strong className="broker-gcal-week-card-name">{ev.leadName}</strong>
                            <span className="broker-gcal-week-card-prod">{ev.product}</span>
                          </div>
                        ))
                      ) : (
                        <div className="broker-gcal-week-empty">—</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* Google Calendar Agenda View */
          <div className="broker-cal-agenda-view">
            {groupedAgenda.length ? (
              groupedAgenda.map((group) => (
                <div key={group.dateKey} className="broker-cal-agenda-group">
                  <div className="broker-cal-agenda-group-title">
                    <span className="broker-cal-group-dot" />
                    <strong>{group.title}</strong>
                    <span className="broker-cal-group-count">{L(`${group.items.length} Termin(e)`, `${group.items.length} ${group.items.length === 1 ? 'appointment' : 'appointments'}`)}</span>
                  </div>
                  <div className="broker-cal-agenda-cards">
                    {group.items.map((ev) => (
                      <div
                        key={ev.id}
                        className={`broker-cal-agenda-card is-${ev.kind}${ev.overdue ? ' is-overdue' : ''}`}
                        onClick={() => setSelectedEvent(ev)}
                      >
                        <div className="broker-cal-agenda-card-time">
                          <div className="broker-cal-agenda-time-main">
                            <span className="broker-cal-agenda-clock">
                              {ev.kind === 'termin' ? <CalendarClock size={16} /> : <Clock size={16} />}
                            </span>
                            <strong>{ev.timeStr}</strong>
                          </div>
                          <small className="broker-cal-agenda-time-rel">{ev.relative}</small>
                        </div>

                        <div className="broker-cal-agenda-card-divider" />

                        <div className="broker-cal-agenda-card-body">
                          <div className="broker-cal-agenda-card-user">
                            <span className="broker-cal-avatar">{calAvatarInitials(ev.leadName)}</span>
                            <div className="broker-cal-user-info">
                              <span className="broker-cal-lead-link">{ev.leadName}</span>
                              <div className="broker-cal-lead-meta">
                                <span className={`broker-badge-pill is-${ev.kind}`}>
                                  {ev.kind === 'termin' ? L('Beratungstermin', 'Advisory appointment') : L('Wiedervorlage', 'Follow-up')}
                                </span>
                                <span className="broker-cal-product-tag">{ev.product}</span>
                                {ev.overdue ? (
                                  <span className="broker-cal-overdue-tag">
                                    <AlertCircle size={12} /> {L('Überfällig', 'Overdue')}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        </div>

                        <div className="broker-cal-agenda-card-cta" onClick={(e) => e.stopPropagation()}>
                          {ev.phone ? (
                            <a href={`tel:${ev.phone}`} className="btn btn-sm btn-ghost btn-icon-text">
                              <Phone size={14} /> <span>{L('Anrufen', 'Call')}</span>
                            </a>
                          ) : null}
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost btn-icon-text"
                            onClick={() => setScheduleTarget({ lead: ev.lead, kind: ev.kind })}
                          >
                            <CalendarIcon size={14} /> <span>{L('Verschieben', 'Reschedule')}</span>
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary btn-icon-text"
                            onClick={() => navigate(`/dashboard/leads/${ev.lead.id}`, { state: { from: location.pathname + location.search } })}
                          >
                            <ArrowRight size={14} /> <span>{L('Lead öffnen', 'Open lead')}</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            ) : (
              <div className="broker-empty">
                <strong>{L('Keine anstehenden Termine gefunden', 'No upcoming appointments found')}</strong>
                <p>{L('Passen Sie die Suche oder Filter an, oder legen Sie Termine in einem Lead an.', 'Adjust the search or filters, or create appointments in a lead.')}</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Google Calendar Event Detail Modal */}
      {selectedEvent ? (
        <div className="broker-modal" role="dialog" aria-modal="true" aria-labelledby="gcal-event-title">
          <button type="button" className="broker-modal__backdrop" aria-label={L('Schließen', 'Close')} onClick={() => setSelectedEvent(null)} />
          <div className="broker-modal__panel broker-gcal-detail-modal">
            <div className="broker-modal__top">
              <span className={`broker-badge-pill is-${selectedEvent.kind}`}>
                {selectedEvent.kind === 'termin' ? L('Beratungstermin', 'Advisory appointment') : L('Wiedervorlage', 'Follow-up')}
              </span>
              <button type="button" className="broker-modal__close" aria-label={L('Schließen', 'Close')} onClick={() => setSelectedEvent(null)}>
                <X size={18} />
              </button>
            </div>

            <div className="broker-gcal-modal-content">
              <div className="broker-gcal-modal-header">
                <span className="broker-cal-avatar">{calAvatarInitials(selectedEvent.leadName)}</span>
                <div>
                  <h2 id="gcal-event-title">{selectedEvent.leadName}</h2>
                  <span className="broker-gcal-modal-prod">{selectedEvent.product}</span>
                </div>
              </div>

              <div className="broker-gcal-modal-info-list">
                <div className="broker-gcal-modal-info-row">
                  <CalendarClock size={16} className="broker-gcal-modal-icon" />
                  <div>
                    <strong>{selectedEvent.label || selectedEvent.timeStr}</strong>
                    <small>{selectedEvent.relative}</small>
                  </div>
                </div>

                {selectedEvent.phone ? (
                  <div className="broker-gcal-modal-info-row">
                    <Phone size={16} className="broker-gcal-modal-icon" />
                    <div>
                      <a href={`tel:${selectedEvent.phone}`} className="broker-gcal-contact-link">
                        {selectedEvent.phone}
                      </a>
                      <small>{L('Telefonnummer (Klick zum Anrufen)', 'Phone number (click to call)')}</small>
                    </div>
                  </div>
                ) : null}

                {selectedEvent.email ? (
                  <div className="broker-gcal-modal-info-row">
                    <Mail size={16} className="broker-gcal-modal-icon" />
                    <div>
                      <a href={`mailto:${selectedEvent.email}`} className="broker-gcal-contact-link">
                        {selectedEvent.email}
                      </a>
                      <small>{L('E-Mail-Adresse', 'E-mail address')}</small>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="broker-gcal-modal-actions">
                {selectedEvent.phone ? (
                  <a href={`tel:${selectedEvent.phone}`} className="btn btn-outline btn-sm">
                    <Phone size={13} /> {L('Anrufen', 'Call')}
                  </a>
                ) : null}
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => {
                    setScheduleTarget({ lead: selectedEvent.lead, kind: selectedEvent.kind });
                    setSelectedEvent(null);
                  }}
                >
                  {L('Termin ändern', 'Change appointment')}
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => navigate(`/dashboard/leads/${selectedEvent.lead.id}`, { state: { from: location.pathname + location.search } })}
                >
                  {L('Lead öffnen', 'Open lead')}
                  <ArrowRight size={13} />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Day Events Overview Modal (triggered by +N weitere) */}
      {dayModalEvents ? (
        <div className="broker-modal" role="dialog" aria-modal="true">
          <button type="button" className="broker-modal__backdrop" aria-label={L('Schließen', 'Close')} onClick={() => setDayModalEvents(null)} />
          <div className="broker-modal__panel broker-gcal-day-modal">
            <div className="broker-modal__top">
              <h2>{dayModalEvents.title}</h2>
              <button type="button" className="broker-modal__close" aria-label={L('Schließen', 'Close')} onClick={() => setDayModalEvents(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="broker-gcal-day-modal-list">
              {dayModalEvents.events.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  className={`broker-gcal-event-chip is-${ev.kind} is-large`}
                  onClick={() => {
                    setSelectedEvent(ev);
                    setDayModalEvents(null);
                  }}
                >
                  <span className="broker-gcal-chip-dot" />
                  <span className="broker-gcal-chip-time">{ev.timeStr}</span>
                  <strong className="broker-gcal-chip-title">{ev.leadName}</strong>
                  <span className="broker-gcal-chip-prod">({ev.product})</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* Schedule Modal for direct rescheduling from calendar */}
      {scheduleTarget ? (
        <LeadScheduleModal
          kind={scheduleTarget.kind}
          value={scheduleTarget.kind === 'termin' ? scheduleTarget.lead.appointmentAt : scheduleTarget.lead.followUpAt}
          saving={savingSchedule}
          locked={false}
          leadName={scheduleTarget.lead.fullName || scheduleTarget.lead.name}
          onSave={handleSaveSchedule}
          onClose={() => {
            if (!savingSchedule) setScheduleTarget(null);
          }}
        />
      ) : null}
    </div>
  );
}

export function BeraterAcademy() {
  return (
    <div className="broker-page">
      <div className="broker-heading">
        <div>
          <div className="eyebrow">{L('Lernen', 'Learning')}</div>
          <h1>{L('Akademie', 'Academy')}</h1>
          <p className="lede">{L('Schulungen, Videos und Unterlagen für Ihren Bestand — in Kürze.', 'Training, videos and materials for your portfolio — coming soon.')}</p>
        </div>
      </div>
      <section className="broker-panel broker-coming-soon">
        <span className="broker-coming-soon-icon" aria-hidden="true">
          <GraduationCap size={28} strokeWidth={1.8} />
        </span>
        <em>Coming soon</em>
        <strong>{L('Akademie folgt in Kürze', 'Academy coming soon')}</strong>
        <p>{L('Dieser Bereich wird vorbereitet. Sobald Inhalte bereitstehen, finden Sie sie hier.', 'This section is being prepared. As soon as content is available, you will find it here.')}</p>
      </section>
    </div>
  );
}

export function BeraterSupport() {
  const { user } = useAuth();
  const { showToast } = useBroker();
  const [form, setForm] = useState({
    category: 'general',
    priority: 'normal',
    subject: '',
    message: '',
    phone: user?.phone || '',
    leadRef: '',
  });
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [openFaq, setOpenFaq] = useState(null);

  const faqs = [
    {
      q: L('Wie schnell antwortet der Support?', 'How quickly does support reply?'),
      a: L('Werktags in der Regel innerhalb eines Arbeitstages. Dringende Anfragen zu laufenden Terminen behandeln wir bevorzugt.', 'On weekdays, usually within one business day. We prioritise urgent requests about ongoing appointments.'),
    },
    {
      q: L('Lead ungültig oder falsch?', 'Lead invalid or incorrect?'),
      a: L('Reklamationen zu einzelnen Leads bitte direkt im Lead unter „Reklamation“ einreichen — inkl. Nachweis. Der Support hier ist für Portal, Konto und Abrechnung.', 'Please submit complaints about individual leads directly in the lead under “Complaint” — including proof. Support here is for the portal, your account and billing.'),
    },
    {
      q: L('Rechnung oder Paket', 'Invoice or package'),
      a: L('Unter Zahlungen finden Sie alle Ausgaben und Rechnungen. Für Korrekturen senden Sie uns die Rechnungsnummer mit.', 'Under Payments you will find all expenses and invoices. For corrections, please include the invoice number.'),
    },
  ];

  const company = user?.profile?.company || '';
  const customerNumber = user?.customerNumber || '';
  const display = displayName(user) || user?.email || '';

  function updateField(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSent(false);
  }

  async function addSupportFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    setSent(false);

    const room = SUPPORT_ATTACH_MAX - files.length;
    if (room <= 0) {
      setError(L('Maximal 3 Dateien.', 'Maximum 3 files.'));
      return;
    }

    const sliced = incoming.slice(0, room);
    try {
      const parsed = [];
      for (const file of sliced) {
        parsed.push(await readProofFile(file));
      }
      setFiles((prev) => [
        ...prev,
        ...parsed.filter(Boolean).map((item, index) => ({
          id: `${item.name}-${item.data.length}-${Date.now()}-${index}`,
          name: item.name,
          data: item.data,
          type: String(item.data.match(/^data:([^;]+)/)?.[1] || '').toLowerCase(),
        })),
      ]);
      setError(incoming.length > room
        ? L('Maximal 3 Dateien — überzählige wurden nicht hinzugefügt.', 'Maximum 3 files — extra files were not added.')
        : '');
    } catch (err) {
      setError(err.message || L('Datei konnte nicht gelesen werden.', 'The file could not be read.'));
    }
  }

  function removeSupportFile(id) {
    setFiles((prev) => prev.filter((file) => file.id !== id));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setSent(false);

    if (!form.subject.trim() || form.message.trim().length < 20) {
      setError(L('Bitte geben Sie einen Betreff und eine Nachricht mit mindestens 20 Zeichen an.', 'Please enter a subject and a message of at least 20 characters.'));
      return;
    }

    setSending(true);
    try {
      const session = readStoredSession();
      const response = await fetch(apiUrl('/api/contact'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({
          name: display,
          email: user?.email || '',
          phone: form.phone,
          company,
          customerNumber,
          userId: user?.id || '',
          category: form.category,
          priority: form.priority,
          subject: form.subject,
          message: form.message,
          leadRef: form.leadRef,
          pageUrl: typeof window !== 'undefined' ? window.location.href : '',
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
          attachments: files.map((file) => ({
            name: file.name,
            type: file.type,
            data: file.data,
          })),
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.error || L('Nachricht konnte nicht gesendet werden.', 'The message could not be sent.'));
      }

      setSent(true);
      setFiles([]);
      setForm((prev) => ({ ...prev, subject: '', message: '', leadRef: '' }));
      showToast(L('Ihre Nachricht wurde gesendet.', 'Your message has been sent.'));
    } catch (err) {
      setError(err.message || L('Ein Fehler ist aufgetreten. Bitte versuchen Sie es erneut.', 'An error occurred. Please try again.'));
    } finally {
      setSending(false);
    }
  }

  const messageLen = form.message.trim().length;

  return (
    <div className="broker-page broker-page--fill">
      <div className="broker-heading">
        <div>
          <div className="eyebrow">Support</div>
          <h1>{L('Hilfe & ', 'Help & ')}<em>{L('Kontakt', 'contact')}</em></h1>
          <p className="lede">{L('Fragen zum Bestand, zur Abrechnung oder zum Konto — wir antworten werktags.', 'Questions about your portfolio, billing or account — we reply on weekdays.')}</p>
        </div>
      </div>

      <div className="broker-support-layout">
        <section className="broker-panel broker-support-main">
          <div className="broker-panel-header">
            <div>
              <h2>{L('Nachricht an VANTARO', 'Message to VANTARO')}</h2>
              <p>{L('Anliegen beschreiben — wir erhalten Ihre Kontodaten automatisch.', 'Describe your request — we receive your account details automatically.')}</p>
            </div>
            <div className="broker-support-priority" role="radiogroup" aria-label={L('Priorität', 'Priority')}>
              <button
                type="button"
                role="radio"
                aria-checked={form.priority === 'normal'}
                className={form.priority === 'normal' ? 'is-active' : undefined}
                disabled={sending}
                onClick={() => updateField('priority', 'normal')}
              >
                {L('Normal', 'Normal')}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={form.priority === 'urgent'}
                className={`is-urgent${form.priority === 'urgent' ? ' is-active' : ''}`}
                disabled={sending}
                onClick={() => updateField('priority', 'urgent')}
              >
                <Flag size={14} />
                {L('Dringend', 'Urgent')}
              </button>
            </div>
          </div>
          <div className="broker-panel-body broker-support-body">
            {sent ? (
              <div className="broker-support-success" role="status">
                <span className="broker-support-success-icon" aria-hidden="true">
                  <CheckCircle2 size={22} />
                </span>
                <div>
                  <strong>{L('Anfrage gesendet', 'Request sent')}</strong>
                  <p>{L('Wir haben Ihre Nachricht erhalten und eine Bestätigung an ', 'We have received your message and sent a confirmation to ')}{user?.email}{L(' geschickt.', '.')}</p>
                </div>
              </div>
            ) : null}

            <form onSubmit={handleSubmit} className="broker-support-form">
              {error ? (
                <div className="broker-alert" role="alert">
                  <AlertCircle size={16} />
                  <span>{error}</span>
                </div>
              ) : null}

              <div className="broker-form-grid">
                <label className="is-full">
                  {L('Betreff', 'Subject')}
                  <input
                    value={form.subject}
                    onChange={(event) => updateField('subject', event.target.value)}
                    placeholder={L('z. B. Rechnung vom März oder Termin-Erinnerung', 'e.g. March invoice or appointment reminder')}
                    maxLength={140}
                    disabled={sending}
                    required
                  />
                </label>
                <label>
                  {L('Rückrufnummer', 'Callback number')}
                  <input
                    type="tel"
                    value={form.phone}
                    onChange={(event) => updateField('phone', event.target.value)}
                    placeholder={L('Optional', 'Optional')}
                    disabled={sending}
                  />
                </label>
                <label>
                  {L('Lead-Bezug', 'Related lead')}
                  <input
                    value={form.leadRef}
                    onChange={(event) => updateField('leadRef', event.target.value)}
                    placeholder={L('Name oder ID, optional', 'Name or ID, optional')}
                    disabled={sending}
                  />
                </label>
                <label className="is-full broker-support-message-field">
                  {L('Nachricht', 'Message')}
                  <textarea
                    className="broker-support-message"
                    value={form.message}
                    onChange={(event) => updateField('message', event.target.value)}
                    placeholder={L('Was ist passiert, was erwarten Sie, und seit wann besteht das Thema?', 'What happened, what do you expect, and since when has this been an issue?')}
                    rows={5}
                    maxLength={4000}
                    disabled={sending}
                    required
                  />
                  <span className="broker-support-meta">
                    <span className={`broker-support-count${messageLen < 20 ? ' is-short' : ''}`}>
                      {messageLen} / 4000 · {L('mindestens 20 Zeichen', 'at least 20 characters')}
                    </span>
                    <span>{L('Antwort an', 'Reply to')} {user?.email || L('Ihre Konto-E-Mail', 'your account e-mail')}</span>
                  </span>
                </label>
              </div>

              <div className="broker-support-footer">
                <div
                  className={`broker-support-upload${dragOver ? ' is-over' : ''}${files.length >= SUPPORT_ATTACH_MAX ? ' is-full' : ''}`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (!sending && files.length < SUPPORT_ATTACH_MAX) setDragOver(true);
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(false);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDragOver(false);
                    if (!sending) addSupportFiles(event.dataTransfer.files);
                  }}
                >
                  <label className="broker-support-drop">
                    <Paperclip size={16} aria-hidden="true" />
                    <span>
                      <strong>{L('Anhang hinzufügen', 'Add attachment')}{files.length ? ` (${files.length}/${SUPPORT_ATTACH_MAX})` : ''}</strong>
                      <small>{L('PDF, JPG, PNG, WebP · max. 3 · 1,2 MB je Datei', 'PDF, JPG, PNG, WebP · max. 3 · 1.2 MB per file')}</small>
                    </span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
                      multiple
                      disabled={sending || files.length >= SUPPORT_ATTACH_MAX}
                      onChange={(event) => {
                        addSupportFiles(event.target.files);
                        event.target.value = '';
                      }}
                    />
                  </label>
                </div>
                <button type="submit" className="btn btn-primary" disabled={sending}>
                  {sending ? L('Wird gesendet…', 'Sending…') : (
                    <>
                      <Send size={16} />
                      {L('Nachricht senden', 'Send message')}
                    </>
                  )}
                </button>
              </div>

              {files.length ? (
                <ul className="broker-support-files">
                  {files.map((file) => (
                    <li key={file.id}>
                      {file.type.startsWith('image/') ? (
                        <img src={file.data} alt="" />
                      ) : (
                        <span className="broker-support-file-icon" aria-hidden="true">
                          <FileCheck2 size={16} />
                        </span>
                      )}
                      <span title={file.name}>{file.name}</span>
                      <button
                        type="button"
                        onClick={() => removeSupportFile(file.id)}
                        disabled={sending}
                        aria-label={L(`${file.name} entfernen`, `Remove ${file.name}`)}
                      >
                        <X size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </form>
          </div>
        </section>

        <aside className="broker-support-aside">
          <section className="broker-panel">
            <div className="broker-panel-header">
              <div>
                <h2>{L('Erreichbarkeit', 'Availability')}</h2>
                <p>{L('Montag bis Freitag, außer Feiertage.', 'Monday to Friday, except public holidays.')}</p>
              </div>
            </div>
            <div className="broker-support-hours">
              <div className="broker-support-hours-item">
                <strong>{L('Zeiten', 'Hours')}</strong>
                <span>{L('09:00 – 17:00 Uhr', '09:00 – 17:00 (CET)')}</span>
              </div>
              <a className="broker-support-card" href="mailto:info@vantaro.io">
                <span className="broker-support-icon" aria-hidden="true">
                  <Mail size={18} />
                </span>
                <div>
                  <strong>{L('E-Mail', 'E-mail')}</strong>
                  <span>info@vantaro.io</span>
                </div>
              </a>
            </div>
          </section>

          <section className="broker-panel">
            <div className="broker-panel-header">
              <div>
                <h2>{L('Häufige Fragen', 'Frequently asked questions')}</h2>
              </div>
            </div>
            <div className="broker-faq-list">
              {faqs.map((item, index) => (
                <details key={item.q} className="broker-faq-item" open={openFaq === index}>
                  <summary
                    onClick={(event) => {
                      event.preventDefault();
                      setOpenFaq((current) => (current === index ? null : index));
                    }}
                  >
                    {item.q}
                  </summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

export function BeraterLeadDetail() {
  const { leadId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { showToast, leadStatuses, setLeadStatus } = useBroker();
  const [lead, setLead] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [draftStatus, setDraftStatus] = useState('');
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [outcomeOpen, setOutcomeOpen] = useState(false);
  const savingNotesRef = useRef(false);

  async function load() {
    const payload = await fetchLead(leadId);
    setLead(payload.lead);
    setNotes(payload.lead?.brokerNotes || '');
    setDraftStatus('');
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    load()
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [leadId]);

  async function saveNotes() {
    if (!lead || isComplaintBlockedLead(lead) || savingNotesRef.current) return;
    if (notes === (lead.brokerNotes || '')) return;
    savingNotesRef.current = true;
    setSaving(true);
    setError('');
    try {
      const payload = await updateLead(lead.id, { brokerNotes: notes });
      setLead((current) => ({ ...current, ...payload.lead, complaint: current?.complaint }));
      showToast(L('Notizen gespeichert.', 'Notes saved.'));
    } catch (err) {
      setError(err.message);
    } finally {
      savingNotesRef.current = false;
      setSaving(false);
    }
  }

  async function persistContact(statusId, times = {}) {
    const payload = await updateLead(lead.id, contactUpdatePayload(statusId, {
      followUpAt: times.followUpAt,
      appointmentAt: times.appointmentAt,
      closeOutcome: times.closeOutcome,
    }));
    setLead((current) => ({ ...current, ...payload.lead, complaint: current?.complaint }));
    setLeadStatus(lead.id, statusId);
    setDraftStatus('');
    return payload.lead;
  }

  async function handleStatusClick(statusId) {
    if (!lead || isComplaintBlockedLead(lead) || savingSchedule) return;
    if (statusId === 'wiedervorlage' || statusId === 'termin') {
      setDraftStatus(statusId);
      setScheduleOpen(true);
      return;
    }
    if (statusId === 'abgeschlossen') {
      setDraftStatus(statusId);
      setOutcomeOpen(true);
      return;
    }
    setSavingSchedule(true);
    setError('');
    try {
      await persistContact(statusId);
      showToast(L('Status gespeichert.', 'Status saved.'));
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingSchedule(false);
    }
  }

  async function saveSchedule(iso) {
    const statusId = draftStatus || pipelineStatusOf(lead, leadStatuses);
    if (statusId !== 'termin' && statusId !== 'wiedervorlage') return;
    setSavingSchedule(true);
    setError('');
    try {
      await persistContact(statusId, {
        followUpAt: statusId === 'wiedervorlage' ? iso : null,
        appointmentAt: statusId === 'termin' ? iso : null,
      });
      setScheduleOpen(false);
      showToast(
        statusId === 'termin'
          ? L('Termin gespeichert.', 'Appointment saved.')
          : L('Wiedervorlage gespeichert. Wir erinnern Sie per E-Mail.', 'Follow-up saved. We will remind you by e-mail.'),
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingSchedule(false);
    }
  }

  function closeScheduleModal() {
    if (savingSchedule) return;
    setScheduleOpen(false);
    if (lead && draftStatus && pipelineStatusOf(lead, leadStatuses) !== draftStatus) {
      setDraftStatus('');
    }
  }

  async function saveOutcome(outcomeId) {
    setSavingSchedule(true);
    setError('');
    try {
      await persistContact('abgeschlossen', { closeOutcome: outcomeId });
      setOutcomeOpen(false);
      showToast(
        outcomeId === 'erfolgreich'
          ? L('Lead als erfolgreich gespeichert.', 'Lead saved as successful.')
          : L('Lead als nicht erfolgreich gespeichert.', 'Lead saved as not successful.'),
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingSchedule(false);
    }
  }

  function closeOutcomeModal() {
    if (savingSchedule) return;
    setOutcomeOpen(false);
    if (lead && draftStatus && pipelineStatusOf(lead, leadStatuses) !== draftStatus) {
      setDraftStatus('');
    }
  }

  if (loading) {
    return <BootScreen caption={L('Lead wird geladen', 'Loading lead')} />;
  }

  if (!lead) {
    return <Navigate to="/dashboard/leads" replace />;
  }

  const view = withPipeline(lead, leadStatuses);
  const status = draftStatus || view.status;
  const scheduleKind = draftStatus === 'termin' || draftStatus === 'wiedervorlage'
    ? draftStatus
    : (view.status === 'termin' || view.status === 'wiedervorlage' ? view.status : 'wiedervorlage');
  const brief = leadBriefing(lead);
  const distance = formatDistance(lead.distanceKm);
  const phoneHref = lead.phone ? `tel:${String(lead.phone).replace(/\s/g, '')}` : '';
  const notesDirty = notes !== (lead.brokerNotes || '');
  const notesLocked = isComplaintBlockedLead(lead);
  const employment = lead.employmentStatus === 'sonstiges' && lead.employmentOther
    ? lead.employmentOther
    : employmentLabel(lead.employmentStatus);
  const outcome = closeOutcomeOf(lead);
  const energy = verticalOrInsurance(lead.vertical) === 'energy';
  const hasAddress = view.address !== '—';
  const mapsHref = energy && hasAddress
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(view.address)}`
    : '';
  const backTo = returnTo(location, isComplaintFlowLead(lead) ? '/dashboard/leads?ansicht=reklamiert' : '/dashboard/leads');
  const backLabel = returnLabel(backTo);

  return (
    <div className="broker-page">
      <button
        type="button"
        className="broker-back"
        onClick={() => navigate(backTo)}
      >
        <ArrowLeft size={16} />
        {backLabel}
      </button>

      {error ? <div className="broker-alert">{error}</div> : null}
      {isComplaintBlockedLead(lead) ? (
        <div className="broker-alert broker-alert--blocked">
          {creditedComplaintBeraterNote(lead.complaint) || L('Dieser Lead ist nach der Reklamation gesperrt.', 'This lead is locked following the complaint.')}
        </div>
      ) : null}

      <div className="broker-heading broker-detail-heading">
        <span className="broker-detail-avatar" aria-hidden="true">{leadInitials(lead)}</span>
        <div className="broker-detail-heading-main">
          <div className="eyebrow">{energy && lead.deliveryType === 'appointment' ? L('Ihr Termin', 'Your appointment') : L('Ihr Gespräch', 'Your conversation')}</div>
          <h1>{view.name || L('Ohne Namen', 'No name')}</h1>
          <p className="lede">
            {[energy ? view.product : '', hasAddress ? view.address : '', distance ? L(`${distance} entfernt`, `${distance} away`) : '']
              .filter(Boolean)
              .join(' · ') || L('Keine Adresse hinterlegt', 'No address provided')}
          </p>
        </div>
        <LeadStatusDropdown
          lead={view}
          status={status}
          disabled={notesLocked || savingSchedule}
          saving={savingSchedule}
          onSelectStatus={handleStatusClick}
        />
      </div>

      <div className="broker-detail-actions">
        {phoneHref ? (
          <CopyableAction value={lead.phone} label={L('Telefonnummer', 'Phone number')} onCopied={showToast}>
            <a className="btn btn-primary" href={phoneHref}>
              <Phone size={16} aria-hidden="true" />
              {L('Anrufen', 'Call')}
            </a>
          </CopyableAction>
        ) : (
          <span className="broker-detail-action-missing">{L('Keine Telefonnummer', 'No phone number')}</span>
        )}
        {lead.email ? (
          <CopyableAction value={lead.email} label={L('E-Mail-Adresse', 'E-mail address')} onCopied={showToast}>
            <a className="btn btn-outline" href={`mailto:${lead.email}`}>
              <Mail size={16} aria-hidden="true" />
              {L('E-Mail schreiben', 'Write e-mail')}
            </a>
          </CopyableAction>
        ) : null}
        {mapsHref ? (
          <CopyableAction value={view.address} label={L('Adresse', 'Address')} onCopied={showToast}>
            <a className="btn btn-outline" href={mapsHref} target="_blank" rel="noreferrer">
              <MapPin size={16} aria-hidden="true" />
              {L('Navigation', 'Directions')}
            </a>
          </CopyableAction>
        ) : null}
      </div>

      <div className="broker-detail-grid">
        <div className="broker-detail-sections">
          {energy ? (
            <EnergyLeadFacts lead={lead} />
          ) : (
            <>
              <section className="broker-panel broker-detail-section">
                <div className="broker-detail-section-head">
                  <span className="broker-detail-section-icon" aria-hidden="true">
                    <User size={18} />
                  </span>
                  <div>
                    <h2>{L('Zur Person', 'About the person')}</h2>
                    <p>{L('Alter und berufliche Situation', 'Age and occupation')}</p>
                  </div>
                </div>
                <div className="broker-detail-facts">
                  <DetailFact label={L('Alter', 'Age')}>
                    {brief.age || null}
                  </DetailFact>
                  <DetailFact label={L('Geburtsdatum', 'Date of birth')}>
                    {formatLeadDate(lead.dateOfBirth) !== '—' ? formatLeadDate(lead.dateOfBirth) : null}
                  </DetailFact>
                  <DetailFact label={L('Beruf / Situation', 'Occupation / situation')} wide>
                    {employment || null}
                  </DetailFact>
                </div>
              </section>

              <section className="broker-panel broker-detail-section">
                <div className="broker-detail-section-head">
                  <span className="broker-detail-section-icon" aria-hidden="true">
                    <Shield size={18} />
                  </span>
                  <div>
                    <h2>{L('Versicherung & Anliegen', 'Insurance & needs')}</h2>
                    <p>{L('Worum es im Gespräch geht', 'What the conversation is about')}</p>
                  </div>
                </div>
                <div className="broker-detail-facts">
                  <DetailFact label={L('Anliegen', 'Needs')} wide>
                    {brief.concerns || listLabels(lead.mainConcerns, 'concern')}
                  </DetailFact>
                  <DetailFact label={L('Aktuelle Gesellschaft', 'Current insurer')}>
                    {brief.insurer}
                  </DetailFact>
                  <DetailFact label={L('Beitrag / Monat', 'Premium / month')}>
                    {brief.premium}
                  </DetailFact>
                  <DetailFact label={L('Versicherungsstatus', 'Insurance status')}>
                    {brief.insurance}
                  </DetailFact>
                  <DetailFact label={L('Personenkreis', 'Persons covered')}>
                    {brief.coverage}
                  </DetailFact>
                  <DetailFact label={L('Produkt', 'Product')} wide>
                    {view.product}
                  </DetailFact>
                </div>
              </section>
            </>
          )}

          {!energy || lead.notes ? (
            <section className="broker-panel broker-detail-section">
              <div className="broker-detail-section-head">
                <span className="broker-detail-section-icon" aria-hidden="true">
                  <FileText size={18} />
                </span>
                <div>
                  <h2>{L('Hinweis zum Lead', 'Note on the lead')}</h2>
                  <p>{L('Vom Bestand — vor dem Anruf lesen', 'From the original record — read before calling')}</p>
                </div>
              </div>
              <div className="broker-detail-facts">
                <DetailFact label={L('Hinweis', 'Note')} wide>
                  {lead.notes || null}
                </DetailFact>
              </div>
            </section>
          ) : null}
        </div>

        <aside className={`broker-panel broker-detail-side${energy ? ' broker-detail-side--flow' : ''}`}>
          <PartnerLeadActions
            lead={lead}
            onChange={(next) => setLead((current) => ({ ...current, ...next, complaint: current?.complaint }))}
          />

          {view.status === 'termin' ? (
            <LeadScheduleSummary
              kind="termin"
              value={lead.appointmentAt}
              locked={notesLocked}
              onEdit={() => {
                setDraftStatus('termin');
                setScheduleOpen(true);
              }}
            />
          ) : null}

          {view.status === 'wiedervorlage' ? (
            <LeadScheduleSummary
              kind="wiedervorlage"
              value={lead.followUpAt}
              locked={notesLocked}
              onEdit={() => {
                setDraftStatus('wiedervorlage');
                setScheduleOpen(true);
              }}
            />
          ) : null}

          {view.status === 'abgeschlossen' ? (
            <div className={`broker-detail-side-block broker-detail-schedule-summary${outcome ? ' is-active' : ''}`}>
              <div className="broker-detail-wiedervorlage-head">
                <span className="broker-detail-wiedervorlage-icon" aria-hidden="true">
                  {outcome === 'fehlgeschlagen' ? <CircleX size={18} /> : <CircleCheck size={18} />}
                </span>
                <div>
                  <h3>{L('Abschluss', 'Closed deal')}</h3>
                  <p>
                    {outcome
                      ? closeOutcomeLabel(outcome)
                      : L('Bitte wählen, ob der Lead Kunde wurde oder nicht.', 'Please choose whether the lead became a customer or not.')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-outline broker-calendar-save"
                disabled={notesLocked || savingSchedule}
                onClick={() => {
                  setDraftStatus('abgeschlossen');
                  setOutcomeOpen(true);
                }}
              >
                {outcome ? L('Ergebnis ändern', 'Change outcome') : L('Ergebnis wählen', 'Choose outcome')}
              </button>
            </div>
          ) : null}

          <div className="broker-detail-side-block">
            <div className="broker-detail-section-head">
              <span className="broker-detail-section-icon" aria-hidden="true">
                <StickyNote size={18} />
              </span>
              <div>
                <h2>{L('Ihre Notizen', 'Your notes')}</h2>
                <p>{L('Zum Gespräch — nicht die Reklamation', 'About the conversation — not the complaint')}</p>
              </div>
            </div>
            <textarea
              className="broker-detail-notes"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={L('z. B. Rückruf vereinbart, offene Fragen…', 'e.g. callback arranged, open questions…')}
              rows={5}
              disabled={saving || notesLocked}
            />
            <div className="broker-detail-notes-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={saveNotes}
                disabled={saving || notesLocked || !notesDirty}
              >
                <Save size={16} aria-hidden="true" />
                {saving ? L('Wird gespeichert…', 'Saving…') : L('Notiz speichern', 'Save note')}
              </button>
            </div>
            <p className="broker-detail-notes-hint">
              {notesLocked
                ? L('Dieser Lead ist nach der Reklamation gesperrt und kann nicht mehr bearbeitet werden.', 'This lead is locked following the complaint and can no longer be edited.')
                : L('Persönliche Gesprächsnotiz zu diesem Lead. Eine Reklamation senden Sie darunter extra.', 'Personal conversation note for this lead. Submit a complaint separately below.')}
            </p>
          </div>

          <LeadReportPanel
            lead={lead}
            notes={notes}
            contactStatus={status}
            onReported={() => {
              load().catch((err) => setError(err.message));
              showToast(L('Reklamation gesendet. Der Lead liegt jetzt unter „Reklamiert“.', 'Complaint sent. The lead is now under “Under complaint”.'));
            }}
          />
        </aside>
      </div>
      {scheduleOpen ? (
        <LeadScheduleModal
          kind={scheduleKind}
          value={scheduleKind === 'termin' ? lead.appointmentAt : lead.followUpAt}
          saving={savingSchedule}
          locked={notesLocked}
          leadName={lead.fullName}
          onSave={saveSchedule}
          onClose={closeScheduleModal}
        />
      ) : null}
      {outcomeOpen ? (
        <LeadCloseOutcomeModal
          leadName={lead.fullName}
          value={outcome}
          saving={savingSchedule}
          onSave={saveOutcome}
          onClose={closeOutcomeModal}
        />
      ) : null}
    </div>
  );
}

export function BeraterPayments() {
  const location = useLocation();
  const navigate = useNavigate();
  const { activePackageId, selectPackage, activePackage } = useBroker();
  const [qtyByPackage, setQtyByPackage] = useState({});
  const [payments, setPayments] = useState([]);
  const [discounts, setDiscounts] = useState({ standing: null, oneTimes: [] });
  const [oneTimePick, setOneTimePick] = useState({ id: '', key: '' });
  const [leadsUsed, setLeadsUsed] = useState(0);
  const [checkout, setCheckout] = useState(null);
  const [paying, setPaying] = useState(false);
  // Back from the bank page restores this page from the browser cache with "paying" still set.
  const unlockCheckout = useCallback(() => setPaying(false), []);
  useBackForwardCacheRestore(unlockCheckout);
  const [syncingId, setSyncingId] = useState('');
  const [invoiceBusyId, setInvoiceBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function loadBilling() {
    const [leadPayload, paymentPayload, discountPayload] = await Promise.all([
      fetchMyLeads(),
      fetchMyPayments().catch(() => ({ payments: [] })),
      fetchMyDiscounts().catch(() => ({ standing: null, oneTimes: [] })),
    ]);
    setLeadsUsed((leadPayload.leads || []).length);
    setPayments(paymentPayload.payments || []);
    setDiscounts({
      standing: discountPayload.standing || null,
      oneTimes: discountPayload.oneTimes || [],
    });
  }

  useEffect(() => {
    let active = true;
    loadBilling().catch(() => {
      if (active) setLeadsUsed(0);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const payment = params.get('payment');
    if (!payment) return;

    if (payment === 'success') {
      setNotice(L('Zahlung erfolgreich. Ihre Lead-Anforderung wurde angelegt.', 'Payment successful. Your lead request has been created.'));
      setError('');
    } else if (payment === 'failed') {
      setError(params.get('error') || L('Zahlung fehlgeschlagen oder abgebrochen.', 'Payment failed or was cancelled.'));
      setNotice('');
    } else if (payment === 'pending') {
      setNotice(L('Zahlung noch nicht abgeschlossen. Der Status wird aktualisiert, sobald die Bank bestätigt.', 'Payment not yet completed. The status will be updated as soon as the bank confirms.'));
      setError('');
    }

    loadBilling().catch(() => {});
    navigate('/dashboard/paket', { replace: true });
  }, [location.search, navigate]);

  const minLeads = 10;
  const leadStep = 5;

  const getQty = (packageId) => {
    const raw = qtyByPackage[packageId];
    if (raw == null) return minLeads;
    return Math.max(minLeads, raw);
  };

  const leadQuota = payments
    .filter((entry) => entry.status === 'paid')
    .reduce((sum, entry) => sum + (entry.leadCount || 0), 0);
  const leadsRemaining = Math.max(0, leadQuota - leadsUsed);
  const checkoutPkg = checkout ? packageById(checkout.packageId) : null;
  const checkoutQty = checkout?.qty || minLeads;
  const checkoutList = checkoutPkg ? packTotalCents(checkoutPkg, checkoutQty) : 0;
  const checkoutOffers = checkoutPkg
    ? visibleOneTimeOffers(matchingOneTimes(discounts.oneTimes, checkoutPkg.id), oneTimePick, checkoutPkg.id)
    : [];
  const checkoutUseId = oneTimePickFor(checkoutPkg?.id, oneTimePick);
  const checkoutQuote = checkoutPkg
    ? quoteForPackage(checkoutList, checkoutQty, checkoutPkg.id, discounts, null, checkoutUseId)
    : null;
  const checkoutNet = checkoutQuote?.netCents ?? checkoutList;

  const setQty = (packageId, next) => {
    const parsed = Math.round(Number(next) / leadStep) * leadStep;
    const value = Math.max(minLeads, parsed || minLeads);
    setQtyByPackage((prev) => ({ ...prev, [packageId]: value }));
  };

  const confirmPay = async () => {
    if (!checkoutPkg || paying || !checkout?.acceptedTerms) return;
    setPaying(true);
    setError('');
    setNotice('');
    try {
      const result = await checkoutLeadPackage({
        packageId: checkoutPkg.id,
        requestedCount: checkoutQty,
        browser: collectBrowserPaymentMeta(),
        useOneTimeId: checkoutUseId || undefined,
        acceptedTerms: true,
      });
      selectPackage(checkoutPkg.id);
      if (result.redirectUrl) {
        window.location.assign(result.redirectUrl);
        return;
      }
      throw new Error(L('Zahlungsseite der Bank konnte nicht geöffnet werden.', 'The bank payment page could not be opened.'));
    } catch (err) {
      setError(err.message);
      setPaying(false);
    }
  };

  const handleSyncPending = async (paymentId) => {
    if (!paymentId || syncingId) return;
    setSyncingId(paymentId);
    setError('');
    try {
      const result = await syncMyPayment(paymentId);
      await loadBilling();
      if (result.outcome === 'paid') {
        setNotice(L('Zahlung bestätigt. Ihre Lead-Anforderung wurde angelegt.', 'Payment confirmed. Your lead request has been created.'));
      } else if (result.outcome === 'failed') {
        setError(L('Zahlung wurde von der Bank abgelehnt oder abgebrochen.', 'The payment was declined by the bank or cancelled.'));
      } else {
        setNotice(L('Zahlung ist bei der Bank noch offen. Bitte später erneut prüfen.', 'The payment is still pending at the bank. Please check again later.'));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSyncingId('');
    }
  };

  const runInvoiceAction = async (paymentId, action) => {
    if (!paymentId || invoiceBusyId) return;
    setInvoiceBusyId(paymentId);
    setError('');
    try {
      await action(paymentId);
    } catch (err) {
      setError(err.message || L('Rechnung konnte nicht geladen werden.', 'The invoice could not be loaded.'));
    } finally {
      setInvoiceBusyId('');
    }
  };

  return (
    <div className="broker-page">
      {/* Header */}
      <div className="broker-heading broker-billing-heading">
        <div>
          <div className="eyebrow">{L('Abrechnung', 'Billing')}</div>
          <h1>{L('Pakete & Guthaben', 'Packages & balance')}</h1>
          <p className="lede">
            {L('Laden Sie Ihr Lead-Kontingent nach Bedarf auf. Die Zahlung erfolgt über die ProCredit Bank.', 'Top up your lead quota as needed. Payment is processed by ProCredit Bank.')}
          </p>
        </div>
      </div>

      {/* Unified Compact Status Bar */}
      <div className="broker-panel broker-simple-status-bar">
        <div className="broker-status-stat">
          <span className="broker-stat-label">{L('Verfügbares Kontingent', 'Available quota')}</span>
          <div className="broker-stat-val">
            <strong>{L(`${leadsRemaining} Leads`, `${leadsRemaining} ${leadsRemaining === 1 ? 'lead' : 'leads'}`)}</strong>
            <small>{L(`(${leadsUsed} zugewiesen von ${leadQuota} gebucht)`, `(${leadsUsed} assigned of ${leadQuota} booked)`)}</small>
          </div>
        </div>
        <div className="broker-status-divider" />
        <div className="broker-status-stat">
          <span className="broker-stat-label">{L('Aktives Paket', 'Active package')}</span>
          <div className="broker-stat-val">
            <strong>{activePackage?.label || L('Kein Paket gewählt', 'No package selected')}</strong>
          </div>
        </div>
        <div className="broker-status-divider" />
        <div className="broker-status-stat broker-status-stat--link">
          <span className="broker-stat-label">{L('Rechnungsadresse', 'Billing address')}</span>
          <Link to="/dashboard/unternehmen" state={{ from: '/dashboard/paket' }} className="broker-status-action">
            <Building2 size={15} aria-hidden="true" />
            <span>{L('Bearbeiten', 'Edit')}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </div>
      </div>

      {notice ? (
        <div className="broker-alert broker-alert--ok">
          <CheckCircle2 size={16} />
          <span>{notice}</span>
        </div>
      ) : null}
      {error ? (
        <div className="broker-alert">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      ) : null}

      {/* Clean 2-Card Package Grid */}
      <div className="broker-simple-packages">
        {PACKAGES.map((pkg) => {
          const active = activePackageId === pkg.id;
          const qty = getQty(pkg.id);
          const net = packTotalCents(pkg, qty);
          const offers = visibleOneTimeOffers(matchingOneTimes(discounts.oneTimes, pkg.id), oneTimePick, pkg.id);
          const selectedOffer = oneTimePickFor(pkg.id, oneTimePick);
          const quote = quoteForPackage(net, qty, pkg.id, discounts, null, selectedOffer);
          const units = shopPriceUnits(quote, qty, pkg.packCents);
          const discounted = quote.discountCents > 0;

          return (
            <article
              key={pkg.id}
              className={`broker-panel broker-simple-pkg-card${pkg.featured ? ' is-featured' : ''}`}
            >
              <div className="broker-simple-pkg-header">
                <div>
                  <span className="broker-simple-scope-tag">
                    {pkg.scope === 'regional' ? L('Regional', 'Regional') : L('Deutschlandweit', 'Germany-wide')}
                  </span>
                  <h3>{pkg.title}</h3>
                </div>
                <div className="broker-simple-price-box">
                  {/* Total for the selected quantity; updates with the stepper. */}
                  {discounted ? <s>{formatEuroExact(quote.listCents)}</s> : null}
                  <strong>{formatEuroExact(quote.netCents)}</strong>
                  <small>{L(`für ${qty} Leads`, `for ${qty} leads`)} · {formatEuroExact(units.netUnit)} / {L('Lead', 'lead')}</small>
                  {quote.standing ? (
                    <em className="broker-disc-badge">
                      {L('Ihre Konditionen', 'Your terms')}
                      {quote.standing.discount?.expiresAt
                        ? ` · ${remainingTimeLabel(quote.standing.discount.expiresAt)}`
                        : ''}
                    </em>
                  ) : null}
                </div>
              </div>

              <p className="broker-simple-desc">{pkg.description}</p>
              <OneTimeDiscountOffer
                offers={offers}
                selectedId={selectedOffer}
                onChange={(id) => setOneTimePick(id ? { id, key: pkg.id } : { id: '', key: '' })}
                unitLabel={L('Lead', 'lead')}
              />

              <div className="broker-simple-stepper-row">
                <span className="broker-simple-row-label">{L('Lead-Menge (ab 10)', 'Number of leads (min. 10)')}</span>
                <div className="broker-qty-controls">
                  <button
                    type="button"
                    onClick={() => setQty(pkg.id, qty - leadStep)}
                    disabled={qty <= minLeads}
                    aria-label={L('Weniger', 'Fewer')}
                  >
                    −
                  </button>
                  <input
                    type="number"
                    min={minLeads}
                    step={leadStep}
                    value={qty}
                    onChange={(event) => setQty(pkg.id, event.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setQty(pkg.id, qty + leadStep)}
                    aria-label={L('Mehr', 'More')}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="broker-simple-sum-row">
                <span>{L('Gesamt', 'Total')} ({qty} × {formatEuroExact(pkg.packCents)}, {L('nicht im Inland steuerbare Leistung, ohne MwSt.', 'service not taxable in Germany, excl. VAT')})</span>
                <strong>
                  {discounted ? <s>{formatEuroExact(quote.listCents)}</s> : null}
                  {discounted ? ' ' : null}
                  {formatEuroExact(quote.netCents)}
                </strong>
              </div>

              <div className="broker-simple-btn-group">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={paying}
                  onClick={() => {
                    setError('');
                    setNotice('');
                    setCheckout({ packageId: pkg.id, qty });
                  }}
                >
                  <CreditCard size={15} /> {L('Leads buchen', 'Book leads')}
                </button>
                {!active ? (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => selectPackage(pkg.id)}
                  >
                    {L('Als Standard merken', 'Set as default')}
                  </button>
                ) : (
                  <span className="broker-simple-active-badge">
                    <Check size={13} /> {L('Aktiver Standard', 'Active default')}
                  </span>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {/* Confirm → redirect to ProCredit Hosted Payment Page */}
      {checkoutPkg ? (
        <CheckoutConfirmModal
          productLabel={checkoutPkg.label}
          productTitle={checkoutPkg.title}
          quantity={checkoutQty}
          unitPlural={L('Leads', 'leads')}
          listCents={checkoutQuote?.listCents ?? checkoutList}
          netCents={checkoutNet}
          discountLines={checkoutQuote?.lines || []}
          offers={(
            <OneTimeDiscountOffer
              offers={checkoutOffers}
              selectedId={checkoutUseId}
              onChange={(id) => setOneTimePick(id ? { id, key: checkoutPkg.id } : { id: '', key: '' })}
              unitLabel={L('Lead', 'lead')}
              compact
            />
          )}
          acceptedTerms={Boolean(checkout?.acceptedTerms)}
          onAcceptedTermsChange={(acceptedTerms) => setCheckout((prev) => (prev ? { ...prev, acceptedTerms } : prev))}
          error={error}
          paying={paying}
          onCancel={() => setCheckout(null)}
          onConfirm={confirmPay}
        />
      ) : null}

      {/* Invoices List */}
      <section className="broker-panel broker-invoice-panel">
        <div className="broker-panel-header">
          <div>
            <h2>{L('Rechnungen', 'Invoices')}</h2>
            <p>{L('Übersicht Ihrer bisherigen Zahlungen', 'Overview of your previous payments')}</p>
          </div>
          <Link to="/dashboard/zahlung" state={{ from: '/dashboard/paket' }} className="broker-pipeline-open">
            <span>{L('Alle Zahlungen', 'All payments')}</span>
            <ArrowRight size={14} strokeWidth={2.25} aria-hidden="true" />
          </Link>
        </div>

        {payments.length ? (
          <div className="broker-invoice-table-wrap">
            <table className="broker-invoice-table">
              <thead>
                <tr>
                  <th>{L('Rechnung', 'Invoice')}</th>
                  <th>{L('Datum', 'Date')}</th>
                  <th>{L('Paket', 'Package')}</th>
                  <th>{L('Zahlung', 'Payment')}</th>
                  <th>{L('Status', 'Status')}</th>
                  <th style={{ textAlign: 'right' }}>{L('Betrag', 'Amount')}</th>
                  <th className="broker-invoice-actions-col">{L('Aktion', 'Action')}</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((invoice) => (
                  <tr key={invoice.id}>
                    <td>
                      <button
                        type="button"
                        className="broker-invoice-id"
                        disabled={Boolean(invoiceBusyId)}
                        onClick={() => runInvoiceAction(invoice.id, openPaymentInvoice)}
                      >
                        <FileText size={14} />
                        {invoice.invoiceNumber}
                      </button>
                    </td>
                    <td>{formatDateTime(invoice.paidAt || invoice.createdAt)}</td>
                    <td>
                      <strong>{invoice.packageLabel}</strong>
                      <small>{L(`${invoice.leadCount} Leads`, `${invoice.leadCount} leads`)}</small>
                    </td>
                    <td>
                      <span>{formatCardMask(invoice)}</span>
                    </td>
                    <td>
                      <span className={`broker-invoice-status ${invoice.status === 'paid' ? 'is-paid' : 'is-unpaid'}`}>
                        {invoice.status === 'paid' ? L('Bezahlt', 'Paid') : paymentStatusLabel(invoice.status)}
                      </span>
                      {invoice.status === 'pending' ? (
                        <button
                          type="button"
                          className="broker-text-btn"
                          style={{ display: 'block', marginTop: 6 }}
                          disabled={Boolean(syncingId)}
                          onClick={() => handleSyncPending(invoice.id)}
                        >
                          {syncingId === invoice.id ? L('Prüfe…', 'Checking…') : L('Status prüfen', 'Check status')}
                        </button>
                      ) : null}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <strong className="broker-inv-amount">{formatEuroExact(invoice.netCents || invoice.grossCents)}</strong>
                      {invoice.discountCents > 0 ? (
                        <small>{L('inkl. Rabatt', 'incl. discount')} · {formatEuroExact(invoice.listCents)}</small>
                      ) : null}
                    </td>
                    <td>
                      <div className="broker-invoice-actions">
                        <button
                          type="button"
                          className="broker-invoice-action"
                          title={L('Rechnung öffnen', 'Open invoice')}
                          aria-label={L(`Rechnung ${invoice.invoiceNumber} öffnen`, `Open invoice ${invoice.invoiceNumber}`)}
                          disabled={Boolean(invoiceBusyId)}
                          onClick={() => runInvoiceAction(invoice.id, openPaymentInvoice)}
                        >
                          <FileText size={15} />
                        </button>
                        <button
                          type="button"
                          className="broker-invoice-action"
                          title={L('Rechnung herunterladen', 'Download invoice')}
                          aria-label={L(`Rechnung ${invoice.invoiceNumber} herunterladen`, `Download invoice ${invoice.invoiceNumber}`)}
                          disabled={Boolean(invoiceBusyId)}
                          onClick={() => runInvoiceAction(invoice.id, downloadPaymentInvoice)}
                        >
                          <Download size={15} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="broker-empty">
            <p>{L('Noch keine Rechnungen vorhanden.', 'No invoices yet.')}</p>
          </div>
        )}
      </section>
    </div>
  );
}

function useHashScroll() {
  const location = useLocation();

  useEffect(() => {
    const id = location.hash.replace('#', '');
    if (!id) return undefined;
    const timer = window.setTimeout(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [location.hash]);

  return location.hash.replace('#', '');
}

function ProfileNav({ active }) {
  const { user, logout } = useAuth();
  const gaps = accountSetupGaps(user);
  const countFor = (id) => gaps.filter((gap) => gap.nav === id).length;
  const hrefFor = (id, fallback) => gaps.find((gap) => gap.nav === id)?.to || fallback;
  const links = [
    { id: 'profil', to: hrefFor('profil', '/dashboard/profil'), label: L('Profil', 'Profile'), icon: User },
    { id: 'unternehmen', to: hrefFor('unternehmen', '/dashboard/unternehmen'), label: L('Unternehmen', 'Company'), icon: Building2 },
    { id: 'sicherheit', to: '/dashboard/sicherheit', label: L('Sicherheit', 'Security'), icon: Shield },
    { id: 'einstellungen', to: '/dashboard/einstellungen', label: L('Einstellungen', 'Settings'), icon: Settings },
  ];

  return (
    <nav className="broker-profile-nav" aria-label={L('Einstellungen', 'Settings')}>
      {links.map((link) => {
        const Icon = link.icon;
        const count = countFor(link.id);
        return (
          <Link
            key={link.id}
            to={link.to}
            className={active === link.id ? 'is-active' : undefined}
          >
            <Icon size={16} strokeWidth={2} />
            {link.label}
            {count > 0 ? (
              <span className="broker-setup-count" aria-label={L(`${count} Angaben fehlen`, `${count} ${count === 1 ? 'detail' : 'details'} missing`)}>{count}</span>
            ) : null}
          </Link>
        );
      })}
      <button
        type="button"
        className="broker-profile-nav__logout"
        onClick={() => logout()}
      >
        <LogOut size={16} strokeWidth={2} />
        {L('Abmelden', 'Log out')}
      </button>
      <ThemeMode variant="nav" />
    </nav>
  );
}

function SettingsShell({ active, title, lede, children, backButton }) {
  return (
    <div className="broker-page broker-page--settings">
      {backButton}
      <div className="broker-heading broker-heading--settings">
        <div>
          <div className="eyebrow">{L('Konto & Einstellungen', 'Account & settings')}</div>
          <h1>{title}</h1>
          <p className="lede">{lede}</p>
        </div>
      </div>
      <div className="broker-settings-layout">
        <ProfileNav active={active} />
        <div className="broker-settings-main">{children}</div>
      </div>
    </div>
  );
}

function personalForm(user) {
  return {
    firstName: user?.firstName || '',
    lastName: user?.lastName || '',
    phone: user?.phone || '',
    avatarUrl: user?.avatarUrl || '',
  };
}

function companyForm(user) {
  const business = user?.profile?.businessAddress || {};
  return {
    company: user?.profile?.company || '',
    legalForm: user?.profile?.legalForm || '',
    businessStreet: business.street || '',
    businessZip: business.zip || '',
    businessCity: business.city || '',
    billingSame: true,
    website: user?.profile?.website || '',
  };
}

const LEGAL_FORM_META = {
  GmbH: L('Gesellschaft mit beschränkter Haftung', 'Limited liability company'),
  'UG (haftungsbeschränkt)': L('Unternehmergesellschaft', 'Mini limited liability company'),
  AG: L('Aktiengesellschaft', 'Stock corporation'),
  'e.K.': L('Eingetragener Kaufmann / Kauffrau', 'Registered sole trader'),
  GbR: L('Gesellschaft bürgerlichen Rechts', 'Civil-law partnership'),
  OHG: L('Offene Handelsgesellschaft', 'General partnership'),
  KG: L('Kommanditgesellschaft', 'Limited partnership'),
  PartG: L('Partnerschaftsgesellschaft', 'Professional partnership'),
  'Freiberufler / Einzelunternehmen': L('Selbstständig ohne Gesellschaft', 'Self-employed without a company'),
  Sonstige: L('Andere Rechtsform', 'Other legal form'),
};

function FieldLabel({ children, required = false }) {
  return (
    <span className="broker-field-caption">
      {children}
      {required ? <span className="broker-req" aria-hidden="true"> *</span> : null}
    </span>
  );
}

function LegalFormSelect({ value, onChange, disabled, required }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const selected = LEGAL_FORMS.includes(value) ? value : '';

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div
      className={`broker-legal-select${open ? ' is-open' : ''}${selected ? ' has-value' : ''}`}
      ref={rootRef}
    >
      <button
        type="button"
        className="broker-legal-select__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="broker-legal-select__value">
          {selected ? (
            <>
              <strong>{selected}</strong>
              <small>{LEGAL_FORM_META[selected]}</small>
            </>
          ) : (
            <span className="broker-legal-select__placeholder">{L('Bitte wählen', 'Please choose')}</span>
          )}
        </span>
        <ChevronDown size={18} strokeWidth={2} aria-hidden="true" />
      </button>

      {open ? (
        <ul className="broker-legal-select__menu" role="listbox" aria-label={L('Rechtsform', 'Legal form')}>
          {LEGAL_FORMS.map((formName) => {
            const isActive = formName === selected;
            return (
              <li key={formName} role="option" aria-selected={isActive}>
                <button
                  type="button"
                  className={isActive ? 'is-active' : undefined}
                  onClick={() => {
                    onChange(formName);
                    setOpen(false);
                  }}
                >
                  <span>
                    <strong>{formName}</strong>
                    <small>{LEGAL_FORM_META[formName]}</small>
                  </span>
                  {isActive ? <Check size={16} strokeWidth={2.5} aria-hidden="true" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function PasswordToggle({ show, onToggle }) {
  return (
    <button
      type="button"
      className="password-toggle"
      onClick={onToggle}
      aria-label={show ? L('Passwort verbergen', 'Hide password') : L('Passwort anzeigen', 'Show password')}
    >
      {show ? <EyeOff size={18} strokeWidth={2} /> : <Eye size={18} strokeWidth={2} />}
    </button>
  );
}

function ChangePasswordModal({ open, onClose }) {
  const { changePassword } = useAuth();
  const { showToast } = useBroker();
  const [currentPassword, setCurrentPassword] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    setCurrentPassword('');
    setPassword('');
    setConfirmPassword('');
    setError('');
    setShowCurrent(false);
    setShowNew(false);
    setShowConfirm(false);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open) return null;

  const fillGenerated = () => {
    const next = generatePassword();
    setPassword(next);
    setConfirmPassword(next);
    setShowNew(true);
    setShowConfirm(true);
    setError('');
  };

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (!currentPassword) {
      setError(L('Bitte geben Sie Ihr aktuelles Passwort ein.', 'Please enter your current password.'));
      return;
    }
    const passwordError = validatePassword(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }
    if (password !== confirmPassword) {
      setError(L('Die Passwörter stimmen nicht überein.', 'The passwords do not match.'));
      return;
    }
    setSaving(true);
    try {
      await changePassword({ currentPassword, password });
      showToast(L('Passwort wurde geändert', 'Password changed'));
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="broker-modal" role="dialog" aria-modal="true" aria-labelledby="pw-modal-title">
      <button type="button" className="broker-modal__backdrop" aria-label={L('Schließen', 'Close')} onClick={onClose} />
      <form className="broker-modal__panel broker-pw-modal" onSubmit={submit}>
        <div className="broker-pw-modal__head">
          <div>
            <h2 id="pw-modal-title">{L('Passwort ändern', 'Change password')}</h2>
            <p>{L('Geben Sie Ihr aktuelles Passwort ein und wählen Sie ein neues.', 'Enter your current password and choose a new one.')}</p>
          </div>
          <button type="button" className="broker-pw-modal__close" onClick={onClose} aria-label={L('Schließen', 'Close')}>
            <X size={18} strokeWidth={2} />
          </button>
        </div>

        <div className="broker-pw-modal__body">
          {error ? <div className="broker-alert">{error}</div> : null}

          <label className="broker-pw-field">
            <span>{L('Aktuelles Passwort', 'Current password')}</span>
            <div className="password-input-wrapper">
              <input
                type={showCurrent ? 'text' : 'password'}
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                autoComplete="current-password"
                disabled={saving}
                required
              />
              <PasswordToggle show={showCurrent} onToggle={() => setShowCurrent((value) => !value)} />
            </div>
          </label>

          <label className="broker-pw-field">
            <span>{L('Neues Passwort', 'New password')}</span>
            <div className="password-input-wrapper has-actions">
              <input
                type={showNew ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="new-password"
                disabled={saving}
                required
              />
              <div className="password-input-actions">
                <button
                  type="button"
                  className="password-action"
                  onClick={fillGenerated}
                  disabled={saving}
                  aria-label={L('Passwort generieren', 'Generate password')}
                  title={L('Passwort generieren', 'Generate password')}
                >
                  <Wand2 size={18} strokeWidth={2} />
                </button>
                <PasswordToggle show={showNew} onToggle={() => setShowNew((value) => !value)} />
              </div>
            </div>
            <small className="broker-pw-hint">{L('Mindestens 8 Zeichen.', 'At least 8 characters.')}</small>
          </label>

          <label className="broker-pw-field">
            <span>{L('Passwort bestätigen', 'Confirm password')}</span>
            <div className="password-input-wrapper">
              <input
                type={showConfirm ? 'text' : 'password'}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                autoComplete="new-password"
                disabled={saving}
                required
              />
              <PasswordToggle show={showConfirm} onToggle={() => setShowConfirm((value) => !value)} />
            </div>
          </label>
        </div>

        <div className="broker-pw-modal__footer">
          <button type="button" className="broker-pw-btn broker-pw-btn--ghost" onClick={onClose} disabled={saving}>
            {L('Abbrechen', 'Cancel')}
          </button>
          <button type="submit" className="broker-pw-btn broker-pw-btn--primary" disabled={saving}>
            {saving ? L('Wird gespeichert⬦', 'Saving…') : L('Passwort ändern', 'Change password')}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Persönliche Daten: Bild, Name, E-Mail, Telefon */
export function BeraterProfile() {
  const { user, updateProfile } = useAuth();
  const { showToast } = useBroker();
  useHashScroll();
  const [form, setForm] = useState(() => personalForm(user));
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [phoneError, setPhoneError] = useState('');
  const [avatarSaving, setAvatarSaving] = useState(false);
  const avatarInputRef = useRef(null);

  useEffect(() => {
    if (!editing) setForm(personalForm(user));
  }, [editing, user?.id, user?.firstName, user?.lastName, user?.phone, user?.avatarUrl]);

  const shownAvatar = user?.avatarUrl || '';
  const heroInitials = initials({
    firstName: user?.firstName,
    lastName: user?.lastName,
    email: user?.email,
  });
  const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || displayName(user);
  const company = user?.profile?.company || '';
  const phoneShown = formatPhoneDisplay(user?.phone);
  const personalComplete = Boolean(user?.firstName && user?.lastName && user?.phone);

  const infoGroups = [
    {
      id: 'person',
      title: L('Person', 'Person'),
      icon: User,
      items: [
        { id: 'firstName', label: L('Vorname', 'First name'), value: user?.firstName },
        { id: 'lastName', label: L('Nachname', 'Last name'), value: user?.lastName },
      ],
    },
    {
      id: 'contact',
      title: L('Kontakt', 'Contact'),
      icon: Phone,
      items: [
        { id: 'phone', label: L('Telefonnummer', 'Phone number'), value: phoneShown },
        { id: 'email', label: L('E-Mail-Adresse', 'E-mail address'), value: user?.email, locked: true },
      ],
    },
    {
      id: 'account',
      title: L('Konto', 'Account'),
      icon: BadgeCheck,
      items: [
        { id: 'customerNumber', label: L('Kundennummer', 'Customer number'), value: user?.customerNumber, locked: true, mono: true },
        { id: 'company', label: L('Unternehmen', 'Company'), value: company, to: '/dashboard/unternehmen' },
      ],
    },
  ];

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const openAvatarPicker = () => {
    avatarInputRef.current?.click();
  };

  const saveAvatar = async (avatarUrl) => {
    setError('');
    setAvatarSaving(true);
    try {
      await updateProfile({ avatarUrl });
      showToast(avatarUrl ? L('Profilbild gespeichert', 'Profile picture saved') : L('Profilbild entfernt', 'Profile picture removed'));
    } catch (err) {
      setError(err.message);
    } finally {
      setAvatarSaving(false);
    }
  };

  const handleAvatar = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    try {
      const avatarUrl = await fileToAvatarDataUrl(file);
      await saveAvatar(avatarUrl);
    } catch (err) {
      setError(err.message);
    } finally {
      event.target.value = '';
    }
  };

  const startEditing = () => {
    setForm(personalForm(user));
    setError('');
    setPhoneError('');
    setEditing(true);
  };

  const cancelEditing = () => {
    setForm(personalForm(user));
    setError('');
    setPhoneError('');
    setEditing(false);
  };

  const save = async (event) => {
    event.preventDefault();
    setError('');
    setPhoneError('');
    if (!form.firstName.trim() || form.firstName.trim().length < 2) {
      setError(L('Bitte geben Sie Ihren Vornamen an.', 'Please enter your first name.'));
      return;
    }
    if (!form.lastName.trim() || form.lastName.trim().length < 2) {
      setError(L('Bitte geben Sie Ihren Nachnamen an.', 'Please enter your last name.'));
      return;
    }
    if (!isValidMobile(form.phone)) {
      setPhoneError(L('Bitte geben Sie eine gültige Telefonnummer an.', 'Please enter a valid phone number.'));
      return;
    }
    setSaving(true);
    try {
      await updateProfile({
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        phone: form.phone,
      });
      setEditing(false);
      showToast(L('Persönliche Daten gespeichert', 'Personal details saved'));
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsShell
      active="profil"
      title={L('Profil', 'Profile')}
      lede={L('So erscheinen Sie im Portal — Bild, Name und Erreichbarkeit.', 'How you appear in the portal — picture, name and contact details.')}
    >
      <div className="broker-panel broker-settings broker-settings--wide broker-settings--profile">
        {error && <div className="broker-alert">{error}</div>}

        <section className="broker-profile-card" id="foto" aria-label={L('Profilbild', 'Profile picture')}>
          <div className="broker-profile-card__cover" aria-hidden="true" />
          <div className="broker-profile-card__body">
            <div className="broker-profile-card__avatar">
              <div className="broker-avatar broker-avatar--hero" aria-hidden="true">
                {shownAvatar ? <img src={shownAvatar} alt="" /> : heroInitials}
              </div>
              <div className="broker-profile-card__avatar-tools">
                <button
                  type="button"
                  className="broker-profile-card__avatar-btn"
                  onClick={openAvatarPicker}
                  disabled={avatarSaving}
                  aria-label={shownAvatar ? L('Profilbild ändern', 'Change profile picture') : L('Profilbild hochladen', 'Upload profile picture')}
                  title={shownAvatar ? L('Profilbild ändern', 'Change profile picture') : L('Profilbild hochladen', 'Upload profile picture')}
                >
                  <Camera size={15} strokeWidth={2.2} />
                </button>
                {shownAvatar ? (
                  <button
                    type="button"
                    className="broker-profile-card__avatar-btn is-danger"
                    onClick={() => saveAvatar('')}
                    disabled={avatarSaving}
                    aria-label={L('Profilbild entfernen', 'Remove profile picture')}
                    title={L('Profilbild entfernen', 'Remove profile picture')}
                  >
                    <Trash2 size={15} strokeWidth={2.2} />
                  </button>
                ) : null}
              </div>
              <input
                ref={avatarInputRef}
                id="profile-avatar"
                type="file"
                accept="image/*"
                className="broker-profile-card__file"
                onChange={handleAvatar}
                disabled={avatarSaving}
              />
            </div>

            <div className="broker-profile-card__identity">
              <span className="broker-profile-card__kicker">{L('Mein Profil', 'My profile')}</span>
              <h2 className="broker-profile-card__name">{fullName}</h2>
              {user?.email ? (
                <p className="broker-profile-card__email">
                  <Mail size={14} strokeWidth={2.2} aria-hidden="true" />
                  <span>{user.email}</span>
                </p>
              ) : null}
              <div className="broker-profile-card__chips">
                {user?.customerNumber ? (
                  <span className="broker-profile-chip">
                    <BadgeCheck size={13} strokeWidth={2.2} aria-hidden="true" />
                    {L('Kd.-Nr.', 'Cust. no.')} {user.customerNumber}
                  </span>
                ) : null}
                {company ? (
                  <span className="broker-profile-chip">
                    <Building2 size={13} strokeWidth={2.2} aria-hidden="true" />
                    {company}
                  </span>
                ) : null}
                <span className={`broker-profile-chip ${personalComplete ? 'is-ok' : 'is-warn'}`}>
                  {personalComplete
                    ? <CheckCircle2 size={13} strokeWidth={2.2} aria-hidden="true" />
                    : <AlertCircle size={13} strokeWidth={2.2} aria-hidden="true" />}
                  {personalComplete ? L('Profil vollständig', 'Profile complete') : L('Angaben fehlen', 'Details missing')}
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className={`broker-settings-section broker-profile-info${editing ? ' is-editing' : ''}`} id="kontakt">
          <header>
            <span className="broker-settings-section__icon" aria-hidden="true">
              <User size={16} strokeWidth={2.2} />
            </span>
            <div className="broker-settings-section__heading">
              <h3>{L('Persönliche Angaben', 'Personal details')}</h3>
              <p>{L('Name und Telefon für Vertrag, Rückfragen und die Anzeige in Ihrem Konto.', 'Name and phone for the contract, queries and display in your account.')}</p>
            </div>
            {!editing ? (
              <button
                type="button"
                className="broker-profile-btn broker-profile-btn--ghost"
                onClick={startEditing}
              >
                <Pencil size={15} strokeWidth={2.2} aria-hidden="true" />
                {L('Bearbeiten', 'Edit')}
              </button>
            ) : null}
          </header>

          {!editing ? (
            <div className="broker-profile-info__groups">
              {infoGroups.map((group) => {
                const GroupIcon = group.icon;
                return (
                  <div key={group.id} className="broker-profile-info__group">
                    <h4 className="broker-profile-info__group-title">
                      <span className="broker-profile-info__group-icon" aria-hidden="true">
                        <GroupIcon size={15} strokeWidth={2.2} />
                      </span>
                      {group.title}
                    </h4>
                    <dl className="broker-profile-info__list">
                      {group.items.map((item) => (
                        <div key={item.id} className="broker-profile-info__row">
                          <dt>
                            {item.label}
                            {item.locked ? (
                              <Lock size={11} strokeWidth={2.4} aria-label={L('Kann nicht geändert werden', 'Cannot be changed')} />
                            ) : null}
                          </dt>
                          <dd>
                            <span
                              className={[
                                'broker-profile-info__value',
                                item.value ? '' : 'is-empty',
                                item.mono ? 'is-mono' : '',
                              ].filter(Boolean).join(' ')}
                            >
                              {item.value || L('Nicht hinterlegt', 'Not provided')}
                            </span>
                            {item.to ? (
                              <Link to={item.to} className="broker-profile-info__link">
                                {L('Ändern', 'Change')}
                                <ChevronRight size={14} strokeWidth={2.2} aria-hidden="true" />
                              </Link>
                            ) : null}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                );
              })}
            </div>
          ) : (
            <form className="broker-profile-info__form" onSubmit={save}>
              <div className="broker-form-grid">
                <label>
                  <FieldLabel required>{L('Vorname', 'First name')}</FieldLabel>
                  <input
                    name="firstName"
                    value={form.firstName}
                    onChange={handleChange}
                    autoComplete="given-name"
                    disabled={saving}
                    required
                    autoFocus
                  />
                </label>
                <label>
                  <FieldLabel required>{L('Nachname', 'Last name')}</FieldLabel>
                  <input
                    name="lastName"
                    value={form.lastName}
                    onChange={handleChange}
                    autoComplete="family-name"
                    disabled={saving}
                    required
                  />
                </label>
                <label className="is-full">
                  <FieldLabel>{L('E-Mail-Adresse', 'E-mail address')}</FieldLabel>
                  <input type="email" value={user?.email || ''} autoComplete="email" disabled />
                </label>
                <label className="is-full">
                  <FieldLabel required>{L('Telefonnummer', 'Phone number')}</FieldLabel>
                  <PhoneField
                    id="profile-phone"
                    value={form.phone}
                    onChange={(phone) => {
                      setPhoneError('');
                      setForm((prev) => ({ ...prev, phone }));
                    }}
                    disabled={saving}
                    required
                    className="vantaro-phone-input--light"
                    error={phoneError}
                  />
                </label>
              </div>
              <div className="broker-profile-info__actions">
                <p className="broker-settings-actions__hint">{L('Änderungen gelten sofort nach dem Speichern in Ihrem Konto.', 'Changes apply to your account immediately after saving.')}</p>
                <div className="broker-profile-card__btns">
                  <button
                    type="button"
                    className="broker-profile-btn broker-profile-btn--ghost"
                    onClick={cancelEditing}
                    disabled={saving}
                  >
                    {L('Abbrechen', 'Cancel')}
                  </button>
                  <button type="submit" className="broker-profile-btn broker-profile-btn--primary" disabled={saving}>
                    <Save size={15} strokeWidth={2.2} aria-hidden="true" />
                    {saving ? L('Wird gespeichert…', 'Saving…') : L('Speichern', 'Save')}
                  </button>
                </div>
              </div>
            </form>
          )}
        </section>
      </div>
    </SettingsShell>
  );
}

export function BeraterCompany() {
  const { user, updateProfile } = useAuth();
  const { showToast } = useBroker();
  const hash = useHashScroll();
  const location = useLocation();
  const navigate = useNavigate();
  const [form, setForm] = useState(() => companyForm(user));
  const [mapPin, setMapPin] = useState({ lat: null, lng: null });
  const [mapNotice, setMapNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const needsPhone = !String(user?.phone || '').trim();
  const skipGeocodeRef = useRef(false);

  const showBackButton = location.state?.from === '/dashboard/paket';

  const missingLive = useMemo(() => {
    const missing = [];
    if (!form.company.trim()) missing.push('company');
    if (!form.legalForm) missing.push('legalForm');
    if (!form.businessStreet.trim()) missing.push('address');
    if (!form.businessZip.trim()) missing.push('zip');
    if (!form.businessCity.trim()) missing.push('city');
    return missing;
  }, [form]);
  const setupIncomplete = missingLive.length > 0;
  const firmDone = !missingLive.includes('company') && !missingLive.includes('legalForm');
  const addressDone = !missingLive.includes('address')
    && !missingLive.includes('zip')
    && !missingLive.includes('city');
  const highlightMissing = setupIncomplete && !needsPhone;

  useEffect(() => {
    setForm(companyForm(user));
  }, [user]);

  useEffect(() => {
    if (!hasGoogleMapsKey()) return undefined;
    if (skipGeocodeRef.current) {
      skipGeocodeRef.current = false;
      return undefined;
    }

    const street = form.businessStreet.trim();
    const zip = form.businessZip.trim();
    const city = form.businessCity.trim();
    // City alone is enough to show a pin (e.g. Augsburg); street+zip refine it
    if (!city && !(street && zip)) {
      setMapPin({ lat: null, lng: null });
      return undefined;
    }

    const query = [street, zip, city, 'Deutschland'].filter(Boolean).join(', ');
    let cancelled = false;
    const timer = window.setTimeout(() => {
      geocodeAddress(query)
        .then((coords) => {
          if (!cancelled && coords) {
            setMapPin(coords);
            setMapNotice('');
          }
        })
        .catch((err) => {
          if (cancelled) return;
          if (didGoogleMapsAuthFail()) {
            setMapNotice(L('Kartensuche vorübergehend nicht verfügbar — Adresse bitte manuell eintragen.', 'Map search temporarily unavailable — please enter the address manually.'));
            return;
          }
          setMapNotice(err?.message || L('Adresssuche fehlgeschlagen.', 'Address search failed.'));
        });
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [form.businessStreet, form.businessZip, form.businessCity]);

  const applyPlaceToForm = ({ street, zip, city, lat, lng }) => {
    skipGeocodeRef.current = Number.isFinite(lat) && Number.isFinite(lng);
    setForm((prev) => ({
      ...prev,
      businessStreet: street ?? prev.businessStreet,
      businessZip: zip || prev.businessZip,
      businessCity: city || prev.businessCity,
    }));
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      setMapPin({ lat, lng });
    }
  };

  const handleMapPick = async ({ lat, lng }) => {
    if (!isInGermany(lat, lng)) {
      setMapNotice(L('Nur Standorte in Deutschland — Österreich ist nicht erlaubt.', 'Only locations in Germany — Austria is not allowed.'));
      return;
    }

    const previousPin = mapPin;
    setMapNotice(L('Adresse wird ermittelt⬦', 'Determining address…'));

    try {
      const place = await reverseGeocode(lat, lng);
      if (!place) {
        setMapNotice(L('Keine Adresse an diesem Punkt gefunden.', 'No address found at this point.'));
        return;
      }
      if (!place.inGermany) {
        setMapPin(previousPin);
        setMapNotice(L('Nur Standorte in Deutschland — Österreich und andere Länder sind nicht erlaubt.', 'Only locations in Germany — Austria and other countries are not allowed.'));
        return;
      }
      applyPlaceToForm(place);
      setMapNotice('');
    } catch (err) {
      setMapPin(previousPin);
      if (didGoogleMapsAuthFail()) {
        setMapNotice(L('Kartensuche vorübergehend nicht verfügbar — Adresse bitte manuell eintragen.', 'Map search temporarily unavailable — please enter the address manually.'));
        return;
      }
      setMapNotice(err?.message || L('Adresssuche fehlgeschlagen.', 'Address search failed.'));
    }
  };

  const handleChange = (event) => {
    const { name, value, type, checked } = event.target;
    setForm((prev) => ({ ...prev, [name]: type === 'checkbox' ? checked : value }));
  };

  const save = async (event) => {
    event.preventDefault();
    setError('');

    if (needsPhone) {
      setError(L('Bitte hinterlegen Sie zuerst Ihre Telefonnummer unter Profil.', 'Please first add your phone number under Profile.'));
      return;
    }
    if (!form.company.trim() || !form.legalForm) {
      setError(L('Firmenname und Rechtsform sind erforderlich.', 'Company name and legal form are required.'));
      return;
    }
    if (!form.businessStreet.trim() || !form.businessZip.trim() || !form.businessCity.trim()) {
      setError(L('Bitte geben Sie die vollständige Geschäftsadresse an.', 'Please enter the complete business address.'));
      return;
    }

    setSaving(true);
    try {
      await updateProfile({ ...form, billingSame: true });
      showToast(L('Unternehmensdaten gespeichert', 'Company details saved'));
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const backButton = showBackButton ? (
    <button
      type="button"
      className="broker-back"
      onClick={() => navigate('/dashboard/paket')}
    >
      <ArrowLeft size={16} aria-hidden="true" />
      <span>{L('Zurück zu Pakete & Guthaben', 'Back to packages & balance')}</span>
    </button>
  ) : null;

  return (
    <SettingsShell
      active="unternehmen"
      title={L(<>Unterneh<em>men</em></>, <>Com<em>pany</em></>)}
      lede={
        user?.onboardingComplete
          ? L('Firma, Rechtsform und Adresse für Vertrag, Rechnung und Verifizierung.', 'Company, legal form and address for the contract, invoices and verification.')
          : L('Firma und Adresse ergänzen — danach ist Ihr Konto vollständig.', 'Add your company and address — then your account is complete.')
      }
      backButton={backButton}
    >
      <form className="broker-panel broker-settings broker-settings--wide" onSubmit={save}>
        {error && <div className="broker-alert">{error}</div>}

        {needsPhone ? (
          <div className="broker-inline-hint">
            <p>{L('Telefonnummer fehlt noch im Profil — bitte zuerst ergänzen.', 'Phone number is still missing in your profile — please add it first.')}</p>
            <Link to="/dashboard/profil#kontakt" className="broker-text-btn">
              {L('Zum Profil', 'Go to profile')}
            </Link>
          </div>
        ) : null}

        {setupIncomplete && !needsPhone ? (
          <div className="broker-inline-hint broker-setup-hint">
            <p>{L('Noch unvollständig — Firma, Rechtsform und Adresse speichern, dann ist Ihr Konto eingerichtet.', 'Still incomplete — save company, legal form and address and your account is set up.')}</p>
            <div className="broker-setup-progress" aria-label={L('Einrichtungsschritte', 'Setup steps')}>
              <span className={firmDone ? 'is-done' : 'is-current'}>
                <span>1</span>
                {L('Firma', 'Company')}
              </span>
              <span aria-hidden="true" className={`broker-setup-progress__rail${firmDone ? ' is-done' : ''}`} />
              <span className={addressDone ? 'is-done' : firmDone ? 'is-current' : ''}>
                <span>2</span>
                {L('Adresse', 'Address')}
              </span>
            </div>
          </div>
        ) : null}

        <section
          className={`broker-settings-section${highlightMissing && !firmDone ? ' is-incomplete' : ''}${hash === 'firma' ? ' is-focus' : ''}`}
          id="firma"
        >
          <header>
            {highlightMissing ? <span className="broker-step-num">1</span> : (
              <span className="broker-settings-section__icon" aria-hidden="true">
                <Building2 size={16} strokeWidth={2.2} />
              </span>
            )}
            <div className="broker-settings-section__heading">
              <h3>{L('Firma', 'Company')}</h3>
              <p>{L('Name und Rechtsform für Dokumente und Anzeige.', 'Name and legal form for documents and display.')}</p>
            </div>
            {user?.customerNumber ? (
              <p className="broker-customer-chip">
                <span>{L('Kundennummer', 'Customer number')}</span>
                <strong>{user.customerNumber}</strong>
              </p>
            ) : null}
          </header>
          <div className="broker-form-grid">
            <label className={`is-full${highlightMissing && missingLive.includes('company') ? ' is-missing' : ''}`}>
              <FieldLabel required>{L('Firmenname', 'Company name')}</FieldLabel>
              <input
                name="company"
                value={form.company}
                onChange={handleChange}
                autoComplete="organization"
                placeholder={L('z. B. Muster Finanzberatung', 'e.g. Muster Financial Advisory')}
                disabled={saving}
                required
              />
            </label>
            <div className={`is-full broker-field${highlightMissing && missingLive.includes('legalForm') ? ' is-missing' : ''}`}>
              <FieldLabel required>{L('Rechtsform', 'Legal form')}</FieldLabel>
              <LegalFormSelect
                value={form.legalForm}
                onChange={(legalForm) => setForm((prev) => ({ ...prev, legalForm }))}
                disabled={saving}
                required
              />
            </div>
          </div>
        </section>

        <section
          className={`broker-settings-section${highlightMissing && !addressDone ? ' is-incomplete' : ''}${hash === 'adresse' ? ' is-focus' : ''}`}
          id="adresse"
        >
          <header>
            {highlightMissing ? <span className="broker-step-num">2</span> : (
              <span className="broker-settings-section__icon" aria-hidden="true">
                <MapPin size={16} strokeWidth={2.2} />
              </span>
            )}
            <div className="broker-settings-section__heading">
              <h3>{L('Geschäftsadresse', 'Business address')}</h3>
              <p>{L('Sitz Ihres Unternehmens — Suche nutzen oder Pin auf der Karte setzen.', 'Your company’s registered office — use the search or drop a pin on the map.')}</p>
            </div>
          </header>
          <div className="broker-form-grid">
            <label className={`is-full${highlightMissing && missingLive.includes('address') ? ' is-missing' : ''}`}>
              <FieldLabel required>{L('Straße und Hausnummer', 'Street and house number')}</FieldLabel>
              <AddressAutocomplete
                name="businessStreet"
                value={form.businessStreet}
                onChange={(businessStreet) => setForm((prev) => ({ ...prev, businessStreet }))}
                onPlaceSelect={(place) => {
                  applyPlaceToForm(place);
                  setMapNotice('');
                }}
                autoComplete="street-address"
                placeholder={L('z. B. Augsburg oder Straße, Hausnummer', 'e.g. Augsburg or street, house number')}
                disabled={saving}
                required
              />
            </label>
            <label className={highlightMissing && missingLive.includes('zip') ? 'is-missing' : undefined}>
              <FieldLabel required>{L('PLZ', 'Postcode')}</FieldLabel>
              <input
                name="businessZip"
                value={form.businessZip}
                onChange={handleChange}
                autoComplete="postal-code"
                inputMode="numeric"
                placeholder="12345"
                disabled={saving}
                required
              />
            </label>
            <label className={highlightMissing && missingLive.includes('city') ? 'is-missing' : undefined}>
              <FieldLabel required>{L('Ort', 'City')}</FieldLabel>
              <input
                name="businessCity"
                value={form.businessCity}
                onChange={handleChange}
                autoComplete="address-level2"
                placeholder="Berlin"
                disabled={saving}
                required
              />
            </label>
            {hasGoogleMapsKey() ? (
              <div className="is-full">
                <AddressMap
                  lat={mapPin.lat}
                  lng={mapPin.lng}
                  onMapClick={handleMapPick}
                />
                {mapNotice ? (
                  <p className="broker-address-map-note">{mapNotice}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>

        <section className="broker-settings-section" id="webseite">
          <header>
            <span className="broker-settings-section__icon" aria-hidden="true">
              <Globe size={16} strokeWidth={2.2} />
            </span>
            <div className="broker-settings-section__heading">
              <h3>{L('Webseite', 'Website')} <span className="broker-optional">{L('(Optional)', '(optional)')}</span></h3>
              <p>{L('Webseite Ihres Unternehmens — ohne https:// möglich.', 'Your company website — https:// is optional.')}</p>
            </div>
          </header>
          <div className="broker-form-grid">
            <label className="is-full">
              <FieldLabel>{L('Webseite', 'Website')}</FieldLabel>
              <input
                name="website"
                type="text"
                inputMode="url"
                value={form.website}
                onChange={handleChange}
                autoComplete="url"
                placeholder={L('www.beispiel.de', 'www.example.com')}
                disabled={saving}
              />
            </label>
          </div>
        </section>

        <div className="broker-settings-actions">
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? L('Wird gespeichert⬦', 'Saving…') : L('Unternehmen speichern', 'Save company')}
          </button>
        </div>
      </form>
    </SettingsShell>
  );
}

export function BeraterSecurity() {
  const [modalOpen, setModalOpen] = useState(false);

  return (
    <SettingsShell
      active="sicherheit"
      title={L(<>Sicher<em>heit</em></>, <>Secu<em>rity</em></>)}
      lede={L('Passwort ändern — mit aktuellem Passwort und starken Regeln.', 'Change your password — with your current password and strong rules.')}
    >
      <section className="broker-panel broker-settings broker-settings--wide">
        <section className="broker-settings-section broker-settings-section--action">
          <header>
            <span className="broker-settings-section__icon" aria-hidden="true">
              <KeyRound size={16} strokeWidth={2.2} />
            </span>
            <div className="broker-settings-section__heading">
              <h3>{L('Passwort', 'Password')}</h3>
              <p>{L('Mindestens 8 Zeichen, Groß- und Kleinbuchstaben, Zahl und Sonderzeichen.', 'At least 8 characters, upper- and lower-case letters, a number and a special character.')}</p>
            </div>
          </header>
          <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}>
            {L('Passwort ändern', 'Change password')}
          </button>
        </section>
      </section>

      <ChangePasswordModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </SettingsShell>
  );
}

function SettingSwitch({ id, checked, onChange, disabled, label, hint }) {
  return (
    <label className={`broker-setting-row${disabled ? ' is-disabled' : ''}`} htmlFor={id}>
      <span>
        <strong>{label}</strong>
        {hint ? <small>{hint}</small> : null}
      </span>
      <span className="cookie-switch">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <i />
      </span>
    </label>
  );
}

function writeCookiePrefs(prefs) {
  const payload = {
    ...DEFAULT_PREFS,
    ...prefs,
    necessary: true,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore */
  }
  applyConsent(payload);
  window.dispatchEvent(new CustomEvent('vantaro:consent', { detail: payload }));
  return payload;
}

export function BeraterSettings() {
  const { user, updateProfile } = useAuth();
  const { showToast } = useBroker();
  const [prefs, setPrefs] = useState(readBrokerSettings);
  const [cookies, setCookies] = useState(() => readStoredConsent() || DEFAULT_PREFS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [browserNote, setBrowserNote] = useState('');

  useEffect(() => subscribeBrokerSettings(setPrefs), []);

  useEffect(() => {
    if (user?.settings) setPrefs(writeBrokerSettings(user.settings));
  }, [user?.id]);

  useEffect(() => {
    const saved = readStoredConsent();
    if (saved) setCookies(saved);
    function onConsent(event) {
      if (event.detail) setCookies({ ...DEFAULT_PREFS, ...event.detail, necessary: true });
    }
    window.addEventListener('vantaro:consent', onConsent);
    return () => window.removeEventListener('vantaro:consent', onConsent);
  }, []);

  async function applyPrefs(partial) {
    const next = writeBrokerSettings(partial);
    setPrefs(next);
    setError('');
    setSaving(true);
    try {
      await updateProfile({ settings: next });
      return true;
    } catch (err) {
      setError(err.message || L('Einstellungen konnten nicht gespeichert werden.', 'Settings could not be saved.'));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function toggleBrowserAlerts(next) {
    setBrowserNote('');
    if (next) {
      if (typeof Notification === 'undefined') {
        setBrowserNote(L('Dieser Browser unterstützt keine Desktop-Benachrichtigungen.', 'This browser does not support desktop notifications.'));
        return;
      }
      let permission = Notification.permission;
      if (permission === 'default') {
        permission = await Notification.requestPermission();
      }
      if (permission !== 'granted') {
        setBrowserNote(L('Bitte Benachrichtigungen in den Browser-Einstellungen zulassen.', 'Please allow notifications in your browser settings.'));
        await applyPrefs({ browserAlerts: false });
        return;
      }
    }
    await applyPrefs({ browserAlerts: next });
    if (next) showToast(L('Browser-Benachrichtigungen sind aktiv.', 'Browser notifications are active.'));
  }

  function toggleCookie(key, value) {
    const next = writeCookiePrefs({ ...cookies, [key]: value });
    setCookies(next);
  }

  return (
    <SettingsShell
      active="einstellungen"
      title={L('Einstellungen', 'Settings')}
      lede={L('Hinweise, Kalender und Datenschutz — so steuern Sie Ihr Portal.', 'Notifications, calendar and privacy — this is how you control your portal.')}
    >
      <div className="broker-panel broker-settings broker-settings--wide">
        {error ? (
          <div className="broker-alert" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        ) : null}

        <section className="broker-settings-section">
          <header>
            <span className="broker-settings-section__icon" aria-hidden="true">
              <Bell size={16} strokeWidth={2.2} />
            </span>
            <div className="broker-settings-section__heading">
              <h3>{L('Benachrichtigungen', 'Notifications')}</h3>
              <p>{L('Legen Sie fest, wofür Sie Hinweise bekommen — oder schalten Sie sie komplett aus.', 'Choose what you get notified about — or switch notifications off completely.')}</p>
            </div>
          </header>
          <div className="broker-setting-rows">
            <SettingSwitch
              id="setting-termin"
              checked={prefs.terminAlerts}
              disabled={saving}
              onChange={(checked) => applyPrefs({ terminAlerts: checked })}
              label={L('Neue Termine', 'New appointments')}
              hint={L('Mail, Glocke und Kalender, wenn ein Termin gelegt wird oder näher rückt.', 'E-mail, bell and calendar when an appointment is scheduled or approaching.')}
            />
            <SettingSwitch
              id="setting-wiedervorlage"
              checked={prefs.wiedervorlageAlerts}
              disabled={saving}
              onChange={(checked) => applyPrefs({ wiedervorlageAlerts: checked })}
              label={L('Neue Wiedervorlagen', 'New follow-ups')}
              hint={L('Mail, Glocke und Kalender, wenn eine Wiedervorlage gelegt wird oder näher rückt.', 'E-mail, bell and calendar when a follow-up is scheduled or approaching.')}
            />
            <SettingSwitch
              id="setting-toast"
              checked={prefs.toastAlerts}
              disabled={saving}
              onChange={(checked) => applyPrefs({ toastAlerts: checked })}
              label={L('Hinweise in der Glocke', 'Bell notifications')}
              hint={L('Rote Markierung und Kurzhinweis im Portal, wenn ein Termin näher rückt.', 'Red badge and short notice in the portal when an appointment is approaching.')}
            />
            <SettingSwitch
              id="setting-browser"
              checked={prefs.browserAlerts}
              disabled={saving}
              onChange={toggleBrowserAlerts}
              label={L('Browser-Benachrichtigungen', 'Browser notifications')}
              hint={L('Meldung auf dem Rechner, auch wenn das Portal im Hintergrund liegt.', 'Alert on your computer, even when the portal is in the background.')}
            />
            {browserNote ? <p className="broker-setting-note">{browserNote}</p> : null}
            <SettingSwitch
              id="setting-email"
              checked={prefs.emailReminders}
              disabled={saving}
              onChange={(checked) => applyPrefs({ emailReminders: checked })}
              label={L('E-Mail-Erinnerungen', 'E-mail reminders')}
              hint={L('Eine Mail 1 Stunde vorher, eine weitere 15 Minuten vorher.', 'One e-mail 1 hour before, another 15 minutes before.')}
            />
          </div>
        </section>

        <section className="broker-settings-section">
          <header>
            <span className="broker-settings-section__icon" aria-hidden="true">
              <CalendarClock size={16} strokeWidth={2.2} />
            </span>
            <div className="broker-settings-section__heading">
              <h3>{L('Google Kalender', 'Google Calendar')}</h3>
              <p>
                {L('Termine und Wiedervorlagen gehen als Kalendereinladung an Ihre Konto-E-Mail und erscheinen in Google Kalender. Trennen Sie die Verbindung, wenn das nicht mehr geschehen soll.', 'Appointments and follow-ups are sent as calendar invitations to your account e-mail and appear in Google Calendar. Disconnect if you no longer want this.')}
              </p>
            </div>
          </header>
          <div className="broker-setting-connect">
            <div>
              <span className={`broker-setting-status${prefs.googleCalendar ? ' is-on' : ''}`}>
                {prefs.googleCalendar ? L('Verbunden', 'Connected') : L('Nicht verbunden', 'Not connected')}
              </span>
              <p>
                {prefs.googleCalendar
                  ? L(`Einladungen gehen an ${user?.email || 'Ihre Konto-E-Mail'}. Speichern Sie einen Termin oder eine Wiedervorlage erneut, damit der Eintrag im Kalender erscheint.`, `Invitations are sent to ${user?.email || 'your account e-mail'}. Save an appointment or follow-up again so that the entry appears in the calendar.`)
                  : L('Nicht verbunden. Termine bleiben nur im Portal — ohne Einladung an Google Kalender.', 'Not connected. Appointments stay in the portal only — without an invitation to Google Calendar.')}
              </p>
            </div>
            <button
              type="button"
              className={prefs.googleCalendar ? 'btn btn-outline' : 'btn btn-primary'}
              disabled={saving}
              onClick={async () => {
                const next = !prefs.googleCalendar;
                const ok = await applyPrefs({ googleCalendar: next });
                if (ok) {
                  showToast(next
                    ? L('Google Kalender ist verbunden.', 'Google Calendar is connected.')
                    : L('Google Kalender wurde getrennt.', 'Google Calendar has been disconnected.'));
                }
              }}
            >
              {prefs.googleCalendar ? L('Verbindung trennen', 'Disconnect') : L('Google Kalender verbinden', 'Connect Google Calendar')}
            </button>
          </div>
        </section>

        <section className="broker-settings-section">
          <header>
            <span className="broker-settings-section__icon" aria-hidden="true">
              <Cookie size={16} strokeWidth={2.2} />
            </span>
            <div className="broker-settings-section__heading">
              <h3>{L('Datenschutz', 'Privacy')}</h3>
              <p>{L('Notwendige Cookies bleiben immer aktiv. Statistik und Marketing können Sie abwählen.', 'Necessary cookies always remain active. You can opt out of statistics and marketing.')}</p>
            </div>
          </header>
          <div className="broker-setting-rows">
            <SettingSwitch
              id="setting-cookie-necessary"
              checked
              disabled
              onChange={() => {}}
              label={L('Notwendig', 'Necessary')}
              hint={L('Anmeldung, Sicherheit und grundlegende Funktionen.', 'Login, security and basic functions.')}
            />
            <SettingSwitch
              id="setting-cookie-analytics"
              checked={Boolean(cookies.analytics)}
              onChange={(checked) => toggleCookie('analytics', checked)}
              label={L('Statistik', 'Statistics')}
              hint={L('Hilft uns zu verstehen, wie das Portal genutzt wird.', 'Helps us understand how the portal is used.')}
            />
            <SettingSwitch
              id="setting-cookie-marketing"
              checked={Boolean(cookies.marketing)}
              onChange={(checked) => toggleCookie('marketing', checked)}
              label={L('Marketing', 'Marketing')}
              hint={L('Optional für eingebettete Inhalte und Messung.', 'Optional, for embedded content and measurement.')}
            />
          </div>
        </section>
      </div>
    </SettingsShell>
  );
}
