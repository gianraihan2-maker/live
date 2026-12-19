'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { gzip } = require('node:zlib');
const { promisify } = require('node:util');
const gzipAsync = promisify(gzip);
const { URL } = require('url');
const { parseUploadedFile, decodeXmlText, extractZipEntry } = require('./modules/file-import');
const { sendSmtpMail, normalizeSecurity } = require('./email-smtp');
const { computeCarryoverSeries } = require('./carryover-engine');
const { dedupeReports } = require('./analytics-engine');
const { createMySqlStateStore } = require('./mysql-state-store');
const hostTargetPlanEngine = require('./host-target-plan');
const freelanceTargetEngine = require('./freelance-target-engine');
const { buildReportArtifact, buildDatabaseBackupWorkbook, buildViolationHistoryDocx, buildViolationHistoryWorkbook } = require('./report-export');
const {
  DEFAULT_SETTINGS: DEFAULT_PERFORMANCE_SETTINGS,
  normalizeSettings: normalizePerformanceSettings,
  supportActivities: normalizeSupportActivities
} = require('./performance-engine');

const jakartaCalendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit'
});
const PORT = Number(process.env.PORT) || 3000;
const APP_VERSION = 'V19.83.30-SITES';
const STATE_VERSION = 34;
const LIVE_START_GRACE_MINUTES = 3;
const ROOT = __dirname;
const PRODUCTION_RUNTIME = process.env.NODE_ENV === 'production'
  || ['1', 'true', 'yes', 'on'].includes(String(process.env.CIOMY_PRODUCTION || '').trim().toLowerCase());
const DEFAULT_DATA_DIR = PRODUCTION_RUNTIME
  ? path.join(process.env.HOME || process.env.USERPROFILE || ROOT, '.ciomy-live-operations', 'data')
  : path.join(ROOT, 'data');
const DATA_DIR = process.env.CIOMY_DATA_DIR ? path.resolve(process.env.CIOMY_DATA_DIR) : DEFAULT_DATA_DIR;
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const AUTH_SESSIONS_FILE = path.join(DATA_DIR, 'auth-sessions.json');
const LEGACY_SOURCE_STATE_FILE = path.join(ROOT, 'data', 'state.json');
const HOST_PASSWORD_VAULT_KEY_ENV = 'CIOMY_HOST_PASSWORD_VAULT_KEY';
const HOST_PASSWORD_VAULT_FILE = path.join(DATA_DIR, '.host-password-vault.key');
const PRIVATE_CONFIG_ENCRYPTION_KEY_ENV = 'CIOMY_PRIVATE_CONFIG_ENCRYPTION_KEY';
const PRIVATE_CONFIG_ENCRYPTION_KEY_FILE = path.join(DATA_DIR, '.private-config-encryption.key');
const PRIVATE_EMAIL_CONFIG_FILE = path.join(DATA_DIR, 'private-email-config.json');
const PRIVATE_WHATSAPP_CONFIG_FILE = path.join(DATA_DIR, 'private-whatsapp-config.json');
let LEGACY_STATE_IMPORTED_AT_BOOT = false;
if (PRODUCTION_RUNTIME && path.resolve(DATA_DIR) !== path.resolve(path.join(ROOT, 'data'))) {
  const legacyPrivateFiles = [
    [path.join(ROOT, 'data', '.host-password-vault.key'), HOST_PASSWORD_VAULT_FILE],
    [path.join(ROOT, 'data', '.private-config-encryption.key'), PRIVATE_CONFIG_ENCRYPTION_KEY_FILE],
    [path.join(ROOT, 'data', 'private-email-config.json'), PRIVATE_EMAIL_CONFIG_FILE],
    [path.join(ROOT, 'data', 'private-whatsapp-config.json'), PRIVATE_WHATSAPP_CONFIG_FILE]
  ];
  const shouldImportState = !fs.existsSync(STATE_FILE) && fs.existsSync(LEGACY_SOURCE_STATE_FILE);
  const shouldImportPrivateFile = legacyPrivateFiles.some(([source, target]) => !fs.existsSync(target) && fs.existsSync(source));
  if (shouldImportState || shouldImportPrivateFile) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (shouldImportState) {
    fs.copyFileSync(LEGACY_SOURCE_STATE_FILE, STATE_FILE);
    try { fs.chmodSync(STATE_FILE, 0o600); } catch {}
    LEGACY_STATE_IMPORTED_AT_BOOT = true;
  }
  for (const [source, target] of legacyPrivateFiles) {
    if (fs.existsSync(target) || !fs.existsSync(source)) continue;
    fs.copyFileSync(source, target);
    try { fs.chmodSync(target, 0o600); } catch {}
  }
}
const MYSQL_CONFIGURATION_REQUESTED = ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']
  .some(name => String(process.env[name] || '').trim() !== '');
const mysqlStateStore = createMySqlStateStore();
const STATE_FILE_EXISTED_AT_BOOT = fs.existsSync(STATE_FILE) && !LEGACY_STATE_IMPORTED_AT_BOOT;
const STATE_FILE_MTIME_AT_BOOT = (() => {
  try { return STATE_FILE_EXISTED_AT_BOOT ? fs.statSync(STATE_FILE).mtimeMs : null; }
  catch { return null; }
})();
const DEFAULT_STATE_FILE = path.join(DATA_DIR, 'default-state.json');
const TRIAL_MODE = ['1', 'true', 'yes', 'on'].includes(String(process.env.CIOMY_TRIAL_MODE || '').trim().toLowerCase());
/* Production is URL-first: users open the deployed HTTPS URL and authenticate
   with their normal account. The old local QR/one-click login flow is not part
   of the online product. */
const ONLINE_ONLY = ['1', 'true', 'yes', 'on'].includes(String(process.env.CIOMY_ONLINE_ONLY || '').trim().toLowerCase())
  || process.env.CIOMY_PRODUCTION === 'true'
  || process.env.NODE_ENV === 'production';
const TRIAL_DATA_DIR_IS_SAFE = TRIAL_MODE && DATA_DIR !== path.resolve(path.join(ROOT, 'data'));
const TRIAL_BASELINE_STATE_FILE = path.join(ROOT, 'data', 'bootstrap-state.json');
const TEST_MODE = process.env.CIOMY_TEST_MODE === '1'
  || process.env.NODE_ENV === 'test'
  || (Boolean(process.env.CIOMY_DATA_DIR) && process.env.CIOMY_PRODUCTION !== 'true' && path.resolve(process.env.CIOMY_DATA_DIR) !== path.join(ROOT, 'data'));
const REQUIRE_HTTPS_FOR_AUTH = ONLINE_ONLY
  || process.env.CIOMY_REQUIRE_HTTPS === 'true'
  || (process.env.NODE_ENV === 'production' && process.env.CIOMY_ALLOW_HTTP_AUTH !== 'true');
const DATA_RESET_VERSION = 'v19.37-reset-1';
const RESET_BACKUP_DIR = process.env.CIOMY_RESET_BACKUP_DIR
  ? path.resolve(process.env.CIOMY_RESET_BACKUP_DIR)
  : path.join(path.dirname(DATA_DIR), `${path.basename(DATA_DIR)}-backups`);
const configuredBackupIntervalMs = Number(process.env.CIOMY_BACKUP_INTERVAL_MS) || 0;
const SCHEDULED_BACKUP_INTERVAL_MS = process.env.CIOMY_DISABLE_SCHEDULED_BACKUP === 'true'
  ? 0
  : configuredBackupIntervalMs > 0
    ? Math.max(500, configuredBackupIntervalMs)
    : (process.env.CIOMY_PRODUCTION === 'true' ? 24 * 60 * 60 * 1000 : 0);
const BACKUP_RETENTION_COUNT = Math.max(2, Math.min(90, Math.trunc(Number(process.env.CIOMY_BACKUP_RETENTION) || 14)));
const TEST_FIXTURE_STATE_FILE = path.join(ROOT, 'tests', 'fixtures', 'runtime-state.json');
const KPI_SPREADSHEET_SEED_FILE = path.join(DATA_DIR, 'kpi-spreadsheet-seed.json');
const BUNDLED_KPI_SPREADSHEET_SEED_FILE = path.join(ROOT, 'data', 'kpi-spreadsheet-seed.json');
const MAX_BODY_SIZE = 35 * 1024 * 1024;
const LIVE_SOP_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
const LIVE_SOP_TEXT_MAX_CHARS = 120000;
const LIVE_TUTORIAL_VIDEO_MAX_BYTES = 24 * 1024 * 1024;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_PERSIST_INTERVAL_MS = 5 * 60 * 1000;
const HTTPS_PFX_PATH = process.env.HTTPS_PFX ? path.resolve(process.env.HTTPS_PFX) : '';
const HTTPS_CERT_PATH = process.env.HTTPS_CERT ? path.resolve(process.env.HTTPS_CERT) : '';
const HTTPS_KEY_PATH = process.env.HTTPS_KEY ? path.resolve(process.env.HTTPS_KEY) : '';
const HTTPS_PASSPHRASE = String(process.env.HTTPS_PASSPHRASE || '');
const HTTPS_ENABLED = Boolean(HTTPS_PFX_PATH || (HTTPS_CERT_PATH && HTTPS_KEY_PATH));
const TRUST_PROXY = process.env.CIOMY_TRUST_PROXY === 'true';
const SERVER_PROTOCOL = HTTPS_ENABLED ? 'https' : 'http';
const sessions = new Map();
const freeStockAccessTokens = new Map();
const sseClients = new Set();
const sseTickets = new Map();
// Snapshot IDs are non-secret, process-local and invalidated on every write.
// Never reuse a snapshot after a restart, a deployment or a new day in WIB.
let snapshotId = crypto.randomBytes(12).toString('hex');
const currentSyncRevision = () => snapshotId + '-' + localDateInJakarta();
const loginAttempts = new Map();
const SSE_TICKET_TTL_MS = 60 * 1000;
const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_RATE_MAX_ATTEMPTS = 10;
const FREE_STOCK_ACCESS_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const PIC_RECOVERY_PASSWORD_TTL_MS = 15 * 60 * 1000;
const INITIAL_PIC_ACCOUNT_VERSION = 'v19.39-direct-pic-1';
const INITIAL_PIC_USERNAME = 'gianzitpic27';
const INITIAL_PIC_PASSWORD_HASH = 'scrypt$a2b4c4a7a8cc8975a2733732ee7ddf62$90e925eb16c6951e1948f996b90eb3cb8225a454f379c188221d51a38d52275d76bd11835f5734a8a7f3bc171e43195809cd5b3857c1b16d8df4e3900dae7865';


const LEGACY_SCHEDULE_REMINDER_BODY = 'Halo {nama},\n\nIni pengingat jadwal live Anda untuk besok ({tanggal}).\n\n{jadwal}\n\nTarget GMV efektif: {target_gmv}\nTarget durasi efektif: {target_durasi}\nCampaign: {campaign}\n\nMohon hadir dan lakukan absensi sesuai jadwal.\n\nCiomy Live Operations';
const DEFAULT_SCHEDULE_REMINDER_BODY = 'Halo {nama},\n\nBerikut pengingat jadwal live Anda untuk besok, {tanggal_lengkap}.\n\nJADWAL LIVE\n{jadwal}\n\nStudio: {studio}\nAkun live studio: {akun}\nTarget GMV efektif: {target_gmv}\nTarget durasi efektif: {target_durasi}\nCarry-over GMV: {carry_gmv}\nCarry-over durasi: {carry_durasi}\nCampaign: {campaign}\n\nMohon hadir sebelum sesi dimulai, lakukan absensi, cek akun dan studio, lalu pastikan report live terisi setelah sesi selesai.\n\nTerima kasih.\nCiomy Live Operations';
const DEFAULT_SCHEDULE_REMINDER_SETTINGS = {
  enabled: false,
  sendTime: '18:00',
  subjectTemplate: 'Pengingat Jadwal Live Besok · {tanggal_lengkap}',
  bodyTemplate: DEFAULT_SCHEDULE_REMINDER_BODY,
  whatsappEnabled: false,
  whatsappSendTime: '18:00',
  whatsappTemplateName: 'ciomy_schedule_reminder',
  whatsappLanguageCode: 'id',
  whatsappParameterKeys: 'nama,tanggal_lengkap,jadwal,target_gmv,target_durasi,studio,campaign',
  whatsappBodyTemplate: DEFAULT_SCHEDULE_REMINDER_BODY,
  updatedAt: '',
  updatedBy: 'PIC'
};

function normalizeReminderClock(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{1,2}):([0-5]\d)$/);
  if (!match) return '';
  const hour = Number(match[1]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return '';
  return `${String(hour).padStart(2,'0')}:${match[2]}`;
}

function normalizeScheduleReminderSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const sendTime = normalizeReminderClock(source.sendTime) || DEFAULT_SCHEDULE_REMINDER_SETTINGS.sendTime;
  const whatsappSendTime = normalizeReminderClock(source.whatsappSendTime) || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappSendTime;
  const rawBody = String(source.bodyTemplate || '').trim();
  const bodyTemplate = !rawBody || rawBody === LEGACY_SCHEDULE_REMINDER_BODY ? DEFAULT_SCHEDULE_REMINDER_SETTINGS.bodyTemplate : rawBody;
  const rawWhatsappBody = String(source.whatsappBodyTemplate || '').trim();
  const whatsappBodyTemplate = !rawWhatsappBody ? bodyTemplate : rawWhatsappBody;
  const rawSubject = String(source.subjectTemplate || '').trim();
  const subjectTemplate = !rawSubject || rawSubject === 'Pengingat Jadwal Live Besok · {tanggal}' ? DEFAULT_SCHEDULE_REMINDER_SETTINGS.subjectTemplate : rawSubject;
  return {
    enabled: source.enabled === true,
    sendTime,
    subjectTemplate: String(subjectTemplate).slice(0, 300),
    bodyTemplate: String(bodyTemplate).slice(0, 6000),
    whatsappEnabled: source.whatsappEnabled === true,
    whatsappSendTime,
    whatsappTemplateName: String(source.whatsappTemplateName || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappTemplateName).trim().replace(/[^a-zA-Z0-9_\-.]/g, '').slice(0, 200) || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappTemplateName,
    whatsappLanguageCode: String(source.whatsappLanguageCode || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappLanguageCode).trim().slice(0, 35) || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappLanguageCode,
    whatsappParameterKeys: String(source.whatsappParameterKeys || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappParameterKeys).trim().slice(0, 500),
    whatsappBodyTemplate: String(whatsappBodyTemplate).slice(0, 6000),
    updatedAt: String(source.updatedAt || ''),
    updatedBy: String(source.updatedBy || 'PIC')
  };
}

function normalizeScheduleReminderLog(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    id: String(source.id || `schedule-reminder-${Date.now()}-${index}`),
    hostId: String(source.hostId || '').trim(),
    hostName: String(source.hostName || 'Host').trim(),
    email: String(source.email || '').trim(),
    whatsappNumber: normalizeWhatsAppNumber(source.whatsappNumber || source.phone),
    scheduleDate: String(source.scheduleDate || '').trim(),
    reminderForDate: String(source.reminderForDate || source.scheduleDate || '').trim(),
    attemptedAt: String(source.attemptedAt || new Date().toISOString()),
    sentAt: String(source.sentAt || ''),
    emailStatus: ['Terkirim','Gagal','Dilewati'].includes(source.emailStatus) ? source.emailStatus : (source.status || 'Dilewati'),
    whatsappStatus: ['Terkirim','Gagal','Dilewati'].includes(source.whatsappStatus) ? source.whatsappStatus : 'Dilewati',
    whatsappSentAt: String(source.whatsappSentAt || ''),
    whatsappMessageId: String(source.whatsappMessageId || '').slice(0, 300),
    whatsappPreview: String(source.whatsappPreview || '').slice(0, 6000),
    whatsappError: String(source.whatsappError || '').slice(0, 1200),
    status: ['Terkirim','Gagal','Dilewati'].includes(source.status) ? source.status : 'Gagal',
    subject: String(source.subject || '').slice(0, 500),
    error: String(source.error || '').slice(0, 1200),
    scheduleSummary: String(source.scheduleSummary || '').slice(0, 3000),
    automatic: source.automatic !== false
  };
}

function normalizeWhatsAppNumber(value) {
  let digits = String(value || '').trim().replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  else if (!digits.startsWith('62') && digits.length >= 8 && digits.length <= 12) digits = `62${digits}`;
  return /^\d{8,15}$/.test(digits) ? digits : '';
}

function normalizeWhatsAppApiBaseUrl(value) {
  const raw = String(value || 'https://graph.facebook.com').trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === 'graph.facebook.com') return parsed.origin;
    if (TEST_MODE && parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname.toLowerCase())) return raw.slice(0, 300);
  } catch {}
  return 'https://graph.facebook.com';
}

function writePrivateConfigMirror(filePath, value) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const temporaryFile = `${filePath}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(value && typeof value === 'object' ? value : {}, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(temporaryFile, filePath);
    try { fs.chmodSync(filePath, 0o600); } catch {}
  } catch (error) {
    try { fs.rmSync(temporaryFile, { force: true }); } catch {}
    throw error;
  }
}

function readPrivateWhatsAppConfig() {
  const fromDatabase = mysqlStateStore.getPrivateConfig('whatsapp');
  if (fromDatabase !== undefined) return fromDatabase;
  try {
    if (!fs.existsSync(PRIVATE_WHATSAPP_CONFIG_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(PRIVATE_WHATSAPP_CONFIG_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writePrivateWhatsAppConfig(value) {
  const current = readPrivateWhatsAppConfig();
  const source = value && typeof value === 'object' ? value : {};
  const next = {
    apiVersion: String(source.apiVersion ?? current.apiVersion ?? 'v23.0').trim().replace(/[^a-zA-Z0-9.\-_]/g, '').slice(0, 30) || 'v23.0',
    phoneNumberId: String(source.phoneNumberId ?? current.phoneNumberId ?? '').trim().replace(/\D/g, '').slice(0, 80),
    accessToken: String(source.accessToken || '') || String(current.accessToken || ''),
    apiBaseUrl: normalizeWhatsAppApiBaseUrl(source.apiBaseUrl ?? current.apiBaseUrl),
    templateName: String(source.templateName ?? current.templateName ?? DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappTemplateName).trim().replace(/[^a-zA-Z0-9_\-.]/g, '').slice(0, 200) || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappTemplateName,
    languageCode: String(source.languageCode ?? current.languageCode ?? 'id').trim().slice(0, 35) || 'id',
    updatedAt: new Date().toISOString()
  };
  writePrivateConfigMirror(PRIVATE_WHATSAPP_CONFIG_FILE, next);
  if (mysqlStateStore.isEnabled()) mysqlStateStore.enqueuePrivateConfig('whatsapp', next).catch(() => {});
  return next;
}

function publicWhatsAppConfigSummary() {
  const config = readPrivateWhatsAppConfig();
  return {
    configured: Boolean(config.phoneNumberId && config.accessToken),
    apiVersion: String(config.apiVersion || 'v23.0'),
    phoneNumberId: String(config.phoneNumberId || ''),
    apiBaseUrl: normalizeWhatsAppApiBaseUrl(config.apiBaseUrl),
    templateName: String(config.templateName || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappTemplateName),
    languageCode: String(config.languageCode || 'id'),
    hasAccessToken: Boolean(config.accessToken),
    updatedAt: String(config.updatedAt || '')
  };
}

function readPrivateEmailConfig() {
  const fromDatabase = mysqlStateStore.getPrivateConfig('email');
  if (fromDatabase !== undefined) return fromDatabase;
  try {
    if (!fs.existsSync(PRIVATE_EMAIL_CONFIG_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(PRIVATE_EMAIL_CONFIG_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

function writePrivateEmailConfig(value) {
  const current = readPrivateEmailConfig();
  const source = value && typeof value === 'object' ? value : {};
  const next = {
    host: String(source.host ?? current.host ?? 'smtp.gmail.com').trim().slice(0, 240),
    port: Math.max(1, Math.min(65535, Math.trunc(Number(source.port ?? current.port ?? 587) || 587))),
    security: ['ssl','starttls','none'].includes(String(source.security ?? current.security ?? 'starttls').toLowerCase()) ? String(source.security ?? current.security ?? 'starttls').toLowerCase() : 'starttls',
    user: String(source.user ?? current.user ?? '').trim().slice(0, 320),
    password: String(source.password || '') ? String(source.password) : String(current.password || ''),
    fromName: String(source.fromName ?? current.fromName ?? 'Ciomy Live Operations').trim().slice(0, 160),
    fromAddress: String(source.fromAddress ?? current.fromAddress ?? source.user ?? current.user ?? '').trim().slice(0, 320),
    updatedAt: new Date().toISOString()
  };
  writePrivateConfigMirror(PRIVATE_EMAIL_CONFIG_FILE, next);
  if (mysqlStateStore.isEnabled()) mysqlStateStore.enqueuePrivateConfig('email', next).catch(() => {});
  return next;
}

function publicEmailConfigSummary() {
  const config = readPrivateEmailConfig();
  return {
    configured: Boolean(config.host && config.user && config.password),
    host: String(config.host || 'smtp.gmail.com'),
    port: Number(config.port) || 587,
    security: normalizeSecurity(config),
    user: String(config.user || ''),
    fromName: String(config.fromName || 'Ciomy Live Operations'),
    fromAddress: String(config.fromAddress || config.user || ''),
    hasPassword: Boolean(config.password),
    updatedAt: String(config.updatedAt || '')
  };
}


const DEFAULT_OPERATIONAL_SETTINGS = {
  dailyStudioHoursTarget: 23,
  officeRadiusMeters: 150,
  updatedAt: '',
  updatedBy: 'PIC'
};

const UJROH_STATUSES = ['Karyawan', 'Freelance', 'Training'];
const DEFAULT_UJROH_SETTINGS = {
  Karyawan: { basis: 'per_hour', rate: 0 },
  Freelance: { basis: 'per_hour', rate: 15000 },
  Training: { basis: 'per_hour', rate: 0 },
  updatedAt: '',
  updatedBy: 'SPV / Manager'
};

function normalizeUjrohRate(value, fallback = 0) {
  const raw = typeof value === 'number' ? value : String(value ?? '').replace(/[^0-9-]/g, '');
  const parsed = Number(raw);
  const safeFallback = Number(fallback);
  return Math.min(1000000000, Math.max(0, Math.round(Number.isFinite(parsed) ? parsed : (Number.isFinite(safeFallback) ? safeFallback : 0))));
}

function normalizeUjrohSettings(value, fallback = DEFAULT_UJROH_SETTINGS) {
  const source = value && typeof value === 'object' ? value : {};
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_UJROH_SETTINGS;
  const normalized = {};
  for (const status of UJROH_STATUSES) {
    const sourceRow = source[status] && typeof source[status] === 'object' ? source[status] : {};
    const fallbackRow = base[status] && typeof base[status] === 'object' ? base[status] : DEFAULT_UJROH_SETTINGS[status];
    normalized[status] = {
      basis: sourceRow.basis === 'per_day' ? 'per_day' : (fallbackRow?.basis === 'per_day' ? 'per_day' : 'per_hour'),
      rate: normalizeUjrohRate(sourceRow.rate, fallbackRow?.rate || 0)
    };
  }
  normalized.updatedAt = String(source.updatedAt || base.updatedAt || '');
  normalized.updatedBy = String(source.updatedBy || base.updatedBy || 'SPV / Manager');
  return normalized;
}

function validUjrohClock(value) { return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || '')); }
function validUjrohDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === date;
}
function defaultAttendanceUjrohConfig() {
  const workDays = {};
  for (let day = 0; day < 7; day += 1) workDays[day] = { enabled: day !== 0, holiday: day === 0, start: '09:00', end: day === 6 ? '14:00' : '17:00', targetMinutes: day === 0 ? 0 : day === 6 ? 300 : 420 };
  return { defaultTargetMinutes: 420, coreDailyRate: 80000, holidayDailyRate: 80000, regularHourlyRate: 15000, specialHourlyRate: 20000, specialShiftStart: '01:00', specialShiftEnd: '05:00', eveningStart: '17:00', eveningEnd: '21:00', eveningBonus: 0, eveningTransport: 0, nightStart: '21:00', nightEnd: '05:00', nightBonus: 0, nightTransport: 0, overtimeHourlyRate: 15000, overtimeRounding: 'minute', workDays };
}
function normalizeAttendanceUjrohConfig(value) {
  const source = value && typeof value === 'object' ? value : {};
  const fallback = defaultAttendanceUjrohConfig();
  const money = key => normalizeUjrohRate(source[key], fallback[key]);
  const minutes = (key, max = 1440) => Math.min(max, Math.max(0, Math.trunc(Number(source[key] ?? fallback[key]) || 0)));
  const workDays = {};
  for (let day = 0; day < 7; day += 1) {
    const entry = source.workDays?.[day] || source.workDays?.[String(day)] || fallback.workDays[day];
    workDays[day] = { enabled: entry.enabled === true, holiday: entry.holiday === true, start: validUjrohClock(entry.start) ? String(entry.start) : fallback.workDays[day].start, end: validUjrohClock(entry.end) ? String(entry.end) : fallback.workDays[day].end, targetMinutes: Math.min(1440, Math.max(0, Math.trunc(Number(entry.targetMinutes) || 0))) };
  }
  const clock = key => validUjrohClock(source[key]) ? String(source[key]) : fallback[key];
  return { defaultTargetMinutes: minutes('defaultTargetMinutes'), coreDailyRate: money('coreDailyRate'), holidayDailyRate: money('holidayDailyRate'), regularHourlyRate: money('regularHourlyRate'), specialHourlyRate: money('specialHourlyRate'), specialShiftStart: clock('specialShiftStart'), specialShiftEnd: clock('specialShiftEnd'), eveningStart: clock('eveningStart'), eveningEnd: clock('eveningEnd'), eveningBonus: money('eveningBonus'), eveningTransport: money('eveningTransport'), nightStart: clock('nightStart'), nightEnd: clock('nightEnd'), nightBonus: money('nightBonus'), nightTransport: money('nightTransport'), overtimeHourlyRate: money('overtimeHourlyRate'), overtimeRounding: source.overtimeRounding === 'ceil-hour' ? 'ceil-hour' : 'minute', workDays };
}
function normalizeAttendanceUjrohRules(value) {
  return (Array.isArray(value) ? value : []).map((rule, index) => {
    const scopeType = ['all', 'category', 'host'].includes(rule?.scopeType) ? rule.scopeType : 'all';
    const effectiveFrom = validUjrohDate(rule?.effectiveFrom) ? String(rule.effectiveFrom) : '';
    if (!effectiveFrom) return null;
    return { id: String(rule?.id || `ujroh-rule-${index + 1}`), scopeType, categoryValue: String(rule?.categoryValue || ''), hostId: String(rule?.hostId || ''), effectiveFrom, config: normalizeAttendanceUjrohConfig(rule?.config), updatedAt: String(rule?.updatedAt || ''), updatedBy: String(rule?.updatedBy || 'PIC'), revisions: Array.isArray(rule?.revisions) ? rule.revisions.slice(-100) : [] };
  }).filter(rule => rule && (rule.scopeType !== 'category' || rule.categoryValue) && (rule.scopeType !== 'host' || rule.hostId));
}
function normalizeUjrohAttendanceAdjustments(value) {
  return (Array.isArray(value) ? value : []).map((item, index) => {
    const date = validUjrohDate(item?.date) ? String(item.date) : '';
    if (!date || !String(item?.hostId || '')) return null;
    const clock = key => validUjrohClock(item?.[key]) ? String(item[key]) : '';
    const rawMinutes = item?.actualLiveMinutes;
    const actualLiveMinutes = rawMinutes == null || rawMinutes === '' ? null : Math.min(1440, Math.max(0, Math.trunc(Number(rawMinutes) || 0)));
    return { id: String(item?.id || `ujroh-attendance-${item.hostId}-${date}-${index + 1}`), hostId: String(item.hostId), date, status: item?.status === 'absent' ? 'absent' : 'active', isHoliday: item?.isHoliday === true, startTime: clock('startTime'), endTime: clock('endTime'), breakStartTime: clock('breakStartTime'), breakEndTime: clock('breakEndTime'), actualLiveMinutes, note: String(item?.note || '').slice(0, 500), updatedAt: String(item?.updatedAt || ''), updatedBy: String(item?.updatedBy || 'PIC'), auditHistory: Array.isArray(item?.auditHistory) ? item.auditHistory.slice(-200) : [] };
  }).filter(Boolean);
}
function hostUjrohProjection(state, hostId) {
  const host = (state.hosts || []).find(row => String(row.id) === String(hostId));
  const normalizeCategory = value => {
    const normalized = String(value || '').trim().toLocaleLowerCase('id-ID');
    return ['karyawan', 'host inti'].includes(normalized)
      ? 'Karyawan'
      : (UJROH_STATUSES.find(item => item.toLocaleLowerCase('id-ID') === normalized) || 'Karyawan');
  };
  const category = normalizeCategory(host?.employment);
  const configKeys = category === 'Karyawan'
    ? ['defaultTargetMinutes', 'coreDailyRate', 'holidayDailyRate', 'eveningStart', 'eveningEnd', 'eveningBonus', 'eveningTransport', 'nightStart', 'nightEnd', 'nightBonus', 'nightTransport', 'overtimeHourlyRate', 'overtimeRounding', 'workDays']
    : ['defaultTargetMinutes', 'regularHourlyRate', 'specialHourlyRate', 'specialShiftStart', 'specialShiftEnd'];
  const safeConfig = value => {
    const normalized = normalizeAttendanceUjrohConfig(value);
    return Object.fromEntries(configKeys.map(key => [key, normalized[key]]));
  };
  const settings = normalizeUjrohSettings(state.ujrohSettings);
  const rules = normalizeAttendanceUjrohRules(state.attendanceUjrohRules)
    .filter(rule => rule.scopeType === 'all'
      || (rule.scopeType === 'category' && normalizeCategory(rule.categoryValue) === category)
      || (rule.scopeType === 'host' && String(rule.hostId) === String(hostId)))
    .map(rule => ({ id: rule.id, scopeType: rule.scopeType, categoryValue: rule.categoryValue, hostId: rule.hostId, effectiveFrom: rule.effectiveFrom, config: safeConfig(rule.config), updatedAt: rule.updatedAt }));
  const adjustments = normalizeUjrohAttendanceAdjustments(state.ujrohAttendanceAdjustments)
    .filter(item => String(item.hostId) === String(hostId))
    .map(item => ({ id: item.id, hostId: item.hostId, date: item.date, status: item.status, isHoliday: item.isHoliday, startTime: item.startTime, endTime: item.endTime, breakStartTime: item.breakStartTime, breakEndTime: item.breakEndTime, actualLiveMinutes: item.actualLiveMinutes }));
  return { settings: { [category]: settings[category] }, rules, adjustments };
}
function validateAttendanceUjrohConfig(value) {
  const source = value && typeof value === 'object' ? value : {};
  for (const key of ['coreDailyRate', 'holidayDailyRate', 'regularHourlyRate', 'specialHourlyRate', 'eveningBonus', 'eveningTransport', 'nightBonus', 'nightTransport', 'overtimeHourlyRate']) if (!Number.isFinite(Number(source[key])) || Number(source[key]) < 0 || Number(source[key]) > 1000000000) return `Nominal ${key} tidak valid.`;
  if (!Number.isInteger(Number(source.defaultTargetMinutes)) || Number(source.defaultTargetMinutes) < 0 || Number(source.defaultTargetMinutes) > 1440) return 'Target default harus 0 sampai 1.440 menit.';
  for (const key of ['specialShiftStart', 'specialShiftEnd', 'eveningStart', 'eveningEnd', 'nightStart', 'nightEnd']) if (!validUjrohClock(source[key])) return 'Jam shift tidak valid.';
  for (const [start, end] of [['specialShiftStart', 'specialShiftEnd'], ['eveningStart', 'eveningEnd'], ['nightStart', 'nightEnd']]) if (source[start] === source[end]) return 'Jam awal dan akhir shift harus berbeda.';
  for (let day = 0; day < 7; day += 1) { const row = source.workDays?.[day] || source.workDays?.[String(day)]; if (!row || !validUjrohClock(row.start) || !validUjrohClock(row.end) || !Number.isInteger(Number(row.targetMinutes)) || Number(row.targetMinutes) < 0 || Number(row.targetMinutes) > 1440) return 'Jadwal dan target harian tidak valid.'; }
  return '';
}

function normalizeUjrohHistory(value) {
  return (Array.isArray(value) ? value : [])
    .map((entry, index) => {
      const month = /^\d{4}-\d{2}$/.test(String(entry?.month || '')) ? String(entry.month) : '';
      if (!month) return null;
      const rows = (Array.isArray(entry?.rows) ? entry.rows : []).map(row => ({
        hostId: String(row?.hostId || ''),
        hostName: String(row?.hostName || 'Host'),
        employment: UJROH_STATUSES.includes(row?.employment) ? row.employment : 'Karyawan',
        attendanceDays: Math.max(0, Math.trunc(Number(row?.attendanceDays) || 0)),
        sessions: Math.max(0, Math.trunc(Number(row?.sessions) || 0)),
        actualLiveMinutes: Math.max(0, Math.round(Number(row?.actualLiveMinutes) || 0)),
        actualLiveHours: Math.max(0, Number(row?.actualLiveHours) || 0),
        basis: row?.basis === 'per_day' ? 'per_day' : 'per_hour',
        rate: normalizeUjrohRate(row?.rate),
        amount: Math.max(0, Math.round(Number(row?.amount) || 0))
      })).filter(row => row.hostId);
      return {
        id: String(entry?.id || `ujroh-${month}-${index + 1}`),
        month,
        calculatedAt: String(entry?.calculatedAt || ''),
        settings: normalizeUjrohSettings(entry?.settings),
        rows,
        totalAmount: Math.max(0, Math.round(Number(entry?.totalAmount) || rows.reduce((sum, row) => sum + row.amount, 0))),
        totalMinutes: Math.max(0, Math.round(Number(entry?.totalMinutes) || rows.reduce((sum, row) => sum + row.actualLiveMinutes, 0))),
        totalHours: Math.max(0, Number(entry?.totalHours) || rows.reduce((sum, row) => sum + row.actualLiveMinutes, 0) / 60),
        totalAttendanceDays: Math.max(0, Math.trunc(Number(entry?.totalAttendanceDays) || rows.reduce((sum, row) => sum + row.attendanceDays, 0)))
      };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.month).localeCompare(String(a.month)))
    .slice(0, 60);
}

function ujrohAttendanceMonth(attendance) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(attendance?.date || ''))
    ? String(attendance.date)
    : jakartaDateFromIso(attendance?.liveStartedAt || attendance?.createdAt || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.slice(0, 7) : '';
}

function ujrohAttendanceDate(attendance) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(attendance?.date || ''))
    ? String(attendance.date)
    : jakartaDateFromIso(attendance?.liveStartedAt || attendance?.createdAt || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
}

function ujrohAttendanceHostIds(attendance) {
  return [...new Set([
    ...(Array.isArray(attendance?.hostIds) ? attendance.hostIds : []),
    attendance?.hostId
  ].map(value => String(value || '').trim()).filter(Boolean))];
}

function ujrohAttendancePayable(attendance) {
  if (!attendance || attendance.attendanceConfirmed === false) return false;
  return !['Dibatalkan', 'Sakit', 'Ijin', 'Tidak Hadir', 'Tidak hadir'].includes(String(attendance.status || ''));
}

function calculateUjrohMonth(state, month, settings, reference = Date.now()) {
  const normalizedSettings = normalizeUjrohSettings(settings);
  const aggregates = new Map();
  for (const host of Array.isArray(state?.hosts) ? state.hosts : []) {
    if (host?.accountStatus === 'Nonaktif') continue;
    const employment = UJROH_STATUSES.includes(host?.employment) ? host.employment : 'Karyawan';
    aggregates.set(String(host.id), {
      hostId: String(host.id),
      hostName: String(host.name || 'Host'),
      employment,
      attendanceDates: new Set(),
      sessions: 0,
      actualLiveMinutes: 0
    });
  }
  for (const attendance of Array.isArray(state?.attendance) ? state.attendance : []) {
    if (!ujrohAttendancePayable(attendance) || ujrohAttendanceMonth(attendance) !== month) continue;
    const duration = attendanceDurationMetrics(attendance, Array.isArray(state?.schedules) ? state.schedules : [], reference);
    if (duration.actualLiveMinutes <= 0) continue;
    const date = ujrohAttendanceDate(attendance);
    for (const hostId of ujrohAttendanceHostIds(attendance)) {
      const host = (state.hosts || []).find(item => String(item.id) === hostId && item.accountStatus !== 'Nonaktif');
      if (!host) continue;
      const row = aggregates.get(hostId) || {
        hostId,
        hostName: String(host.name || 'Host'),
        employment: UJROH_STATUSES.includes(host.employment) ? host.employment : 'Karyawan',
        attendanceDates: new Set(),
        sessions: 0,
        actualLiveMinutes: 0
      };
      if (date) row.attendanceDates.add(date);
      row.sessions += 1;
      row.actualLiveMinutes += duration.actualLiveMinutes;
      aggregates.set(hostId, row);
    }
  }
  const rows = [...aggregates.values()].map(row => {
    const setting = normalizedSettings[row.employment] || DEFAULT_UJROH_SETTINGS.Karyawan;
    const attendanceDays = row.attendanceDates.size;
    const actualLiveHours = row.actualLiveMinutes / 60;
    const units = setting.basis === 'per_day' ? attendanceDays : actualLiveHours;
    return {
      hostId: row.hostId,
      hostName: row.hostName,
      employment: row.employment,
      attendanceDays,
      sessions: row.sessions,
      actualLiveMinutes: row.actualLiveMinutes,
      actualLiveHours,
      basis: setting.basis,
      rate: setting.rate,
      amount: Math.max(0, Math.round(units * setting.rate))
    };
  }).sort((a, b) => a.hostName.localeCompare(b.hostName, 'id'));
  return {
    id: `ujroh-${month}`,
    month,
    calculatedAt: new Date().toISOString(),
    settings: normalizedSettings,
    rows,
    totalAmount: rows.reduce((sum, row) => sum + row.amount, 0),
    totalMinutes: rows.reduce((sum, row) => sum + row.actualLiveMinutes, 0),
    totalHours: rows.reduce((sum, row) => sum + row.actualLiveHours, 0),
    totalAttendanceDays: rows.reduce((sum, row) => sum + row.attendanceDays, 0)
  };
}

function refreshUjrohHistory(state) {
  const currentMonth = localDateInJakarta().slice(0, 7);
  const previous = normalizeUjrohHistory(state?.ujrohHistory);
  const previousByMonth = new Map(previous.map(entry => [entry.month, entry]));
  const months = new Set([currentMonth]);
  const targetMonth = String(state?.targets?.month || '');
  if (/^\d{4}-\d{2}$/.test(targetMonth)) months.add(targetMonth);
  for (const entry of previous) months.add(entry.month);
  for (const attendance of Array.isArray(state?.attendance) ? state.attendance : []) {
    const month = ujrohAttendanceMonth(attendance);
    if (month) months.add(month);
  }
  return [...months].sort((a, b) => b.localeCompare(a)).slice(0, 60).map(month => {
    const old = previousByMonth.get(month);
    const settings = month === currentMonth
      ? normalizeUjrohSettings(state?.ujrohSettings)
      : normalizeUjrohSettings(old?.settings || state?.ujrohSettings);
    const calculated = calculateUjrohMonth(state, month, settings);
    return { ...calculated, calculatedAt: month === currentMonth ? calculated.calculatedAt : (old?.calculatedAt || calculated.calculatedAt) };
  });
}

function normalizeOperationalSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    dailyStudioHoursTarget: Math.min(24, Math.max(1, Number(source.dailyStudioHoursTarget) || DEFAULT_OPERATIONAL_SETTINGS.dailyStudioHoursTarget)),
    officeRadiusMeters: Math.min(500, Math.max(50, Number(source.officeRadiusMeters) || DEFAULT_OPERATIONAL_SETTINGS.officeRadiusMeters)),
    updatedAt: String(source.updatedAt || ''),
    updatedBy: String(source.updatedBy || 'PIC')
  };
}

const MAINTENANCE_SECTION_IDS = Object.freeze({
  Host: ['overview', 'schedule', 'strategy-calendar', 'attendance', 'my-attendance', 'cleaning-duty', 'support-host', 'live-sop', 'kpi', 'performance', 'profile'],
  Manager: ['overview', 'target-achievement', 'operations', 'payments', 'hosts', 'host-ranking', 'kpi-host', 'kpi-pic', 'operational-requests', 'support-host', 'campaign-calendar', 'targets', 'attendance-downloads', 'analysis', 'platform-data', 'activity']
});

function normalizeMaintenanceLocks(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(Object.entries(MAINTENANCE_SECTION_IDS).map(([role, ids]) => {
    const roleSource = source[role] && typeof source[role] === 'object' && !Array.isArray(source[role]) ? source[role] : {};
    const locks = {};
    ids.forEach(id => {
      const entry = roleSource[id];
      if (entry === true || entry?.locked === true) locks[id] = {
        locked: true,
        updatedAt: String(entry?.updatedAt || ''),
        updatedBy: String(entry?.updatedBy || 'PIC')
      };
    });
    return [role, locks];
  }));
}

function resumeGeoPoint(value) {
  const source = value && typeof value === 'object' ? value : {};
  const latitude = Number(source.latitude);
  const longitude = Number(source.longitude);
  const accuracy = Number(source.accuracy);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy) || accuracy <= 0) return null;
  return { latitude, longitude, accuracy, verifiedAt: String(source.verifiedAt || new Date().toISOString()) };
}

function resumeGeoDistanceMeters(left, right) {
  const a = resumeGeoPoint(left);
  const b = resumeGeoPoint(right);
  if (!a || !b) return Number.POSITIVE_INFINITY;
  const toRadians = value => value * Math.PI / 180;
  const latitude = toRadians(b.latitude - a.latitude);
  const longitude = toRadians(b.longitude - a.longitude);
  const haversine = Math.sin(latitude / 2) ** 2
    + Math.cos(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude)) * Math.sin(longitude / 2) ** 2;
  return 2 * 6371000 * Math.atan2(Math.sqrt(haversine), Math.sqrt(Math.max(0, 1 - haversine)));
}

function officeResumeLocationCheck(state, attendance, location) {
  const current = resumeGeoPoint(location);
  if (!current) return { ok: false, code: 'RESUME_LOCATION_REQUIRED', message: 'Aktifkan izin lokasi dan coba klik Lanjut Live lagi.' };
  const linkedPresence = attendance?.presenceId
    ? (state.presenceRecords || []).find(item => String(item.id) === String(attendance.presenceId))
    : (state.presenceRecords || []).find(item => String(item.hostId) === String(attendance?.hostId) && String(item.date) === String(attendance?.date) && item.status !== 'Dibatalkan');
  const anchor = resumeGeoPoint(attendance?.location) || resumeGeoPoint(linkedPresence?.location);
  if (!anchor) return { ok: false, code: 'OFFICE_LOCATION_UNAVAILABLE', message: 'Lokasi kantor pada absensi awal belum tersedia. Ulangi absensi kehadiran dengan GPS yang aktif sebelum melanjutkan live.' };
  const officeRadius = Math.min(500, Math.max(50, Number(state.operationalSettings?.officeRadiusMeters) || DEFAULT_OPERATIONAL_SETTINGS.officeRadiusMeters));
  const distanceMeters = resumeGeoDistanceMeters(anchor, current);
  const allowedRadiusMeters = officeRadius + Math.min(100, current.accuracy) + Math.min(50, anchor.accuracy);
  if (!Number.isFinite(distanceMeters) || distanceMeters > allowedRadiusMeters) {
    return { ok: false, code: 'OFFICE_GEOFENCE_FAILED', distanceMeters: Math.round(distanceMeters), allowedRadiusMeters: Math.round(allowedRadiusMeters), message: `Live belum dapat dilanjutkan karena Anda berada di luar area kantor (jarak terdeteksi sekitar ${Math.round(distanceMeters)} m). Kembali ke area kantor lalu coba lagi.` };
  }
  return { ok: true, location: current, distanceMeters: Math.round(distanceMeters), allowedRadiusMeters: Math.round(allowedRadiusMeters) };
}

const DEFAULT_ANALYSIS_SETTINGS = {
  period: 'day',
  anchorDate: '',
  rangeStart: '',
  rangeEnd: '',
  compareDate: '',
  updatedAt: '',
  updatedBy: 'PIC'
};

const ANALYSIS_VIEW_IDS = ['pic-overview', 'pic-performance', 'manager-overview', 'manager-performance', 'host-overview', 'host-performance'];

function normalizeAnalysisSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const validDate = candidate => /^\d{4}-\d{2}-\d{2}$/.test(String(candidate || ''));
  const requestedPeriod = String(source.period || '');
  const period = ['day', 'week', 'month', 'custom'].includes(requestedPeriod) ? requestedPeriod : 'day';
  const anchorDate = validDate(source.anchorDate) ? String(source.anchorDate) : localDateInJakarta();
  let rangeStart = validDate(source.rangeStart) ? String(source.rangeStart) : '';
  let rangeEnd = validDate(source.rangeEnd) ? String(source.rangeEnd) : '';
  if (period === 'custom') {
    rangeStart = rangeStart || anchorDate;
    rangeEnd = rangeEnd || rangeStart;
    if (rangeStart > rangeEnd) [rangeStart, rangeEnd] = [rangeEnd, rangeStart];
  } else {
    rangeStart = '';
    rangeEnd = '';
  }
  return {
    ...DEFAULT_ANALYSIS_SETTINGS,
    ...source,
    period,
    anchorDate: period === 'custom' ? rangeStart : anchorDate,
    rangeStart,
    rangeEnd,
    compareDate: validDate(source.compareDate) ? String(source.compareDate) : '',
    updatedAt: String(source.updatedAt || ''),
    updatedBy: String(source.updatedBy || 'PIC')
  };
}

function normalizeAnalysisViewSettings(value, fallback = DEFAULT_ANALYSIS_SETTINGS) {
  const source = value && typeof value === 'object' ? value : {};
  const fallbackSettings = normalizeAnalysisSettings(fallback);
  return Object.fromEntries(ANALYSIS_VIEW_IDS.map(viewId => [viewId, normalizeAnalysisSettings(source[viewId] || fallbackSettings)]));
}

function normalizeHostViolation(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    id: String(source.id || `host-violation-${Date.now()}-${index}`),
    hostId: String(source.hostId || '').trim(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : localDateInJakarta(),
    category: String(source.category || 'Lainnya').trim().slice(0, 120),
    detail: String(source.detail || '').trim().slice(0, 1200),
    points: Math.min(100, Math.max(0, Number(source.points) || 0)),
    evidenceImage: validateEvidenceImage(source.evidenceImage || source.evidence || '', 2 * 1024 * 1024) ? String(source.evidenceImage || source.evidence || '') : '',
    evidenceFileName: String(source.evidenceFileName || '').trim().slice(0, 180),
    evidenceNote: String(source.evidenceNote || '').trim().slice(0, 800),
    createdBy: String(source.createdBy || 'PIC').trim().slice(0, 120),
    createdAt: String(source.createdAt || ''),
    updatedAt: String(source.updatedAt || source.createdAt || '')
  };
}

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return /^\S+@\S+\.\S+$/.test(email) ? email.slice(0, 320) : '';
}

function hashPicPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const normalized = String(password || '');
  return `scrypt$${salt}$${crypto.scryptSync(normalized, salt, 64).toString('hex')}`;
}

function verifyPicPassword(password, encoded) {
  const value = String(encoded || '');
  const parts = value.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt' || !parts[1] || !/^[a-f0-9]+$/i.test(parts[2])) return false;
  try {
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(String(password || ''), parts[1], expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

function isScryptHash(value) {
  return /^scrypt\$[^$]+\$[a-f0-9]+$/i.test(String(value || ''));
}

function base64UrlEncode(value) {
  return Buffer.from(value).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(value) {
  const text = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  if (!text || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  try { return Buffer.from(text, 'base64'); } catch { return null; }
}

function hostPasswordVaultKey() {
  const configured = String(process.env[HOST_PASSWORD_VAULT_KEY_ENV] || '').trim();
  if (configured) return crypto.createHash('sha256').update(configured).digest();
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (fs.existsSync(HOST_PASSWORD_VAULT_FILE)) {
    const stored = fs.readFileSync(HOST_PASSWORD_VAULT_FILE);
    if (stored.length === 32) return stored;
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(HOST_PASSWORD_VAULT_FILE, generated, { mode: 0o600 });
  try { fs.chmodSync(HOST_PASSWORD_VAULT_FILE, 0o600); } catch {}
  return generated;
}

function privateConfigEncryptionKey() {
  const configured = String(process.env[PRIVATE_CONFIG_ENCRYPTION_KEY_ENV] || '').trim();
  if (configured) {
    if (configured.length < 32) throw new Error(`${PRIVATE_CONFIG_ENCRYPTION_KEY_ENV} harus berisi minimal 32 karakter.`);
    return crypto.createHash('sha256').update(configured).digest();
  }
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (fs.existsSync(PRIVATE_CONFIG_ENCRYPTION_KEY_FILE)) {
    const stored = fs.readFileSync(PRIVATE_CONFIG_ENCRYPTION_KEY_FILE);
    if (stored.length !== 32) throw new Error('Kunci enkripsi konfigurasi privat rusak; pulihkan file kunci dari backup sebelum menjalankan aplikasi.');
    return stored;
  }
  const generated = crypto.randomBytes(32);
  try {
    fs.writeFileSync(PRIVATE_CONFIG_ENCRYPTION_KEY_FILE, generated, { flag: 'wx', mode: 0o600 });
    try { fs.chmodSync(PRIVATE_CONFIG_ENCRYPTION_KEY_FILE, 0o600); } catch {}
    return generated;
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const stored = fs.readFileSync(PRIVATE_CONFIG_ENCRYPTION_KEY_FILE);
    if (stored.length !== 32) throw new Error('Kunci enkripsi konfigurasi privat rusak; pulihkan file kunci dari backup sebelum menjalankan aplikasi.');
    return stored;
  }
}

function isHostPasswordVault(value) {
  return /^aes-256-gcm\$[^$]+\$[^$]+\$[^$]+$/.test(String(value || ''));
}

function encryptHostPassword(password) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', hostPasswordVaultKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(password || ''), 'utf8'), cipher.final()]);
  return `aes-256-gcm$${base64UrlEncode(iv)}$${base64UrlEncode(cipher.getAuthTag())}$${base64UrlEncode(ciphertext)}`;
}

function decryptHostPassword(value) {
  const parts = String(value || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'aes-256-gcm') return '';
  const iv = base64UrlDecode(parts[1]);
  const tag = base64UrlDecode(parts[2]);
  const ciphertext = base64UrlDecode(parts[3]);
  if (!iv || iv.length !== 12 || !tag || tag.length !== 16 || !ciphertext) return '';
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', hostPasswordVaultKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch { return ''; }
}

function secretHint(value) {
  const text = String(value || '');
  if (!text) return '';
  return `••••${text.slice(-2)}`;
}

function hashRecoveryCode(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function normalizePicProfile(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const legacyPassword = String(source.password || '');
  const passwordHash = String(source.passwordHash || '').startsWith('scrypt$')
    ? String(source.passwordHash)
    : legacyPassword ? hashPicPassword(legacyPassword) : '';
  const email = normalizeEmail(source.email);
  const verification = source.emailVerification && typeof source.emailVerification === 'object' ? source.emailVerification : {};
  return {
    id: String(source.id || `pic-${index + 1}`),
    name: String(source.name || source.username || `PIC ${index + 1}`).trim().slice(0, 160),
    username: String(source.username || source.name || '').trim().slice(0, 120),
    email,
    emailVerified: Boolean(source.emailVerified === true && email),
    emailVerifiedAt: String(source.emailVerifiedAt || ''),
    emailVerification: {
      email: normalizeEmail(verification.email),
      codeHash: String(verification.codeHash || '').trim().slice(0, 128),
      expiresAt: String(verification.expiresAt || ''),
      requestedAt: String(verification.requestedAt || ''),
      sentAt: String(verification.sentAt || '')
    },
    passwordHash,
    passwordUpdatedAt: String(source.passwordUpdatedAt || ''),
    passwordChangeRequired: source.passwordChangeRequired === true,
    temporaryPasswordExpiresAt: String(source.temporaryPasswordExpiresAt || ''),
    temporaryPasswordUsedAt: String(source.temporaryPasswordUsedAt || ''),
    profilePhoto: validateHostProfilePhoto(source.profilePhoto) ? String(source.profilePhoto || '') : '',
    profileUpdatedAt: String(source.profileUpdatedAt || ''),
    status: source.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString())
  };
}

function normalizeHostRecord(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const legacyPassword = String(source.password || source.passwordSecret || '');
  const passwordHash = isScryptHash(source.passwordHash)
    ? String(source.passwordHash)
    : legacyPassword ? hashPicPassword(legacyPassword) : '';
  const passwordVault = isHostPasswordVault(source.passwordVault)
    ? String(source.passwordVault)
    : legacyPassword ? encryptHostPassword(legacyPassword) : '';
  const { password, passwordSecret, plainPassword, cloudPassword, ...withoutPlaintextPassword } = source;
  return {
    ...withoutPlaintextPassword,
    id: String(source.id || `host-${index + 1}`).trim(),
    passwordHash,
    passwordVault,
    passwordConfigured: Boolean(passwordHash || passwordVault),
    accountStatus: source.accountStatus === 'Nonaktif' ? 'Nonaktif' : 'Aktif'
  };
}

function normalizePerformanceAssessment(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const month = /^\d{4}-\d{2}$/.test(String(source.month || '')) ? String(source.month) : localDateInJakarta().slice(0, 7);
  return {
    id: String(source.id || `performance-assessment-${source.hostId || 'host'}-${month}-${index}`).trim(),
    hostId: String(source.hostId || '').trim(),
    month,
    score: Math.min(100, Math.max(0, Number(source.score) || 0)),
    note: String(source.note || '').trim().slice(0, 1600),
    picId: String(source.picId || '').trim(),
    picName: String(source.picName || 'PIC').trim().slice(0, 160),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString())
  };
}

const DEFAULT_HOST_VIOLATION_CATEGORIES = [
  { id: 'late', name: 'Terlambat / tidak siap', severity: 'ringan', penalty: 3, enabled: true },
  { id: 'not-present-live', name: 'Tidak muncul saat live', severity: 'berat', penalty: 18, enabled: true },
  { id: 'platform-mention', name: 'Menyebutkan platform lain', severity: 'kritis', penalty: 30, enabled: true },
  { id: 'sop', name: 'Pelanggaran SOP live', severity: 'sedang', penalty: 10, enabled: true },
  { id: 'incomplete-report', name: 'Report tidak lengkap', severity: 'sedang', penalty: 8, enabled: true },
  { id: 'other', name: 'Lainnya', severity: 'sedang', penalty: 10, enabled: true }
];

function normalizeHostViolationCategories(value) {
  const source = Array.isArray(value) && value.length ? value : DEFAULT_HOST_VIOLATION_CATEGORIES;
  const seen = new Set();
  return source.map((item, index) => {
    const sourceItem = item && typeof item === 'object' ? item : {};
    const id = String(sourceItem.id || `violation-category-${index + 1}`).trim().slice(0, 100);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    return {
      id,
      name: String(sourceItem.name || sourceItem.label || 'Kategori pelanggaran').trim().slice(0, 120),
      severity: ['ringan', 'sedang', 'berat', 'kritis'].includes(String(sourceItem.severity)) ? String(sourceItem.severity) : 'sedang',
      penalty: Math.min(100, Math.max(0, Number(sourceItem.penalty ?? sourceItem.points) || 0)),
      enabled: sourceItem.enabled !== false,
      createdAt: String(sourceItem.createdAt || ''),
      updatedAt: String(sourceItem.updatedAt || '')
    };
  }).filter(Boolean);
}

function normalizeWhatsAppGroupUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const hostname = parsed.hostname.toLowerCase();
    const validHost = hostname === 'wa.me' || hostname === 'chat.whatsapp.com' || hostname === 'web.whatsapp.com' || hostname.endsWith('.whatsapp.com');
    return parsed.protocol === 'https:' && validHost ? parsed.toString() : '';
  } catch {
    return '';
  }
}

const NOTIFICATION_EVENT_KEYS = ['gmvGap', 'durationGap', 'previousGap', 'targetAchieved', 'late', 'absence', 'performanceDrop', 'violation', 'cleaningDuty', 'assetLoanPending'];
const NOTIFICATION_ROLES = ['Host', 'PIC', 'Manager'];
const NOTIFICATION_PAGES = ['overview', 'alerts', 'performance'];
const DEFAULT_NOTIFICATION_CUSTOM_RULES = [
  { id: 'rule-gmv-gap', name: 'Gap GMV', event: 'gmvGap', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'warning', titleTemplate: '{host} belum mencapai target GMV', bodyTemplate: 'Aktual {actual_gmv} dari target {target_gmv} · gap {gap_gmv}.', metaTemplate: 'Data report/live · {date}', icon: '↘', sound: true, popup: true, onlyWhenData: true, repeatMinutes: 5 },
  { id: 'rule-duration-gap', name: 'Gap durasi live', event: 'durationGap', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'warning', titleTemplate: '{host} belum mencapai target durasi live', bodyTemplate: 'Aktual {actual_duration} dari target {target_duration} · gap {gap_duration}.', metaTemplate: 'Data report/live · {date}', icon: '◷', sound: true, popup: true, onlyWhenData: true, repeatMinutes: 5 },
  { id: 'rule-previous-gap', name: 'Gap periode sebelumnya', event: 'previousGap', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'warning', titleTemplate: '{host} memiliki gap periode sebelumnya', bodyTemplate: 'Gap periode sebelumnya {gap_gmv} masuk ke target efektif berikutnya.', metaTemplate: 'Target {target_gmv} · aktual {actual_gmv}', icon: '↗', sound: false, popup: true, onlyWhenData: true, repeatMinutes: 15 },
  { id: 'rule-target-achieved', name: 'Target tercapai', event: 'targetAchieved', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'info', titleTemplate: '{host} mencapai target', bodyTemplate: '{original_body}', metaTemplate: 'Pencapaian live · {date}', icon: '✓', sound: false, popup: true, onlyWhenData: true, repeatMinutes: 15 },
  { id: 'rule-late', name: 'Terlambat / belum absen', event: 'late', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'warning', titleTemplate: '{host} terlambat atau belum absen', bodyTemplate: '{original_body}', metaTemplate: '{original_meta}', icon: '◷', sound: true, popup: true, onlyWhenData: true, repeatMinutes: 5 },
  { id: 'rule-absence', name: 'Izin / sakit', event: 'absence', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'critical', titleTemplate: '{host} memiliki pengajuan tidak hadir', bodyTemplate: '{original_body}', metaTemplate: '{original_meta}', icon: 'i', sound: true, popup: true, onlyWhenData: true, repeatMinutes: 5 },
  { id: 'rule-performance-drop', name: 'Performa kritis / turun', event: 'performanceDrop', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'critical', titleTemplate: '{host} mengalami peringatan performa', bodyTemplate: '{original_body}', metaTemplate: '{original_meta}', icon: '⚠', sound: true, popup: true, onlyWhenData: true, repeatMinutes: 5 },
  { id: 'rule-violation', name: 'Pelanggaran Host', event: 'violation', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts', 'performance'], priority: 'critical', titleTemplate: '{host} memiliki catatan pelanggaran baru', bodyTemplate: '{original_body}', metaTemplate: 'Catatan PIC · memengaruhi nilai performa', icon: '⚠', sound: true, popup: true, onlyWhenData: true, repeatMinutes: 5 },
  { id: 'rule-cleaning-duty', name: 'Piket bersih', event: 'cleaningDuty', enabled: true, audiences: ['Host', 'PIC', 'Manager'], pages: ['overview', 'alerts'], priority: 'warning', titleTemplate: '{host} mendapat jadwal piket', bodyTemplate: '{original_body}', metaTemplate: '{original_meta}', icon: '♧', sound: false, popup: true, onlyWhenData: true, repeatMinutes: 30 },
  { id: 'rule-asset-loan-pending', name: 'Peminjaman aset menunggu', event: 'assetLoanPending', enabled: true, audiences: ['PIC', 'Manager'], pages: ['overview', 'alerts'], priority: 'critical', titleTemplate: '{original_title}', bodyTemplate: '{original_body}', metaTemplate: '{original_meta}', icon: '▣', sound: true, popup: true, onlyWhenData: true, repeatMinutes: 5 }
];

function normalizeNotificationCustomRules(value) {
  const source = Array.isArray(value) ? value : DEFAULT_NOTIFICATION_CUSTOM_RULES;
  const seen = new Set();
  return source.map((item, index) => {
    const raw = item && typeof item === 'object' ? item : {};
    const id = String(raw.id || `notification-rule-${Date.now()}-${index}`).trim().slice(0, 120);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const audiences = uniqueStringIds(raw.audiences).filter(value => NOTIFICATION_ROLES.includes(value));
    const pages = uniqueStringIds(raw.pages).filter(value => NOTIFICATION_PAGES.includes(value));
    return {
      id,
      name: String(raw.name || raw.title || `Aturan notifikasi ${index + 1}`).trim().slice(0, 120),
      event: NOTIFICATION_EVENT_KEYS.includes(String(raw.event)) ? String(raw.event) : 'performanceDrop',
      enabled: raw.enabled !== false,
      audiences: audiences.length ? audiences : [...NOTIFICATION_ROLES],
      pages: pages.length ? pages : [...NOTIFICATION_PAGES],
      priority: ['info', 'warning', 'critical'].includes(String(raw.priority)) ? String(raw.priority) : 'info',
      titleTemplate: String(raw.titleTemplate || raw.title || '{original_title}').trim().slice(0, 320),
      bodyTemplate: String(raw.bodyTemplate || raw.body || '{original_body}').trim().slice(0, 1600),
      metaTemplate: String(raw.metaTemplate || raw.meta || '{original_meta}').trim().slice(0, 500),
      icon: String(raw.icon || '!').trim().slice(0, 8),
      sound: raw.sound !== false,
      popup: raw.popup !== false,
      onlyWhenData: raw.onlyWhenData !== false,
      repeatMinutes: Math.max(1, Math.min(1440, Math.trunc(Number(raw.repeatMinutes) || 5))),
      createdAt: String(raw.createdAt || ''),
      updatedAt: String(raw.updatedAt || raw.createdAt || '')
    };
  }).filter(Boolean).slice(0, 100);
}

const DEFAULT_NOTIFICATION_SETTINGS = {
  enabled: true,
  realtimeEnabled: true,
  digestEnabled: true,
  popupEnabled: true,
  soundEnabled: true,
  frequency: 'realtime',
  intervalMinutes: 5,
  digestTime: '20:00',
  minimumPriority: 'info',
  whatsappGroupUrl: '',
  hostWarningSoundData: '',
  hostWarningSoundName: '',
  hostWarningSoundMime: '',
  rules: {
    gmvGap: { enabled: true },
    durationGap: { enabled: true },
    previousGap: { enabled: true },
    targetAchieved: { enabled: true },
    late: { enabled: true },
    absence: { enabled: true },
    performanceDrop: { enabled: true },
    violation: { enabled: true },
    cleaningDuty: { enabled: true },
    assetLoanPending: { enabled: true }
  },
  customRules: DEFAULT_NOTIFICATION_CUSTOM_RULES,
  destinations: {
    hostOverview: true,
    hostPerformance: true,
    picAlerts: true,
    picPerformance: true,
    managerOverview: true,
    managerPerformance: true
  },
  updatedAt: '',
  updatedBy: 'PIC'
};

const HOST_WARNING_SOUND_MAX_BYTES = 512 * 1024;

function normalizeNotificationSoundData(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const match = /^data:(audio\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(raw);
  if (!match) return '';
  try {
    const buffer = Buffer.from(match[2], 'base64');
    return buffer.length > 0 && buffer.length <= HOST_WARNING_SOUND_MAX_BYTES ? raw : '';
  } catch {
    return '';
  }
}

function normalizeNotificationSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const rules = Object.fromEntries(Object.keys(DEFAULT_NOTIFICATION_SETTINGS.rules).map(key => [key, {
    ...(DEFAULT_NOTIFICATION_SETTINGS.rules[key] || {}),
    ...(source.rules?.[key] || {}),
    enabled: source.rules?.[key]?.enabled !== false
  }]));
  return {
    ...DEFAULT_NOTIFICATION_SETTINGS,
    ...source,
    enabled: source.enabled !== false,
    realtimeEnabled: source.realtimeEnabled !== false,
    digestEnabled: source.digestEnabled !== false,
    popupEnabled: source.popupEnabled !== false,
    soundEnabled: source.soundEnabled !== false,
    frequency: ['realtime', 'hourly', 'daily'].includes(String(source.frequency)) ? String(source.frequency) : 'realtime',
    intervalMinutes: Math.max(1, Math.min(1440, Math.trunc(Number(source.intervalMinutes) || DEFAULT_NOTIFICATION_SETTINGS.intervalMinutes))),
    digestTime: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(source.digestTime || '')) ? String(source.digestTime) : '20:00',
    minimumPriority: ['info', 'warning', 'critical'].includes(String(source.minimumPriority)) ? String(source.minimumPriority) : 'info',
    whatsappGroupUrl: normalizeWhatsAppGroupUrl(source.whatsappGroupUrl),
    hostWarningSoundData: normalizeNotificationSoundData(source.hostWarningSoundData),
    hostWarningSoundName: String(source.hostWarningSoundName || '').trim().slice(0, 160),
    hostWarningSoundMime: String(source.hostWarningSoundMime || '').trim().slice(0, 80),
    rules,
    customRules: normalizeNotificationCustomRules(Object.prototype.hasOwnProperty.call(source, 'customRules') ? source.customRules : DEFAULT_NOTIFICATION_CUSTOM_RULES),
    destinations: { ...DEFAULT_NOTIFICATION_SETTINGS.destinations, ...(source.destinations || {}), picAlerts: source.destinations?.picAlerts ?? source.destinations?.picOverview ?? DEFAULT_NOTIFICATION_SETTINGS.destinations.picAlerts },
    updatedAt: String(source.updatedAt || ''),
    updatedBy: String(source.updatedBy || 'PIC')
  };
}

function uniqueStringIds(values) {
  return [...new Set((Array.isArray(values) ? values : [values]).map(value => String(value || '').trim()).filter(Boolean))];
}

/* Target uang selalu disimpan sebagai integer rupiah.  Endpoint tetap
   menerima input berformat "Rp3.000.000" supaya paste dari form mobile,
   spreadsheet, dan retry jaringan tidak mengubah nilainya menjadi NaN. */
function parseMoneyValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  const digits = raw.replace(/[^0-9-]/g, '');
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function splitIntegerGmv(value, index, count) {
  const total = Math.max(0, Math.round(Number(value) || 0));
  const slots = Math.max(1, Math.trunc(Number(count) || 1));
  const position = Math.max(0, Math.min(slots - 1, Math.trunc(Number(index) || 0)));
  const base = Math.floor(total / slots);
  return base + (position < total % slots ? 1 : 0);
}

/* Target durasi bulanan disimpan dalam menit supaya seluruh jalur target
   (weekday, carry-over, analitik, dan export) memakai satu satuan yang sama.
   UI menerima jam, lalu mengirim nilai ini dalam menit. */
function normalizeMonthlyDurationMinutes(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(31 * 24 * 60, Math.max(0, Math.round(parsed)));
}

const WEEKDAY_KEYS = ['0', '1', '2', '3', '4', '5', '6'];
const WEEKDAY_NAME_KEYS = {
  'minggu': '0', 'ahad': '0', 'sunday': '0',
  'senin': '1', 'monday': '1',
  'selasa': '2', 'tuesday': '2',
  'rabu': '3', 'wednesday': '3',
  'kamis': '4', 'thursday': '4',
  'jumat': '5', 'jum\'at': '5', 'friday': '5',
  'sabtu': '6', 'saturday': '6'
};

function normalizeWeekdayTargets(value, fallback = {}) {
  const source = value && typeof value === 'object' ? value : {};
  const fallbackGmv = parseMoneyValue(fallback.dailyTarget);
  const fallbackDurationMinutes = Math.max(0, Math.round((Number(fallback.dailyHoursTarget) || 0) * 60));
  const result = {};
  WEEKDAY_KEYS.forEach(day => {
    const named = Object.entries(WEEKDAY_NAME_KEYS).find(([, key]) => key === day)?.[0];
    const raw = source[day] ?? (named ? source[named] : undefined) ?? source[Number(day)];
    const row = raw && typeof raw === 'object' ? raw : {};
    const durationHours = Number(row.durationHours ?? row.hours ?? row.dailyHoursTarget);
    const durationMinutes = row.durationMinutes ?? row.dailyDurationMinutes ?? (Number.isFinite(durationHours) ? durationHours * 60 : undefined);
    result[day] = {
      gmv: parseMoneyValue(row.gmv ?? row.dailyTarget ?? row.gmvTarget ?? (typeof raw === 'number' ? raw : fallbackGmv)),
      durationMinutes: Math.max(0, Math.round(Number(durationMinutes ?? fallbackDurationMinutes) || 0))
    };
  });
  return result;
}

function normalizeDailyTargetPlan(value) {
  return hostTargetPlanEngine.normalizeDatePlan(value);
}

function weekdayTargetForDateServer(host, date) {
  const targetDate = String(date || '').slice(0, 10);
  const datedTarget = normalizeDailyTargetPlan(host?.dailyTargetPlan)[targetDate];
  if (datedTarget) return { gmv: parseMoneyValue(datedTarget.gmv), durationMinutes: Math.max(0, Math.round(Number(datedTarget.durationMinutes) || 0)) };
  const parsed = new Date(`${String(date || '').slice(0, 10)}T12:00:00Z`);
  const day = Number.isFinite(parsed.getTime()) ? String(parsed.getUTCDay()) : '1';
  const fallback = { dailyTarget: host?.dailyTarget, dailyHoursTarget: host?.dailyHoursTarget };
  const targets = normalizeWeekdayTargets(host?.weekdayTargets, fallback);
  const selected = targets[day] || {};
  return {
    gmv: parseMoneyValue(selected.gmv),
    durationMinutes: Math.max(0, Math.round(Number(selected.durationMinutes) || 0))
  };
}

function targetForHostOnDateServer(state, host, date) {
  if (state?.targets?.hostTargetMode === 'automatic' && String(host?.employment || '').toLocaleLowerCase('id-ID').includes('freelance')) {
    const targetDate = String(date || '').slice(0, 10);
    const monthProjection = freelanceTargetMonthProjectionServer(state, targetDate.slice(0, 7));
    const dayProjection = monthProjection.dates.find(item => item.date === targetDate);
    const computed = dayProjection?.rows.find(item => String(item.hostId) === String(host?.id))
      || freelanceTargetEngine.hostTargetForDate(state, host?.id, targetDate, state.targets.freelanceAutoSettings);
    return {
      gmv: Math.max(0, Math.round(Number(computed.targetGmv) || 0)),
      durationMinutes: Math.max(0, Math.round(Number(computed.durationMinutes) || 0)),
      baseGmv: Math.max(0, Math.round(Number(computed.plannedTargetGmv ?? computed.baseGmv) || 0)),
      gmvMode: 'automatic',
      carryInGmv: Math.max(0, Math.round(Number(computed.carryInGmv) || 0)),
      performanceAdjustmentGmv: Math.round(Number(computed.performanceAdjustmentGmv) || 0),
      actualGmv: Math.max(0, Math.round(Number(computed.actualGmv) || 0)),
      remainingTargetGmv: Math.max(0, Math.round(Number(computed.remainingTargetGmv ?? computed.currentShortfallGmv) || 0)),
      scheduled: Boolean(computed.scheduled)
    };
  }
  return weekdayTargetForDateServer(host, date);
}

function scheduleAssignedHostIds(schedule) {
  return uniqueStringIds([...(Array.isArray(schedule?.hostIds) ? schedule.hostIds : []), schedule?.hostId, schedule?.primaryHostId]);
}

function scheduleIncludesHost(schedule, hostId) {
  return scheduleAssignedHostIds(schedule).includes(String(hostId || '').trim());
}

function scheduleAssignmentType(source, assignedHostIds = []) {
  const explicit = String(source?.scheduleType || source?.assignmentType || source?.liveType || '').trim().toLowerCase();
  if (['team', 'team-live', 'shared', 'bersama', 'kelompok'].includes(explicit)) return 'team';
  if (['individual', 'personal', 'single', 'orang'].includes(explicit)) return 'individual';
  return assignedHostIds.length > 1 ? 'team' : 'individual';
}

function isTeamSchedule(schedule) {
  return scheduleAssignmentType(schedule, scheduleAssignedHostIds(schedule)) === 'team'
    && scheduleAssignedHostIds(schedule).length > 1;
}

function liveAssignedHostIds(live) {
  return uniqueStringIds([...(Array.isArray(live?.hostIds) ? live.hostIds : []), ...(Array.isArray(live?.sharedHostIds) ? live.sharedHostIds : []), live?.hostId]);
}

function liveParticipatingHostIds(live) {
  const assigned = liveAssignedHostIds(live);
  const source = Array.isArray(live?.participatingHostIds) ? uniqueStringIds(live.participatingHostIds) : assigned;
  return source.filter(hostId => assigned.includes(hostId));
}

function liveRestingHostIds(live) {
  return uniqueStringIds(Array.isArray(live?.restingHostIds) ? live.restingHostIds : [])
    .filter(hostId => liveParticipatingHostIds(live).includes(hostId));
}

function liveActiveHostIds(live) {
  const participating = liveParticipatingHostIds(live);
  const resting = liveRestingHostIds(live);
  const source = Array.isArray(live?.activeHostIds)
    ? uniqueStringIds(live.activeHostIds)
    : participating.filter(hostId => !resting.includes(hostId));
  return source.filter(hostId => participating.includes(hostId) && !resting.includes(hostId));
}

function allocateSharedGmvOrders(gmv, orders, hostIds = []) {
  const ids = uniqueStringIds(hostIds);
  const count = Math.max(1, ids.length);
  const totalGmv = Math.max(0, Math.round(Number(gmv) || 0));
  const totalOrders = Math.max(0, Math.trunc(Number(orders) || 0));
  const gmvBase = Math.floor(totalGmv / count);
  const gmvRemainder = totalGmv - gmvBase * count;
  const orderBase = Math.floor(totalOrders / count);
  const orderRemainder = totalOrders % count;
  return new Map(ids.map((hostId, index) => [hostId, {
    gmv: gmvBase + (index < gmvRemainder ? 1 : 0),
    orders: orderBase + (index < orderRemainder ? 1 : 0)
  }]));
}

function reportAssignedHostIds(report) {
  const ids = uniqueStringIds([...(Array.isArray(report?.hostIds) ? report.hostIds : []), ...(Array.isArray(report?.sharedHostIds) ? report.sharedHostIds : []), report?.hostId]);
  if (!isSpecialTalentReportRecord(report)) return ids;
  const specialId = ids.find(id => id.startsWith('special-talent:'));
  const name = normalizeSpecialTalentName(report?.specialTalentName || report?.hostName);
  return [specialId || (name ? specialTalentHostId(name) : ids[0])].filter(Boolean);
}

function normalizeReportSharedFields(report) {
  const rawAssignedHostIds = reportAssignedHostIds(report);
  const explicitType = String(report?.scheduleType || report?.assignmentType || '').toLowerCase();
  const explicitTeam = ['team', 'team-live', 'shared', 'bersama', 'kelompok'].includes(explicitType);
  const explicitIndividual = ['individual', 'personal', 'single', 'orang'].includes(explicitType);
  const teamReport = explicitTeam || (!explicitType && rawAssignedHostIds.length > 1);
  const assignedHostIds = explicitIndividual
    ? uniqueStringIds([report?.hostId || rawAssignedHostIds[0]])
    : rawAssignedHostIds;
  const delegateHostId = teamReport
    ? String(report?.reportDelegateHostId || report?.hostId || assignedHostIds[0] || '').trim()
    : String(report?.hostId || assignedHostIds[0] || '').trim();
  return {
    hostIds: assignedHostIds,
    sharedHostIds: teamReport && assignedHostIds.length > 1 ? assignedHostIds : [],
    scheduleType: teamReport && assignedHostIds.length > 1 ? 'team' : 'individual',
    assignmentType: teamReport && assignedHostIds.length > 1 ? 'team' : 'individual',
    reportDelegateHostId: teamReport ? (delegateHostId || assignedHostIds[0] || '') : ''
  };
}

function draftValueWithoutMedia(value) {
  if (Array.isArray(value)) {
    return value.slice(0, 32).map(item => draftValueWithoutMedia(item)).filter(item => item !== undefined);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).slice(0, 120).map(([key, item]) => [String(key).slice(0, 120), draftValueWithoutMedia(item)]));
  }
  if (typeof value === 'string' && /^data:image\//i.test(value)) return '[media pending final submit]';
  if (typeof value === 'string') return value.slice(0, 4000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  return value == null ? '' : String(value).slice(0, 4000);
}

function normalizeLiveReportDraft(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const status = ['Draft', 'Finalized', 'Cancelled'].includes(String(source.status || '')) ? String(source.status) : 'Draft';
  const accountSnapshots = (Array.isArray(source.accountSnapshots) ? source.accountSnapshots : []).slice(0, 100).map(item => ({
    accountId: String(item?.accountId || '').trim(),
    accountName: String(item?.accountName || '').trim().slice(0, 200),
    platform: String(item?.platform || '').trim().slice(0, 80),
    cumulativeGmv: parseMoneyValue(item?.cumulativeGmv),
    cumulativeOrders: Math.max(0, Math.trunc(Number(item?.cumulativeOrders) || 0)),
    liveTurnedOff: item?.liveTurnedOff === true,
    capturedAt: String(item?.capturedAt || '')
  })).filter(item => item.accountId);
  return {
    id: String(source.id || source.draftId || `live-report-draft-${Date.now()}-${index}`).trim(),
    idempotencyKey: String(source.idempotencyKey || source.reportRequestId || '').trim().slice(0, 180),
    status,
    hostId: String(source.hostId || '').trim(),
    hostName: String(source.hostName || 'Host').trim().slice(0, 160),
    hostIds: uniqueStringIds(source.hostIds),
    attendanceId: String(source.attendanceId || '').trim(),
    scheduleId: String(source.scheduleId || '').trim(),
    sessionId: String(source.sessionId || '').trim(),
    studio: String(source.studio || '').trim().slice(0, 120),
    segmentId: String(source.segmentId || '').trim(),
    action: String(source.action || 'finish').trim().slice(0, 60),
    targetStudio: String(source.targetStudio || '').trim().slice(0, 120),
    durationMinutes: Math.max(0, Math.min(720, Math.trunc(Number(source.durationMinutes) || 0))),
    keepLive: source.keepLive === true,
    values: draftValueWithoutMedia(source.values && typeof source.values === 'object' ? source.values : {}),
    fieldSnapshot: Array.isArray(source.fieldSnapshot) ? source.fieldSnapshot.slice(0, 80).map(item => ({
      id: String(item?.id || '').slice(0, 120),
      label: String(item?.label || '').slice(0, 200),
      type: String(item?.type || 'text').slice(0, 30),
      required: item?.required !== false,
      source: String(item?.source || 'custom').slice(0, 40)
    })).filter(item => item.id) : [],
    accountSnapshots,
    mediaSummary: {
      fieldsWithMedia: uniqueStringIds(source.mediaSummary?.fieldsWithMedia || []),
      mediaCount: Math.max(0, Math.min(32, Math.trunc(Number(source.mediaSummary?.mediaCount) || 0))),
      mediaDeferred: true
    },
    shortfallNote: String(source.shortfallNote || '').slice(0, 1200),
    bottleneck: String(source.bottleneck || '').slice(0, 1200),
    continuousImprovement: String(source.continuousImprovement || '').slice(0, 1200),
    supportActivities: normalizeSupportActivities(source.supportActivities),
    revision: Math.max(0, Math.trunc(Number(source.revision) || 0)),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    lastSyncedAt: String(source.lastSyncedAt || source.updatedAt || ''),
    updatedBy: String(source.updatedBy || '').slice(0, 160),
    serverVersion: Math.max(0, Math.trunc(Number(source.serverVersion) || 0)),
    finalReportId: String(source.finalReportId || '').trim(),
    finalizedAt: String(source.finalizedAt || '').trim()
  };
}

function normalizeReportAuditHistory(value) {
  return (Array.isArray(value) ? value : []).slice(-100).map(item => ({
    at: String(item?.at || item?.createdAt || new Date().toISOString()),
    action: String(item?.action || 'updated').slice(0, 80),
    actorRole: String(item?.actorRole || '').slice(0, 40),
    actorId: String(item?.actorId || '').slice(0, 160),
    actorName: String(item?.actorName || '').slice(0, 160),
    requestId: String(item?.requestId || '').slice(0, 180),
    note: String(item?.note || '').slice(0, 1200)
  }));
}

function reportIdentityValue(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/* Report lama pernah menyimpan nama Host, username, atau attendanceId tanpa
   hostId yang sama dengan master Host. Resolver ini memperbaiki assignment
   sekali di server, sehingga PIC, Host, dan SPV/Manager menerima report
   canonical yang identik melalui state dan SSE. */
function resolvedReportHostIds(report, hosts = [], schedules = [], attendance = []) {
  if (isSpecialTalentReportRecord(report)) return reportAssignedHostIds(report);
  const knownIds = new Set((Array.isArray(hosts) ? hosts : []).map(host => String(host?.id || '').trim()).filter(Boolean));
  const rawIds = reportAssignedHostIds(report);
  const validRawIds = rawIds.filter(id => knownIds.has(id));
  if (validRawIds.length) return validRawIds;

  const identityCandidates = [report?.hostName, report?.hostUsername, report?.username, report?.hostEmail, report?.email]
    .map(reportIdentityValue).filter(Boolean);
  const matchedHost = (Array.isArray(hosts) ? hosts : []).find(host => {
    const identities = [host?.name, host?.username, host?.email].map(reportIdentityValue).filter(Boolean);
    return identityCandidates.some(candidate => identities.includes(candidate));
  });
  if (matchedHost?.id && knownIds.has(String(matchedHost.id))) return [String(matchedHost.id)];

  const attendanceRow = (Array.isArray(attendance) ? attendance : []).find(item => String(item?.id || '') === String(report?.attendanceId || ''));
  const attendanceIds = reportAssignedHostIds(attendanceRow).filter(id => knownIds.has(id));
  if (attendanceIds.length) return attendanceIds;

  const scheduleRow = (Array.isArray(schedules) ? schedules : []).find(item => String(item?.id || '') === String(report?.scheduleId || ''));
  const scheduleIds = scheduleAssignedHostIds(scheduleRow).filter(id => knownIds.has(id));
  if (scheduleIds.length) return scheduleIds;

  /* Keep unknown ids for audit history. They will not be silently replaced by
     a different Host when no authoritative identity is available. */
  return rawIds;
}

function normalizeSpecialTalentName(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function specialTalentHostId(name) {
  const normalized = normalizeSpecialTalentName(name).toLowerCase();
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index += 1) hash = Math.imul(hash ^ normalized.charCodeAt(index), 16777619);
  const slug = normalized.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'guest';
  return `special-talent:${slug}-${(hash >>> 0).toString(36)}`;
}

function isSpecialTalentReportRecord(report) {
  if (!report || typeof report !== 'object') return false;
  const category = String(report.reportType || report.hostCategory || '').trim().toLowerCase();
  const ids = [...(Array.isArray(report.hostIds) ? report.hostIds : []), ...(Array.isArray(report.sharedHostIds) ? report.sharedHostIds : []), report.hostId].map(value => String(value || '').trim());
  const accountRows = Array.isArray(report.accountReports) ? report.accountReports : [];
  const requestId = String(report.reportRequestId || report.manualGroupId || '').trim();
  return category === 'special-talent'
    || normalizeSpecialTalentName(report.specialTalentName).length > 1
    || ids.some(id => id.startsWith('special-talent:'))
    || accountRows.some(row => String(row?.source || '') === 'manual-special-talent' || String(row?.accountId || '').startsWith('manual-special-'))
    || /^special-report(?:-|$)/i.test(requestId);
}

function normalizeCanonicalReportAssignment(report, hosts = [], schedules = [], attendance = []) {
  const source = report && typeof report === 'object' ? report : {};
  if (isSpecialTalentReportRecord(source)) {
    const specialName = normalizeSpecialTalentName(source.specialTalentName || source.hostName);
    const existingId = String(source.hostId || source.hostIds?.[0] || '').trim();
    const specialId = existingId.startsWith('special-talent:') ? existingId : specialTalentHostId(specialName);
    return {
      ...source,
      reportType: 'special-talent',
      hostCategory: 'special-talent',
      specialTalentName: specialName,
      hostId: specialId,
      hostName: specialName || source.hostName || 'Host Special Talent',
      hostIds: [specialId],
      sharedHostIds: [],
      scheduleType: 'individual',
      assignmentType: 'individual',
      isTeamSchedule: false,
      reportDelegateHostId: ''
    };
  }
  const assignedHostIds = resolvedReportHostIds(source, hosts, schedules, attendance);
  const explicitType = String(source.scheduleType || source.assignmentType || '').trim().toLowerCase();
  const explicitTeam = ['team', 'team-live', 'shared', 'bersama', 'kelompok'].includes(explicitType);
  const explicitIndividual = ['individual', 'personal', 'single', 'orang'].includes(explicitType);
  const teamReport = !explicitIndividual && (explicitTeam || assignedHostIds.length > 1);
  const requestedDelegate = String(source.reportDelegateHostId || source.hostId || '').trim();
  const delegateHostId = assignedHostIds.includes(requestedDelegate) ? requestedDelegate : (assignedHostIds[0] || requestedDelegate);
  const delegateHost = (Array.isArray(hosts) ? hosts : []).find(host => String(host?.id || '') === delegateHostId);
  const requestedReporter = String(source.reporterHostId || source.hostId || '').trim();
  const reporterHostId = assignedHostIds.includes(requestedReporter) ? requestedReporter : delegateHostId;
  const reporterHost = (Array.isArray(hosts) ? hosts : []).find(host => String(host?.id || '') === reporterHostId);
  return {
    ...source,
    hostId: teamReport ? reporterHostId : delegateHostId,
    hostName: teamReport ? (reporterHost?.name || source.hostName || '') : (delegateHost?.name || source.hostName || ''),
    ...(teamReport ? { reporterHostId } : {}),
    hostIds: assignedHostIds,
    sharedHostIds: teamReport && assignedHostIds.length > 1 ? assignedHostIds : [],
    scheduleType: teamReport && assignedHostIds.length > 1 ? 'team' : 'individual',
    assignmentType: teamReport && assignedHostIds.length > 1 ? 'team' : 'individual',
    isTeamSchedule: teamReport && assignedHostIds.length > 1,
    reportDelegateHostId: teamReport && assignedHostIds.length > 1 ? delegateHostId : ''
  };
}

function canonicalPlatformName(value) {
  const aliases = { tiktok: 'TikTok', shopee: 'Shopee', shope: 'Shopee', shoppe: 'Shopee', shoppee: 'Shopee', shoope: 'Shopee', lazada: 'Lazada' };
  const text = String(value || '').trim();
  const exact = aliases[text.toLowerCase().replace(/[^a-z]/g, '')];
  if (exact) return exact;
  const match = /(?<![a-z])(?:tik[\s-]*tok|shopp?e{1,2}|shoope|lazada)(?![a-z])/i.exec(text);
  return match ? aliases[match[0].toLowerCase().replace(/[^a-z]/g, '')] || '' : '';
}

function accountIdentityParts(account) {
  let platform = canonicalPlatformName(account?.platform) || canonicalPlatformName(account?.platformName);
  let name = String(account?.accountName || account?.name || account?.username || '').trim();
  const prefix = /^(tik\s*tok|shopp?e{1,2}|shoope|lazada)\s*(?:[:|·–—-]\s*)?/i.exec(name);
  if (!platform || /manual\s*pic/i.test(String(account?.platform || ''))) {
    platform = platform || canonicalPlatformName(name);
    if (prefix) { platform = canonicalPlatformName(prefix[1]); name = name.slice(prefix[0].length).trim(); }
  } else if (prefix && canonicalPlatformName(prefix[1]) === platform) {
    name = name.slice(prefix[0].length).trim();
  }
  const nameKey = name.normalize('NFKD').replace(/\p{Diacritic}/gu, '')
    .replace(/\bofficial\s+store\b/gi, 'official')
    .replace(/\bciomy\b/gi, ' ')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return { platform, nameKey, key: platform && nameKey ? `${platform.toLowerCase()}::${nameKey}` : '' };
}

function canonicalLiveAccountIndex(liveAccounts = []) {
  const accounts = (Array.isArray(liveAccounts) ? liveAccounts : []).filter(item => item && String(item.id || '').trim());
  const ordered = accounts.map((account, index) => ({ account, index }))
    .sort((a, b) => Number(a.account.status === 'Nonaktif') - Number(b.account.status === 'Nonaktif') || a.index - b.index)
    .map(item => item.account);
  const byIdentity = new Map();
  for (const account of ordered) {
    const identity = accountIdentityParts(account);
    if (identity.key && !byIdentity.has(identity.key)) byIdentity.set(identity.key, account);
  }
  const byId = new Map();
  const byStudioIdentity = new Map();
  for (const account of ordered) {
    const identity = accountIdentityParts(account);
    byId.set(String(account.id), account);
    const studio = String(account.studio || '').trim();
    if (studio && identity.key && !byStudioIdentity.has(`${studio}::${identity.key}`)) byStudioIdentity.set(`${studio}::${identity.key}`, account);
  }
  const byName = new Map();
  for (const account of byIdentity.values()) {
    const nameKey = accountIdentityParts(account).nameKey;
    if (!nameKey) continue;
    const matches = byName.get(nameKey) || [];
    matches.push(account);
    byName.set(nameKey, matches);
  }
  return { byId, byIdentity, byStudioIdentity, byName };
}

function canonicalLiveAccountReference(value, index, studioName = '') {
  const source = value && typeof value === 'object' ? value : {};
  const accountId = String(source.accountId || source.liveAccountId || source.id || '').trim();
  const identity = accountIdentityParts(source);
  let canonical = accountId ? index.byId.get(accountId) : null;
    if (!canonical && (source.accountId || source.liveAccountId)) return source;
  const studio = String(studioName || source.studio || source.fromStudio || '').trim();
  if (!canonical && identity.key) canonical = (studio && index.byStudioIdentity.get(`${studio}::${identity.key}`)) || index.byIdentity.get(identity.key) || null;
  if (!canonical && identity.nameKey && !identity.platform) {
    const matches = index.byName.get(identity.nameKey) || [];
    if (matches.length === 1) canonical = matches[0];
  }
  if (!canonical) return source;
  return {
    ...source,
    accountId: String(canonical.id),
    accountName: String(canonical.name || source.accountName || source.name || 'Akun Live'),
    platform: String(canonical.platform || source.platform || 'Lainnya')
  };
}

function normalizeReportAccountReferences(report, index) {
  const source = report && typeof report === 'object' ? report : {};
  return {
    ...source,
    ...(Array.isArray(source.accountReports) ? { accountReports: source.accountReports.map(item => canonicalLiveAccountReference(item, index, source.fromStudio)) } : {}),
    ...((source.accountId || source.accountName || source.liveAccountId || source.liveAccountName)
      ? (() => {
          const normalized = canonicalLiveAccountReference({
            accountId: source.accountId || source.liveAccountId,
            accountName: source.accountName || source.liveAccountName,
            platform: source.platform || source.platformName
          }, index, source.fromStudio);
          return normalized.accountId ? { accountId: normalized.accountId, accountName: normalized.accountName, platform: normalized.platform } : {};
        })()
      : {})
  };
}

function normalizeLiveSessionAccountReferences(live, index) {
  const source = live && typeof live === 'object' ? live : {};
  const accounts = (Array.isArray(source.accounts) ? source.accounts : []).map(account => {
    const accountId = String(account?.accountId || account?.id || '');
    const canonical = canonicalLiveAccountReference(account, index);
    return { ...canonical, accountId };
  });
  if (!accounts.length) return source;
  return {
    ...source,
    accounts,
    accountId: accounts[0].accountId,
    accountName: accounts.map(item => item.accountName).filter(Boolean).join(', '),
    platform: [...new Set(accounts.map(item => item.platform).filter(Boolean))].join(', ')
  };
}

function normalizeAttendanceAccountReferences(attendance, index) {
  const source = attendance && typeof attendance === 'object' ? attendance : {};
  const ids = Array.isArray(source.selectedAccountIds) ? source.selectedAccountIds.map(value => String(value || '').trim()).filter(Boolean) : [];
  if (!ids.length || ids.some(id=>!index.byId.has(id))) return source;
  const accounts = ids.map(id => canonicalLiveAccountReference({ accountId: id }, index)).filter(item => item.accountId);
  if (!accounts.length) return source;
  const platforms = [...new Set(accounts.map(item => item.platform).filter(Boolean))];
  return {
    ...source,
    accountName: accounts.map(item => item.accountName).filter(Boolean).join(', '),
    platform: platforms.join(', ')
  };
}

function normalizeSchedule(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const assigned = scheduleAssignedHostIds(source);
  const explicitType = String(source.scheduleType || source.assignmentType || source.liveType || '').trim().toLowerCase();
  const explicitIndividual = ['individual', 'personal', 'single', 'orang'].includes(explicitType);
  /* Data lama kadang menyimpan beberapa hostIds pada jadwal orang. Jika
     tipe jadwal sudah dinyatakan individual, host pertama/hostId utama adalah
     satu-satunya pemilik sesi; jangan membuat report Host berikutnya menjadi
     report delegasi hanya karena sisa hostIds lama. */
  const hostIds = explicitIndividual
    ? uniqueStringIds([source.hostId || source.primaryHostId || assigned[0]])
    : (assigned.length ? assigned : uniqueStringIds(source.hostId));
  const assignmentType = scheduleAssignmentType(source, hostIds);
  const teamSchedule = assignmentType === 'team' && hostIds.length > 1;
  const storedHostNames = uniqueStringIds(source.hostNames);
  const hostNames = explicitIndividual ? storedHostNames.slice(0, 1) : storedHostNames;
  return {
    ...source,
    id: String(source.id || `schedule-${index + 1}`),
    hostIds,
    hostNames,
    hostId: String(source.hostId || hostIds[0] || '').trim(),
    primaryHostId: String(source.primaryHostId || hostIds[0] || source.hostId || '').trim(),
    scheduleType: teamSchedule ? 'team' : 'individual',
    assignmentType: teamSchedule ? 'team' : 'individual',
    isTeamSchedule: teamSchedule,
    teamId: String(source.teamId || (teamSchedule ? source.id || '' : '')).trim(),
    reportDelegateHostId: teamSchedule ? String(source.reportDelegateHostId || source.delegateId || source.delegateHostId || hostIds[0] || '').trim() : '',
    reportDelegateHostName: String(source.reportDelegateHostName || '').trim(),
    date: String(source.date || '').trim(),
    studio: String(source.studio || '').trim(),
    start: normalizeScheduleTimeValue(source.start),
    end: normalizeScheduleTimeValue(source.end),
    breakMode: String(source.breakMode || 'Tanpa istirahat'),
    breakStart: normalizeScheduleTimeValue(source.breakStart),
    breakEnd: normalizeScheduleTimeValue(source.breakEnd),
    studioLabel: String(source.studioLabel || '').trim(),
    note: String(source.note || '')
  };
}

/* Cleaning duty is a first-class operational record.  Schedules are kept
   separately from live schedules so a day rollover can hide the active Host
   view without deleting the PIC history. */
const CLEANING_DUTY_PHOTO_MAX_BYTES = 4 * 1024 * 1024;

function normalizeCleaningDutySchedule(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const hostIds = uniqueStringIds([
    ...(Array.isArray(source.hostIds) ? source.hostIds : []),
    ...(Array.isArray(source.hostId) ? source.hostId : [source.hostId])
  ]);
  return {
    id: String(source.id || `cleaning-duty-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : '',
    startTime: normalizeScheduleTimeValue(source.startTime || source.start || source.time) || '08:00:00',
    endTime: normalizeScheduleTimeValue(source.endTime || source.end) || '10:00:00',
    hostIds,
    note: String(source.note || '').trim().slice(0, 1200),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    createdBy: String(source.createdBy || 'PIC').trim().slice(0, 160),
    updatedBy: String(source.updatedBy || source.createdBy || 'PIC').trim().slice(0, 160)
  };
}

function normalizeCleaningDutyReport(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const photo = String(source.photo || source.resultPhoto || source.image || '').trim();
  return {
    id: String(source.id || `cleaning-duty-report-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    dutyId: String(source.dutyId || '').trim(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : '',
    startTime: normalizeScheduleTimeValue(source.startTime || source.start) || '',
    endTime: normalizeScheduleTimeValue(source.endTime || source.end) || '',
    hostId: String(source.hostId || '').trim(),
    hostName: String(source.hostName || 'Host').trim().slice(0, 160),
    photo: validateEvidenceImage(photo, CLEANING_DUTY_PHOTO_MAX_BYTES) ? photo : '',
    status: 'Selesai',
    capturedAt: String(source.capturedAt || source.createdAt || new Date().toISOString()),
    createdAt: String(source.createdAt || source.capturedAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || source.capturedAt || new Date().toISOString())
  };
}

/* SOP Live Streaming is stored as canonical operational content.  Word files
   are parsed once into plain text so Host clients can read the SOP without
   needing a document viewer.  Tutorial videos remain binary data on the
   server state and are streamed through a role-protected endpoint. */
const LIVE_TUTORIAL_MIME_TYPES = ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'];

function decodeBase64Payload(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^data:[^;]+;base64,([A-Za-z0-9+/=\r\n]+)$/i);
  const encoded = match ? match[1].replace(/\s+/g, '') : raw.replace(/\s+/g, '');
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  try {
    const buffer = Buffer.from(encoded, 'base64');
    return buffer.length ? buffer : null;
  } catch { return null; }
}

function parseDocxText(buffer) {
  const documentXml = extractZipEntry(buffer, 'word/document.xml');
  if (!documentXml) throw new Error('File Word tidak valid atau tidak memiliki word/document.xml. Gunakan format .docx.');
  const xml = documentXml.toString('utf8');
  const text = xml
    .replace(/<w:tab\b[^>]*\/?>(?:<\/w:tab>)?/gi, '\t')
    .replace(/<w:br\b[^>]*\/?>(?:<\/w:br>)?/gi, '\n')
    .replace(/<\/w:p\s*>/gi, '\n')
    .replace(/<\/w:tr\s*>/gi, '\n')
    .replace(/<w:t\b[^>]*>([\s\S]*?)<\/w:t\s*>/gi, (_, value) => decodeXmlText(value))
    .replace(/<[^>]+>/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw new Error('Isi SOP Word kosong atau tidak dapat dibaca.');
  return text.slice(0, LIVE_SOP_TEXT_MAX_CHARS);
}

function normalizeLiveSopDocument(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const text = String(source.text || source.content || '').replace(/\r\n?/g, '\n').trim().slice(0, LIVE_SOP_TEXT_MAX_CHARS);
  const sourceFileName = String(source.sourceFileName || source.fileName || '').trim().slice(0, 240);
  const sourceType = String(source.sourceType || (/\.pdf$/i.test(sourceFileName) ? 'pdf' : 'docx')).toLowerCase() === 'pdf' ? 'pdf' : 'docx';
  const fileData = String(source.fileData || source.pdfData || '').trim();
  return {
    id: String(source.id || `live-sop-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    title: String(source.title || source.name || 'SOP Live Streaming').trim().slice(0, 240),
    text: sourceType === 'pdf' ? '' : text,
    sourceFileName,
    sourceType,
    mimeType: sourceType === 'pdf' ? 'application/pdf' : '',
    fileData: sourceType === 'pdf' ? fileData : '',
    fileSizeBytes: Math.max(0, Math.trunc(Number(source.fileSizeBytes) || (sourceType === 'pdf' ? decodeBase64Payload(fileData)?.length || 0 : 0))),
    hasFile: sourceType === 'pdf' && Boolean(fileData || source.r2Key || source.hasFile),
    ...(source.r2Key ? { r2Key: String(source.r2Key) } : {}),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || 'PIC').trim().slice(0, 160)
  };
}

function sanitizeLiveSopDocument(value) {
  if (!value) return null;
  const { fileData, pdfData, r2Key, ...safe } = value;
  return { ...safe, hasFile: Boolean(fileData || pdfData || r2Key || value.hasFile) };
}

function normalizeTutorialMime(value) {
  const mime = String(value || '').trim().toLowerCase().split(';')[0];
  return LIVE_TUTORIAL_MIME_TYPES.includes(mime) ? mime : '';
}

function inferTutorialMime(value, fileName = '') {
  return normalizeTutorialMime(value) || ({
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.ogg': 'video/ogg',
    '.ogv': 'video/ogg',
    '.mov': 'video/quicktime'
  }[path.extname(String(fileName || '').trim()).toLowerCase()] || '');
}

function normalizeLiveTutorialVideo(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const videoData = String(source.videoData || source.data || '').trim();
  const mimeType = normalizeTutorialMime(source.mimeType || videoData.match(/^data:([^;]+);/i)?.[1]);
  const validData = videoData && mimeType && decodeBase64Payload(videoData) ? videoData : '';
  return {
    id: String(source.id || `live-tutorial-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    title: String(source.title || source.name || 'Tutorial Live Streaming').trim().slice(0, 240),
    description: String(source.description || '').trim().slice(0, 1200),
    fileName: String(source.fileName || 'tutorial-live-streaming').trim().replace(/[\r\n"\\]/g, '_').slice(0, 240),
    mimeType,
    videoData: validData,
    fileSizeBytes: Math.max(0, Math.trunc(Number(source.fileSizeBytes) || (decodeBase64Payload(validData)?.length || 0))),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || 'PIC').trim().slice(0, 160)
  };
}

function sanitizeLiveTutorialVideo(value) {
  if (!value) return null;
  const { videoData, ...safe } = value;
  return { ...safe, hasVideo: Boolean(videoData), downloadName: safe.fileName || 'tutorial-live-streaming.mp4' };
}

const DEFAULT_STUDIOS = [
  { id:'studio-1', name:'Studio 1', status:'Aktif', dailyHoursTarget:23, createdAt:'', updatedAt:'' },
  { id:'studio-2', name:'Studio 2', status:'Aktif', dailyHoursTarget:23, createdAt:'', updatedAt:'' }
];

function normalizeStudios(value, liveSessions = {}, dailyTarget = 23) {
  const source = Array.isArray(value) ? value : [];
  const fallbackNames = [...new Set(['Studio 1','Studio 2', ...Object.keys(liveSessions || {})])];
  const rows = (source.length ? source : fallbackNames.map((name,index)=>({ id:`studio-${index+1}`, name, status:'Aktif', dailyHoursTarget:dailyTarget }))).map((item,index)=>({
    id:String(item?.id || `studio-${index+1}`),
    name:String(item?.name || `Studio ${index+1}`).trim(),
    status:item?.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    dailyHoursTarget:Math.min(24,Math.max(1,Number(item?.dailyHoursTarget)||Number(dailyTarget)||23)),
    createdAt:String(item?.createdAt || ''),
    updatedAt:String(item?.updatedAt || ''),
    controlUpdatedAt:String(item?.controlUpdatedAt || ''),
    controlUpdatedBy:String(item?.controlUpdatedBy || ''),
    controlAction:String(item?.controlAction || ''),
    controlNote:String(item?.controlNote || '').slice(0, 1200)
  })).filter(item=>item.name);
  const unique=[]; const seen=new Set();
  rows.forEach(row=>{const key=row.name.toLowerCase();if(seen.has(key))return;seen.add(key);unique.push(row);});
  DEFAULT_STUDIOS.forEach((fallback,index)=>{if(!seen.has(fallback.name.toLowerCase()))unique.splice(index,0,{...fallback,dailyHoursTarget:Number(dailyTarget)||23});});
  return unique;
}

function normalizeStudioControlEvent(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  return {
    id: String(source.id || `studio-control-${Date.now()}-${index}`),
    studio: String(source.studio || '').trim(),
    action: String(source.action || 'unknown').trim(),
    at: String(source.at || source.createdAt || new Date().toISOString()),
    by: String(source.by || source.createdBy || 'PIC').trim(),
    picId: String(source.picId || '').trim(),
    note: String(source.note || '').trim().slice(0, 1200),
    previousStatus: String(source.previousStatus || '').trim(),
    nextStatus: String(source.nextStatus || '').trim(),
    previousHostId: String(source.previousHostId || '').trim(),
    previousHostName: String(source.previousHostName || '').trim(),
    nextHostId: String(source.nextHostId || '').trim(),
    nextHostName: String(source.nextHostName || '').trim(),
    reportId: String(source.reportId || '').trim(),
    autoPromoted: source.autoPromoted === true,
    autoPromotedHostId: String(source.autoPromotedHostId || '').trim(),
    autoPromotedHostName: String(source.autoPromotedHostName || '').trim(),
    correctedByPic: source.correctedByPic !== false,
    accountSnapshotCount: Math.max(0, Math.trunc(Number(source.accountSnapshotCount) || 0)),
    actualGmv: parseMoneyValue(source.actualGmv),
    actualOrders: Math.max(0, Math.trunc(Number(source.actualOrders) || 0))
  };
}

function studioNames(state, activeOnly = false) {
  return normalizeStudios(state?.studios, state?.liveSessions, state?.operationalSettings?.dailyStudioHoursTarget || 23).filter(item=>!activeOnly || item.status !== 'Nonaktif').map(item=>item.name);
}

function validStudio(state, name, activeOnly = false) {
  return studioNames(state, activeOnly).includes(String(name || ''));
}

/* Asset inventory + no-login loan workflow.  Assets deliberately live in the
   same canonical JSON state as studios, schedules, attendance, and reports so
   a PIC decision is immediately visible to every connected dashboard. */
const ASSET_SUPPORT_STUDIO_ID = 'support-assets';
const ASSET_STATUSES = ['Aktif', 'Nonaktif'];
const ASSET_FEASIBILITY_STATUSES = ['Layak', 'Perlu Maintenance', 'Tidak Layak'];
const ASSET_MAINTENANCE_STATUSES = ['Baik', 'Terjadwal', 'Perlu Maintenance', 'Dalam Perbaikan'];
const ASSET_UNAVAILABLE_MAINTENANCE_STATUSES = ['Perlu Maintenance', 'Dalam Perbaikan'];
const ASSET_LOAN_STATUSES = ['Draft', 'Menunggu', 'Disetujui', 'Ditolak', 'Dibatalkan'];
const ASSET_LOAN_REMINDER_INTERVAL_MS = 5 * 60 * 1000;

function assetStudioInfo(source, studios = []) {
  const rawScope = String(source?.scope || '').toLowerCase();
  const rawId = String(source?.studioId || '').trim();
  const rawName = String(source?.studioName || source?.studio || '').trim();
  if (rawScope === 'support' || rawId === ASSET_SUPPORT_STUDIO_ID || /^(support|umum|pendukung)/i.test(rawName)) {
    return { scope: 'support', studioId: ASSET_SUPPORT_STUDIO_ID, studioName: 'Support / Umum' };
  }
  const match = studios.find(item => item.id === rawId || item.name === rawName)
    || studios.find(item => item.name.toLowerCase() === rawName.toLowerCase());
  if (match) return { scope: 'studio', studioId: String(match.id), studioName: String(match.name) };
  return { scope: 'studio', studioId: rawId, studioName: rawName || 'Studio 1' };
}

function normalizeAsset(item, index = 0, studios = []) {
  const source = item && typeof item === 'object' ? item : {};
  const location = assetStudioInfo(source, studios);
  const feasibilityStatus = ASSET_FEASIBILITY_STATUSES.includes(String(source.feasibilityStatus)) ? String(source.feasibilityStatus) : 'Layak';
  const maintenanceStatus = ASSET_MAINTENANCE_STATUSES.includes(String(source.maintenanceStatus)) ? String(source.maintenanceStatus) : 'Baik';
  return {
    id: String(source.id || `asset-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    scope: location.scope,
    studioId: location.studioId,
    studioName: location.studioName,
    image: validateEvidenceImage(source.image || source.photo || '', 2 * 1024 * 1024) ? String(source.image || source.photo || '') : '',
    name: String(source.name || source.assetName || '').trim().slice(0, 240),
    quantity: Math.max(0, Math.min(100000, Math.trunc(Number(source.quantity ?? source.totalQuantity) || 0))),
    unitPrice: parseMoneyValue(source.unitPrice ?? source.price),
    ageMonths: Math.max(0, Math.min(2400, Math.trunc(Number(source.ageMonths ?? source.assetAgeMonths) || 0))),
    feasibilityStatus,
    maintenanceStatus,
    maintenanceCount: Math.max(0, Math.min(100000, Math.trunc(Number(source.maintenanceCount) || 0))),
    lastMaintenanceAt: String(source.lastMaintenanceAt || '').slice(0, 40),
    notes: String(source.notes || '').trim().slice(0, 2000),
    status: ASSET_STATUSES.includes(String(source.status)) ? String(source.status) : 'Aktif',
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || 'PIC').trim().slice(0, 160)
  };
}

/* Support Host is an operational inventory, not a note field.  A Host pickup
   is a confirmed transaction: the Host selects one or more items, proves the
   pickup with a front-camera selfie, and the server commits every line at
   once.  Physical consumables decrement stock; sharing items keep stock as a
   PIC-controlled availability flag and only record usage. */
const SUPPORT_REPORT_STATUSES = ['Diajukan', 'Disetujui', 'Terpakai', 'Ditolak', 'Dibatalkan'];
const SUPPORT_COMMITTED_STATUSES = new Set(['Disetujui', 'Terpakai']);
const SUPPORT_INVENTORY_MODES = ['decrement', 'sharing'];
const SUPPORT_SHARING_STATUSES = ['Tersedia', 'Habis'];

function normalizeSupportInventoryMode(value) {
  const raw = String(value || '').trim().toLowerCase();
  return ['sharing', 'share', 'shared', 'pemakaian', 'dipakai', 'status-pemakaian'].includes(raw)
    ? 'sharing'
    : 'decrement';
}

function normalizeSupportCatalogItem(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const inventoryMode = normalizeSupportInventoryMode(source.inventoryMode || source.inventoryType || source.stockMode || source.supportType);
  const sharingStatus = SUPPORT_SHARING_STATUSES.includes(String(source.sharingStatus || source.availabilityStatus || ''))
    ? String(source.sharingStatus || source.availabilityStatus)
    : 'Tersedia';
  return {
    id: String(source.id || `support-item-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    category: String(source.category || 'Lainnya').trim().slice(0, 120),
    name: String(source.name || source.itemName || '').trim().slice(0, 240),
    unit: String(source.unit || 'unit').trim().slice(0, 40),
    stockQuantity: Math.max(0, Math.min(100000, Math.trunc(Number(source.stockQuantity ?? source.stock ?? source.quantity) || 0))),
    lowStockThreshold: Math.max(0, Math.min(100000, Math.trunc(Number(source.lowStockThreshold ?? source.reorderLevel) || 0))),
    inventoryMode,
    sharingStatus: inventoryMode === 'sharing' ? sharingStatus : 'Tersedia',
    active: source.active !== false,
    description: String(source.description || source.notes || '').trim().slice(0, 1200),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || 'PIC').trim().slice(0, 160)
  };
}

function supportCommittedQuantity(state, itemId, excludeReportId = '') {
  const catalogItem = (Array.isArray(state?.supportCatalog) ? state.supportCatalog : [])
    .find(item => String(item?.id || '') === String(itemId || ''));
  if (catalogItem && normalizeSupportInventoryMode(catalogItem.inventoryMode) === 'sharing') return 0;
  return (Array.isArray(state?.supportReports) ? state.supportReports : [])
    .filter(report => String(report?.itemId || '') === String(itemId || '')
      && String(report?.id || '') !== String(excludeReportId || '')
      && SUPPORT_COMMITTED_STATUSES.has(String(report?.status || '')))
    .reduce((sum, report) => sum + Math.max(0, Math.trunc(Number(report?.quantity) || 0)), 0);
}

function supportCatalogWithAvailability(state, item, excludeReportId = '') {
  const source = normalizeSupportCatalogItem(item);
  const isSharing = source.inventoryMode === 'sharing';
  const committedQuantity = isSharing ? 0 : supportCommittedQuantity(state, source.id, excludeReportId);
  const availableQuantity = isSharing
    ? (source.sharingStatus === 'Tersedia' ? 1 : 0)
    : Math.max(0, source.stockQuantity - committedQuantity);
  return {
    ...source,
    committedQuantity,
    availableQuantity,
    lowStock: isSharing ? source.sharingStatus === 'Habis' : availableQuantity <= source.lowStockThreshold,
    isAvailable: source.active && (isSharing ? source.sharingStatus === 'Tersedia' : availableQuantity > 0)
  };
}

function sanitizeSupportCatalogItem(state, item) {
  const row = supportCatalogWithAvailability(state, item);
  return { ...row };
}

function normalizeSupportReport(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const status = SUPPORT_REPORT_STATUSES.includes(String(source.status || '')) ? String(source.status) : 'Diajukan';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : localDateInJakarta();
  return {
    id: String(source.id || `support-report-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    date,
    hostId: String(source.hostId || '').trim(),
    hostName: String(source.hostName || 'Host').trim().slice(0, 160),
    studio: String(source.studio || '').trim().slice(0, 120),
    sessionId: String(source.sessionId || '').trim().slice(0, 180),
    itemId: String(source.itemId || '').trim(),
    itemName: String(source.itemName || '').trim().slice(0, 240),
    category: String(source.category || 'Lainnya').trim().slice(0, 120),
    unit: String(source.unit || 'unit').trim().slice(0, 40),
    inventoryMode: normalizeSupportInventoryMode(source.inventoryMode || source.inventoryType || source.stockMode),
    quantity: Math.max(1, Math.min(100000, Math.trunc(Number(source.quantity) || 1))),
    status,
    purpose: String(source.purpose || 'Support Host').trim().slice(0, 240),
    note: String(source.note || '').trim().slice(0, 1200),
    pickupId: String(source.pickupId || '').trim().slice(0, 180),
    selfie: validateEvidenceImage(source.selfie || '', 2 * 1024 * 1024) ? String(source.selfie || '') : '',
    confirmedAt: String(source.confirmedAt || '').trim().slice(0, 40),
    confirmedBy: String(source.confirmedBy || '').trim().slice(0, 160),
    confirmationSource: String(source.confirmationSource || '').trim().slice(0, 40),
    requestedAt: String(source.requestedAt || source.createdAt || new Date().toISOString()),
    createdAt: String(source.createdAt || source.requestedAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || source.requestedAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || '').trim().slice(0, 160)
  };
}

function supportReportSummary(report) {
  const source = normalizeSupportReport(report);
  return { ...source, selfie: '', detailRestricted: true };
}

function supportReportsForSession(state, session) {
  const reports = Array.isArray(state?.supportReports) ? state.supportReports : [];
  if (session?.role === 'PIC') return reports;
  if (session?.role === 'Manager') return reports.map(supportReportSummary);
  if (session?.role === 'Host') return reports.filter(item => String(item.hostId || '') === String(session.hostId || '')).map(supportReportSummary);
  return [];
}

function supportPickupLines(body) {
  const source = Array.isArray(body?.items)
    ? body.items
    : [{ itemId: body?.itemId, quantity: body?.quantity }];
  const quantities = new Map();
  source.forEach(item => {
    const itemId = String(item?.itemId || '').trim();
    const quantity = Math.max(1, Math.min(100000, Math.trunc(Number(item?.quantity) || 0)));
    if (!itemId || quantity < 1) return;
    quantities.set(itemId, (quantities.get(itemId) || 0) + quantity);
  });
  return [...quantities.entries()].map(([itemId, quantity]) => ({ itemId, quantity }));
}

function createSupportPickupReports(state, host, body, actorName = 'Host') {
  const lines = supportPickupLines(body);
  if (!lines.length) {
    const error = new Error('Pilih minimal satu Support Host dan jumlahnya harus valid.');
    error.statusCode = 400;
    throw error;
  }
  const selfie = String(body?.selfie || '').trim();
  if (!selfie || !validateEvidenceImage(selfie, 2 * 1024 * 1024)) {
    const error = new Error('Selfie kamera depan wajib diambil sebelum konfirmasi ambil Support Host.');
    error.statusCode = 400;
    throw error;
  }
  const date = String(body?.date || localDateInJakarta()).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const error = new Error('Tanggal pengambilan Support Host tidak valid.');
    error.statusCode = 400;
    throw error;
  }
  const studio = String(body?.studio || '').trim().slice(0, 120);
  if (studio && !validStudio(state, studio, false)) {
    const error = new Error('Studio Support Host tidak ditemukan.');
    error.statusCode = 400;
    throw error;
  }
  const checked = lines.map(line => {
    const item = state.supportCatalog.find(row => row.id === line.itemId);
    const available = item ? supportCatalogWithAvailability(state, item).availableQuantity : 0;
    if (!item || item.active === false) {
      const error = new Error('Salah satu item Support Host sudah tidak aktif. Segarkan halaman lalu pilih ulang.');
      error.statusCode = 409;
      throw error;
    }
    if (item.inventoryMode === 'sharing') {
      if (item.sharingStatus !== 'Tersedia') {
        const error = new Error(`${item.name} sedang ditandai Habis oleh PIC.`);
        error.statusCode = 409;
        throw error;
      }
    } else if (line.quantity > available) {
      const error = new Error(`Stok ${item.name} tersisa ${available} ${item.unit}; jumlah ${line.quantity} tidak dapat diambil.`);
      error.statusCode = 409;
      throw error;
    }
    return { ...line, item };
  });
  const now = new Date().toISOString();
  const pickupId = `support-pickup-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  return checked.map((line, index) => normalizeSupportReport({
    id: `support-report-${Date.now()}-${index}-${crypto.randomBytes(3).toString('hex')}`,
    pickupId,
    date,
    hostId: host.id,
    hostName: host.name,
    studio,
    itemId: line.item.id,
    itemName: line.item.name,
    category: line.item.category,
    unit: line.item.unit,
    inventoryMode: line.item.inventoryMode,
    quantity: line.quantity,
    status: 'Terpakai',
    purpose: String(body?.purpose || 'Support Host').trim().slice(0, 240) || 'Support Host',
    note: String(body?.note || '').trim().slice(0, 1200),
    selfie,
    confirmedAt: now,
    confirmedBy: actorName,
    confirmationSource: 'host-self-service',
    requestedAt: now,
    createdAt: now,
    updatedAt: now,
    updatedBy: actorName
  }, state.supportReports.length + index));
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function supportReportCsv(state, session, month = '') {
  const normalizedMonth = /^\d{4}-\d{2}$/.test(String(month || '')) ? String(month) : '';
  const rows = supportReportsForSession(state, session)
    .filter(item => !normalizedMonth || String(item.date || '').slice(0, 7) === normalizedMonth)
    .sort((a, b) => `${a.date} ${a.createdAt}`.localeCompare(`${b.date} ${b.createdAt}`));
  const headers = ['Tanggal', 'Host', 'Kategori', 'Item', 'Mode', 'Jumlah', 'Satuan', 'Status', 'Studio', 'Tujuan', 'Catatan', 'Pickup ID', 'Dikonfirmasi', 'Diperbarui'];
  const lines = [headers.map(csvCell).join(',')];
  rows.forEach(item => lines.push([
    item.date, item.hostName, item.category, item.itemName, item.inventoryMode === 'sharing' ? 'Sharing' : 'Stok berkurang', item.quantity, item.unit,
    item.status, item.studio, item.purpose, item.note, item.pickupId, item.confirmedAt || item.requestedAt, item.updatedAt
  ].map(csvCell).join(',')));
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

function normalizeAssetLoanCode(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  return {
    code: String(source.code || '').trim().toUpperCase().slice(0, 32),
    loanId: String(source.loanId || '').trim(),
    status: ['Tersedia', 'Menunggu', 'Disetujui', 'Ditolak', 'Dibatalkan'].includes(String(source.status)) ? String(source.status) : 'Tersedia',
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    expiresAt: String(source.expiresAt || ''),
    createdBy: String(source.createdBy || 'Publik').trim().slice(0, 120),
    index
  };
}

function normalizeAssetLoanItem(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  return {
    assetId: String(source.assetId || '').trim(),
    assetName: String(source.assetName || source.name || '').trim().slice(0, 240),
    studioName: String(source.studioName || '').trim().slice(0, 160),
    quantity: Math.max(1, Math.min(100000, Math.trunc(Number(source.quantity) || 1))),
    unitPrice: parseMoneyValue(source.unitPrice),
    index
  };
}

function normalizeAssetLoan(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const status = ASSET_LOAN_STATUSES.includes(String(source.status)) ? String(source.status) : 'Menunggu';
  return {
    id: String(source.id || `asset-loan-${Date.now()}-${index}-${crypto.randomBytes(2).toString('hex')}`).trim(),
    code: String(source.code || source.accessCode || '').trim().toUpperCase().slice(0, 32),
    status,
    requesterName: String(source.requesterName || source.name || '').trim().slice(0, 160),
    division: String(source.division || '').trim().slice(0, 160),
    purpose: String(source.purpose || '').trim().slice(0, 2400),
    borrowStart: String(source.borrowStart || source.startAt || '').slice(0, 40),
    borrowEnd: String(source.borrowEnd || source.endAt || '').slice(0, 40),
    selfie: validateEvidenceImage(source.selfie || '', 2 * 1024 * 1024) ? String(source.selfie || '') : '',
    requesterSignature: validateEvidenceImage(source.requesterSignature || '', 700 * 1024) ? String(source.requesterSignature || '') : '',
    items: (Array.isArray(source.items) ? source.items : []).map(normalizeAssetLoanItem).filter(item => item.assetId && item.quantity > 0),
    picId: String(source.picId || '').trim(),
    picName: String(source.picName || '').trim().slice(0, 160),
    picSignature: validateEvidenceImage(source.picSignature || '', 700 * 1024) ? String(source.picSignature || '') : '',
    decisionNote: String(source.decisionNote || '').trim().slice(0, 1600),
    picViewedAt: String(source.picViewedAt || ''),
    viewedBy: String(source.viewedBy || '').trim().slice(0, 160),
    lastReminderAt: String(source.lastReminderAt || ''),
    requestedAt: String(source.requestedAt || source.createdAt || new Date().toISOString()),
    decidedAt: String(source.decidedAt || ''),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || '').trim().slice(0, 160)
  };
}

const DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE = {
  companyName: 'CIOMY LIVE STREAMING OPERATIONS',
  title: 'BUKTI SERAH TERIMA PEMINJAMAN ASET',
  subtitle: 'Dokumen resmi peminjaman aset live streaming',
  intro: 'Dokumen ini menjadi bukti bahwa aset berikut telah diserahkan kepada peminjam untuk digunakan sesuai tujuan dan periode yang tercatat.',
  assetHeading: 'Daftar Aset yang Dipinjam',
  responsibilityText: 'Peminjam bertanggung jawab menjaga aset, menggunakan sesuai kebutuhan operasional, dan mengembalikan seluruh unit dalam kondisi baik setelah periode peminjaman berakhir.',
  requesterLabel: 'Peminjam / Penerima',
  picLabel: 'PIC / Penyetuju',
  codeLabel: 'Kode Peminjaman',
  periodLabel: 'Periode Peminjaman',
  purposeLabel: 'Tujuan Peminjaman',
  decisionLabel: 'Catatan Keputusan PIC',
  footer: 'Dokumen dibuat otomatis dari CIOMY Live Dashboard. Simpan bersama bukti pengembalian aset.',
  showSelfie: true,
  showItemValue: true,
  showSignatures: true,
  updatedAt: '',
  updatedBy: 'PIC'
};

function normalizeAssetLoanReceiptTemplate(value) {
  const source = value && typeof value === 'object' ? value : {};
  const text = (key, fallback, max) => String(source[key] ?? DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE[key] ?? fallback).trim().slice(0, max);
  return {
    ...DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE,
    ...source,
    companyName: text('companyName', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.companyName, 160),
    title: text('title', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.title, 180),
    subtitle: text('subtitle', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.subtitle, 240),
    intro: text('intro', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.intro, 1200),
    assetHeading: text('assetHeading', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.assetHeading, 180),
    responsibilityText: text('responsibilityText', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.responsibilityText, 1600),
    requesterLabel: text('requesterLabel', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.requesterLabel, 120),
    picLabel: text('picLabel', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.picLabel, 120),
    codeLabel: text('codeLabel', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.codeLabel, 120),
    periodLabel: text('periodLabel', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.periodLabel, 120),
    purposeLabel: text('purposeLabel', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.purposeLabel, 120),
    decisionLabel: text('decisionLabel', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.decisionLabel, 160),
    footer: text('footer', DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE.footer, 1000),
    showSelfie: source.showSelfie !== false,
    showItemValue: source.showItemValue !== false,
    showSignatures: source.showSignatures !== false,
    updatedAt: String(source.updatedAt || ''),
    updatedBy: String(source.updatedBy || 'PIC').trim().slice(0, 160)
  };
}

function validateEvidenceImage(value, maxBytes = 2 * 1024 * 1024) {
  const image = String(value || '').trim();
  if (!image) return true;
  if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(image)) return false;
  const payload = image.split(',')[1] || '';
  if (!payload || !/^[A-Za-z0-9+/=\r\n]+$/.test(payload)) return false;
  try { return Buffer.from(payload, 'base64').length <= maxBytes; } catch { return false; }
}

function validateAbsenceDocument(value, maxBytes = 4 * 1024 * 1024) {
  const document = String(value || '').trim();
  if (!/^data:(?:image\/(?:jpeg|jpg|png|webp)|application\/pdf);base64,/i.test(document)) return false;
  const payload = document.split(',')[1] || '';
  if (!payload || !/^[A-Za-z0-9+/=\r\n]+$/.test(payload)) return false;
  try { return Buffer.from(payload, 'base64').length <= maxBytes; } catch { return false; }
}

function assetLoanUnavailableReason(asset) {
  if (!asset) return 'Aset tidak ditemukan.';
  if (asset.status === 'Nonaktif') return 'Aset nonaktif.';
  if (asset.quantity < 1) return 'Stok aset kosong.';
  if (asset.feasibilityStatus !== 'Layak') return `Status kelayakan: ${asset.feasibilityStatus}.`;
  if (ASSET_UNAVAILABLE_MAINTENANCE_STATUSES.includes(asset.maintenanceStatus)) return `Status maintenance: ${asset.maintenanceStatus}.`;
  return '';
}

function assetLoanRange(start = '', end = '') {
  const startMs = assetLoanDateMs(start);
  const endMs = assetLoanDateMs(end);
  if (startMs && endMs && endMs > startMs) return { borrowStart: new Date(startMs).toISOString(), borrowEnd: new Date(endMs).toISOString() };
  const now = Date.now();
  return { borrowStart: new Date(now).toISOString(), borrowEnd: new Date(now + 60 * 1000).toISOString() };
}

function assetAvailability(state, asset, range = null, excludeLoanId = '') {
  const candidate = assetLoanRange(range?.borrowStart, range?.borrowEnd);
  const reservedQuantity = reservedAssetQuantity(state, asset.id, candidate, excludeLoanId);
  const availableQuantity = Math.max(0, asset.quantity - reservedQuantity);
  const unavailableReason = assetLoanUnavailableReason(asset);
  let availabilityStatus = 'Tersedia';
  let availabilityNote = `Tersedia ${availableQuantity}/${Math.max(0, asset.quantity)} unit.`;
  if (unavailableReason) {
    availabilityStatus = asset.status === 'Nonaktif' ? 'Nonaktif' : asset.feasibilityStatus !== 'Layak' ? asset.feasibilityStatus : asset.maintenanceStatus;
    availabilityNote = `Tidak dapat dipinjam · ${unavailableReason}`;
  } else if (availableQuantity < 1 && reservedQuantity > 0) {
    availabilityStatus = 'Sedang Dipinjam';
    availabilityNote = `Sedang dipinjam · ${reservedQuantity}/${asset.quantity} unit terpakai.`;
  } else if (reservedQuantity > 0) {
    availabilityStatus = 'Sebagian Dipinjam';
    availabilityNote = `Sebagian dipinjam · tersisa ${availableQuantity}/${asset.quantity} unit.`;
  } else if (asset.maintenanceStatus === 'Terjadwal') {
    availabilityStatus = 'Tersedia · Maintenance Terjadwal';
    availabilityNote = `Tersedia ${availableQuantity}/${asset.quantity} unit · maintenance terjadwal.`;
  }
  return { ...asset, reservedQuantity, availableQuantity, availabilityStatus, availabilityNote, isBorrowable: !unavailableReason && availableQuantity > 0, availabilityRangeStart: candidate.borrowStart, availabilityRangeEnd: candidate.borrowEnd };
}

function publicAsset(asset, state = null, range = null, excludeLoanId = '') {
  const availability = state ? assetAvailability(state, asset, range, excludeLoanId) : { reservedQuantity: 0, availableQuantity: asset.quantity, availabilityStatus: assetLoanUnavailableReason(asset) || 'Tersedia', availabilityNote: assetLoanUnavailableReason(asset) ? `Tidak dapat dipinjam · ${assetLoanUnavailableReason(asset)}` : `Tersedia ${asset.quantity}/${asset.quantity} unit.`, isBorrowable: !assetLoanUnavailableReason(asset) && asset.quantity > 0, availabilityRangeStart: '', availabilityRangeEnd: '' };
  return {
    id: asset.id,
    scope: asset.scope,
    studioId: asset.studioId,
    studioName: asset.studioName,
    image: asset.image || '',
    name: asset.name,
    quantity: asset.quantity,
    unitPrice: asset.unitPrice,
    ageMonths: asset.ageMonths,
    feasibilityStatus: asset.feasibilityStatus,
    maintenanceStatus: asset.maintenanceStatus,
    maintenanceCount: asset.maintenanceCount,
    status: asset.status,
    notes: asset.notes || '',
    reservedQuantity: availability.reservedQuantity,
    availableQuantity: availability.availableQuantity,
    availabilityStatus: availability.availabilityStatus,
    availabilityNote: availability.availabilityNote,
    isBorrowable: availability.isBorrowable,
    availabilityRangeStart: availability.availabilityRangeStart,
    availabilityRangeEnd: availability.availabilityRangeEnd
  };
}

function assetLoanDateMs(value) {
  const time = new Date(String(value || '')).getTime();
  return Number.isFinite(time) ? time : 0;
}

function assetLoanOverlaps(first, second) {
  const firstStart = assetLoanDateMs(first?.borrowStart);
  const firstEnd = assetLoanDateMs(first?.borrowEnd);
  const secondStart = assetLoanDateMs(second?.borrowStart);
  const secondEnd = assetLoanDateMs(second?.borrowEnd);
  if (!firstStart || !firstEnd || !secondStart || !secondEnd || firstEnd <= firstStart || secondEnd <= secondStart) return false;
  return firstStart < secondEnd && secondStart < firstEnd;
}

function reservedAssetQuantity(state, assetId, loan, excludeLoanId = '') {
  return (state.assetLoans || []).filter(item => item.id !== excludeLoanId
    && ['Menunggu', 'Disetujui'].includes(item.status)
    && assetLoanOverlaps(item, loan))
    .reduce((sum, item) => sum + (item.items || []).filter(row => row.assetId === assetId).reduce((inner, row) => inner + Math.max(0, Number(row.quantity) || 0), 0), 0);
}

function activeAssetRows(state) {
  return (state.assets || []).filter(item => item.name && item.quantity > 0);
}

function sanitizeAssetLoan(loan) {
  if (!loan) return null;
  return {
    ...loan,
    items: (loan.items || []).map(item => ({ ...item })),
    totalQuantity: (loan.items || []).reduce((sum, item) => sum + Math.max(0, Number(item.quantity) || 0), 0),
    totalValue: (loan.items || []).reduce((sum, item) => sum + Math.max(0, Number(item.quantity) || 0) * Math.max(0, Number(item.unitPrice) || 0), 0)
  };
}

function normalizeAccountHealthRecord(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const recordedAt = String(source.recordedAt || source.updatedAt || new Date().toISOString());
  const date = jakartaDateFromIso(recordedAt) || (/^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : String(recordedAt).slice(0, 10));
  return {
    ...source,
    id: String(source.id || `account-health-${Date.now()}-${index}`),
    accountId: String(source.accountId || '').trim(),
    accountName: String(source.accountName || '').trim(),
    hostId: String(source.hostId || '').trim(),
    hostName: String(source.hostName || '').trim().slice(0, 160),
    date,
    recordedAt,
    remainingPoints: Math.max(0, Math.min(1000, Number(source.remainingPoints) || 0)),
    violationType: String(source.violationType || 'Tidak ada pelanggaran').trim().slice(0, 240),
    violationDetail: String(source.violationDetail || '').trim().slice(0, 2000),
    actionTaken: String(source.actionTaken || '').trim().slice(0, 1200),
    penaltyPoints: Math.min(100, Math.max(0, Number(source.penaltyPoints ?? source.points) || 0)),
    evidenceImage: validateEvidenceImage(source.evidenceImage || source.evidence || '', 2 * 1024 * 1024) ? String(source.evidenceImage || source.evidence || '') : '',
    evidenceFileName: String(source.evidenceFileName || '').trim().slice(0, 180),
    evidenceNote: String(source.evidenceNote || '').trim().slice(0, 800),
    pointRecordType: ['violation', 'adjustment', 'opening-balance'].includes(source.pointRecordType) ? source.pointRecordType : '',
    pointSystem: ['shopee-violation', 'tiktok-health', 'lazada-unconfigured', 'unconfigured'].includes(source.pointSystem) ? source.pointSystem : '',
    pointDirection: ['add', 'subtract', 'set'].includes(source.pointDirection) ? source.pointDirection : '',
    accountPointAmount: Math.max(0, Math.trunc(Number(source.accountPointAmount) || 0)),
    accountPointBefore: source.accountPointBefore == null || source.accountPointBefore === '' ? null : Math.max(0, Number(source.accountPointBefore) || 0),
    accountPointAfter: source.accountPointAfter == null || source.accountPointAfter === '' ? null : Math.max(0, Number(source.accountPointAfter) || 0),
    accountPointDelta: Number.isFinite(Number(source.accountPointDelta)) ? Number(source.accountPointDelta) : 0,
    pointMaximum: source.pointMaximum == null ? null : Math.min(1000, Math.max(1, Number(source.pointMaximum) || 1000)),
    appealStatus: ['Menunggu', 'Diterima', 'Ditolak'].includes(source.appealStatus) ? source.appealStatus : '',
    appealNarrative: String(source.appealNarrative || '').trim().slice(0, 2000),
    decisionNote: String(source.decisionNote || '').trim().slice(0, 1200),
    hostPenaltyPoints: Math.min(100, Math.max(0, Number(source.hostPenaltyPoints) || 0)),
    hostPenaltyStatus: ['applied', 'not-required', 'weight-not-configured', 'missing-host', 'voided'].includes(source.hostPenaltyStatus) ? source.hostPenaltyStatus : '',
    performanceWeightApplied: source.performanceWeightApplied == null ? null : Math.min(100, Math.max(0, Number(source.performanceWeightApplied) || 0)),
    hostPenaltyBefore: Math.min(100, Math.max(0, Number(source.hostPenaltyBefore) || 0)),
    hostPenaltyAfter: Math.min(100, Math.max(0, Number(source.hostPenaltyAfter) || 0)),
    auditHistory: (Array.isArray(source.auditHistory) ? source.auditHistory : []).slice(-50).map(entry => ({
      at: String(entry?.at || ''), actorId: String(entry?.actorId || ''), actor: String(entry?.actor || 'PIC').slice(0, 120),
      action: String(entry?.action || '').slice(0, 40), appealStatus: String(entry?.appealStatus || '').slice(0, 24),
      accountPointBefore: entry?.accountPointBefore == null ? null : Math.max(0, Number(entry.accountPointBefore) || 0),
      accountPointAfter: entry?.accountPointAfter == null ? null : Math.max(0, Number(entry.accountPointAfter) || 0),
      accountPointDelta: Number.isFinite(Number(entry?.accountPointDelta)) ? Number(entry.accountPointDelta) : 0,
      hostPenaltyBefore: Math.min(100, Math.max(0, Number(entry?.hostPenaltyBefore) || 0)), hostPenaltyAfter: Math.min(100, Math.max(0, Number(entry?.hostPenaltyAfter) || 0)),
      note: String(entry?.note || '').slice(0, 600)
    })),
    voided: source.voided === true,
    voidedAt: String(source.voidedAt || ''),
    voidedBy: String(source.voidedBy || '').slice(0, 120),
    createdBy: String(source.createdBy || 'PIC').trim().slice(0, 120),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString())
  };
}

function accountHealthPointSystem(platform) {
  const value = String(platform || '').toLowerCase();
  if (value.includes('shopee')) return 'shopee-violation';
  if (value.includes('tiktok')) return 'tiktok-health';
  if (value.includes('lazada')) return 'lazada-unconfigured';
  return 'unconfigured';
}

function accountHealthPointBalance(account, system) {
  if (system === 'shopee-violation') return Math.max(0, Math.trunc(Number(account.violationPoints) || 0));
  if (system !== 'tiktok-health') return null;
  const configured = account.healthPointsConfigured === true || (typeof account.healthPoints === 'number' && Number.isFinite(account.healthPoints));
  return configured ? Math.max(0, Math.trunc(Number(account.healthPoints) || 0)) : null;
}

function applyAccountHealthRecord(state, body, session, now = new Date().toISOString()) {
  const account = findLiveAccount(state, body.accountId);
  if (!account) throw Object.assign(new Error('Akun live tidak ditemukan.'), { status: 404 });
  const system = accountHealthPointSystem(account.platform);
  if (!['shopee-violation', 'tiktok-health'].includes(system)) throw Object.assign(new Error('Poin untuk platform ini belum dikonfigurasi.'), { status: 400 });
  const pointRecordType = String(body.pointRecordType || '');
  if (!['violation', 'adjustment', 'opening-balance'].includes(pointRecordType)) throw Object.assign(new Error('Jenis catatan poin tidak valid.'), { status: 400 });
  const rows = state.accountHealthRecords || [];
  const existingIndex = String(body.id || '') ? rows.findIndex(item => String(item.id) === String(body.id)) : -1;
  const existing = existingIndex >= 0 ? rows[existingIndex] : null;
  if (existing?.voided) throw Object.assign(new Error('Catatan ini sudah dibatalkan dan tidak dapat diubah.'), { status: 409 });
  if (existing && !existing.pointRecordType) throw Object.assign(new Error('Catatan lama tetap sebagai arsip. Buat catatan baru untuk koreksi.'), { status: 409 });
  if (existing && String(existing.accountId) !== String(account.id)) throw Object.assign(new Error('Akun tujuan pada riwayat tidak dapat diganti.'), { status: 400 });
  if (existing && existing.pointSystem && existing.pointSystem !== system) throw Object.assign(new Error('Sistem poin akun berubah. Catatan lama tidak dapat dipindahkan antar platform.'), { status: 409 });

  const hostId = String(body.hostId || '').trim();
  const host = hostId ? (state.hosts || []).find(item => String(item.id) === hostId) : null;
  if (hostId && !host) throw Object.assign(new Error('Host yang dipilih tidak ditemukan.'), { status: 404 });
  if (pointRecordType === 'violation' && !host) throw Object.assign(new Error('Host terkait wajib dipilih untuk catatan pelanggaran.'), { status: 400 });
  const violationType = String(body.violationType || '').trim();
  if (!violationType) throw Object.assign(new Error('Jenis pelanggaran atau alasan wajib diisi.'), { status: 400 });
  const appealStatus = pointRecordType === 'violation' ? String(body.appealStatus || 'Menunggu') : '';
  if (pointRecordType === 'violation' && !['Menunggu', 'Diterima', 'Ditolak'].includes(appealStatus)) throw Object.assign(new Error('Status banding tidak valid.'), { status: 400 });
  const direction = String(body.pointDirection || (pointRecordType === 'violation' ? (system === 'tiktok-health' ? 'subtract' : 'add') : ''));
  if (!['add', 'subtract', 'set'].includes(direction)) throw Object.assign(new Error('Arah penyesuaian poin tidak valid.'), { status: 400 });
  if (system === 'shopee-violation' && pointRecordType === 'adjustment' && direction === 'add') throw Object.assign(new Error('Poin pelanggaran Shopee hanya dapat dikoreksi atau dikurangi.'), { status: 400 });
  if (system === 'shopee-violation' && pointRecordType === 'opening-balance') throw Object.assign(new Error('Saldo awal hanya tersedia untuk Poin Kesehatan TikTok.'), { status: 400 });

  const maximum = system === 'tiktok-health'
    ? Math.min(1000, Math.max(1, Math.trunc(Number(body.pointMaximum ?? account.healthPointsMaximum) || 1000)))
    : null;
  const storedBalance = accountHealthPointBalance(account, system);
  const priorDelta = existing ? Number(existing.accountPointDelta) || 0 : 0;
  let before = storedBalance;
  if (existing && before != null) before -= priorDelta;
  if (existing && existing.accountPointBefore == null && existing.pointRecordType === 'opening-balance') before = null;
  if (before != null && (!Number.isSafeInteger(before) || before < 0)) throw Object.assign(new Error('Saldo akun saat ini tidak valid. Periksa riwayat poin sebelum melanjutkan.'), { status: 409 });

  const amount = Math.trunc(Number(body.accountPointAmount));
  if (!Number.isSafeInteger(amount) || amount < 0) throw Object.assign(new Error('Jumlah poin harus berupa bilangan bulat nol atau lebih.'), { status: 400 });
  if (pointRecordType !== 'opening-balance' && amount <= 0) throw Object.assign(new Error('Jumlah dampak poin harus lebih dari nol.'), { status: 400 });
  if (system === 'tiktok-health' && amount > maximum) throw Object.assign(new Error(`Jumlah poin tidak boleh melebihi batas ${maximum}.`), { status: 400 });
  if (pointRecordType === 'opening-balance' && system !== 'tiktok-health') throw Object.assign(new Error('Platform ini tidak memakai saldo awal kesehatan TikTok.'), { status: 400 });
  if (pointRecordType === 'violation' && appealStatus === 'Ditolak' && before == null) throw Object.assign(new Error('Atur saldo awal TikTok sebelum menolak banding dan menerapkan dampak poin.'), { status: 400 });

  let after = before;
  if (pointRecordType === 'opening-balance') after = amount;
  else if (pointRecordType === 'adjustment') {
    if (before == null && direction !== 'set') throw Object.assign(new Error('Atur saldo awal sebelum menambah atau mengurangi poin.'), { status: 400 });
    if (direction === 'set') after = amount;
    else after = before + (direction === 'add' ? amount : -amount);
  } else if (appealStatus === 'Ditolak') after = before + (system === 'tiktok-health' ? -amount : amount);
  if (after != null && (!Number.isSafeInteger(after) || after < 0 || (system === 'tiktok-health' && after > maximum))) {
    throw Object.assign(new Error(system === 'tiktok-health' ? `Saldo setelah perubahan harus berada antara 0 dan ${maximum}.` : 'Poin pelanggaran Shopee tidak boleh kurang dari nol.'), { status: 400 });
  }

  const requestedWeight = state.performanceSettings?.violationPenalty;
  const weightConfigured = Object.prototype.hasOwnProperty.call(state.performanceSettings || {}, 'violationPenalty') && Number.isFinite(Number(requestedWeight));
  const hostPenalty = pointRecordType === 'violation' && appealStatus === 'Ditolak' && host && weightConfigured ? Math.max(0, Math.min(100, Number(requestedWeight))) : 0;
  const hostPenaltyStatus = pointRecordType !== 'violation' || appealStatus !== 'Ditolak' ? 'not-required' : weightConfigured ? 'applied' : 'weight-not-configured';
  const signedDelta = before == null ? (after == null ? 0 : after) : (after == null ? 0 : after - before);
  const previousHostPenalty = existing ? Number(existing.hostPenaltyPoints ?? existing.penaltyPoints) || 0 : 0;
  if (system === 'shopee-violation') account.violationPoints = after == null ? 0 : after;
  else if (after == null) {
    delete account.healthPoints;
    account.healthPointsConfigured = false;
  } else {
    account.healthPoints = after;
    account.healthPointsMaximum = maximum;
    account.healthPointsConfigured = true;
  }
  const evidenceImage = String(body.evidenceImage || body.evidence || '');
  if (!validateEvidenceImage(evidenceImage, 2 * 1024 * 1024)) throw Object.assign(new Error('Bukti foto harus JPG/PNG/WEBP maksimal 2 MB.'), { status: 400 });
  const auditEntry = {
    at: now,
    actorId: String(session.principalId || session.picId || ''),
    actor: session.name || 'PIC',
    action: existing ? 'updated' : 'created',
    appealStatus,
    accountPointBefore: before,
    accountPointAfter: after,
    accountPointDelta: signedDelta,
    hostPenaltyBefore: previousHostPenalty,
    hostPenaltyAfter: hostPenalty,
    note: String(body.decisionNote || body.actionTaken || '').trim().slice(0, 600)
  };
  const record = normalizeAccountHealthRecord({
    ...(existing || {}),
    id: existing?.id || `account-health-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    accountId: account.id, accountName: account.name, platform: account.platform, studio: account.studio || '',
    hostId, hostName: host?.name || '', date: jakartaDateFromIso(body.recordedAt || now), recordedAt: body.recordedAt || now,
    remainingPoints: after == null ? Number(existing?.remainingPoints) || 0 : after,
    violationType, violationDetail: body.violationDetail, actionTaken: body.actionTaken,
    penaltyPoints: hostPenalty, hostPenaltyPoints: hostPenalty, hostPenaltyStatus,
    performanceWeightApplied: hostPenaltyStatus === 'applied' ? Math.max(0, Math.min(100, Number(requestedWeight))) : null,
    hostPenaltyBefore: previousHostPenalty, hostPenaltyAfter: hostPenalty,
    pointRecordType, pointSystem: system, pointDirection: direction, accountPointAmount: amount,
    accountPointBefore: before, accountPointAfter: after, accountPointDelta: signedDelta, pointMaximum: maximum,
    appealStatus, appealNarrative: body.appealNarrative, decisionNote: body.decisionNote,
    evidenceImage, evidenceFileName: body.evidenceFileName,
    createdBy: existing?.createdBy || session.name || 'PIC', createdAt: existing?.createdAt || now, updatedAt: now,
    voided: false, auditHistory: [...(existing?.auditHistory || []), auditEntry]
  }, existingIndex >= 0 ? existingIndex : rows.length);
  if (existingIndex >= 0) rows[existingIndex] = record;
  else rows.unshift(record);
  state.accountHealthRecords = rows;
  return record;
}

function applyPendingAccountHealthHostWeights(state, session, now = new Date().toISOString()) {
  const settings = state.performanceSettings || {};
  const requestedWeight = settings.violationPenalty;
  if (!Object.prototype.hasOwnProperty.call(settings, 'violationPenalty') || !Number.isFinite(Number(requestedWeight))) return 0;
  const weight = Math.max(0, Math.min(100, Number(requestedWeight)));
  const hostIds = new Set((state.hosts || []).map(host => String(host.id)));
  let applied = 0;
  state.accountHealthRecords = (state.accountHealthRecords || []).map((item, index) => {
    if (item.voided || item.pointRecordType !== 'violation' || item.appealStatus !== 'Ditolak' || item.hostPenaltyStatus !== 'weight-not-configured' || !item.hostId || !hostIds.has(String(item.hostId))) return item;
    applied += 1;
    const auditEntry = {
      at: now, actorId: String(session?.principalId || session?.picId || ''), actor: session?.name || 'PIC',
      action: 'host-weight-applied', appealStatus: item.appealStatus,
      accountPointBefore: item.accountPointAfter, accountPointAfter: item.accountPointAfter, accountPointDelta: 0,
      hostPenaltyBefore: Number(item.hostPenaltyPoints || 0), hostPenaltyAfter: weight,
      note: 'Bobot pelanggaran dari Bobot Performa Host diterapkan setelah pengaturan tersedia.'
    };
    return normalizeAccountHealthRecord({
      ...item, penaltyPoints: weight, hostPenaltyPoints: weight, hostPenaltyStatus: 'applied',
      performanceWeightApplied: weight, hostPenaltyBefore: Number(item.hostPenaltyPoints || 0), hostPenaltyAfter: weight,
      updatedAt: now, auditHistory: [...(item.auditHistory || []), auditEntry]
    }, index);
  });
  return applied;
}

function normalizeStoreProductRecord(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : localDateInJakarta();
  return {
    id: String(source.id || `store-product-${Date.now()}-${index}`),
    date,
    accountId: String(source.accountId || '').trim(),
    accountName: String(source.accountName || '').trim(),
    productName: String(source.productName || '').trim().slice(0, 300),
    unitsSold: Math.max(0, Math.trunc(Number(source.unitsSold) || 0)),
    orders: Math.max(0, Math.trunc(Number(source.orders) || 0)),
    gmv: parseMoneyValue(source.gmv),
    notes: String(source.notes || '').trim().slice(0, 1200),
    createdBy: String(source.createdBy || 'PIC').trim().slice(0, 120),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString())
  };
}

function normalizeStoreRatingRecord(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const rating = Math.max(1, Math.min(3, Math.trunc(Number(source.rating) || 1)));
  const occurredAt = Number.isFinite(new Date(source.occurredAt || '').getTime()) ? new Date(source.occurredAt).toISOString() : new Date().toISOString();
  return {
    id: String(source.id || `store-rating-${Date.now()}-${index}`),
    occurredAt,
    accountId: String(source.accountId || '').trim(),
    accountName: String(source.accountName || '').trim(),
    rating,
    buyerName: String(source.buyerName || '').trim().slice(0, 160),
    comment: String(source.comment || '').trim().slice(0, 3000),
    productName: String(source.productName || '').trim().slice(0, 300),
    followUp: String(source.followUp || '').trim().slice(0, 1200),
    createdBy: String(source.createdBy || 'PIC').trim().slice(0, 120),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString())
  };
}


const OPERATIONAL_REQUEST_STATUSES = ['Diajukan', 'Dibaca', 'Disetujui', 'Ditolak', 'Sudah Dibeli'];

function normalizeOperationalRequest(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const status = OPERATIONAL_REQUEST_STATUSES.includes(source.status) ? source.status : 'Diajukan';
  return {
    id: String(source.id || `operational-request-${Date.now()}-${index}`),
    picId: String(source.picId || '').trim(),
    picName: String(source.picName || 'PIC').trim().slice(0, 160),
    category: String(source.category || 'Lainnya').trim().slice(0, 120),
    itemType: String(source.itemType || source.itemName || '').trim().slice(0, 240),
    price: parseMoneyValue(source.price),
    quantity: Math.max(1, Math.trunc(Number(source.quantity) || 1)),
    purpose: String(source.purpose || '').trim().slice(0, 2400),
    purchaseLink: String(source.purchaseLink || '').trim().slice(0, 1600),
    status,
    managerReadAt: String(source.managerReadAt || ''),
    reviewedAt: String(source.reviewedAt || ''),
    reviewedBy: String(source.reviewedBy || ''),
    decisionNote: String(source.decisionNote || '').trim().slice(0, 1200),
    purchasedAt: String(source.purchasedAt || ''),
    purchasedBy: String(source.purchasedBy || ''),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString())
  };
}

function normalizeCampaignEvent(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : localDateInJakarta();
  const startTime = /^\d{2}:\d{2}$/.test(String(source.startTime || '')) ? String(source.startTime) : '';
  const endTime = /^\d{2}:\d{2}$/.test(String(source.endTime || '')) ? String(source.endTime) : '';
  return {
    id: String(source.id || `campaign-${Date.now()}-${index}`),
    picId: String(source.picId || '').trim(),
    picName: String(source.picName || 'PIC').trim().slice(0, 160),
    date,
    title: String(source.title || '').trim().slice(0, 300),
    startTime,
    endTime,
    durationHours: Math.max(0, Math.min(168, Number(source.durationHours) || 0)),
    status: String(source.status || '').trim().slice(0, 80),
    platform: String(source.platform || 'Semua Platform').trim().slice(0, 120),
    accountName: String(source.accountName || 'Semua Akun').trim().slice(0, 180),
    requirements: String(source.requirements || '').trim().slice(0, 2200),
    details: String(source.details || '').trim().slice(0, 3000),
    activityTypes: normalizeCampaignActivityTypes(source.activityTypes || source.optimizations || source.activities),
    calendarColor: normalizeCampaignColor(source.calendarColor || source.dayColor),
    ...(Array.isArray(source.promos) ? { promos: normalizeCampaignPromos(source.promos) } : {}),
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString())
  };
}

function normalizeCampaignPromos(value) {
  return (Array.isArray(value) ? value : []).slice(0, 30).map(promo => ({
    name: String(promo?.name || '').trim().slice(0, 200),
    requirements: String(promo?.requirements || '').trim().slice(0, 2200)
  })).filter(promo => promo.name || promo.requirements);
}

function normalizeCampaignActivityTypes(value) {
  const source = Array.isArray(value) ? value : String(value || '').split(/[;,\n]/);
  return [...new Set(source.map(item => String(item || '').trim()).filter(Boolean))].slice(0, 12);
}

function normalizeCampaignColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : '';
}

function normalizeCampaignDayStyle(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  return {
    id: String(source.id || `campaign-day-${index + 1}`).trim(),
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : '',
    color: normalizeCampaignColor(source.color || source.backgroundColor),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || 'PIC').trim().slice(0, 160)
  };
}

function normalizeCampaignConditional(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  return {
    id: String(source.id || `campaign-conditional-${Date.now()}-${index}`).trim(),
    picId: String(source.picId || '').trim(),
    picName: String(source.picName || 'PIC').trim().slice(0, 160),
    title: String(source.title || source.name || '').trim().slice(0, 300),
    condition: String(source.condition || source.when || '').trim().slice(0, 1600),
    activityTypes: normalizeCampaignActivityTypes(source.activityTypes || source.optimizations || source.activities),
    platform: String(source.platform || 'Semua Platform').trim().slice(0, 120),
    accountName: String(source.accountName || 'Semua Akun').trim().slice(0, 180),
    details: String(source.details || source.strategy || '').trim().slice(0, 2600),
    status: source.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || source.createdBy || source.picName || 'PIC').trim().slice(0, 160)
  };
}

function normalizePicQrAttendanceSetting(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const devices = (Array.isArray(source.devices) ? source.devices : []).map((device, deviceIndex) => ({
    id: String(device?.id || `device-${deviceIndex + 1}`).trim(),
    label: String(device?.label || `HP ${deviceIndex + 1}`).trim().slice(0, 120),
    boundAt: String(device?.boundAt || new Date().toISOString()),
    lastUsedAt: String(device?.lastUsedAt || device?.boundAt || ''),
    userAgent: String(device?.userAgent || '').slice(0, 300)
  })).filter(device => device.id);
  return {
    id: String(source.id || `pic-qr-setting-${source.picId || index}`),
    picId: String(source.picId || '').trim(),
    picName: String(source.picName || 'PIC').trim(),
    code: String(source.code || '').trim(),
    enabled: source.enabled !== false,
    maxDevices: Math.max(1, Math.min(10, Math.trunc(Number(source.maxDevices) || 1))),
    devices,
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || 'PIC')
  };
}

const CORE_REPORT_FIELDS = [
  { id: 'revenueScreenshot', label: 'Foto / Screenshot Omset', type: 'image', required: true, placeholder: 'Unggah screenshot omset setelah sesi live' },
  { id: 'viewers', label: 'Views / Viewers', type: 'number', required: true, placeholder: 'Masukkan jumlah views' },
  { id: 'ctr', label: 'CTR (%)', type: 'percentage', required: true, placeholder: 'Masukkan CTR' },
  { id: 'tapLove', label: 'Tap Love', type: 'number', required: true, placeholder: 'Masukkan jumlah tap love' },
  { id: 'watchDuration', label: 'Durasi Menonton (detik)', type: 'number', required: true, placeholder: 'Masukkan rata-rata durasi menonton' },
  { id: 'shares', label: 'Jumlah Share', type: 'number', required: true, placeholder: 'Masukkan jumlah share' },
  { id: 'comments', label: 'Jumlah Komentar', type: 'number', required: true, placeholder: 'Masukkan jumlah komentar' },
  { id: 'gmv', label: 'GMV / Omset per Akun', type: 'currency', required: true, locked: true, source: 'accountMetric', placeholder: 'Diisi dari kontribusi akun live' },
  { id: 'orders', label: 'Jumlah Pesanan', type: 'number', required: true, locked: true, source: 'accountMetric', placeholder: 'Diisi per akun pada report live' }
];

function reportMetricKey(field) {
  const id = String(field?.id || '').toLowerCase();
  const label = String(field?.label || '').toLowerCase();
  const haystack = `${id} ${label}`;
  if (id === 'revenuescreenshot' || /screenshot|foto.*omset|bukti.*omset/.test(haystack)) return 'revenueScreenshot';
  if (/\bctr\b|click.*through/.test(haystack)) return 'ctr';
  if (/tap\s*love|like|love/.test(haystack)) return 'tapLove';
  if (/watchduration|watchseconds|durasi.*tonton|durasi.*menonton/.test(haystack)) return 'watchDuration';
  if (/share/.test(haystack)) return 'shares';
  if (/comment|komentar/.test(haystack)) return 'comments';
  if (/\bview|viewer|penonton/.test(haystack)) return 'viewers';
  if (/\bgmv\b|omset|revenue/.test(haystack)) return 'gmv';
  if (/\border|pesanan/.test(haystack)) return 'orders';
  return '';
}

/* A report is stored once, but its operational metrics are also normalized
   into this small canonical snapshot.  The snapshot is derived from the
   report values/field snapshot; it is not a second report source.  Keeping
   the normalized keys on the record makes Host, PIC, and SPV/Manager consume
   exactly the same numbers even when a custom field id or a legacy label was
   used by the form that submitted the report. */
const REPORT_METRIC_SNAPSHOT_ALIASES = {
  views: ['views', 'viewers', 'viewerCount', 'totalViews'],
  ctr: ['ctr', 'clickThroughRate', 'click_rate'],
  tapLove: ['tapLove', 'tap_love', 'tapLoveCount', 'likes', 'love'],
  watchSeconds: ['watchDuration', 'watchSeconds', 'avgWatchSeconds', 'durationMenonton', 'watchTime', 'averageWatchTime'],
  shares: ['shares', 'share', 'shareCount', 'jumlahShare'],
  comments: ['comments', 'comment', 'commentCount', 'jumlahKomentar']
};

function reportMetricSnapshotKey(metric) {
  const value = String(metric || '').trim();
  if (value === 'viewers' || value === 'viewerCount' || value === 'totalViews') return 'views';
  if (value === 'watchDuration' || value === 'watchSeconds' || value === 'avgWatchSeconds' || value === 'durationMenonton' || value === 'watchTime' || value === 'averageWatchTime') return 'watchSeconds';
  if (Object.prototype.hasOwnProperty.call(REPORT_METRIC_SNAPSHOT_ALIASES, value)) return value;
  return '';
}

function reportMetricSnapshotNumber(value, metric = '') {
  if (value === undefined || value === null || value === '') return 0;
  const text = String(value).trim();
  if (metric === 'watchSeconds' && /^\d{1,3}:\d{2}$/.test(text)) {
    const [minutes, seconds] = text.split(':').map(Number);
    return Math.max(0, minutes * 60 + seconds);
  }
  let normalized = text.replace(/%/g, '').replace(/[^0-9.,-]/g, '');
  if (!normalized) return 0;
  const isDecimalMetric = metric === 'ctr';
  if (normalized.includes('.') && normalized.includes(',')) {
    const lastDot = normalized.lastIndexOf('.');
    const lastComma = normalized.lastIndexOf(',');
    if (lastComma > lastDot) normalized = normalized.replace(/\./g, '').replace(',', '.');
    else normalized = normalized.replace(/,/g, '');
  } else if (normalized.includes(',')) {
    const pieces = normalized.split(',');
    normalized = pieces.length === 2 && pieces[1].length === 3 && !isDecimalMetric
      ? pieces.join('')
      : normalized.replace(',', '.');
  } else if (normalized.includes('.') && !isDecimalMetric && /^-?\d+\.\d{3}$/.test(normalized)) {
    normalized = normalized.replace('.', '');
  } else if (normalized.split('.').length > 2) {
    normalized = normalized.replace(/\./g, '');
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function reportMetricSnapshotFromValues(values, fields = []) {
  const valueBag = values && typeof values === 'object' ? values : {};
  const definitions = Object.keys(REPORT_METRIC_SNAPSHOT_ALIASES);
  const fieldList = Array.isArray(fields) ? fields : [];
  const result = {};
  const fieldMetric = field => {
    const metric = reportMetricKey(field);
    return metric === 'viewers' ? 'views' : metric === 'watchDuration' ? 'watchSeconds' : metric;
  };
  const read = metric => {
    const field = fieldList.find(item => fieldMetric(item) === metric);
    const candidates = [field?.id, ...REPORT_METRIC_SNAPSHOT_ALIASES[metric]].filter(Boolean);
    for (const candidate of candidates) {
      if (Object.prototype.hasOwnProperty.call(valueBag, candidate) && valueBag[candidate] !== '' && valueBag[candidate] != null) {
        return reportMetricSnapshotNumber(valueBag[candidate], metric);
      }
    }
    const matchingKey = Object.keys(valueBag).find(key => {
      if (REPORT_METRIC_SNAPSHOT_ALIASES[metric].some(alias => alias.toLowerCase() === String(key).toLowerCase())) return true;
      return fieldMetric({ id: key, label: key }) === metric;
    });
    return matchingKey ? reportMetricSnapshotNumber(valueBag[matchingKey], metric) : 0;
  };
  definitions.forEach(metric => { result[metric] = read(metric); });
  return result;
}

function normalizeReportMetricSnapshot(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  return Object.fromEntries(Object.keys(REPORT_METRIC_SNAPSHOT_ALIASES).map(metric => {
    const aliases = REPORT_METRIC_SNAPSHOT_ALIASES[metric];
    const key = Object.keys(source).find(candidate => [metric, ...aliases].some(alias => alias.toLowerCase() === String(candidate).toLowerCase()));
    return [metric, reportMetricSnapshotNumber(key ? source[key] : 0, metric)];
  }));
}

function reportMetricValuesContain(values, fields, metric) {
  const valueBag = values && typeof values === 'object' ? values : {};
  const fieldList = Array.isArray(fields) ? fields : [];
  const fieldMetric = field => {
    const key = reportMetricKey(field);
    return key === 'viewers' ? 'views' : key === 'watchDuration' ? 'watchSeconds' : key;
  };
  const field = fieldList.find(item => fieldMetric(item) === metric);
  const candidates = [field?.id, ...(REPORT_METRIC_SNAPSHOT_ALIASES[metric] || [])].filter(Boolean);
  if (candidates.some(candidate => Object.prototype.hasOwnProperty.call(valueBag, candidate) && valueBag[candidate] !== '' && valueBag[candidate] != null)) return true;
  return Object.keys(valueBag).some(key => {
    const aliasMatch = (REPORT_METRIC_SNAPSHOT_ALIASES[metric] || []).some(alias => alias.toLowerCase() === String(key).toLowerCase());
    return aliasMatch || fieldMetric({ id: key, label: key }) === metric;
  });
}

function reportMetricSnapshotFromReport(report, fallbackFields = []) {
  const fields = Array.isArray(report?.fieldSnapshot) && report.fieldSnapshot.length ? report.fieldSnapshot : fallbackFields;
  const stored = normalizeReportMetricSnapshot(report?.metricSnapshot);
  const derived = reportMetricSnapshotFromValues(report?.values, fields);
  /* Values are the submission source of truth. A legacy snapshot may be
     present but stale/zero, so replace only metrics that are actually present
     in values and retain stored values for fields that did not exist on that
     older report. */
  return Object.fromEntries(Object.keys(REPORT_METRIC_SNAPSHOT_ALIASES).map(metric => [
    metric,
    reportMetricValuesContain(report?.values, fields, metric) ? derived[metric] : stored[metric]
  ]));
}

const CORE_ORDERS_FIELD = {
  id: 'orders',
  label: 'Jumlah Pesanan',
  type: 'number',
  required: true,
  locked: true,
  source: 'accountMetric',
  placeholder: 'Diisi per akun pada report live'
};


const DEFAULT_KPI_SETTINGS = {
  templateName: 'KPI Host Live Streaming',
  division: 'Marketing Sales Online',
  supervisor: 'SPV / Manager Live Streaming',
  jobSummary: 'Memastikan persiapan, pelaksanaan, kepatuhan, pelaporan, dan tindak lanjut live streaming berjalan tepat waktu, interaktif, aman, serta dapat dipertanggungjawabkan.',
  weeks: [1, 2, 3, 4],
  statusOptions: ['On Progress', 'Out of Target', 'Winning', 'Failure'],
  scoreScale: {
    min: 1,
    max: 5,
    labels: { '1': 'Buruk', '2': 'Kurang', '3': 'Cukup', '4': 'Baik', '5': 'Sangat Baik' }
  },
  activities: [
    {
      id: 'prepare-before-live',
      order: 1,
      keyActivity: 'Prepare Before Live Stream',
      jobDesk: 'Bertanggung jawab atas persiapan peralatan live streaming yang menentukan kelancaran dan keberhasilan live stream.',
      kpi: '- 100% tepat waktu\n- 15 menit sudah di studio\n- 100% sampel produk utama tersedia di meja host\n- Persiapan OBS maksimal 20 menit',
      weight: 13
    },
    {
      id: 'live-streaming',
      order: 2,
      keyActivity: 'Live Streaming',
      jobDesk: 'Memandu jalannya live streaming secara interaktif, energetik, dan persuasif sesuai durasi yang ditentukan. Melakukan demonstrasi produk, merespons komentar dengan ramah dan solutif, serta menerapkan teknik hard selling dan soft selling untuk menciptakan efek FOMO.',
      kpi: '- CTR >15%\n- Views >200\n- Durasi >1,5 menit\n- Engagement >10%',
      weight: 20
    },
    {
      id: 'report-after-live',
      order: 3,
      keyActivity: 'Report After Live Stream',
      jobDesk: 'Bertanggung jawab melampirkan report setelah selesai live streaming secara lengkap dan menyertakan foto dashboard live.',
      kpi: 'Report dikirim maksimal 15 menit setelah live selesai',
      weight: 16
    },
    {
      id: 'grooming',
      order: 4,
      keyActivity: 'Grooming',
      jobDesk: 'Bertanggung jawab untuk berpenampilan rapi dan sopan sebagai strategi branding untuk membangun kepercayaan penonton sejak detik pertama serta mampu memanfaatkan aksesori live streaming dengan baik.',
      kpi: '100% rapi dan sesuai ketentuan',
      weight: 19
    },
    {
      id: 'platform-compliance-rate',
      order: 5,
      keyActivity: 'Platform Compliance Rate',
      jobDesk: 'Memastikan seluruh aktivitas live di marketplace berjalan sesuai kebijakan, ketentuan, dan algoritma platform; meminimalkan penalti, menghindari pemblokiran produk atau toko, dan menjaga performa toko di zona aman.',
      kpi: '0 pelanggaran',
      weight: 20
    },
    {
      id: 'crm',
      order: 6,
      keyActivity: 'CRM',
      jobDesk: 'Memastikan pengelolaan database dilakukan dengan lengkap, melayani customer dengan baik, dan menjalankan fitur broadcast marketplace.',
      kpi: '- 20% repeat order\n- 100% response rate\n- Minimal 3 kali broadcast per minggu',
      weight: 12
    }
  ]
};


const DEFAULT_PIC_KPI_SETTINGS = {
    templateName: 'KPI Admin Marketplace & Operator Live Streaming',
    division: 'Sales and Marketing Online',
    supervisor: 'SPV / Manager',
    jobSummary: 'Mengelola toko online, memperbarui produk, stok, harga, dan pesanan; mendukung operasional live streaming, mencatat data penjualan, serta menyelesaikan kendala operasional marketplace.',
    weeks: [1,2,3,4],
    statusOptions: ['On Progress','Out of Target','Winning','Failure'],
    scoreScale: { min:1,max:5,labels:{'1':'Buruk','2':'Kurang','3':'Cukup','4':'Baik','5':'Sangat Baik'} },
    activities: [
      {id:'pengelolaan-toko-marketplace',order:1,keyActivity:'Pengelolaan Toko Marketplace',jobDesk:'Mengunggah produk, memperbarui stok dan harga, serta memastikan tampilan toko rapi dan menarik di marketplace.',kpi:'Minimal 90% tidak ada kesalahan harga, nama, dan flyer produk.',workNote:'',weight:15},
      {id:'monitoring-administrasi-order',order:2,keyActivity:'Monitoring & Administrasi Order',jobDesk:'Memantau pesanan, memproses konfirmasi, dan memastikan pengiriman berjalan lancar sesuai SOP.',kpi:'Maksimal H+1 tidak ada pesanan backdate.',workNote:'',weight:25},
      {id:'support-operator-live-streaming',order:3,keyActivity:'Support Operator Live Streaming',jobDesk:'Memberikan dukungan teknis dan operasional untuk Host saat live streaming, termasuk menyiapkan materi, produk, dan menyematkan produk.',kpi:'Poin penilaian minimal 250 seluruh platform.',workNote:'',weight:30},
      {id:'customer-service',order:4,keyActivity:'Customer Service',jobDesk:'Menangani pertanyaan pelanggan dan memastikan komunikasi cepat serta efektif agar aktivitas penjualan berjalan lancar.',kpi:'100% pertanyaan terjawab dan tidak ada yang backdate.',workNote:'',weight:10},
      {id:'penanganan-masalah-operasional',order:5,keyActivity:'Penanganan Masalah Operasional',jobDesk:'Menangani kendala marketplace, masalah pembayaran, komplain pelanggan, atau isu affiliator secara tepat waktu.',kpi:'Komplain selesai kurang dari 24 jam.',workNote:'',weight:20}
    ]
};

const DEFAULT_MANAGER_ACCESS = {
  codes: [{
    id: 'manager-code-default',
    label: 'Akses Utama SPV / Manager',
    managerId: 'manager-default',
    codeHash: '',
    status: 'Aktif',
    createdAt: '2026-08-04T00:00:00.000Z',
    updatedAt: '2026-08-04T00:00:00.000Z',
    lastUsedAt: '',
    usageCount: 0
  }],
  accessLogs: []
};

const DEFAULT_STRATEGY_CALENDAR_ACCESS = {
  codes: [],
  accessLogs: []
};

function normalizeManagerAccess(value, fallbackValue = DEFAULT_MANAGER_ACCESS) {
  const source = value && typeof value === 'object' ? value : fallbackValue;
  const fallbackCodes = Array.isArray(fallbackValue?.codes) ? fallbackValue.codes : DEFAULT_MANAGER_ACCESS.codes;
  const codes = (Array.isArray(source.codes) && source.codes.length ? source.codes : fallbackCodes).map((item, index) => {
    const rawCode = String(item?.code || '').trim();
    const storedHash = isScryptHash(item?.codeHash) ? String(item.codeHash) : '';
    const codeHash = storedHash || (rawCode ? hashPicPassword(rawCode) : '');
    const codeVault = isHostPasswordVault(item?.codeVault) ? String(item.codeVault) : rawCode ? encryptHostPassword(rawCode) : '';
    return {
      id: String(item?.id || `manager-code-${index + 1}`),
      managerId: String(item?.managerId || item?.userId || item?.id || `manager-${index + 1}`).trim(),
      label: String(item?.label || `Akses Manager ${index + 1}`).trim(),
      managerName: String(item?.managerName || item?.name || item?.label || 'SPV / Manager').trim().slice(0, 160),
      codeHash,
      /* Test fixtures may still exercise the legacy login form. Production
         state never receives this field through filterStateForSession. */
      ...(TEST_MODE && rawCode ? { code: rawCode } : {}),
      codeVault,
      secretHint: String(item?.secretHint || secretHint(rawCode)),
      status: item?.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
      startsAt: String(item?.startsAt || item?.createdAt || '').trim(),
      expiresAt: String(item?.expiresAt || '').trim(),
      revokedAt: String(item?.revokedAt || '').trim(),
      maxUses: Math.max(0, Math.trunc(Number(item?.maxUses) || 0)),
      failedAttempts: Math.max(0, Math.trunc(Number(item?.failedAttempts) || 0)),
      lastFailedAt: String(item?.lastFailedAt || ''),
      createdAt: String(item?.createdAt || new Date().toISOString()),
      updatedAt: String(item?.updatedAt || item?.createdAt || new Date().toISOString()),
      lastUsedAt: String(item?.lastUsedAt || ''),
      usageCount: Math.max(0, Math.trunc(Number(item?.usageCount) || 0))
    };
  }).filter(item => item.label && item.codeHash);
  const accessLogs = (Array.isArray(source.accessLogs) ? source.accessLogs : []).map(item => ({
    id: String(item?.id || ''),
    codeId: String(item?.codeId || ''),
    codeLabel: String(item?.codeLabel || 'Akses Manager'),
    loginAt: String(item?.loginAt || ''),
    lastSeenAt: String(item?.lastSeenAt || item?.loginAt || ''),
    logoutAt: String(item?.logoutAt || ''),
    durationSeconds: Math.max(0, Math.trunc(Number(item?.durationSeconds) || 0)),
    ip: String(item?.ip || '-'),
    userAgent: String(item?.userAgent || '-'),
    status: ['Aktif', 'Selesai', 'Terputus'].includes(item?.status) ? item.status : 'Selesai'
  })).filter(item => item.id && item.loginAt);
  return { codes, accessLogs };
}

function normalizeStrategyCalendarAccessCode(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  const rawCode = String(source.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 80);
  return {
    id: String(source.id || `strategy-calendar-code-${index + 1}`).trim(),
    label: String(source.label || `Akses Kalender ${index + 1}`).trim().slice(0, 160),
    code: rawCode,
    status: source.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    lastUsedAt: String(source.lastUsedAt || ''),
    usageCount: Math.max(0, Math.trunc(Number(source.usageCount) || 0)),
    createdByPicId: String(source.createdByPicId || '').trim(),
    createdBy: String(source.createdBy || 'PIC').trim().slice(0, 160)
  };
}

function normalizeStrategyCalendarAccessLog(value, index = 0) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    id: String(source.id || `strategy-calendar-log-${Date.now()}-${index}`).trim(),
    codeId: String(source.codeId || '').trim(),
    codeLabel: String(source.codeLabel || 'Akses Kalender').trim().slice(0, 160),
    /* Public calendar access uses one code only; keep this field for old audit rows. */
    visitorName: String(source.visitorName || 'Akses otomatis').trim().slice(0, 160) || 'Akses otomatis',
    loginAt: String(source.loginAt || ''),
    lastSeenAt: String(source.lastSeenAt || source.loginAt || ''),
    ip: String(source.ip || '-').slice(0, 120),
    userAgent: String(source.userAgent || '-').slice(0, 500),
    status: 'Berhasil'
  };
}

function normalizeStrategyCalendarAccess(value, fallbackValue = DEFAULT_STRATEGY_CALENDAR_ACCESS) {
  const source = value && typeof value === 'object' ? value : fallbackValue;
  const codes = (Array.isArray(source.codes) ? source.codes : [])
    .map(normalizeStrategyCalendarAccessCode)
    .filter(item => item.id && item.label && item.code)
    .filter((item, index, rows) => rows.findIndex(row => row.id === item.id || row.code === item.code) === index)
    .slice(0, 200);
  const accessLogs = (Array.isArray(source.accessLogs) ? source.accessLogs : [])
    .map(normalizeStrategyCalendarAccessLog)
    /* Audit history remains visible even after a code is deleted. */
    .filter(item => item.id && item.loginAt)
    .slice(0, 5000);
  return { codes, accessLogs };
}

fs.mkdirSync(DATA_DIR, { recursive: true });

function parseClockSeconds(value) {
  const match = /^(\d{1,2})[:.](\d{1,2})(?:[:.](\d{1,2}))?$/.exec(String(value || '').trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || 0);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || !Number.isInteger(second)
    || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return hour * 3600 + minute * 60 + second;
}

function formatClockSeconds(totalSeconds) {
  const seconds = ((Math.trunc(Number(totalSeconds) || 0) % 86400) + 86400) % 86400;
  const hour = Math.floor(seconds / 3600);
  const minute = Math.floor((seconds % 3600) / 60);
  const second = seconds % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`;
}

function clockDurationMinutes(start, end) {
  const startSeconds = parseClockSeconds(start);
  const endSecondsRaw = parseClockSeconds(end);
  if (startSeconds === null || endSecondsRaw === null) return 0;
  const endSeconds = endSecondsRaw <= startSeconds ? endSecondsRaw + 86400 : endSecondsRaw;
  return Math.max(0, Math.round((endSeconds - startSeconds) / 60));
}

function localDateInJakarta(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86400000);
  const parts = jakartaCalendar.formatToParts(date).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function jakartaDateFromIso(value) {
  const parsed = new Date(value || '');
  if (!Number.isFinite(parsed.getTime())) return '';
  const parts = jakartaCalendar.formatToParts(parsed).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function scheduledStartTimestamp(scheduleOrAttendance) {
  const date = String(scheduleOrAttendance?.date || '').trim();
  const time = String(scheduleOrAttendance?.start || scheduleOrAttendance?.scheduleStart || scheduleOrAttendance?.scheduledStart || '').trim();
  const seconds = parseClockSeconds(time);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || seconds === null) return 0;
  const timestamp = new Date(`${date}T${formatClockSeconds(seconds)}+07:00`).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function scheduledEndTimestamp(scheduleOrAttendance) {
  const startAt = scheduledStartTimestamp(scheduleOrAttendance);
  const duration = clockDurationMinutes(
    scheduleOrAttendance?.start || scheduleOrAttendance?.scheduleStart || scheduleOrAttendance?.scheduledStart,
    scheduleOrAttendance?.end || scheduleOrAttendance?.scheduleEnd || scheduleOrAttendance?.scheduledEnd
  );
  return startAt && duration > 0 ? startAt + duration * 60000 : 0;
}

function contiguousScheduleCoverage(state, startingSchedule, hostId) {
  if (!startingSchedule?.id || !hostId) return { scheduleIds: startingSchedule?.id ? [String(startingSchedule.id)] : [], assignedDurationMinutes: scheduleEffectiveMinutes(startingSchedule) };
  const schedules = [...(Array.isArray(state?.schedules) ? state.schedules : [])]
    .filter(item => item?.id && item.studio === startingSchedule.studio && scheduleIncludesHost(item, hostId))
    .map(item => ({ item, startAt: scheduledStartTimestamp(item), endAt: scheduledEndTimestamp(item) }))
    .filter(item => item.startAt && item.endAt)
    .sort((a, b) => a.startAt - b.startAt || String(a.item.id).localeCompare(String(b.item.id)));
  const covered = [String(startingSchedule.id)];
  const coveredSet = new Set(covered);
  let endAt = scheduledEndTimestamp(startingSchedule);
  let assignedDurationMinutes = scheduleEffectiveMinutes(startingSchedule);
  for (let guard = 0; guard < schedules.length; guard += 1) {
    const next = schedules.find(row => !coveredSet.has(String(row.item.id)) && row.startAt === endAt);
    if (!next) break;
    covered.push(String(next.item.id));
    coveredSet.add(String(next.item.id));
    assignedDurationMinutes += scheduleEffectiveMinutes(next.item);
    endAt = next.endAt;
  }
  return { scheduleIds: covered, assignedDurationMinutes };
}

function completedContinuousScheduleIds(state, live, endAtIso) {
  const endAt = new Date(endAtIso || '').getTime();
  if (!Number.isFinite(endAt)) return [];
  const ids = Array.isArray(live?.continuousScheduleIds) ? live.continuousScheduleIds.map(String) : [];
  return ids.filter(id => {
    const schedule = (state?.schedules || []).find(item => String(item.id) === id);
    const scheduledEnd = schedule ? scheduledEndTimestamp(schedule) : 0;
    return scheduledEnd > 0 && endAt >= scheduledEnd;
  });
}

function timingAgainstSchedule(scheduleOrAttendance, reference = Date.now(), kind = 'start') {
  const scheduledAtMs = scheduledStartTimestamp(scheduleOrAttendance);
  const actualAtMs = reference instanceof Date ? reference.getTime() : Number(reference);
  const signedMinutes = scheduledAtMs && Number.isFinite(actualAtMs)
    ? Math.floor((actualAtMs - scheduledAtMs) / 60000)
    : 0;
  const earlyMinutes = signedMinutes < 0 ? Math.max(1, Math.ceil(Math.abs(actualAtMs - scheduledAtMs) / 60000)) : 0;
  const lateMinutes = signedMinutes > LIVE_START_GRACE_MINUTES ? Math.max(0, signedMinutes) : 0;
  const isEarly = earlyMinutes > 0;
  const isLate = lateMinutes > 0;
  const punctualityStatus = isEarly
    ? (kind === 'checkin' ? 'Absen Terlalu Cepat' : 'Lebih Awal')
    : isLate ? 'Terlambat' : 'Tepat Waktu';
  return {
    scheduledStartAt: scheduledAtMs ? new Date(scheduledAtMs).toISOString() : '',
    graceMinutes: LIVE_START_GRACE_MINUTES,
    signedMinutes,
    earlyMinutes,
    lateMinutes,
    isEarly,
    isLate,
    punctualityStatus
  };
}

function liveStartTiming(scheduleOrAttendance, reference = Date.now()) {
  return timingAgainstSchedule(scheduleOrAttendance, reference, 'start');
}

function liveCheckInTiming(scheduleOrAttendance, reference = Date.now()) {
  return timingAgainstSchedule(scheduleOrAttendance, reference, 'checkin');
}

function attendanceScheduleSource(attendance, schedules = []) {
  const schedule = schedules.find(item => item.id === attendance?.scheduleId) || {};
  return {
    ...schedule,
    ...(attendance || {}),
    date: attendance?.date || schedule.date || '',
    start: attendance?.scheduleStart || attendance?.scheduledStart || attendance?.start || schedule.start || '',
    end: attendance?.scheduleEnd || attendance?.scheduledEnd || attendance?.end || schedule.end || ''
  };
}

function scheduleEffectiveMinutes(scheduleOrAttendance) {
  const explicit = Number(scheduleOrAttendance?.assignedDurationMinutes);
  if (Number.isFinite(explicit) && explicit >= 0) return Math.round(explicit);
  let duration = clockDurationMinutes(
    scheduleOrAttendance?.start || scheduleOrAttendance?.scheduleStart || scheduleOrAttendance?.scheduledStart,
    scheduleOrAttendance?.end || scheduleOrAttendance?.scheduleEnd || scheduleOrAttendance?.scheduledEnd
  );
  if (scheduleOrAttendance?.breakMode !== 'Tanpa istirahat' && scheduleOrAttendance?.breakStart && scheduleOrAttendance?.breakEnd) {
    duration -= clockDurationMinutes(scheduleOrAttendance.breakStart, scheduleOrAttendance.breakEnd);
  }
  return Math.max(0, Math.round(duration));
}

function attendanceBreakMinutes(attendance, reference = Date.now()) {
  const history = Array.isArray(attendance?.breakHistory) ? attendance.breakHistory : [];
  return history.reduce((sum, item) => {
    const start = new Date(item?.startedAt || 0).getTime();
    if (!Number.isFinite(start) || !start) return sum;
    const end = new Date(item?.resumedAt || item?.endedAt || reference).getTime();
    if (!Number.isFinite(end) || end < start) return sum;
    return sum + Math.max(0, Math.floor((end - start) / 60000));
  }, 0);
}

function attendanceDurationMetrics(attendance, schedules = [], reference = Date.now()) {
  const schedule = attendanceScheduleSource(attendance, schedules);
  const assignedDurationMinutes = Math.max(0, Number(attendance?.assignedDurationMinutes ?? attendance?.scheduledMinutes ?? scheduleEffectiveMinutes(schedule)) || 0);
  const hasOverride = attendance?.actualLiveMinutesOverride !== '' && attendance?.actualLiveMinutesOverride != null && Number.isFinite(Number(attendance.actualLiveMinutesOverride));
  let actualLiveMinutes = hasOverride ? Math.max(0, Math.round(Number(attendance.actualLiveMinutesOverride) || 0)) : 0;
  if (!hasOverride && attendance?.liveStartedAt) {
    const start = new Date(attendance.liveStartedAt).getTime();
    const end = new Date(attendance.liveEndedAt || reference).getTime();
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      actualLiveMinutes = Math.max(0, Math.floor((end - start) / 60000) - attendanceBreakMinutes(attendance, reference));
    }
  }
  const overtimeMinutes = assignedDurationMinutes > 0 ? Math.max(0, actualLiveMinutes - assignedDurationMinutes) : 0;
  const isActive = attendance?.status === 'Live' || attendance?.status === 'Istirahat';
  const isCompleted = completedAttendanceStatus(attendance?.status);
  let durationStatus = 'Belum Dimulai';
  if (attendance?.liveStartedAt) {
    if (overtimeMinutes > 0) durationStatus = isCompleted || attendance?.liveEndedAt ? 'Lembur' : 'Over Time';
    else if (isActive) durationStatus = 'Sedang Berlangsung';
    else if (isCompleted || attendance?.liveEndedAt) durationStatus = actualLiveMinutes >= assignedDurationMinutes ? 'Sesuai Durasi' : 'Kurang Durasi';
    else durationStatus = 'Sedang Berlangsung';
  }
  return { assignedDurationMinutes, actualLiveMinutes, overtimeMinutes, isOvertime: overtimeMinutes > 0, durationStatus };
}

function enrichAttendanceRecord(attendance, schedules = [], reference = Date.now()) {
  if (!attendance || typeof attendance !== 'object') return attendance;
  const schedule = attendanceScheduleSource(attendance, schedules);
  const assignedHostIds = uniqueStringIds([
    ...(Array.isArray(attendance.hostIds) ? attendance.hostIds : []),
    ...(Array.isArray(schedule.hostIds) ? schedule.hostIds : []),
    attendance.hostId
  ]);
  const explicitAttendanceType = String(attendance?.scheduleType || attendance?.assignmentType || '').trim().toLowerCase();
  const explicitIndividual = ['individual', 'personal', 'single', 'orang'].includes(explicitAttendanceType);
  const teamSchedule = !explicitIndividual && (isTeamSchedule(schedule) || (attendance.coHostMode === true && assignedHostIds.length > 1));
  const checkInReference = attendance.liveCheckInAt || attendance.createdAt || reference;
  const checkInTiming = liveCheckInTiming(schedule, new Date(checkInReference));
  const startTiming = attendance.liveStartedAt ? liveStartTiming(schedule, new Date(attendance.liveStartedAt)) : null;
  const duration = attendanceDurationMetrics(attendance, schedules, reference);
  return {
    ...attendance,
    scheduleType: teamSchedule ? 'team' : 'individual',
    assignmentType: teamSchedule ? 'team' : 'individual',
    isTeamSchedule: teamSchedule,
    teamId: teamSchedule ? String(attendance.teamId || schedule.teamId || schedule.id || '') : '',
    hostIds: teamSchedule ? assignedHostIds : [String(attendance.hostId || assignedHostIds[0] || '')].filter(Boolean),
    sharedHostIds: teamSchedule ? assignedHostIds : [],
    reportDelegateHostId: teamSchedule ? String(attendance.reportDelegateHostId || schedule.reportDelegateHostId || assignedHostIds[0] || '') : '',
    scheduledStartAt: attendance.scheduledStartAt || checkInTiming.scheduledStartAt,
    checkInEarlyMinutes: checkInTiming.earlyMinutes,
    checkInLateMinutes: checkInTiming.lateMinutes,
    checkInIsEarly: checkInTiming.isEarly,
    checkInIsLate: checkInTiming.isLate,
    checkInPunctualityStatus: checkInTiming.punctualityStatus,
    graceMinutes: LIVE_START_GRACE_MINUTES,
    ...(startTiming ? {
      earlyMinutes: startTiming.earlyMinutes,
      lateMinutes: startTiming.lateMinutes,
      isEarly: startTiming.isEarly,
      isLate: startTiming.isLate,
      punctualityStatus: startTiming.punctualityStatus
    } : {}),
    ...duration,
    operationalStatus: attendance.status === 'Hadir' ? 'Belum Dimulai' : attendance.status
  };
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    /* Missing optional trial files are expected on the first boot.  Logging
       ENOENT as an error made a clean Windows trial start look broken even
       though the bundled baseline was available. */
    if (error?.code !== 'ENOENT') console.error(`Gagal membaca ${path.basename(filePath)}:`, error.message);
    return null;
  }
}

function isEvidenceImageData(value) {
  return /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(String(value || '').trim());
}

function isSystemVerifiedPresenceRecord(record) {
  const location = record && typeof record.location === 'object' ? record.location : {};
  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  const accuracy = Number(location.accuracy);
  return Boolean(record
    && record.status !== 'Dibatalkan'
    && record.attendanceConfirmed !== false
    && isEvidenceImageData(record.selfie)
    && Number.isFinite(latitude)
    && Number.isFinite(longitude)
    && Number.isFinite(accuracy)
    && accuracy > 0);
}

function verifiedPresenceForAttendance(state, attendance) {
  if (!attendance || !state) return null;
  const candidates = [];
  if (attendance.presenceId) {
    const linked = (state.presenceRecords || []).find(item => item.id === attendance.presenceId);
    return isSystemVerifiedPresenceRecord(linked) ? linked : null;
  }
  candidates.push(...(state.presenceRecords || []).filter(item => item.hostId === attendance.hostId
    && item.date === attendance.date
    && item.status !== 'Dibatalkan'));
  return candidates.find(isSystemVerifiedPresenceRecord) || null;
}

function isSystemVerifiedAttendance(state, attendance) {
  return Boolean(attendance
    && attendance.status !== 'Dibatalkan'
    && attendance.attendanceConfirmed !== false
    && verifiedPresenceForAttendance(state, attendance));
}

function confirmedLiveAttendanceForPresence(state, presence) {
  if (!state || !presence) return null;
  return (state.attendance || [])
    .filter(item => item.presenceId === presence.id
      && item.status !== 'Dibatalkan'
      && item.attendanceConfirmed !== false)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))[0] || null;
}

function verifiedEvidenceForReport(state, report) {
  if (!report || !state) return null;
  if (report.attendanceId) {
    const attendance = (state.attendance || []).find(item => item.id === report.attendanceId);
    return isSystemVerifiedAttendance(state, attendance) ? attendance : null;
  }
  const attendance = (state.attendance || []).find(item => item.hostId === report.hostId
    && item.date === report.date
    && item.status !== 'Dibatalkan'
    && isSystemVerifiedAttendance(state, item));
  return attendance || null;
}

function normalizePresenceRecord(record) {
  const source = record && typeof record === 'object' ? record : {};
  const attendanceConfirmed = source.attendanceConfirmed !== false;
  const normalizedSource = { ...source, attendanceConfirmed };
  return {
    ...normalizedSource,
    verificationStatus: isSystemVerifiedPresenceRecord(normalizedSource) ? 'Terverifikasi' : 'Menunggu verifikasi',
    verifiedAt: String(source.verifiedAt || source.location?.verifiedAt || ''),
    shareStatus: source.shareStatus === 'Dibagikan' ? 'Dibagikan' : 'Belum dibagikan',
    shareType: 'presence-image',
    evidenceVersion: String(source.evidenceVersion || '1.0'),
    sharedAt: String(source.sharedAt || ''),
    sharedBy: String(source.sharedBy || ''),
    evidenceGeneratedAt: String(source.evidenceGeneratedAt || '')
  };
}

function dedupePresenceRecords(records) {
  const safe = Array.isArray(records) ? records : [];
  const byKey = new Map();
  const cancelled = [];
  for (const record of safe) {
    if (!record || typeof record !== 'object') continue;
    const normalized = normalizePresenceRecord(record);
    if (normalized.status === 'Dibatalkan') {
      cancelled.push(normalized);
      continue;
    }
    const key = `${normalized.hostId || ''}|${normalized.date || ''}`;
    if (!normalized.hostId || !normalized.date) continue;
    const current = byKey.get(key);
    if (!current) {
      byKey.set(key, normalized);
      continue;
    }
    const currentTime = new Date(current.createdAt || current.confirmedAt || 0).getTime() || 0;
    const incomingTime = new Date(normalized.createdAt || normalized.confirmedAt || 0).getTime() || 0;
    // Absensi kehadiran pertama pada tanggal tersebut adalah data resmi dan tidak boleh ditimpa.
    if (incomingTime < currentTime) byKey.set(key, normalized);
    else if (incomingTime === currentTime) byKey.set(key, { ...current, ...normalized });
  }
  return [...byKey.values(), ...cancelled];
}


function normalizeReportSettings(settings, fallbackSettings = []) {
  const source = Array.isArray(settings) ? settings : (Array.isArray(fallbackSettings) ? fallbackSettings : []);
  const seenMetric = new Set();
  const seenIds = new Set();
  const cleaned = source
    .filter(field => !['totalGmv', 'liveTurnedOff'].includes(String(field?.id || '')))
    .map((field, index) => {
      const metric = reportMetricKey(field);
      if (metric && seenMetric.has(metric)) return null;
      const fallback = CORE_REPORT_FIELDS.find(item => item.id === metric);
      const id = String(field?.id || fallback?.id || `reportField${index + 1}`).trim();
      if (!id || seenIds.has(id)) return null;
      const isCore = metric === 'gmv' || metric === 'orders' || field?.source === 'accountMetric';
      const item = {
        ...(fallback || {}),
        ...field,
        id,
        label: String(field?.label || fallback?.label || `Data Report ${index + 1}`),
        type: ['text', 'number', 'currency', 'percentage', 'image', 'yesno', 'textarea'].includes(field?.type) ? field.type : (fallback?.type || 'text'),
        required: isCore ? true : field?.required !== false,
        locked: isCore ? true : Boolean(field?.locked),
        source: isCore ? 'accountMetric' : String(field?.source || 'custom'),
        placeholder: String(field?.placeholder || fallback?.placeholder || '')
      };
      if (metric) seenMetric.add(metric);
      seenIds.add(id);
      return item;
    }).filter(Boolean);
  CORE_REPORT_FIELDS.forEach(field => {
    if (seenMetric.has(field.id) || seenIds.has(field.id)) return;
    cleaned.push({ ...field });
    seenMetric.add(field.id);
    seenIds.add(field.id);
  });
  const custom = cleaned.filter(field => field.id !== 'gmv' && field.id !== CORE_ORDERS_FIELD.id && field.source !== 'accountMetric');
  const gmv = cleaned.find(field => field.id === 'gmv' || reportMetricKey(field) === 'gmv') || CORE_REPORT_FIELDS.find(field => field.id === 'gmv');
  return [...custom, { ...gmv, id: 'gmv', label: gmv.label || 'GMV / Omset per Akun', type: 'currency', required: true, locked: true, source: 'accountMetric' }, { ...CORE_ORDERS_FIELD }];
}


function normalizePlatformImport(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const summaryInput = source.summary && typeof source.summary === 'object' ? source.summary : {};
  const summary = {};
  for (const [key, value] of Object.entries(summaryInput)) {
    const number = Number(value);
    summary[key] = Number.isFinite(number) ? Math.max(0, number) : 0;
  }
  const dailyRecords = (Array.isArray(source.dailyRecords) ? source.dailyRecords : []).map(record => {
    const safe = { date: String(record?.date || '') };
    for (const [key, value] of Object.entries(record || {})) {
      if (key === 'date') continue;
      const number = Number(value);
      safe[key] = Number.isFinite(number) ? Math.max(0, number) : 0;
    }
    return safe;
  }).filter(record => /^\d{4}-\d{2}-\d{2}$/.test(record.date));
  const sourceBreakdown = (Array.isArray(source.sourceBreakdown) ? source.sourceBreakdown : []).map(record => {
    const safe = { source: String(record?.source || 'Sumber lain') };
    for (const [key, value] of Object.entries(record || {})) {
      if (key === 'source') continue;
      const number = Number(value);
      safe[key] = Number.isFinite(number) ? Math.max(0, number) : 0;
    }
    return safe;
  });
  const metricLabels = source.metricLabels && typeof source.metricLabels === 'object'
    ? Object.fromEntries(Object.entries(source.metricLabels).map(([key, value]) => [String(key), String(value)]))
    : {};
  return {
    id: String(source.id || `platform-${Date.now()}-${index}`),
    month: /^\d{4}-\d{2}$/.test(String(source.month || '')) ? String(source.month) : localDateInJakarta().slice(0, 7),
    platform: source.platform === 'Shopee' ? 'Shopee' : 'TikTok',
    accountName: String(source.accountName || 'Akun Platform').trim(),
    fileName: String(source.fileName || 'data-platform'),
    sourceFormat: source.sourceFormat === 'csv' ? 'csv' : 'xlsx',
    uploadedAt: String(source.uploadedAt || new Date().toISOString()),
    uploadedBy: String(source.uploadedBy || 'PIC'),
    periodLabel: String(source.periodLabel || source.month || ''),
    summary,
    dailyRecords,
    sourceBreakdown,
    metricLabels
  };
}



function normalizeKpiSettings(value, fallbackValue = DEFAULT_KPI_SETTINGS) {
  const source = value && typeof value === 'object' ? value : fallbackValue;
  const fallbackActivities = Array.isArray(fallbackValue?.activities) ? fallbackValue.activities : DEFAULT_KPI_SETTINGS.activities;
  const sourceActivities = Array.isArray(source.activities) && source.activities.length ? source.activities : fallbackActivities;
  const activities = sourceActivities.map((item, index) => ({
    id: String(item?.id || `kpi-activity-${index + 1}`).trim(),
    order: Math.max(1, Math.trunc(Number(item?.order) || index + 1)),
    keyActivity: String(item?.keyActivity || item?.label || `Aktivitas ${index + 1}`).trim(),
    jobDesk: String(item?.jobDesk || '').trim(),
    kpi: String(item?.kpi || '').trim(),
    workNote: String(item?.workNote || item?.catatanKerja || '').trim(),
    weight: Math.max(0, Number(item?.weight) || 0)
  })).filter(item => item.id && item.keyActivity).sort((a, b) => a.order - b.order);
  const weeks = [...new Set((Array.isArray(source.weeks) && source.weeks.length ? source.weeks : fallbackValue.weeks || [1,2,3,4])
    .map(item => Math.max(1, Math.min(5, Math.trunc(Number(item) || 0))))
    .filter(Boolean))].sort((a,b) => a-b);
  const statusOptions = (Array.isArray(source.statusOptions) && source.statusOptions.length ? source.statusOptions : fallbackValue.statusOptions || DEFAULT_KPI_SETTINGS.statusOptions)
    .map(item => String(item || '').trim()).filter(Boolean);
  const scaleSource = source.scoreScale && typeof source.scoreScale === 'object' ? source.scoreScale : fallbackValue.scoreScale || DEFAULT_KPI_SETTINGS.scoreScale;
  return {
    templateName: String(source.templateName || fallbackValue.templateName || 'KPI Host Live Streaming').trim(),
    division: String(source.division || fallbackValue.division || 'Marketing Sales Online').trim(),
    supervisor: String(source.supervisor || fallbackValue.supervisor || 'SPV / Manager Live Streaming').trim(),
    jobSummary: String(source.jobSummary || fallbackValue.jobSummary || '').trim(),
    weeks: weeks.length ? weeks : [1,2,3,4],
    statusOptions: statusOptions.length ? statusOptions : [...DEFAULT_KPI_SETTINGS.statusOptions],
    scoreScale: {
      min: Math.max(1, Number(scaleSource.min) || 1),
      max: Math.max(1, Number(scaleSource.max) || 5),
      labels: scaleSource.labels && typeof scaleSource.labels === 'object' ? Object.fromEntries(Object.entries(scaleSource.labels).map(([key, label]) => [String(key), String(label)])) : { ...DEFAULT_KPI_SETTINGS.scoreScale.labels }
    },
    activities
  };
}

function normalizeKpiSubmission(item, settings, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const safeSettings = normalizeKpiSettings(settings);
  const activitySource = Array.isArray(source.activities) ? source.activities : [];
  const activities = safeSettings.activities.map(template => {
    const submitted = activitySource.find(activity => String(activity?.activityId || activity?.id || '') === template.id) || {};
    const weekSource = Array.isArray(submitted.weeks) ? submitted.weeks : [];
    return {
      activityId: template.id,
      keyActivity: template.keyActivity,
      jobDesk: template.jobDesk,
      kpi: template.kpi,
      weight: template.weight,
      workNote: String(template.workNote || submitted.workNote || '').trim().slice(0, 1600),
      weeks: safeSettings.weeks.map(week => {
        const entry = weekSource.find(record => Number(record?.week) === week) || {};
        return {
          week,
          status: safeSettings.statusOptions.includes(entry.status) ? entry.status : '',
          progress: String(entry.progress || '').trim().slice(0, 2000),
          challengeSolution: String(entry.challengeSolution || '').trim().slice(0, 2000),
          supportNeeded: String(entry.supportNeeded || '').trim().slice(0, 1600)
        };
      })
    };
  });
  const rawReview = source.review && typeof source.review === 'object' ? source.review : null;
  let review = null;
  if (rawReview) {
    const scoreRows = safeSettings.activities.map(template => {
      const row = (Array.isArray(rawReview.scores) ? rawReview.scores : []).find(entry => String(entry?.activityId || '') === template.id) || {};
      const score = Number(row.score);
      return {
        activityId: template.id,
        keyActivity: template.keyActivity,
        score: Number.isFinite(score) ? Math.max(safeSettings.scoreScale.min, Math.min(safeSettings.scoreScale.max, score)) : 0,
        weight: template.weight,
        note: String(row.note || '').trim().slice(0, 1600)
      };
    });
    const validRows = scoreRows.filter(row => row.score > 0);
    if (validRows.length) {
      const totalWeight = validRows.reduce((sum, row) => sum + Math.max(0, Number(row.weight) || 0), 0);
      const weightedScore = validRows.reduce((sum, row) => sum + row.score, 0) / (safeSettings.scoreScale.max * validRows.length) * 100;
      review = {
        scores: scoreRows,
        totalWeight,
        averageScore: validRows.reduce((sum, row) => sum + row.score, 0) / validRows.length,
        weightedScore: Math.max(0, Math.min(100, Number(weightedScore) || 0)),
        overallNote: String(rawReview.overallNote || '').trim().slice(0, 2400),
        mapping: String(rawReview.mapping || '').trim().slice(0, 800),
        trainingNeeded: String(rawReview.trainingNeeded || '').trim().slice(0, 1600),
        reviewer: String(rawReview.reviewer || 'SPV / Manager').trim(),
        reviewedAt: String(rawReview.reviewedAt || ''),
        updatedAt: String(rawReview.updatedAt || rawReview.reviewedAt || '')
      };
    }
  }
  const status = review ? 'Dinilai' : source.status === 'Diajukan' ? 'Diajukan' : 'Draft';
  const month = /^\d{4}-\d{2}$/.test(String(source.month || '')) ? String(source.month) : localDateInJakarta().slice(0, 7);
  return {
    id: String(source.id || `kpi-${source.hostId || 'host'}-${month}-${index}`).trim(),
    hostId: String(source.hostId || '').trim(),
    hostName: String(source.hostName || '').trim(),
    month,
    templateName: String(source.templateName || safeSettings.templateName),
    division: String(source.division || safeSettings.division),
    supervisor: String(source.supervisor || safeSettings.supervisor),
    jobSummary: String(source.jobSummary || safeSettings.jobSummary),
    status,
    activities,
    createdAt: String(source.createdAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.createdAt || new Date().toISOString()),
    submittedAt: status === 'Draft' ? '' : String(source.submittedAt || source.updatedAt || source.createdAt || new Date().toISOString()),
    review
  };
}


function normalizeKpiAssignment(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const targetType = source.targetType === 'PIC' ? 'PIC' : 'Host';
  const targetId = String(source.targetId || '').trim();
  const month = /^\d{4}-\d{2}$/.test(String(source.month || '')) ? String(source.month) : localDateInJakarta().slice(0, 7);
  const fallback = targetType === 'PIC' ? DEFAULT_PIC_KPI_SETTINGS : DEFAULT_KPI_SETTINGS;
  return {
    id: String(source.id || `kpi-assignment-${targetType.toLowerCase()}-${targetId || index}-${month}`),
    targetType,
    targetId,
    targetName: String(source.targetName || '').trim(),
    month,
    settings: normalizeKpiSettings(source.settings || fallback, fallback),
    updatedAt: String(source.updatedAt || new Date().toISOString()),
    updatedBy: String(source.updatedBy || 'SPV / Manager')
  };
}

function normalizePicKpiSubmission(item, settings, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  const normalized = normalizeKpiSubmission({
    ...source,
    hostId: source.picId || source.hostId || '',
    hostName: source.picName || source.hostName || ''
  }, settings, index);
  return {
    ...normalized,
    id: String(source.id || `pic-kpi-${source.picId || source.hostId || 'pic'}-${normalized.month}-${index}`),
    picId: String(source.picId || source.hostId || '').trim(),
    picName: String(source.picName || source.hostName || '').trim(),
    hostId: '',
    hostName: ''
  };
}

function kpiSettingsForTarget(state, targetType, targetId, month) {
  const fallback = targetType === 'PIC' ? DEFAULT_PIC_KPI_SETTINGS : state.kpiSettings || DEFAULT_KPI_SETTINGS;
  const assignment = (state.kpiAssignments || []).find(item => item.targetType === targetType && item.targetId === targetId && item.month === month);
  return normalizeKpiSettings(assignment?.settings || fallback, fallback);
}

function normalizePicAttendanceRecord(item, index = 0) {
  const source = item && typeof item === 'object' ? item : {};
  return {
    id: String(source.id || `pic-att-${source.picId || 'pic'}-${source.date || index}`),
    picId: String(source.picId || '').trim(),
    picName: String(source.picName || 'PIC').trim(),
    date: String(source.date || ''),
    workDayType: source.workDayType === 'Hari Libur' ? 'Hari Libur' : 'Hari Kerja',
    clockInAt: String(source.clockInAt || ''),
    clockOutAt: String(source.clockOutAt || ''),
    effectiveClockOutAt: String(source.effectiveClockOutAt || ''),
    officialStart: '07:30',
    officialEnd: '17:00',
    overtimeThreshold: '17:20',
    lateMinutes: Math.max(0, Math.trunc(Number(source.lateMinutes) || 0)),
    overtimeMinutes: Math.max(0, Math.trunc(Number(source.overtimeMinutes) || 0)),
    workedMinutes: Math.max(0, Math.trunc(Number(source.workedMinutes) || 0)),
    status: source.clockOutAt ? 'Selesai' : 'Clock In',
    createdAt: String(source.createdAt || source.clockInAt || new Date().toISOString()),
    updatedAt: String(source.updatedAt || source.clockOutAt || source.clockInAt || new Date().toISOString())
  };
}

function jakartaClockParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short'
  }).formatToParts(date).reduce((acc, part) => { if (part.type !== 'literal') acc[part.type] = part.value; return acc; }, {});
  return { ...parts, date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

function picProfileId(username) {
  return `pic-${crypto.createHash('sha1').update(String(username || '').trim().toLowerCase()).digest('hex').slice(0, 12)}`;
}

function ensureInitialPicAccount(state) {
  const source = state && typeof state === 'object' ? state : {};
  const security = source.security && typeof source.security === 'object' ? source.security : {};
  if (security.picInitialAccountVersion === INITIAL_PIC_ACCOUNT_VERSION) return source;

  const profiles = Array.isArray(source.picProfiles) ? [...source.picProfiles] : [];
  const username = INITIAL_PIC_USERNAME;
  const now = new Date().toISOString();
  let index = profiles.findIndex(item => String(item.username || '').trim().toLowerCase() === username);
  if (index < 0) {
    index = profiles.findIndex(item => ['gian', 'gianpic'].includes(String(item.username || '').trim().toLowerCase()));
  }
  if (index < 0) {
    index = profiles.findIndex(item => !String(item.passwordHash || '').trim() && !String(item.password || ''));
  }

  if (index >= 0) {
    const existing = profiles[index];
    profiles[index] = normalizePicProfile({
      ...existing,
      username,
      name: existing.name || 'PIC Utama',
      passwordHash: INITIAL_PIC_PASSWORD_HASH,
      passwordUpdatedAt: now,
      status: existing.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
      updatedAt: now
    }, index);
  } else {
    let id = picProfileId(username);
    for (let suffix = 2; profiles.some(item => item.id === id); suffix += 1) id = `${picProfileId(username)}-${suffix}`;
    profiles.push(normalizePicProfile({
      id,
      name: 'PIC Utama',
      username,
      passwordHash: INITIAL_PIC_PASSWORD_HASH,
      passwordUpdatedAt: now,
      status: 'Aktif',
      createdAt: now,
      updatedAt: now
    }, profiles.length));
  }

  return {
    ...source,
    picProfiles: profiles,
    security: {
      ...security,
      picInitialAccountInitializedAt: security.picInitialAccountInitializedAt || now,
      picInitialAccountVersion: INITIAL_PIC_ACCOUNT_VERSION,
      picInitialAccountUsername: username
    }
  };
}

function mergeKpiSpreadsheetSeed(state) {
  /* The spreadsheet is a template/reference, never a production data source.
     Only the isolated regression fixture may opt into it. */
  if (!TEST_MODE && process.env.CIOMY_ALLOW_KPI_SEED !== 'true') return state;
  const seed = readJsonFile(KPI_SPREADSHEET_SEED_FILE) || (KPI_SPREADSHEET_SEED_FILE !== BUNDLED_KPI_SPREADSHEET_SEED_FILE ? readJsonFile(BUNDLED_KPI_SPREADSHEET_SEED_FILE) : null) || {};
  const next = { ...state };
  next.picProfiles = Array.isArray(next.picProfiles) ? [...next.picProfiles] : [];
  next.kpiAssignments = Array.isArray(next.kpiAssignments) ? [...next.kpiAssignments] : [];
  next.kpiSubmissions = Array.isArray(next.kpiSubmissions) ? [...next.kpiSubmissions] : [];
  next.picKpiSubmissions = Array.isArray(next.picKpiSubmissions) ? [...next.picKpiSubmissions] : [];
  for (const seeded of Array.isArray(seed.picProfiles) ? seed.picProfiles : []) {
    const byId = next.picProfiles.findIndex(item => item.id === seeded.id);
    const byLogin = next.picProfiles.findIndex(item => String(item.username||'').toLowerCase() === String(seeded.username||'').toLowerCase() || String(item.name||'').toLowerCase() === String(seeded.name||'').toLowerCase());
    const index = byId >= 0 ? byId : byLogin;
    if (index < 0) next.picProfiles.push(seeded);
    else next.picProfiles[index] = { ...seeded, ...next.picProfiles[index], id: next.picProfiles[index].id || seeded.id, profilePhoto: next.picProfiles[index].profilePhoto || seeded.profilePhoto || '' };
  }
  for (const assignment of Array.isArray(seed.kpiAssignments) ? seed.kpiAssignments : []) {
    if (!next.kpiAssignments.some(item => item.targetType === assignment.targetType && item.targetId === assignment.targetId && item.month === assignment.month)) next.kpiAssignments.push(assignment);
  }
  for (const submission of Array.isArray(seed.kpiSubmissions) ? seed.kpiSubmissions : []) {
    if (!next.kpiSubmissions.some(item => item.hostId === submission.hostId && item.month === submission.month)) next.kpiSubmissions.push(submission);
  }
  for (const submission of Array.isArray(seed.picKpiSubmissions) ? seed.picKpiSubmissions : []) {
    if (!next.picKpiSubmissions.some(item => item.picId === submission.picId && item.month === submission.month)) next.picKpiSubmissions.push(submission);
  }
  return next;
}

function normalizeGmvTargets(value) {
  const source = value && typeof value === 'object' ? value : {};
  const companyMonthly = parseMoneyValue(source.companyMonthly ?? source.globalMonthly);
  const configuredTeam = parseMoneyValue(source.teamMonthly);
  const companyWeekly = parseMoneyValue(source.companyWeekly ?? parseMoneyValue(source.globalDaily) * 7);
  return {
    ...source,
    month: /^\d{4}-\d{2}$/.test(String(source.month || '')) ? String(source.month) : localDateInJakarta().slice(0, 7),
    companyMonthly,
    teamMonthly: Math.min(companyMonthly, configuredTeam),
    // globalMonthly is retained as the backward-compatible company target alias.
    globalMonthly: companyMonthly,
    companyWeekly,
    globalDaily: Math.floor(companyWeekly / 7),
    hostTargetMode: source.hostTargetMode === 'automatic' ? 'automatic' : 'manual',
    freelanceAutoSettings: freelanceTargetEngine.normalizeSettings(source.freelanceAutoSettings)
  };
}

function calculateStudioAccountGmvTargets(liveAccounts, studios) {
  const rows = (Array.isArray(studios) ? studios : []).map(studio => {
    const accounts = (Array.isArray(liveAccounts) ? liveAccounts : []).filter(account => String(account?.studio || '') === String(studio?.name || ''));
    return {
      name: String(studio?.name || 'Studio'),
      accountCount: accounts.length,
      daily: accounts.reduce((sum, account) => sum + parseMoneyValue(account?.dailyGmvTarget), 0),
      monthly: accounts.reduce((sum, account) => sum + parseMoneyValue(account?.monthlyGmvTarget), 0)
    };
  });
  return {
    studios: rows,
    daily: rows.reduce((sum, studio) => sum + studio.daily, 0),
    monthly: rows.reduce((sum, studio) => sum + studio.monthly, 0)
  };
}

const RESET_ARRAY_FIELDS = [
  'schedules', 'cleaningDutySchedules', 'cleaningDutyReports', 'attendance',
  'presenceRecords', 'absenceRequests', 'liveReports', 'liveReportDrafts',
  'platformImports', 'handoverHistory', 'studioControlHistory', 'picAttendance',
  'scheduleReminderLogs', 'kpiSubmissions', 'picKpiSubmissions',
  'performanceAssessments', 'hostViolations', 'accountHealthRecords',
  'storeProductRecords', 'storeRatingRecords', 'operationalRequests',
  'campaignEvents', 'campaignCalendarDays', 'campaignConditionalItems', 'assetLoans', 'assetLoanCodes', 'supportReports'
];

function dataResetCounts(source) {
  const value = source && typeof source === 'object' ? source : {};
  const count = key => Array.isArray(value[key]) ? value[key].length : (value[key] && typeof value[key] === 'object' ? Object.keys(value[key]).length : 0);
  return Object.fromEntries([
    'schedules', 'attendance', 'presenceRecords', 'liveReports', 'liveReportDrafts',
    'platformImports', 'handoverHistory', 'returnRequests', 'picAttendance',
    'scheduleReminderLogs', 'kpiSubmissions', 'picKpiSubmissions',
    'performanceAssessments', 'hostViolations', 'accountHealthRecords',
    'storeProductRecords', 'storeRatingRecords', 'operationalRequests',
    'campaignEvents', 'campaignCalendarDays', 'campaignConditionalItems', 'assetLoans', 'supportReports'
  ].map(key => [key, count(key)]));
}

function resetStudioCollections(source) {
  const names = (Array.isArray(source?.studios) ? source.studios : [])
    .map(item => String(item?.name || '').trim())
    .filter(Boolean);
  const studioNamesForReset = [...new Set(names.length ? names : ['Studio 1', 'Studio 2'])];
  const blankLive = name => ({
    active: false,
    reserved: false,
    status: 'Tidak Aktif',
    studio: name,
    accounts: [],
    segmentBaseline: {},
    segmentOrderBaseline: {},
    segmentId: ''
  });
  return {
    studios: studioNamesForReset,
    liveSessions: Object.fromEntries(studioNamesForReset.map(name => [name, blankLive(name)])),
    handoverQueues: Object.fromEntries(studioNamesForReset.map(name => [name, []])),
    returnRequests: Object.fromEntries(studioNamesForReset.map(name => [name, null]))
  };
}

let lastScheduledBackupAt = '';
let lastScheduledBackupFile = '';

function scrubPlainCredentialKeys(value) {
  if (Array.isArray(value)) return value.map(item => scrubPlainCredentialKeys(item));
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    const normalizedKey = String(key).toLowerCase();
    if (['password', 'passwordplain', 'accesstoken', 'clientsecret', 'secretkey', 'code'].includes(normalizedKey)) continue;
    result[key] = scrubPlainCredentialKeys(item);
  }
  return result;
}

function credentialSafeStateSnapshot(source) {
  const snapshot = scrubPlainCredentialKeys(JSON.parse(JSON.stringify(source && typeof source === 'object' ? source : {})));
  snapshot.hosts = (Array.isArray(snapshot.hosts) ? snapshot.hosts : []).map(normalizeHostRecord);
  snapshot.picProfiles = (Array.isArray(snapshot.picProfiles) ? snapshot.picProfiles : []).map(normalizePicProfile);
  snapshot.managerAccess = {
    ...snapshot.managerAccess,
    ...normalizeManagerAccess(snapshot.managerAccess, { codes: [], accessLogs: [] }),
    codes: (Array.isArray(snapshot.managerAccess?.codes) ? snapshot.managerAccess.codes : []).map(item => {
      const { code, ...safe } = item || {};
      return safe;
    })
  };
  snapshot.strategyCalendarAccess = {
    ...(snapshot.strategyCalendarAccess || {}),
    codes: (Array.isArray(snapshot.strategyCalendarAccess?.codes) ? snapshot.strategyCalendarAccess.codes : []).map(item => {
      const { code, ...safe } = item || {};
      return safe;
    })
  };
  snapshot.assetLoanCodes = (Array.isArray(snapshot.assetLoanCodes) ? snapshot.assetLoanCodes : []).map(item => {
    const { code, ...safe } = item || {};
    return safe;
  });
  snapshot.picQrAttendanceSettings = (Array.isArray(snapshot.picQrAttendanceSettings) ? snapshot.picQrAttendanceSettings : []).map(item => {
    const { code, ...safe } = item || {};
    return safe;
  });
  return snapshot;
}

function pruneStateBackups() {
  const backupRoot = path.resolve(RESET_BACKUP_DIR);
  if (!fs.existsSync(backupRoot)) return;
  const candidates = fs.readdirSync(backupRoot)
    .filter(name => /^ciomy-(?:reset|scheduled)-.*\.json$/.test(name))
    .map(name => {
      const file = path.join(backupRoot, name);
      let mtime = 0;
      try { mtime = fs.statSync(file).mtimeMs; } catch {}
      return { name, file, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  for (const item of candidates.slice(BACKUP_RETENTION_COUNT)) {
    try { fs.unlinkSync(item.file); } catch {}
  }
}

function backupStateSnapshot(source, reason = 'scheduled') {
  const dataRoot = path.resolve(DATA_DIR);
  const backupRoot = path.resolve(RESET_BACKUP_DIR);
  if (backupRoot === dataRoot || backupRoot.startsWith(`${dataRoot}${path.sep}`)) {
    throw new Error('Lokasi backup harus berada di luar folder data aplikasi.');
  }
  fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(backupRoot, 0o700); } catch {}
  const safeReason = String(reason || 'scheduled').replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const fileName = `ciomy-${safeReason}-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.json`;
  const backupPath = path.join(backupRoot, fileName);
  fs.writeFileSync(backupPath, JSON.stringify(credentialSafeStateSnapshot(source), null, 2), { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(backupPath, 0o600); } catch {}
  pruneStateBackups();
  if (safeReason === 'scheduled') {
    lastScheduledBackupAt = new Date().toISOString();
    lastScheduledBackupFile = fileName;
  }
  return fileName;
}

function backupBeforeDataReset(source) {
  try { return backupStateSnapshot(source, 'reset-before'); }
  catch (error) { throw new Error(`Backup reset tidak dapat dibuat: ${error.message}`); }
}

function managerCodesForReset() {
  const bootstrapCode = String(process.env.CIOMY_MANAGER_BOOTSTRAP_CODE || '').trim();
  if (!bootstrapCode) return [];
  const now = new Date().toISOString();
  const code = normalizeManagerAccess({ codes: [{
    id: `manager-bootstrap-${Date.now()}`,
    managerId: String(process.env.CIOMY_MANAGER_BOOTSTRAP_ID || 'manager-bootstrap').trim(),
    managerName: String(process.env.CIOMY_MANAGER_BOOTSTRAP_NAME || 'SPV / Manager').trim(),
    label: String(process.env.CIOMY_MANAGER_BOOTSTRAP_NAME || 'SPV / Manager').trim(),
    code: bootstrapCode,
    status: 'Aktif',
    createdAt: now,
    updatedAt: now
  }], accessLogs: [] }, { codes: [] }).codes[0];
  return code ? [code] : [];
}

function applyConfiguredManagerBootstrap(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const configuredCode = String(process.env.CIOMY_MANAGER_BOOTSTRAP_CODE || '').trim();
  if (!configuredCode || (Array.isArray(source.managerAccess?.codes) && source.managerAccess.codes.length)) return source;
  if (source.security?.managerBootstrapAppliedAt) return source;
  const bootstrap = managerCodesForReset()[0];
  if (!bootstrap) return source;
  return {
    ...source,
    managerAccess: { ...(source.managerAccess || {}), codes: [bootstrap], accessLogs: [] },
    security: { ...(source.security || {}), managerBootstrapAppliedAt: new Date().toISOString() }
  };
}

function applyDataResetMigration(raw) {
  if (TEST_MODE) return raw;
  const source = raw && typeof raw === 'object' ? raw : {};
  const marker = source.migrations?.dataReset;
  if (marker?.version === DATA_RESET_VERSION) return source;
  const before = dataResetCounts(source);
  const backupFile = backupBeforeDataReset(source);
  const studioCollections = resetStudioCollections(source);
  const next = { ...source };
  for (const field of RESET_ARRAY_FIELDS) next[field] = [];
  next.liveSessions = studioCollections.liveSessions;
  next.handoverQueues = studioCollections.handoverQueues;
  next.returnRequests = studioCollections.returnRequests;
  next.managerAccess = {
    ...(source.managerAccess && typeof source.managerAccess === 'object' ? source.managerAccess : {}),
    codes: managerCodesForReset(),
    accessLogs: []
  };
  next.strategyCalendarAccess = {
    ...(source.strategyCalendarAccess && typeof source.strategyCalendarAccess === 'object' ? source.strategyCalendarAccess : {}),
    accessLogs: []
  };
  next.alerts = source.alerts && typeof source.alerts === 'object' ? { ...source.alerts } : {};
  next.notificationDismissals = {};
  next.overtimeMonth = '';
  next.overtimeSummaries = {};
  next.publicDashboardAnalytics = {};
  next.scheduleSettings = {
    ...(source.scheduleSettings && typeof source.scheduleSettings === 'object' ? source.scheduleSettings : {}),
    activeMonth: localDateInJakarta().slice(0, 7),
    templateName: 'Jadwal Bulanan',
    lastImportAt: '',
    lastImportBy: '',
    lastImportPeriod: '',
    lastImportPeriodStart: '',
    lastImportPeriodEnd: '',
    lastImportSourceType: ''
  };
  if (!(Array.isArray(source.picProfiles) ? source.picProfiles : []).some(item => isScryptHash(item?.passwordHash))) {
    const { picInviteConsumedAt, picInviteConsumedBy, ...securityWithoutInvite } = source.security && typeof source.security === 'object' ? source.security : {};
    next.security = securityWithoutInvite;
  }
  next.migrations = {
    ...(source.migrations && typeof source.migrations === 'object' ? source.migrations : {}),
    dataReset: {
      version: DATA_RESET_VERSION,
      completedAt: new Date().toISOString(),
      backupFile,
      backupStored: true,
      before,
      after: dataResetCounts(next)
    }
  };
  return next;
}

function isFreshResetState(source) {
  const value = source && typeof source === 'object' ? source : {};
  if (value.testFixture === true || value.migrations?.dataReset?.version !== DATA_RESET_VERSION) return false;
  if (RESET_ARRAY_FIELDS.some(field => !Array.isArray(value[field]) || value[field].length > 0)) return false;
  if (Object.values(value.returnRequests || {}).some(item => item)) return false;
  if (Object.values(value.handoverQueues || {}).some(items => Array.isArray(items) && items.length)) return false;
  if (Object.values(value.liveSessions || {}).some(item => item?.active || item?.reserved)) return false;
  return true;
}

function applyTestFixtureManagerAccess(raw) {
  if (!TEST_MODE || !raw || typeof raw !== 'object' || (Array.isArray(raw.managerAccess?.codes) && raw.managerAccess.codes.length)) return raw;
  const fixture = readJsonFile(TEST_FIXTURE_STATE_FILE);
  const fixtureCodes = Array.isArray(fixture?.managerAccess?.codes) ? fixture.managerAccess.codes : [];
  if (!fixtureCodes.length) return raw;
  return {
    ...raw,
    managerAccess: { ...(raw.managerAccess || {}), codes: fixtureCodes }
  };
}

function normalizeFreeAllocationSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
  const imageValue = value => {
    const image = String(value || '').trim();
    if (/^(?:https?:\/\/|\/api\/media\/)/i.test(image)) return image.slice(0, 4000);
    if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(image)) return '';
    const payload = image.slice(image.indexOf(',') + 1);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || Math.floor(payload.length * 3 / 4) > 2 * 1024 * 1024) return '';
    return image;
  };
  return {
    items: (Array.isArray(source.items) ? source.items : []).slice(0, 500).map((item, index) => ({
      id: String(item?.id || `free-item-${index + 1}`).slice(0, 120),
      date: validDate(item?.date) ? String(item.date) : '',
      name: String(item?.name || '').trim().slice(0, 160),
      purchaseCondition: String(item?.purchaseCondition || '').trim().slice(0, 500),
      noMultiple: item?.noMultiple === true,
      active: item?.active !== false,
      image: imageValue(item?.image)
    })).filter(item => item.date && item.name),
    allocations: (Array.isArray(source.allocations) ? source.allocations : []).slice(0, 1000).map((allocation, index) => ({
      id: String(allocation?.id || `free-allocation-${index + 1}`).slice(0, 120),
      date: validDate(allocation?.date) ? String(allocation.date) : '',
      warehouseName: String(allocation?.warehouseName || '').trim().slice(0, 160),
      accountId: String(allocation?.accountId || '').trim().slice(0, 160),
      channel: String(allocation?.channel || '').trim().slice(0, 180),
      platform: String(allocation?.platform || '').trim().slice(0, 80),
      items: (Array.isArray(allocation?.items) ? allocation.items : []).slice(0, 100).map(row => ({
        freeItemId: String(row?.freeItemId || '').slice(0, 120),
        quantity: Math.max(1, Math.min(1000000, Math.trunc(Number(row?.quantity) || 1)))
      })).filter(row => row.freeItemId)
    })).filter(allocation => allocation.date && allocation.warehouseName && allocation.accountId),
    updatedAt: String(source.updatedAt || '').slice(0, 40),
    updatedBy: String(source.updatedBy || '').trim().slice(0, 160)
  };
}

function normalizeFreeStockAbsorption(value, index = 0) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || ''))
    && Number.isFinite(Date.parse(`${String(source.date)}T00:00:00.000Z`))
    && new Date(Date.parse(`${String(source.date)}T00:00:00.000Z`)).toISOString().slice(0, 10) === String(source.date);
  const items = (Array.isArray(source.items) ? source.items : []).map(row => ({
    freeItemId: String(row?.freeItemId || '').trim().slice(0, 120),
    freeName: String(row?.freeName || '').trim().slice(0, 160),
    quantity: Math.max(0, Math.trunc(Number(row?.quantity) || 0)),
    allocationIds: [...new Set((Array.isArray(row?.allocationIds) ? row.allocationIds : []).map(item => String(item || '').trim().slice(0, 120)).filter(Boolean))].slice(0, 100),
    channels: [...new Set((Array.isArray(row?.channels) ? row.channels : []).map(item => String(item || '').trim().slice(0, 180)).filter(Boolean))].slice(0, 100)
  })).filter(row => row.freeItemId && row.freeName && row.quantity > 0).slice(0, 500);
  return {
    id: String(source.id || `free-stock-absorption-${index + 1}`).slice(0, 140),
    idempotencyKey: String(source.idempotencyKey || '').trim().slice(0, 180),
    requestFingerprint: String(source.requestFingerprint || '').slice(0, 12000),
    date: validDate ? String(source.date) : '',
    campaignIds: [...new Set((Array.isArray(source.campaignIds) ? source.campaignIds : []).map(item => String(item || '').trim().slice(0, 120)).filter(Boolean))].slice(0, 50),
    campaignName: String(source.campaignName || '').trim().slice(0, 1000),
    campaignStatus: String(source.campaignStatus || '').trim().slice(0, 80),
    warehouseName: String(source.warehouseName || '').trim().slice(0, 160),
    accountId: String(source.accountId || '').trim().slice(0, 120),
    channel: String(source.channel || '').trim().slice(0, 180),
    platform: String(source.platform || '').trim().slice(0, 80),
    picName: String(source.picName || '').trim().slice(0, 120),
    items,
    status: String(source.status || 'Berhasil').trim().slice(0, 40),
    createdAt: String(source.createdAt || '').slice(0, 40),
    createdByPicId: String(source.createdByPicId || '').trim().slice(0, 120),
    createdByPicName: String(source.createdByPicName || '').trim().slice(0, 160)
  };
}

function normalizeFreeStockAbsorptions(value) {
  const rows = (Array.isArray(value) ? value : []).map(normalizeFreeStockAbsorption).filter(row => row.date && row.campaignName && row.warehouseName && row.picName && row.items.length);
  const seenIds = new Set();
  const seenKeys = new Set();
  return rows.filter(row => {
    if (seenIds.has(row.id) || row.idempotencyKey && seenKeys.has(row.idempotencyKey)) return false;
    seenIds.add(row.id);
    if (row.idempotencyKey) seenKeys.add(row.idempotencyKey);
    return true;
  });
}

function freeStockValidDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const timestamp = Date.parse(`${date}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
}

function freeStockRequestParts(body) {
  const date = String(body?.date || '').trim();
  const warehouseName = String(body?.warehouseName || '').trim().slice(0, 160);
  const accountId = String(body?.accountId || '').trim().slice(0, 120);
  const channel = String(body?.channel || '').trim().slice(0, 180);
  const platform = String(body?.platform || '').trim().slice(0, 80);
  const picName = String(body?.picName || '').trim().slice(0, 120);
  const idempotencyKey = String(body?.idempotencyKey || '').trim().slice(0, 180);
  if (!freeStockValidDate(date) || !warehouseName || !picName || !Array.isArray(body?.items) || !body.items.length || body.items.length > 500 || !/^[A-Za-z0-9._:-]{16,180}$/.test(idempotencyKey)) {
    return { error: 'Gudang, tanggal, nama PIC, dan minimal satu jumlah penyerapan wajib diisi.' };
  }
  const items = [];
  const seen = new Set();
  for (const row of body.items) {
    const freeItemId = String(row?.freeItemId || '').trim().slice(0, 120);
    const quantity = Number(row?.quantity);
    if (!freeItemId || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000000 || seen.has(freeItemId)) {
      return { error: 'Jumlah terserap harus bilangan bulat positif, maksimal 1.000.000 pcs, tanpa baris produk ganda.' };
    }
    seen.add(freeItemId);
    items.push({ freeItemId, quantity });
  }
  items.sort((a, b) => a.freeItemId.localeCompare(b.freeItemId));
  return { date, warehouseName, accountId, channel, platform, picName, idempotencyKey, items, requestFingerprint: JSON.stringify({ date, warehouseName: warehouseName.toLocaleLowerCase('id-ID'), accountId, picName, items }) };
}

function createFreeStockAbsorption(state, body, session) {
  const request = freeStockRequestParts(body);
  if (request.error) return request;
  const previousByKey = normalizeFreeStockAbsorptions(state.freeStockAbsorptions);
  const previousRequest = previousByKey.find(row => row.idempotencyKey === request.idempotencyKey);
  if (previousRequest) {
    return previousRequest.requestFingerprint === request.requestFingerprint
      ? { duplicate: previousRequest }
      : { error: 'Kunci permintaan ini sudah dipakai untuk penyerapan yang berbeda.', status: 409 };
  }
  const campaigns = (Array.isArray(state.campaignEvents) ? state.campaignEvents : [])
    .filter(item => String(item?.date || '') === request.date && String(item?.title || '').trim())
    .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.title || '').localeCompare(String(b.title || '')));
  if (!campaigns.length) return { error: 'Campaign belum tersedia pada tanggal yang dipilih. Periksa kembali tanggal campaign di Pengaturan Alokasi Free.' };
  const campaignNames = [...new Set(campaigns.map(item => String(item.title || '').trim()).filter(Boolean))];
  const campaignName = campaignNames.join(' · ');
  const campaignStatuses = [...new Set(campaigns.map(item => String(item.status || '').trim()).filter(Boolean))];
  const campaignStatus = campaignStatuses.join(' · ');
  const settings = normalizeFreeAllocationSettings(state.freeAllocationSettings);
  const itemById = new Map(settings.items.filter(item => item.date === request.date && item.active !== false).map(item => [item.id, item]));
  const matchingAllocations = settings.allocations.filter(item => item.date === request.date
    && item.warehouseName.toLocaleLowerCase('id-ID') === request.warehouseName.toLocaleLowerCase('id-ID')
    && (!request.accountId || String(item.accountId) === request.accountId));
  if (!matchingAllocations.length) return { error: 'Belum ada alokasi Free untuk gudang/platform dan tanggal ini.' };
  const allocationByItem = new Map();
  for (const allocation of matchingAllocations) for (const line of allocation.items) {
    const freeItem = itemById.get(line.freeItemId);
    if (!freeItem) continue;
    const current = allocationByItem.get(line.freeItemId) || { item: freeItem, quantity: 0, allocationIds: [], channels: [] };
    current.quantity += Math.max(0, Math.trunc(Number(line.quantity) || 0));
    current.allocationIds.push(allocation.id);
    const channel = [allocation.channel, allocation.platform].filter(Boolean).join(' · ');
    if (channel) current.channels.push(channel);
    allocationByItem.set(line.freeItemId, current);
  }
  if (!allocationByItem.size) return { error: 'Jenis Free yang dialokasikan tidak tersedia atau tidak lagi terhubung ke campaign ini.' };
  const savedItems = [];
  for (const requestItem of request.items) {
    const allocation = allocationByItem.get(requestItem.freeItemId);
    if (!allocation || allocation.quantity < 1) return { error: 'Produk Free tidak termasuk dalam alokasi gudang dan campaign yang dipilih.' };
    const alreadyAbsorbed = previousByKey
      .filter(row => row.date === request.date
        && row.warehouseName.toLocaleLowerCase('id-ID') === request.warehouseName.toLocaleLowerCase('id-ID')
        && (!request.accountId || row.accountId === request.accountId || !row.accountId)
        && row.status !== 'Dibatalkan')
      .reduce((sum, row) => sum + row.items.filter(line => line.freeItemId === requestItem.freeItemId).reduce((lineSum, line) => lineSum + line.quantity, 0), 0);
    const remaining = allocation.quantity - alreadyAbsorbed;
    if (requestItem.quantity > remaining) {
      return { error: `${allocation.item.name}: jumlah terserap melebihi sisa alokasi (${Math.max(0, remaining).toLocaleString('id-ID')} pcs).`, status: 409 };
    }
    savedItems.push({
      freeItemId: requestItem.freeItemId,
      freeName: allocation.item.name,
      quantity: requestItem.quantity,
      allocationIds: [...new Set(allocation.allocationIds)],
      channels: [...new Set(allocation.channels)]
    });
  }
  const createdAt = new Date().toISOString();
  return {
    record: normalizeFreeStockAbsorption({
      id: `free-stock-absorption-${Date.now()}-${crypto.randomBytes(5).toString('hex')}`,
      idempotencyKey: request.idempotencyKey,
      requestFingerprint: request.requestFingerprint,
      date: request.date,
      campaignIds: campaigns.map(item => item.id).filter(Boolean),
      campaignName,
      campaignStatus,
      warehouseName: matchingAllocations[0].warehouseName,
      accountId: request.accountId || '',
      channel: request.channel || matchingAllocations[0].channel || '',
      platform: request.platform || matchingAllocations[0].platform || '',
      picName: request.picName,
      items: savedItems,
      status: 'Berhasil',
      createdAt,
      createdByPicId: String(session?.picId || session?.principalId || ''),
      createdByPicName: String(session?.name || 'PIC')
    })
  };
}

function normalizeState(raw) {
  const fallback = readJsonFile(DEFAULT_STATE_FILE)
    || (TRIAL_MODE ? readJsonFile(TRIAL_BASELINE_STATE_FILE) : null)
    || readJsonFile(path.join(ROOT, 'data', 'default-state.json'))
    || {};
  const base = raw && typeof raw === 'object' ? raw : fallback;
  const operationalSettings = normalizeOperationalSettings(base.operationalSettings);
  const studios = normalizeStudios(base.studios, base.liveSessions, operationalSettings.dailyStudioHoursTarget);
  const normalizedLiveAccounts = (Array.isArray(base.liveAccounts) ? base.liveAccounts : []).map(account => ({
    ...account,
    dailyGmvTarget: parseMoneyValue(account?.dailyGmvTarget),
    monthlyGmvTarget: parseMoneyValue(account?.monthlyGmvTarget)
  }));
  const accountGmvTargets = calculateStudioAccountGmvTargets(normalizedLiveAccounts, studios);
  const liveAccountIdentityIndex = canonicalLiveAccountIndex(normalizedLiveAccounts);
  const studioList = studios.map(item => item.name);
  const normalizedSchedules = (Array.isArray(base.schedules) ? base.schedules : []).map(normalizeSchedule);
  const normalizedLiveSessions = Object.fromEntries(studioList.map(studio => {
    const live = base.liveSessions?.[studio] || {};
    const rawAssigned = liveAssignedHostIds(live);
    const linkedSchedule = normalizedSchedules.find(item => item.id === String(live.scheduleId || ''));
    /* Jadwal yang dibuat PIC menjadi sumber kebenaran. Sesi lama dapat
       membawa scheduleType/team hostIds dari sesi sebelumnya; jika jadwal
       yang terhubung sekarang individu, jangan wariskan status team itu. */
    const linkedType = String(linkedSchedule?.scheduleType || linkedSchedule?.assignmentType || '').trim().toLowerCase();
    const liveType = String(live.scheduleType || live.assignmentType || '').trim().toLowerCase();
    const effectiveType = linkedType || liveType;
    const isExplicitTeam = ['team', 'team-live', 'shared', 'bersama', 'kelompok'].includes(effectiveType);
    const isExplicitIndividual = ['individual', 'personal', 'single', 'orang'].includes(effectiveType);
    const teamSession = isExplicitTeam || (!isExplicitIndividual && !effectiveType && rawAssigned.length > 1);
    const linkedAssigned = scheduleAssignedHostIds(linkedSchedule);
    const assigned = teamSession ? rawAssigned : (linkedAssigned.length ? linkedAssigned.slice(0, 1) : rawAssigned.slice(0, 1));
    const primaryHostId = teamSession
      ? String(live.primaryHostId || assigned[0] || '').trim()
      : String(live.primaryHostId || linkedSchedule?.primaryHostId || linkedSchedule?.hostId || assigned[0] || '').trim();
    const sessionHostId = !teamSession && linkedSchedule?.hostId
      ? String(linkedSchedule.hostId).trim()
      : String(live.hostId || assigned[0] || '').trim();
    return [studio, {
      active: false,
      reserved: false,
      status: 'Tidak Aktif',
      accounts: [],
      segmentBaseline: {},
      segmentOrderBaseline: {},
      ...live,
      hostIds: assigned,
      sharedHostIds: teamSession && assigned.length > 1 ? uniqueStringIds([...(Array.isArray(live.sharedHostIds) ? live.sharedHostIds : []), ...assigned]) : [],
      participatingHostIds: Array.isArray(live.participatingHostIds)
        ? uniqueStringIds(live.participatingHostIds).filter(hostId => assigned.includes(hostId))
        : (live.active ? [...assigned] : []),
      activeHostIds: Array.isArray(live.activeHostIds)
        ? uniqueStringIds(live.activeHostIds).filter(hostId => assigned.includes(hostId))
        : (live.active ? assigned.filter(hostId => !uniqueStringIds(live.restingHostIds).includes(hostId)) : []),
      restingHostIds: uniqueStringIds(live.restingHostIds).filter(hostId => assigned.includes(hostId)),
      scheduleType: teamSession ? 'team' : 'individual',
      assignmentType: teamSession ? 'team' : 'individual',
      isTeamSchedule: teamSession,
      teamId: teamSession ? String(live.teamId || linkedSchedule?.teamId || linkedSchedule?.id || '') : '',
      hostId: sessionHostId,
      primaryHostId,
      reportDelegateHostId: teamSession ? String(live.reportDelegateHostId || linkedSchedule?.reportDelegateHostId || assigned[0] || '').trim() : '',
      accounts: Array.isArray(live.accounts) ? live.accounts.map(account => {
        const accountId = String(account?.accountId || account?.id || '');
        return { ...canonicalLiveAccountReference(account, liveAccountIdentityIndex), accountId };
      }) : [],
      segmentBaseline: live.segmentBaseline || {},
      segmentOrderBaseline: live.segmentOrderBaseline || {}
    }];
  }));
  /* Semua antrean Host memakai kondisi studio sebagai sumber kebenaran.
     Timestamp eligibility dari versi lama sengaja dibuang supaya data lama
     tidak dapat mengaktifkan kembali timer 5 menit. Handover dikendalikan oleh
     status live dan aksi report, bukan oleh elapsed time. */
  const normalizedHandoverQueues = Object.fromEntries(studioList.map(studio => [studio, (Array.isArray(base.handoverQueues?.[studio]) ? base.handoverQueues[studio] : []).map((item, index) => {
    const source = item && typeof item === 'object' ? item : {};
    return {
      ...source,
      id: String(source.id || `hq-${studio}-${index + 1}`),
      studio: String(source.studio || studio),
      status: String(source.status || 'Menunggu') === 'Menunggu' ? 'Menunggu' : String(source.status || 'Menunggu'),
      queueMode: 'studio-until-empty',
      waitUntilStudioEmpty: true,
      eligibleAt: '',
      handoverEligibleAt: ''
    };
  })]));
  const normalizedReturnRequests = Object.fromEntries(studioList.map(studio => {
    const source = base.returnRequests?.[studio];
    return [studio, source && typeof source === 'object' ? { ...source, eligibleAt: '' } : null];
  }));
  const normalizedReportSettings = normalizeReportSettings(base.reportSettings, fallback.reportSettings);
  const normalizedHosts = (Array.isArray(base.hosts) ? base.hosts : []).map((host, index) => {
    const secureHost = normalizeHostRecord(host, index);
    const rawMonthlyDuration = host?.monthlyDurationMinutes ?? (host?.monthlyHoursTarget != null ? Number(host.monthlyHoursTarget) * 60 : null);
    const monthlyDurationMinutes = normalizeMonthlyDurationMinutes(rawMonthlyDuration);
    return {
      ...secureHost,
      name: String(host?.name || '').trim(),
      username: String(host?.username || '').trim(),
      email: String(host?.email || '').trim(),
      phone: String(host?.phone || '').trim(),
      whatsappNumber: normalizeWhatsAppNumber(host?.whatsappNumber || host?.phone),
      profilePhoto: /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(String(host?.profilePhoto || '')) ? String(host.profilePhoto) : '',
      profileUpdatedAt: String(host?.profileUpdatedAt || ''),
      dailyTarget: parseMoneyValue(host?.dailyTarget),
      monthlyTarget: parseMoneyValue(host?.monthlyTarget),
      dailyHoursTarget: Math.min(24, Math.max(0, Number(host?.dailyHoursTarget) || 0)),
      monthlyDurationMinutes,
      monthlyHoursTarget: monthlyDurationMinutes == null ? null : monthlyDurationMinutes / 60,
      weekdayTargets: normalizeWeekdayTargets(host?.weekdayTargets, {
        dailyTarget: host?.dailyTarget,
        dailyHoursTarget: host?.dailyHoursTarget
      }),
      dailyTargetPlan: normalizeDailyTargetPlan(host?.dailyTargetPlan)
    };
  });
  const normalized = {
    ...fallback,
    ...base,
    version: STATE_VERSION,
    hosts: normalizedHosts,
    studios,
    schedules: normalizedSchedules,
    cleaningDutySchedules: (Array.isArray(base.cleaningDutySchedules) ? base.cleaningDutySchedules : [])
      .map(normalizeCleaningDutySchedule)
      .filter(item => item.date && item.hostIds.length),
    cleaningDutyReports: (Array.isArray(base.cleaningDutyReports) ? base.cleaningDutyReports : [])
      .map(normalizeCleaningDutyReport)
      .filter(item => item.dutyId && item.date && item.hostId && item.photo),
    liveSopDocuments: (Array.isArray(base.liveSopDocuments) ? base.liveSopDocuments : [])
      .map(normalizeLiveSopDocument)
      .filter(item => item.title && (item.text || item.hasFile)),
    liveTutorialVideos: (Array.isArray(base.liveTutorialVideos) ? base.liveTutorialVideos : [])
      .map(normalizeLiveTutorialVideo)
      .filter(item => item.title && item.mimeType && item.videoData),
    targets: normalizeGmvTargets({ ...(fallback.targets || {}), ...(base.targets || {}), companyMonthly: accountGmvTargets.monthly, globalMonthly: accountGmvTargets.monthly, companyWeekly: accountGmvTargets.daily * 7, globalDaily: accountGmvTargets.daily }),
    analysisSettings: normalizeAnalysisSettings(base.analysisSettings || fallback.analysisSettings),
    analysisViewSettings: normalizeAnalysisViewSettings(base.analysisViewSettings, base.analysisSettings || fallback.analysisSettings),
    performanceSettings: normalizePerformanceSettings(base.performanceSettings || fallback.performanceSettings || DEFAULT_PERFORMANCE_SETTINGS),
    performanceAssessments: (Array.isArray(base.performanceAssessments) ? base.performanceAssessments : []).map(normalizePerformanceAssessment).filter(item => item.hostId),
    hostViolationCategories: normalizeHostViolationCategories(base.hostViolationCategories || fallback.hostViolationCategories),
    hostViolations: (Array.isArray(base.hostViolations) ? base.hostViolations : []).map(normalizeHostViolation).filter(item => item.hostId),
    alerts: { ...(fallback.alerts || {}), ...(base.alerts || {}) },
    notificationSettings: normalizeNotificationSettings(base.notificationSettings || fallback.notificationSettings),
    notificationDismissals: base.notificationDismissals && typeof base.notificationDismissals === 'object'
      ? Object.fromEntries(Object.entries(base.notificationDismissals).map(([key, value]) => [String(key), [...new Set((Array.isArray(value) ? value : []).map(item => String(item || '').trim()).filter(Boolean))].slice(-300)]))
      : {},
    liveAccounts: normalizedLiveAccounts,
    assets: (Array.isArray(base.assets) ? base.assets : []).map((item, index) => normalizeAsset(item, index, studios)).filter(item => item.name),
    supportCatalog: (Array.isArray(base.supportCatalog) ? base.supportCatalog : []).map(normalizeSupportCatalogItem).filter(item => item.name),
    supportReports: (Array.isArray(base.supportReports) ? base.supportReports : []).map(normalizeSupportReport).filter(item => item.hostId && item.itemId),
    assetLoanCodes: (Array.isArray(base.assetLoanCodes) ? base.assetLoanCodes : []).map(normalizeAssetLoanCode).filter(item => item.code),
    assetLoans: (Array.isArray(base.assetLoans) ? base.assetLoans : []).map(normalizeAssetLoan).filter(item => item.code && item.requesterName),
    assetLoanReceiptTemplate: normalizeAssetLoanReceiptTemplate(base.assetLoanReceiptTemplate || fallback.assetLoanReceiptTemplate),
    attendance: (Array.isArray(base.attendance) ? base.attendance : []).map(item => normalizeAttendanceAccountReferences(enrichAttendanceRecord(item, normalizedSchedules), liveAccountIdentityIndex)),
    presenceRecords: dedupePresenceRecords(base.presenceRecords),
    absenceRequests: Array.isArray(base.absenceRequests) ? base.absenceRequests : [],
    reportSettings: normalizedReportSettings,
    /* Report Host adalah sumber angka resmi. Normalisasi di server menjaga
       retry jaringan / sinkronisasi silang tidak membuat baris report ganda. */
    liveReports: dedupeReports((Array.isArray(base.liveReports) ? base.liveReports : []).map(report => {
      const assignedReport = normalizeReportAccountReferences(normalizeCanonicalReportAssignment(report, normalizedHosts, normalizedSchedules, Array.isArray(base.attendance) ? base.attendance : []), liveAccountIdentityIndex);
      const normalizedReport = {
        ...assignedReport,
        ...normalizeReportSharedFields(assignedReport),
        metricSnapshot: reportMetricSnapshotFromReport(assignedReport, normalizedReportSettings),
        bottleneck: String(report?.bottleneck || ''),
        continuousImprovement: String(report?.continuousImprovement || ''),
        supportActivities: normalizeSupportActivities(report?.supportActivities),
        auditHistory: normalizeReportAuditHistory(report?.auditHistory)
      };
      return {
        ...normalizedReport,
        hostContributionGmv: reportContributionGmv(normalizedReport),
        hostContributionOrders: reportContributionOrders(normalizedReport)
      };
    })),
    liveReportLegacyRecovery: {
      completedAt: String(base.liveReportLegacyRecovery?.completedAt || ''),
      restoredCount: Math.max(0, Math.trunc(Number(base.liveReportLegacyRecovery?.restoredCount) || 0)),
      skippedCount: Math.max(0, Math.trunc(Number(base.liveReportLegacyRecovery?.skippedCount) || 0))
    },
    platformImports: (Array.isArray(base.platformImports) ? base.platformImports : []).map(normalizePlatformImport),
    liveReportDrafts: (Array.isArray(base.liveReportDrafts) ? base.liveReportDrafts : []).map(normalizeLiveReportDraft).filter(item => item.id).slice(-2000),
    handoverQueues: normalizedHandoverQueues,
    handoverHistory: Array.isArray(base.handoverHistory) ? base.handoverHistory : [],
    studioControlHistory: (Array.isArray(base.studioControlHistory) ? base.studioControlHistory : []).map(normalizeStudioControlEvent).filter(item => item.studio).slice(0, 500),
    returnRequests: normalizedReturnRequests,
    managerAccess: normalizeManagerAccess(base.managerAccess, fallback.managerAccess || DEFAULT_MANAGER_ACCESS),
    strategyCalendarAccess: normalizeStrategyCalendarAccess(base.strategyCalendarAccess, fallback.strategyCalendarAccess || DEFAULT_STRATEGY_CALENDAR_ACCESS),
    kpiSettings: normalizeKpiSettings(base.kpiSettings, fallback.kpiSettings || DEFAULT_KPI_SETTINGS),
    kpiAssignments: (Array.isArray(base.kpiAssignments) ? base.kpiAssignments : []).map(normalizeKpiAssignment).filter(item => item.targetId),
    kpiSubmissions: (Array.isArray(base.kpiSubmissions) ? base.kpiSubmissions : []).map((item, index) => {
      const month = /^\d{4}-\d{2}$/.test(String(item?.month || '')) ? String(item.month) : localDateInJakarta().slice(0, 7);
      const settings = kpiSettingsForTarget({ ...base, kpiAssignments: (Array.isArray(base.kpiAssignments) ? base.kpiAssignments : []).map(normalizeKpiAssignment) }, 'Host', String(item?.hostId || ''), month);
      return normalizeKpiSubmission(item, settings, index);
    }).filter(item => item.hostId),
    picProfiles: (Array.isArray(base.picProfiles) ? base.picProfiles : []).map(normalizePicProfile).filter(item => item.id),
    picKpiSubmissions: (Array.isArray(base.picKpiSubmissions) ? base.picKpiSubmissions : []).map((item,index) => {
      const month = /^\d{4}-\d{2}$/.test(String(item?.month || '')) ? String(item.month) : localDateInJakarta().slice(0, 7);
      const settings = kpiSettingsForTarget({ ...base, kpiAssignments: (Array.isArray(base.kpiAssignments) ? base.kpiAssignments : []).map(normalizeKpiAssignment) }, 'PIC', String(item?.picId || ''), month);
      return normalizePicKpiSubmission(item, settings, index);
    }).filter(item=>item.picId),
    picAttendance: (Array.isArray(base.picAttendance) ? base.picAttendance : []).map(normalizePicAttendanceRecord).filter(item=>item.picId && /^\d{4}-\d{2}-\d{2}$/.test(item.date)),
    operationalSettings,
    maintenanceLocks: normalizeMaintenanceLocks(base.maintenanceLocks),
    ujrohSettings: normalizeUjrohSettings(base.ujrohSettings, fallback.ujrohSettings || DEFAULT_UJROH_SETTINGS),
    ujrohHistory: normalizeUjrohHistory(base.ujrohHistory),
    attendanceUjrohRules: normalizeAttendanceUjrohRules(base.attendanceUjrohRules),
    ujrohAttendanceAdjustments: normalizeUjrohAttendanceAdjustments(base.ujrohAttendanceAdjustments),
    accountHealthRecords: (Array.isArray(base.accountHealthRecords) ? base.accountHealthRecords : []).map(normalizeAccountHealthRecord).filter(item => item.accountId),
    storeProductRecords: (Array.isArray(base.storeProductRecords) ? base.storeProductRecords : []).map(normalizeStoreProductRecord).filter(item => item.accountId && item.productName),
    storeRatingRecords: (Array.isArray(base.storeRatingRecords) ? base.storeRatingRecords : []).map(normalizeStoreRatingRecord).filter(item => item.accountId && item.comment),
    picQrAttendanceSettings: (Array.isArray(base.picQrAttendanceSettings) ? base.picQrAttendanceSettings : []).map(normalizePicQrAttendanceSetting).filter(item => item.picId && item.code),
    operationalRequests: (Array.isArray(base.operationalRequests) ? base.operationalRequests : []).map(normalizeOperationalRequest).filter(item => item.picId && item.itemType),
    campaignEvents: (Array.isArray(base.campaignEvents) ? base.campaignEvents : []).map(normalizeCampaignEvent).filter(item => item.picId && item.title),
    campaignCalendarDays: (Array.isArray(base.campaignCalendarDays) ? base.campaignCalendarDays : []).map(normalizeCampaignDayStyle).filter(item => item.date && item.color),
    campaignConditionalItems: (Array.isArray(base.campaignConditionalItems) ? base.campaignConditionalItems : []).map(normalizeCampaignConditional).filter(item => item.picId && item.title && item.condition),
    freeAllocationSettings: normalizeFreeAllocationSettings(base.freeAllocationSettings),
    freeStockAbsorptions: normalizeFreeStockAbsorptions(base.freeStockAbsorptions),
    scheduleReminderSettings: normalizeScheduleReminderSettings(base.scheduleReminderSettings),
    scheduleReminderLogs: (Array.isArray(base.scheduleReminderLogs) ? base.scheduleReminderLogs : []).map(normalizeScheduleReminderLog).filter(item => item.hostId && /^\d{4}-\d{2}-\d{2}$/.test(item.scheduleDate)).slice(0, 3000),
    liveSessions: normalizedLiveSessions,
    scheduleSettings: {
      ...(base.scheduleSettings || {}),
      activeMonth: base.scheduleSettings?.activeMonth || base.targets?.month || localDateInJakarta().slice(0, 7),
      teamVisibilityDays: 0,
      /* Legacy field retained only for schema compatibility; it never gates
         queue promotion. The canonical handover condition is studio empty. */
      backupWaitMinutes: Math.max(0, Number(base.scheduleSettings?.backupWaitMinutes) || 0),
      nightShiftStart: base.scheduleSettings?.nightShiftStart || '17:00',
      nightShiftEnd: base.scheduleSettings?.nightShiftEnd || '04:00'
    },
    migrations: base.migrations && typeof base.migrations === 'object' ? base.migrations : {},
    ...(TEST_MODE && base.testFixture === true ? { testFixture: true } : {})
  };
  const withKpiSeed = mergeKpiSpreadsheetSeed(normalized);
  withKpiSeed.ujrohSettings = normalizeUjrohSettings(withKpiSeed.ujrohSettings, fallback.ujrohSettings || DEFAULT_UJROH_SETTINGS);
  withKpiSeed.ujrohHistory = refreshUjrohHistory(withKpiSeed);
  withKpiSeed.liveSessions = Object.fromEntries(Object.entries(withKpiSeed.liveSessions || {}).map(([studio, live]) => [studio, normalizeLiveSessionAccountReferences(live, liveAccountIdentityIndex)]));
  return withKpiSeed;
}

/* Trial LAN mode deliberately keeps operational writes outside the application
   package. The directory is cleared at every boot and on a graceful stop;
   after a power loss, the next boot clears the stale directory before loading
   anything. The guard refuses to ever remove the bundled production data. */
let trialRuntimePrepared = false;
let trialRuntimeCleaned = false;
function prepareTrialRuntime() {
  if (!TRIAL_MODE || trialRuntimePrepared) return;
  const resolved = path.resolve(DATA_DIR);
  const root = path.parse(resolved).root;
  if (!TRIAL_DATA_DIR_IS_SAFE || resolved === root || resolved === path.resolve(ROOT) || resolved === path.resolve(path.join(ROOT, 'data'))) {
    throw new Error('CIOMY_TRIAL_MODE membutuhkan CIOMY_DATA_DIR terpisah dari folder aplikasi.');
  }
  fs.rmSync(resolved, { recursive: true, force: true });
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  /* Keep the trial directory self-contained.  The normalizer can fall back
     to the bundled bootstrap file, but copying it here prevents every boot
     from probing missing default-state files and makes the Windows launcher
     behave the same as the Linux/macOS launcher. */
  if (fs.existsSync(TRIAL_BASELINE_STATE_FILE)) fs.copyFileSync(TRIAL_BASELINE_STATE_FILE, DEFAULT_STATE_FILE);
  if (fs.existsSync(BUNDLED_KPI_SPREADSHEET_SEED_FILE)) fs.copyFileSync(BUNDLED_KPI_SPREADSHEET_SEED_FILE, KPI_SPREADSHEET_SEED_FILE);
  trialRuntimePrepared = true;
  trialRuntimeCleaned = false;
}

function cleanupTrialRuntime() {
  if (!TRIAL_MODE || !TRIAL_DATA_DIR_IS_SAFE || trialRuntimeCleaned) return;
  trialRuntimeCleaned = true;
  try { fs.rmSync(path.resolve(DATA_DIR), { recursive: true, force: true }); } catch (error) { console.error('Trial data tidak dapat dibersihkan:', error.message || error); }
}

function readState() {
  prepareTrialRuntime();
  let raw = fs.existsSync(STATE_FILE)
    ? readJsonFile(STATE_FILE)
    : readJsonFile(DEFAULT_STATE_FILE) || (TRIAL_MODE ? readJsonFile(TRIAL_BASELINE_STATE_FILE) : null);
  if (TEST_MODE && isFreshResetState(raw) && fs.existsSync(TEST_FIXTURE_STATE_FILE)) {
    const fixture = readJsonFile(TEST_FIXTURE_STATE_FILE);
    if (fixture && Array.isArray(fixture.hosts)) raw = fixture;
  }
  raw = applyTestFixtureManagerAccess(raw);
  const bootstrapped = applyConfiguredManagerBootstrap(raw);
  const migrated = applyDataResetMigration(bootstrapped);
  const normalized = normalizeState(migrated);
  const ready = ensureInitialPicAccount(normalized);
  const databaseWillSeedState = MYSQL_CONFIGURATION_REQUESTED && !fs.existsSync(STATE_FILE);
  if (!TEST_MODE && !databaseWillSeedState && (!fs.existsSync(STATE_FILE) || bootstrapped !== raw || migrated !== bootstrapped || ready !== normalized || raw?.migrations?.dataReset?.version !== DATA_RESET_VERSION)) {
    writeState(ready);
  }
  return ready;
}

function writeState(state) {
  const source = TEST_MODE ? state : applyDataResetMigration(state);
  const normalized = normalizeState(source);
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const temporaryFile = `${STATE_FILE}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(normalized, null, 2), { encoding: 'utf8', mode: 0o600 });
  const fd = fs.openSync(temporaryFile, 'r');
  try {
    /* Node's Windows fsync/_commit can return EPERM for files under the
       user TEMP directory.  The write itself is complete; skip only this
       optional durability hint on Windows so the server can start and keep
       writing the trial state.  Other unexpected errors still fail loudly. */
    if (process.platform !== 'win32') fs.fsyncSync(fd);
  } catch (error) {
    const ignorableSyncErrors = new Set(['EPERM', 'EINVAL', 'ENOTSUP', 'EOPNOTSUPP']);
    if (!ignorableSyncErrors.has(error?.code)) throw error;
  } finally { fs.closeSync(fd); }
  fs.renameSync(temporaryFile, STATE_FILE);
  snapshotId = crypto.randomBytes(12).toString('hex');
  try { fs.chmodSync(STATE_FILE, 0o600); } catch {}
  if (mysqlStateStore.isEnabled()) {
    const pending = mysqlStateStore.enqueueState(normalized);
    /* The API response below waits for this same write. Attach a handler here
       as well so background/timer writes never become unhandled rejections. */
    pending.catch(() => {});
  }
  return normalized;
}

prepareTrialRuntime();
if (!fs.existsSync(STATE_FILE) && !MYSQL_CONFIGURATION_REQUESTED) {
  writeState(readState());
  console.log(TRIAL_MODE ? 'Mode trial LAN aktif: state dibuat bersih dan akan dihapus saat server berhenti.' : TEST_MODE ? 'Fixture test CIOMY siap.' : 'State CIOMY dibuat dari konfigurasi master tanpa memuat data operasional lama.');
}

function sanitizeHost(host, includePrivate = false) {
  const safe = {
    id: host.id,
    name: host.name,
    employment: host.employment,
    accountStatus: host.accountStatus,
    profilePhoto: host.profilePhoto || '',
    profileUpdatedAt: host.profileUpdatedAt || '',
    passwordConfigured: Boolean(host?.passwordHash || host?.passwordConfigured)
  };
  if (includePrivate) {
    Object.assign(safe, {
      username: host.username,
      email: host.email,
      phone: host.phone || '',
      whatsappNumber: host.whatsappNumber || normalizeWhatsAppNumber(host.phone),
      dailyTarget: host.dailyTarget,
      monthlyTarget: host.monthlyTarget,
      dailyHoursTarget: host.dailyHoursTarget,
      monthlyDurationMinutes: host.monthlyDurationMinutes ?? null,
      monthlyHoursTarget: host.monthlyDurationMinutes == null ? null : host.monthlyDurationMinutes / 60,
      weekdayTargets: normalizeWeekdayTargets(host.weekdayTargets, host),
      dailyTargetPlan: normalizeDailyTargetPlan(host.dailyTargetPlan)
    });
  }
  return safe;
}

/* Host identity is canonical.  A PIC edit must update the denormalized
   display fields that appear in schedules, attendance, reports, queues,
   Ujroh/KPI, support, and operational history in the same transaction. */
function syncHostIdentityRecord(item, hostId, host) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const id = String(hostId || '');
  const source = item;
  const scalarIdKeys = [
    'hostId', 'primaryHostId', 'reportDelegateHostId', 'previousHostId', 'nextHostId',
    'fromHostId', 'toHostId', 'backupForHostId', 'autoPromotedHostId',
    'returnedFromBackupHostId', 'borrowerHostId', 'requestedByHostId', 'ownerHostId',
    'targetId', 'delegateHostId'
  ];
  const arrayIdKeys = ['hostIds', 'sharedHostIds', 'assignedHostIds', 'borrowerHostIds'];
  const touches = scalarIdKeys.some(key => String(source[key] || '') === id)
    || arrayIdKeys.some(key => Array.isArray(source[key]) && source[key].map(value => String(value || '')).includes(id))
    || (source.targetType === 'Host' && String(source.targetId || '') === id);
  if (!touches) return item;
  const next = { ...source };
  const nameMap = [
    ['hostId', 'hostName'], ['primaryHostId', 'primaryHostName'], ['reportDelegateHostId', 'reportDelegateHostName'],
    ['previousHostId', 'previousHostName'], ['nextHostId', 'nextHostName'], ['fromHostId', 'fromHostName'],
    ['toHostId', 'toHostName'], ['backupForHostId', 'backupForHostName'], ['autoPromotedHostId', 'autoPromotedHostName'],
    ['returnedFromBackupHostId', 'returnedFromBackupHostName'], ['borrowerHostId', 'borrowerHostName'],
    ['requestedByHostId', 'requestedByHostName'], ['ownerHostId', 'ownerHostName'], ['delegateHostId', 'delegateHostName']
  ];
  nameMap.forEach(([idKey, nameKey]) => {
    if (String(source[idKey] || '') === id && Object.prototype.hasOwnProperty.call(source, nameKey)) next[nameKey] = host.name;
  });
  if (String(source.hostId || '') === id) next.hostName = host.name;
  if (source.targetType === 'Host' && String(source.targetId || '') === id && Object.prototype.hasOwnProperty.call(source, 'targetName')) next.targetName = host.name;
  if (Array.isArray(source.hostIds) && Array.isArray(source.hostNames)) {
    next.hostNames = source.hostIds.map((hostKey, index) => String(hostKey || '') === id ? host.name : String(source.hostNames[index] || ''));
  }
  if (Array.isArray(source.assignedHostIds) && Array.isArray(source.assignedHostNames)) {
    next.assignedHostNames = source.assignedHostIds.map((hostKey, index) => String(hostKey || '') === id ? host.name : String(source.assignedHostNames[index] || ''));
  }
  if (source.hostId === id && Object.prototype.hasOwnProperty.call(source, 'hostUsername')) next.hostUsername = host.username;
  if (source.hostId === id && Object.prototype.hasOwnProperty.call(source, 'hostEmail')) next.hostEmail = host.email;
  return next;
}

function syncHostIdentityDeep(value, hostId, host, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return value;
  if (Array.isArray(value)) return value.map(item => syncHostIdentityDeep(item, hostId, host, depth + 1));
  const updated = syncHostIdentityRecord(value, hostId, host);
  return Object.fromEntries(Object.entries(updated).map(([key, child]) => [key, child && typeof child === 'object' ? syncHostIdentityDeep(child, hostId, host, depth + 1) : child]));
}

function syncHostIdentityReferences(state, hostId, host) {
  const collections = [
    'schedules', 'attendance', 'presenceRecords', 'absenceRequests', 'liveReports', 'liveReportDrafts',
    'handoverHistory', 'cleaningDutyReports', 'cleaningDutySchedules', 'hostViolations', 'kpiSubmissions',
    'kpiAssignments', 'performanceAssessments', 'assetLoans', 'operationalRequests', 'supportReports',
    'studioControlHistory', 'scheduleReminderLogs', 'picKpiSubmissions'
  ];
  collections.forEach(key => {
    if (Array.isArray(state[key])) state[key] = state[key].map(item => syncHostIdentityDeep(item, hostId, host));
  });
  if (state.liveSessions && typeof state.liveSessions === 'object') {
    Object.keys(state.liveSessions).forEach(studio => {
      const live = state.liveSessions[studio];
      const updated = syncHostIdentityDeep(live, hostId, host);
      const liveReferencesHost = liveAssignedHostIds(live).includes(String(hostId || '')) || liveAssignedHostIds(live?.lastSession).includes(String(hostId || ''));
      state.liveSessions[studio] = liveReferencesHost ? { ...updated, hostName: host.name } : updated;
    });
  }
  ['handoverQueues', 'returnRequests'].forEach(key => {
    if (!state[key] || typeof state[key] !== 'object') return;
    Object.keys(state[key]).forEach(studio => {
      const value = state[key][studio];
      state[key][studio] = Array.isArray(value)
        ? value.map(item => syncHostIdentityDeep(item, hostId, host))
        : syncHostIdentityDeep(value, hostId, host);
    });
  });
  return state;
}

function sanitizeManagerAccessForSession(access, includeAudit = false) {
  const source = access && typeof access === 'object' ? access : {};
  return {
    codes: (Array.isArray(source.codes) ? source.codes : []).map(item => ({
      id: String(item?.id || ''),
      managerId: String(item?.managerId || ''),
      label: String(item?.label || 'Akses Manager'),
      managerName: String(item?.managerName || item?.label || 'SPV / Manager'),
      status: item?.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
      startsAt: String(item?.startsAt || item?.createdAt || ''),
      expiresAt: String(item?.expiresAt || ''),
      revokedAt: String(item?.revokedAt || ''),
      maxUses: Math.max(0, Math.trunc(Number(item?.maxUses) || 0)),
      usageCount: Math.max(0, Math.trunc(Number(item?.usageCount) || 0)),
      secretHint: String(item?.secretHint || '••••••'),
      hasSecret: Boolean(item?.codeHash || item?.codeVault)
    })),
    accessLogs: includeAudit ? (Array.isArray(source.accessLogs) ? source.accessLogs : []) : []
  };
}


function validateHostProfilePhoto(value) {
  const photo = String(value || '');
  if (!photo) return true;
  if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(photo)) return false;
  const payload = photo.split(',')[1] || '';
  if (!payload || !/^[A-Za-z0-9+/=\r\n]+$/.test(payload)) return false;
  try { return Buffer.from(payload, 'base64').length <= 2 * 1024 * 1024; }
  catch { return false; }
}

function normalizeHostPhone(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').slice(0, 24);
}

function sanitizePicProfile(profile, includePrivate = false) {
  const safe = {
    id: profile?.id || '',
    name: profile?.name || '',
    username: profile?.username || '',
    email: profile?.email || '',
    emailVerified: profile?.emailVerified === true,
    emailVerifiedAt: profile?.emailVerifiedAt || '',
    profilePhoto: profile?.profilePhoto || '',
    profileUpdatedAt: profile?.profileUpdatedAt || '',
    status: profile?.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
    createdAt: profile?.createdAt || '',
    updatedAt: profile?.updatedAt || ''
  };
  if (includePrivate) {
    safe.passwordConfigured = Boolean(profile?.passwordHash);
    safe.passwordUpdatedAt = profile?.passwordUpdatedAt || '';
    safe.emailVerificationPending = Boolean(profile?.emailVerification?.codeHash && new Date(profile.emailVerification.expiresAt).getTime() > Date.now());
    safe.emailVerificationEmail = profile?.emailVerification?.email || '';
  }
  return safe;
}

function shiftDashboardDateServer(date, days) {
  const source = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? new Date(`${date}T12:00:00Z`) : new Date();
  source.setUTCDate(source.getUTCDate() + Number(days || 0));
  return source.toISOString().slice(0, 10);
}

function dashboardPeriodDatesServer(period, anchorDate) {
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(String(anchorDate || '')) ? String(anchorDate) : localDateInJakarta();
  if (period === 'month') {
    const [year, month] = anchor.slice(0, 7).split('-').map(Number);
    const total = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return dateRangeInclusive(`${anchor.slice(0, 7)}-01`, `${anchor.slice(0, 7)}-${String(total).padStart(2, '0')}`);
  }
  if (period === 'week') {
    const day = new Date(`${anchor}T12:00:00Z`).getUTCDay() || 7;
    const monday = shiftDashboardDateServer(anchor, -(day - 1));
    return Array.from({ length: 7 }, (_, index) => shiftDashboardDateServer(monday, index));
  }
  return [anchor];
}

function reportMetricValueServer(report, metric) {
  const key = String(metric || '');
  if (key === 'gmv') return reportContributionGmv(report);
  if (key === 'orders') return reportContributionOrders(report);
  const snapshotKey = reportMetricSnapshotKey(key);
  if (snapshotKey) return reportMetricSnapshotFromReport(report)[snapshotKey] || 0;
  const fields = Array.isArray(report?.fieldSnapshot) ? report.fieldSnapshot : [];
  const field = fields.find(item => reportMetricKey(item) === key);
  const valueBag = report?.values && typeof report.values === 'object' ? report.values : {};
  const raw = field
    ? (valueBag[field.id] ?? valueBag[key] ?? (key === 'watchDuration' ? valueBag.watchSeconds : undefined))
    : (valueBag[key] ?? report?.[key]);
  if (raw === undefined || raw === null || raw === '') return 0;
  const normalized = String(raw).replace(/[^0-9.,-]/g, '').replace(/\.(?=.*\.)/g, '').replace(',', '.');
  const value = Number(normalized);
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function buildPublicDashboardAnalytics(state, anchorDate = localDateInJakarta()) {
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(String(anchorDate || '')) ? String(anchorDate) : localDateInJakarta();
  const month = anchor.slice(0, 7);
  const reports = dedupeReports(Array.isArray(state.liveReports) ? state.liveReports : []).filter(item => /^\d{4}-\d{2}-\d{2}$/.test(String(item?.date || '').slice(0, 10)));
  const aggregate = dates => {
    const selected = new Set(dates);
    const rows = reports.filter(item => selected.has(String(item.date).slice(0, 10)));
    let ctrWeighted = 0;
    let ctrWeight = 0;
    let ctrSum = 0;
    let ctrCount = 0;
    let watchSum = 0;
    let watchCount = 0;
    rows.forEach(report => {
      const views = reportMetricValueServer(report, 'viewers');
      const ctr = reportMetricValueServer(report, 'ctr');
      ctrSum += ctr;
      ctrCount += 1;
      if (views > 0) { ctrWeighted += ctr * views; ctrWeight += views; }
      const watch = reportMetricValueServer(report, 'watchDuration');
      watchSum += watch;
      watchCount += 1;
    });
    return {
      reports: rows.length,
      gmv: rows.reduce((sum, item) => sum + reportContributionGmv(item), 0),
      orders: rows.reduce((sum, item) => sum + reportContributionOrders(item), 0),
      durationMinutes: rows.reduce((sum, item) => sum + reportDateDurationMinutesServer(item), 0),
      views: rows.reduce((sum, item) => sum + reportMetricValueServer(item, 'viewers'), 0),
      ctr: ctrWeight > 0 ? ctrWeighted / ctrWeight : (ctrCount ? ctrSum / ctrCount : 0),
      tapLove: rows.reduce((sum, item) => sum + reportMetricValueServer(item, 'tapLove'), 0),
      watchSeconds: watchCount ? watchSum / watchCount : 0,
      shares: rows.reduce((sum, item) => sum + reportMetricValueServer(item, 'shares'), 0),
      comments: rows.reduce((sum, item) => sum + reportMetricValueServer(item, 'comments'), 0)
    };
  };
  const periods = {};
  ['day', 'week', 'month'].forEach(period => {
    const dates = dashboardPeriodDatesServer(period, anchor);
    const current = aggregate(dates);
    periods[period] = {
      ...current,
      dateStart: dates[0],
      dateEnd: dates[dates.length - 1]
    };
  });
  const trendDates = Array.from({ length: 7 }, (_, index) => shiftDashboardDateServer(anchor, index - 6));
  const trend = trendDates.map(date => ({ date, ...aggregate([date]) }));
  const updatedAt = reports.reduce((latest, item) => {
    const value = String(item?.updatedAt || item?.correctedAt || item?.createdAt || '');
    return value > latest ? value : latest;
  }, '');
  return {
    version: 2,
    date: anchor,
    month,
    hasReportData: reports.length > 0,
    periods,
    trend,
    updatedAt: updatedAt || new Date().toISOString()
  };
}

function validHostSummaryDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T12:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function latestHostSummaryPlatformImports(imports) {
  const latest = new Map();
  (Array.isArray(imports) ? imports : []).forEach(item => {
    const month = String(item?.month || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    const key = [month, String(item?.platform || ''), String(item?.accountName || '')].join('|');
    const previous = latest.get(key);
    if (!previous || String(item?.uploadedAt || '') >= String(previous?.uploadedAt || '')) latest.set(key, item);
  });
  return [...latest.values()];
}

function hostSummaryCompanyMonthlyGmv(state, month) {
  const rows = latestHostSummaryPlatformImports(state?.platformImports)
    .filter(item => String(item?.month || '') === String(month || ''));
  if (!rows.length) return null;
  let total = 0;
  for (const row of rows) {
    const value = row?.summary?.gmv;
    if (value === undefined || value === null || value === '' || !Number.isFinite(Number(value))) return null;
    total += parseMoneyValue(value);
  }
  return Math.round(total);
}

function hostSummaryCompanyGmv(state, dates) {
  const datesByMonth = new Map();
  dates.forEach(date => {
    const month = date.slice(0, 7);
    if (!datesByMonth.has(month)) datesByMonth.set(month, []);
    datesByMonth.get(month).push(date);
  });
  const imports = latestHostSummaryPlatformImports(state?.platformImports);
  let total = 0;
  for (const [month, selectedDates] of datesByMonth) {
    const rows = imports.filter(item => String(item.month) === month);
    if (!rows.length) return null;
    const monthStart = `${month}-01`;
    const monthEnd = `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
    const fullMonth = selectedDates[0] === monthStart && selectedDates.at(-1) === monthEnd;
    for (const row of rows) {
      if (fullMonth) {
        const value = row?.summary?.gmv;
        if (value === undefined || value === null || value === '' || !Number.isFinite(Number(value))) return null;
        total += parseMoneyValue(value);
        continue;
      }
      const daily = new Map();
      (Array.isArray(row?.dailyRecords) ? row.dailyRecords : []).forEach(item => {
        const date = String(item?.date || '').slice(0, 10);
        if (!selectedDates.includes(date)) return;
        daily.set(date, (daily.get(date) || 0) + parseMoneyValue(item?.gmv));
      });
      if (selectedDates.some(date => !daily.has(date))) return null;
      total += selectedDates.reduce((sum, date) => sum + daily.get(date), 0);
    }
  }
  return Math.round(total);
}

function buildHostSummaryGmv(state, start, end) {
  const startTime = new Date(`${start}T12:00:00.000Z`).getTime();
  const endTime = new Date(`${end}T12:00:00.000Z`).getTime();
  const days = Math.floor((endTime - startTime) / 86400000) + 1;
  const dates = Array.from({ length: days }, (_, index) => new Date(startTime + index * 86400000).toISOString().slice(0, 10));
  const selected = new Set(dates);
  const reports = dedupeReports(Array.isArray(state?.liveReports) ? state.liveReports : [])
    .filter(item => selected.has(String(item?.date || '').slice(0, 10)));
  const latestReportAt = reports.reduce((latest, item) => {
    const value = String(item?.correctedAt || item?.updatedAt || item?.createdAt || item?.segmentEndedAt || '');
    return value > latest ? value : latest;
  }, '');
  const latestImportAt = latestHostSummaryPlatformImports(state?.platformImports)
    .filter(item => datesByMonthHas(item?.month, dates))
    .reduce((latest, item) => String(item?.uploadedAt || '') > latest ? String(item.uploadedAt) : latest, '');
  const selectedMonths = [...new Set(dates.map(date => date.slice(0, 7)))];
  const monthlyFallbackMonth = selectedMonths.length === 1 ? selectedMonths[0] : '';
  return {
    start,
    end,
    teamGmv: Math.round(reports.reduce((sum, item) => sum + reportContributionGmv(item), 0)),
    teamReportCount: reports.length,
    companyGmv: hostSummaryCompanyGmv(state, dates),
    companyMonthlyGmv: monthlyFallbackMonth ? hostSummaryCompanyMonthlyGmv(state, monthlyFallbackMonth) : null,
    companyMonthlyMonth: monthlyFallbackMonth,
    updatedAt: latestReportAt > latestImportAt ? latestReportAt : latestImportAt,
    version: Math.max(0, Number(state?.version) || 0)
  };
}

function datesByMonthHas(month, dates) {
  return dates.some(date => date.slice(0, 7) === String(month || ''));
}

function filterStateForSession(state, session) {
  state = { ...state };
  if (state.security && typeof state.security === 'object') {
    state.security = { ...state.security };
    delete state.security.screenMonitorAccess;
  }
  const today = localDateInJakarta();
  const overtimeMonth = today.slice(0, 7);
  const overtimeAll = session?.role === 'PIC' ? hostMonthlyOvertimeSummariesServer(state, overtimeMonth) : null;
  const publicDashboardAnalytics = buildPublicDashboardAnalytics(state, today);
  /* Workspace users need the complete state for historical and period
     analytics.  The old H/H+1 window was appropriate for the public landing
     page, but it removed team schedules/piket from a Host workspace and made
     a period selected in the dashboard appear incomplete.  Keep the public
     projection narrow while role sessions receive their complete operational
     history. */
  const publicVisibilityDays = 1;
  const publicUntil = localDateInJakarta(publicVisibilityDays);

  if (session?.role === 'PIC') return {
    ...state,
    hosts: (state.hosts || []).map(host => sanitizeHost(host, true)),
    managerAccess: sanitizeManagerAccessForSession(state.managerAccess, true),
    picProfiles: (state.picProfiles || []).map(item => sanitizePicProfile(item, item.id === session.picId)),
    picAttendance: (state.picAttendance || []).filter(item => item.picId === session.picId),
    picKpiSubmissions: (state.picKpiSubmissions || []).filter(item => item.picId === session.picId),
    picQrAttendanceSettings: (state.picQrAttendanceSettings || []).filter(item => item.picId === session.picId),
    operationalRequests: (state.operationalRequests || []).filter(item => item.picId === session.picId),
    campaignEvents: state.campaignEvents || [],
    liveSopDocuments: (state.liveSopDocuments || []).map(sanitizeLiveSopDocument).filter(Boolean),
    liveTutorialVideos: (state.liveTutorialVideos || []).map(sanitizeLiveTutorialVideo).filter(Boolean),
    liveReportDrafts: state.liveReportDrafts || [],
    supportCatalog: (state.supportCatalog || []).map(item => sanitizeSupportCatalogItem(state, item)),
    supportReports: supportReportsForSession(state, session),
    ujrohSettings: normalizeUjrohSettings(state.ujrohSettings),
    ujrohHistory: state.ujrohHistory || [],
    attendanceUjrohRules: normalizeAttendanceUjrohRules(state.attendanceUjrohRules),
    ujrohAttendanceAdjustments: normalizeUjrohAttendanceAdjustments(state.ujrohAttendanceAdjustments),
    publicDashboardAnalytics,
    overtimeMonth,
    overtimeSummaries: overtimeAll,
    access: { role: 'PIC', picId: session.picId || '', name: session.name || 'PIC' }
  };

  if (session?.role === 'Manager') {
    return {
      ...state,
      freeAllocationSettings: undefined,
      freeStockAbsorptions: undefined,
      picProfiles: (state.picProfiles || []).map(item => sanitizePicProfile(item, false)),
      hosts: state.hosts.map(host => ({
        id: host.id,
        name: host.name,
        employment: host.employment,
        accountStatus: host.accountStatus,
        email: host.email || '',
        phone: host.phone || '',
        whatsappNumber: host.whatsappNumber || normalizeWhatsAppNumber(host.phone),
        profilePhoto: host.profilePhoto || '',
        profileUpdatedAt: host.profileUpdatedAt || '',
        dailyTarget: Number(host.dailyTarget) || 0,
        monthlyTarget: Number(host.monthlyTarget) || 0,
        dailyHoursTarget: Number(host.dailyHoursTarget) || 0,
        monthlyDurationMinutes: host.monthlyDurationMinutes ?? null,
        monthlyHoursTarget: host.monthlyDurationMinutes == null ? null : host.monthlyDurationMinutes / 60,
        weekdayTargets: normalizeWeekdayTargets(host.weekdayTargets, host),
        dailyTargetPlan: normalizeDailyTargetPlan(host.dailyTargetPlan)
      })),
      cleaningDutySchedules: state.cleaningDutySchedules || [],
      cleaningDutyReports: state.cleaningDutyReports || [],
      liveSopDocuments: (state.liveSopDocuments || []).map(sanitizeLiveSopDocument).filter(Boolean),
      liveTutorialVideos: (state.liveTutorialVideos || []).map(sanitizeLiveTutorialVideo).filter(Boolean),
      liveReportDrafts: state.liveReportDrafts || [],
      publicDashboardAnalytics,
      managerAccess: {
        currentSessionId: session.accessLogId || '',
        currentCodeLabel: session.codeLabel || 'Akses SPV / Manager'
      },
      strategyCalendarAccess: { codes: [], accessLogs: [] },
      assets: state.assets || [],
      supportCatalog: (state.supportCatalog || []).map(item => sanitizeSupportCatalogItem(state, item)),
      supportReports: supportReportsForSession(state, session),
      assetLoanCodes: [],
      assetLoans: (state.assetLoans || []).map(sanitizeAssetLoan),
      /* Managers receive only the read-only calculation inputs required by
         the Bayarnya view. Write endpoints and tariff-edit controls remain
         PIC-only; rule audit history and correction notes stay private. */
      ujrohSettings: Object.fromEntries(Object.entries(normalizeUjrohSettings(state.ujrohSettings)).filter(([key]) => UJROH_STATUSES.includes(key))),
      ujrohHistory: undefined,
      attendanceUjrohRules: normalizeAttendanceUjrohRules(state.attendanceUjrohRules).map(rule => ({ id: rule.id, scopeType: rule.scopeType, categoryValue: rule.categoryValue, hostId: rule.hostId, effectiveFrom: rule.effectiveFrom, config: rule.config, updatedAt: rule.updatedAt })),
      ujrohAttendanceAdjustments: normalizeUjrohAttendanceAdjustments(state.ujrohAttendanceAdjustments).map(item => ({ hostId: item.hostId, date: item.date, status: item.status, isHoliday: item.isHoliday, startTime: item.startTime, endTime: item.endTime, breakStartTime: item.breakStartTime, breakEndTime: item.breakEndTime, actualLiveMinutes: item.actualLiveMinutes })),
      access: { role: 'Manager', accessLogId: session.accessLogId || '' }
    };
  }

  if (session?.role === 'Host') {
    const hostId = session.hostId;
    const hostUjroh = hostUjrohProjection(state, hostId);
    const operationalToday = localDateInJakarta();
    const operationalTomorrow = localDateInJakarta(1);
    const hostScheduleWindowEnd = isoDatePlusMonths(operationalToday, 1);
    const allScheduleDates = (state.schedules || []).map(item => String(item?.date || '').slice(0, 10)).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
    const lastPicScheduleDate = allScheduleDates.at(-1) || operationalToday;
    const hostScheduleVisibleUntil = lastPicScheduleDate < operationalToday
      ? operationalToday
      : (lastPicScheduleDate < hostScheduleWindowEnd ? lastPicScheduleDate : hostScheduleWindowEnd);
    const hostSharedScheduleWindow = (state.schedules || [])
      .filter(item => [operationalToday, operationalTomorrow].includes(String(item?.date || '').slice(0, 10)))
      .map(item => {
        const hostIds = scheduleAssignedHostIds(item);
        const storedNames = Array.isArray(item?.hostNames) ? item.hostNames : [];
        const hostNames = hostIds.map((id, index) => String(state.hosts.find(host => String(host.id) === id)?.name || storedNames[index] || 'Host'));
        return {
          id: String(item.id || ''), date: String(item.date || '').slice(0, 10), studio: String(item.studio || ''),
          start: String(item.start || ''), end: String(item.end || ''), hostId: hostIds[0] || '', hostIds, hostNames,
          primaryHostId: String(item.primaryHostId || hostIds[0] || ''),
          scheduleType: String(item.scheduleType || item.assignmentType || (hostIds.length > 1 ? 'team' : 'individual')),
          assignmentType: String(item.assignmentType || item.scheduleType || (hostIds.length > 1 ? 'team' : 'individual')),
          isTeamSchedule: item.isTeamSchedule === true || hostIds.length > 1,
          teamId: String(item.teamId || '')
        };
      });
    const freelanceAutoTargetProjection = {};
    const freelanceAutoMonthlyTargetProjection = {};
    if (state.targets?.hostTargetMode === 'automatic') {
      const projectionDates = new Set([operationalToday, operationalTomorrow]);
      (state.schedules || []).filter(item => scheduleIncludesHost(item, hostId)).forEach(item => {
        const date = String(item?.date || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) projectionDates.add(date);
      });
      const currentHost = (state.hosts || []).find(host => String(host.id) === String(hostId));
      if (String(currentHost?.employment || '').toLocaleLowerCase('id-ID').includes('freelance')) {
        (state.attendance || []).filter(item => String(item?.hostId || '') === String(hostId)).forEach(item => {
          const date = String(item?.date || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date)) projectionDates.add(date);
        });
        (state.liveReports || []).filter(item => reportAssignedHostIds(item).includes(String(hostId))).forEach(item => {
          const date = String(item?.date || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date)) projectionDates.add(date);
        });
        [...projectionDates].forEach(date => {
          const target = targetForHostOnDateServer(state, currentHost, date);
          freelanceAutoTargetProjection[date] = {
            hostId, gmv: target.gmv, durationMinutes: target.durationMinutes,
            baseGmv: target.baseGmv,
            carryInGmv: target.carryInGmv, performanceAdjustmentGmv: target.performanceAdjustmentGmv,
            actualGmv: target.actualGmv, remainingTargetGmv: target.remainingTargetGmv, scheduled: target.scheduled
          };
        });
      }
      if (String(currentHost?.employment || '').toLocaleLowerCase('id-ID').includes('freelance')) {
        const targetMonths = new Set([operationalToday.slice(0, 7), String(state.targets?.month || '')]);
        const addMonthFromDate = value => {
          const date = String(value || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date)) targetMonths.add(date.slice(0, 7));
        };
        (state.schedules || []).forEach(item => addMonthFromDate(item?.date));
        (state.attendance || []).filter(item => String(item?.hostId || '') === String(hostId)).forEach(item => addMonthFromDate(item?.date));
        (state.liveReports || []).filter(item => reportAssignedHostIds(item).includes(String(hostId))).forEach(item => addMonthFromDate(item?.date || item?.createdAt));
        [...targetMonths].filter(month => /^\d{4}-(0[1-9]|1[0-2])$/.test(month)).forEach(month => {
          const summary = freelanceTargetMonthProjectionServer(state, month, state.targets.freelanceAutoSettings);
          const row = summary.rows.find(item => String(item.hostId) === String(hostId));
          freelanceAutoMonthlyTargetProjection[month] = {
            hostId,
            gmv: Math.max(0, Math.round(Number(row?.targetGmv) || 0)),
            durationMinutes: Math.max(0, Math.round(Number(row?.durationMinutes) || 0)),
            scheduledDays: Math.max(0, Math.round(Number(row?.scheduledDays) || 0)),
            actualGmv: Math.max(0, Math.round(Number(row?.actualGmv) || 0)),
            remainingGmv: Math.max(0, Math.round(Number(row?.remainingGmv) || 0)),
            nextTargetDate: String(row?.nextTargetDate || ''),
            nextTargetGmv: Math.max(0, Math.round(Number(row?.nextTargetGmv) || 0)),
            carriedDebtGmv: Math.max(0, Math.round(Number(row?.carriedDebtGmv) || 0))
          };
        });
      }
    }
    return {
      ...state,
      freeAllocationSettings: undefined,
      freeStockAbsorptions: undefined,
      hosts: state.hosts.map(host => sanitizeHost(host, host.id === hostId)),
      schedules: state.schedules.filter(item => scheduleIncludesHost(item, hostId)),
      hostSharedScheduleWindow,
      freelanceAutoTargetProjection,
      freelanceAutoMonthlyTargetProjection,
      hostScheduleVisibleUntil,
      attendance: state.attendance.filter(item => item.hostId === hostId),
      presenceRecords: state.presenceRecords.filter(item => item.hostId === hostId),
      absenceRequests: state.absenceRequests.filter(item => item.hostId === hostId),
      liveReports: state.liveReports.filter(item => reportAssignedHostIds(item).includes(hostId)),
      liveReportDrafts: (state.liveReportDrafts || []).filter(item => item.hostId === hostId),
      hostViolations: (state.hostViolations || []).filter(item => item.hostId === hostId),
      hostViolationCategories: normalizeHostViolationCategories(state.hostViolationCategories),
      notificationSettings: normalizeNotificationSettings(state.notificationSettings),
      notificationDismissals: { [`Host:${hostId}`]: state.notificationDismissals?.[`Host:${hostId}`] || [] },
      performanceSettings: state.performanceSettings,
      performanceAssessments: (state.performanceAssessments || []).filter(item => item.hostId === hostId),
      reportSettings: state.reportSettings,
      kpiSettings: state.kpiSettings,
      kpiAssignments: (state.kpiAssignments || []).filter(item => item.targetType === 'Host' && item.targetId === hostId),
      kpiSubmissions: state.kpiSubmissions.filter(item => item.hostId === hostId),
      picProfiles: [],
      picKpiSubmissions: [],
      picAttendance: [],
      managerAccess: { codes: [], accessLogs: [] },
      operationalSettings: normalizeOperationalSettings(state.operationalSettings),
      accountHealthRecords: (state.accountHealthRecords || []).filter(item => item.hostId === hostId),
      storeProductRecords: [],
      storeRatingRecords: [],
      picQrAttendanceSettings: [],
      operationalRequests: [],
      /* Kalender strategi bersifat read-only untuk Host, tetapi Host perlu
         melihat seluruh bulan agar brief PIC tidak terputus hanya pada H/H+1. */
      campaignEvents: state.campaignEvents || [],
      strategyCalendarAccess: { codes: [], accessLogs: [] },
      cleaningDutySchedules: (state.cleaningDutySchedules || []).filter(item => item.hostIds.includes(hostId)),
      cleaningDutyReports: (state.cleaningDutyReports || []).filter(item => item.hostId === hostId),
      liveSopDocuments: (state.liveSopDocuments || []).map(sanitizeLiveSopDocument).filter(Boolean),
      liveTutorialVideos: (state.liveTutorialVideos || []).map(sanitizeLiveTutorialVideo).filter(Boolean),
      publicDashboardAnalytics,
      scheduleReminderSettings: normalizeScheduleReminderSettings(state.scheduleReminderSettings),
      scheduleReminderLogs: (state.scheduleReminderLogs || []).filter(item => item.hostId === hostId).slice(0, 30),
      platformImports: [],
      assets: activeAssetRows(state).map(publicAsset),
      supportCatalog: (state.supportCatalog || []).filter(item => item.active !== false).map(item => sanitizeSupportCatalogItem(state, item)),
      supportReports: supportReportsForSession(state, session),
      ujrohSettings: hostUjroh.settings,
      ujrohHistory: undefined,
      attendanceUjrohRules: hostUjroh.rules,
      ujrohAttendanceAdjustments: hostUjroh.adjustments,
      assetLoanCodes: [],
      assetLoans: [],
      alerts: {},
      access: { role: 'Host', hostId, teamScheduleUntil: '', teamVisibilityDays: 0 }
    };
  }

  return {
    version: state.version,
    hosts: state.hosts.map(host => sanitizeHost(host, false)),
    schedules: state.schedules.filter(item => item.date >= today && item.date <= publicUntil),
    cleaningDutySchedules: (state.cleaningDutySchedules || []).filter(item => item.date >= today && item.date <= publicUntil),
    cleaningDutyReports: [],
    targets: {},
    alerts: {},
    studios: state.studios,
    liveAccounts: [],
    attendance: [],
    presenceRecords: [],
    absenceRequests: [],
    liveReports: [],
    reportSettings: [],
    kpiSettings: null,
    kpiAssignments: [],
    kpiSubmissions: [],
    picProfiles: [],
    picKpiSubmissions: [],
    picAttendance: [],
    operationalSettings: normalizeOperationalSettings(state.operationalSettings),
    accountHealthRecords: [],
    storeProductRecords: [],
    storeRatingRecords: [],
    picQrAttendanceSettings: [],
    operationalRequests: [],
    campaignEvents: [],
    assets: activeAssetRows(state).map(publicAsset),
    supportCatalog: [],
    supportReports: [],
    assetLoanCodes: [],
    assetLoans: [],
    scheduleReminderSettings: {},
    scheduleReminderLogs: [],
    platformImports: [],
    performanceAssessments: [],
    handoverQueues: state.handoverQueues,
    handoverHistory: [],
    studioControlHistory: [],
    liveSessions: state.liveSessions,
    scheduleSettings: { teamVisibilityDays: publicVisibilityDays },
    access: { role: 'Public', teamScheduleUntil: publicUntil, teamVisibilityDays: publicVisibilityDays }
  };
}

function realtimeMediaPlaceholder(value) {
  if (typeof value === 'string' && /^data:image\//i.test(value)) return '[media deferred: fetch on demand]';
  if (Array.isArray(value)) return value.map(realtimeMediaPlaceholder);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, realtimeMediaPlaceholder(item)]));
  return value;
}

// Only an opted-in client can fetch report photos separately. Filter by role
// first, and never remove profile photos or evidence without a detail route.
function filterOpeningState(state, session, requestUrl) {
  const safe = filterStateForSession(state, session);
  if (!session || requestUrl.searchParams.get('reportMedia') !== 'on-demand') return safe;
  const hasPhoto = value => Array.isArray(value)
    ? value.some(hasPhoto) : typeof value === 'string' && /^data:image\//i.test(value);
  const liveReports = (safe.liveReports || []).map(report => {
    if (!report?.id || !Object.values(report.values || {}).some(hasPhoto)) return report;
    return { ...report, values: realtimeMediaPlaceholder(report.values), mediaDeferred: true };
  });
  return { ...safe, liveReports };
}

function filterStateForRealtime(state, session) {
  const safe = filterStateForSession(state, session);
  const deferred = { ...safe, realtimeMediaDeferred: true };
  deferred.hosts = (safe.hosts || []).map(item => ({ ...item, profilePhoto: '' }));
  deferred.picProfiles = (safe.picProfiles || []).map(item => ({ ...item, profilePhoto: '' }));
  deferred.attendance = (safe.attendance || []).map(item => ({ ...item, selfie: '' }));
  deferred.presenceRecords = (safe.presenceRecords || []).map(item => ({ ...item, selfie: '' }));
  deferred.liveSessions = Object.fromEntries(Object.entries(safe.liveSessions || {}).map(([studio, live]) => [studio, live && typeof live === 'object' ? { ...live, selfie: '' } : live]));
  deferred.liveReports = (safe.liveReports || []).map(report => ({
    ...report,
    values: realtimeMediaPlaceholder(report.values || {}),
    mediaDeferred: true
  }));
  deferred.cleaningDutyReports = (safe.cleaningDutyReports || []).map(item => ({ ...item, photo: '' }));
  deferred.hostViolations = (safe.hostViolations || []).map(item => ({ ...item, evidenceImage: '' }));
  deferred.accountHealthRecords = (safe.accountHealthRecords || []).map(item => ({ ...item, evidenceImage: '' }));
  deferred.assets = (safe.assets || []).map(item => ({ ...item, image: '' }));
  deferred.supportReports = (safe.supportReports || []).map(item => ({ ...item, selfie: '', detailRestricted: item.detailRestricted !== false }));
  return deferred;
}

const hashSessionToken = token => crypto.createHash('sha256').update(String(token || '')).digest('hex');
const readFallbackAuthSessions = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(AUTH_SESSIONS_FILE, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Format penyimpanan sesi tidak valid.');
    return parsed;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
};
const writeFallbackAuthSessions = records => {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const temporary = `${AUTH_SESSIONS_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try { const fd = fs.openSync(temporary, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch {}
  }
  fs.renameSync(temporary, AUTH_SESSIONS_FILE);
  try { fs.chmodSync(AUTH_SESSIONS_FILE, 0o600); } catch {}
};
const persistAuthSession = async (token, session) => {
  const tokenHash = hashSessionToken(token);
  const createdAt = Number(session.createdAt) || Date.now();
  const lastSeenAt = Number(session.lastSeenAt) || createdAt;
  const expiresAt = Number(session.expiresAt) || lastSeenAt + SESSION_TTL_MS;
  const { persistedAt: _persistedAt, ...payload } = session;
  if (mysqlStateStore.isEnabled()) {
    await mysqlStateStore.saveAuthSession(tokenHash, payload, createdAt, lastSeenAt, expiresAt);
    return;
  }
  const records = readFallbackAuthSessions();
  for (const [key, value] of Object.entries(records)) if (Number(value?.expiresAtMs) < Date.now()) delete records[key];
  records[tokenHash] = { payload, createdAtMs: createdAt, lastSeenAtMs: lastSeenAt, expiresAtMs: expiresAt };
  writeFallbackAuthSessions(records);
};
const loadPersistedAuthSession = async token => {
  const tokenHash = hashSessionToken(token);
  if (mysqlStateStore.isEnabled()) return { tokenHash, record: await mysqlStateStore.loadAuthSession(tokenHash) };
  const record = readFallbackAuthSessions()[tokenHash] || null;
  return { tokenHash, record };
};
const deletePersistedAuthSession = async token => {
  const tokenHash = hashSessionToken(token);
  if (mysqlStateStore.isEnabled()) {
    await mysqlStateStore.deleteAuthSession(tokenHash);
    return;
  }
  const records = readFallbackAuthSessions();
  if (Object.prototype.hasOwnProperty.call(records, tokenHash)) {
    delete records[tokenHash];
    writeFallbackAuthSessions(records);
  }
};

async function parseAuthorization(req, requestUrl) {
  const header = String(req.headers.authorization || '');
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  /* Query-string session tokens are disabled in production. The test-only
     compatibility branch exists for legacy media regression tests and is not
     reachable when CIOMY_PRODUCTION=true or NODE_ENV=production. */
  const queryToken = TEST_MODE ? requestUrl.searchParams.get('token') || '' : '';
  const token = bearer || queryToken;
  if (!token) return null;
  let session = sessions.get(token);
  const now = Date.now();
  if (!session) {
    const { record } = await loadPersistedAuthSession(token);
    if (!record || Number(record.expiresAtMs) <= now) {
      if (record) await deletePersistedAuthSession(token);
      return null;
    }
    session = { ...(record.payload || {}), createdAt: Number(record.createdAtMs) || now, lastSeenAt: Number(record.lastSeenAtMs) || now, expiresAt: Number(record.expiresAtMs), persistedAt: Number(record.lastSeenAtMs) || now };
    sessions.set(token, session);
  }
  if (now >= Number(session.expiresAt || Number(session.lastSeenAt || session.createdAt || 0) + SESSION_TTL_MS)) {
    sessions.delete(token);
    try { await deletePersistedAuthSession(token); } catch {}
    return null;
  }
  session.lastSeenAt = now;
  session.expiresAt = now + SESSION_TTL_MS;
  if (now - Number(session.persistedAt || 0) >= SESSION_PERSIST_INTERVAL_MS) {
    session.persistedAt = now;
    try { await persistAuthSession(token, session); }
    catch (error) {
      session.persistedAt = 0;
      console.error('Perpanjangan sesi persisten gagal:', error.message || error);
    }
  }
  return { ...session, token };
}

// A non-secret tab ID isolates simultaneous EventSource handshakes. The
// credential stays in the single-use HttpOnly cookie, never in the URL.
function eventTicketCookie(url) {
  const channel = url.searchParams.get('channel') || '';
  return /^[a-zA-Z0-9_-]{1,80}$/.test(channel) ? 'ciomy_sse_ticket_' + channel : 'ciomy_sse_ticket';
}

function requestCookie(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  const prefix = `${String(name || '').trim()}=`;
  const record = cookies.find(item => item.trim().startsWith(prefix));
  return record ? decodeURIComponent(record.trim().slice(prefix.length)) : '';
}

async function createSession(data) {
  const token = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  const session = { ...data, createdAt: now, lastSeenAt: now, expiresAt: now + SESSION_TTL_MS, persistedAt: now };
  await persistAuthSession(token, session);
  sessions.set(token, session);
  return token;
}

const SCREEN_MONITOR_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
const SCREEN_MONITOR_CODE_PBKDF2_ITERATIONS = 100000;
function screenMonitorOperationalDate(at = Date.now()) {
  const timestamp = at instanceof Date ? at.getTime() : Number(at);
  return Number.isFinite(timestamp) ? jakartaDateFromIso(new Date(timestamp - 5 * 60 * 60 * 1000).toISOString()) : '';
}
function screenMonitorReportDate(report) {
  const explicitDate = String(report?.date || '').slice(0, 10);
  if ((report?.correctedByPic === true || String(report?.action || '') === 'manual-pic') && /^\d{4}-\d{2}-\d{2}$/.test(explicitDate)) return explicitDate;
  const sourceTime = String(report?.createdAt || report?.segmentEndedAt || '').trim();
  const timestamp = Date.parse(sourceTime);
  if (Number.isFinite(timestamp)) return screenMonitorOperationalDate(timestamp);
  return /^\d{4}-\d{2}-\d{2}$/.test(explicitDate) ? explicitDate : '';
}
function screenMonitorCredential(state) {
  const security = state?.security && typeof state.security === 'object' ? state.security : {};
  if (Object.prototype.hasOwnProperty.call(security, 'screenMonitorAccess')) {
    const managed = security.screenMonitorAccess;
    if (!managed || managed.enabled !== true || !managed.salt || !managed.digest || !managed.revision) return null;
    return { kind: 'managed', salt: String(managed.salt), digest: String(managed.digest), revision: String(managed.revision), iterations: SCREEN_MONITOR_CODE_PBKDF2_ITERATIONS };
  }
  const legacySecret = String(process.env.RINGKASAN_LAYAR_ACCESS_CODE || '');
  return legacySecret ? { kind: 'legacy', secret: legacySecret, revision: 'legacy-env' } : null;
}
function screenMonitorCredentialSecret(credential) {
  return credential?.kind === 'managed'
    ? `screen-monitor:${credential.revision}:${credential.salt}:${credential.digest}`
    : String(credential?.secret || '');
}
function verifyScreenMonitorCode(code, credential) {
  const supplied = String(code || '');
  if (!credential || supplied.length > 256) return false;
  const actual = credential.kind === 'managed'
    ? crypto.pbkdf2Sync(supplied, credential.salt, credential.iterations, 32, 'sha256')
    : crypto.createHash('sha256').update(supplied).digest();
  const expected = credential.kind === 'managed'
    ? Buffer.from(credential.digest, 'hex')
    : crypto.createHash('sha256').update(credential.secret).digest();
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function createScreenMonitorAccessToken(credential) {
  const payload = Buffer.from(JSON.stringify({ credentialRevision: String(credential?.revision || ''), expiresAt: Date.now() + SCREEN_MONITOR_TOKEN_TTL_MS })).toString('base64url');
  const signature = crypto.createHmac('sha256', screenMonitorCredentialSecret(credential)).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
function verifyScreenMonitorAccessToken(token, credential) {
  if (!credential) return false;
  const [payload, suppliedSignature, extra] = String(token || '').split('.');
  if (!payload || !suppliedSignature || extra) return false;
  const expectedSignature = crypto.createHmac('sha256', screenMonitorCredentialSecret(credential)).update(payload).digest('base64url');
  const expectedBytes = Buffer.from(expectedSignature);
  const suppliedBytes = Buffer.from(suppliedSignature);
  if (expectedBytes.length !== suppliedBytes.length || !crypto.timingSafeEqual(expectedBytes, suppliedBytes)) return false;
  try {
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return value.credentialRevision === String(credential.revision || '')
      && Number(value.expiresAt) > Date.now();
  } catch { return false; }
}
function screenMonitorSnapshotMeta(state, now = Date.now()) {
  const operationalDate = screenMonitorOperationalDate(now);
  const month = operationalDate.slice(0, 7);
  const reportOperationalDates = {};
  (Array.isArray(state?.liveReports) ? state.liveReports : []).forEach(report => {
    const id = String(report?.id || '').trim();
    const date = screenMonitorReportDate(report);
    if (id && date && date >= `${month}-01` && date <= operationalDate) reportOperationalDates[id] = date;
  });
  return { operationalDate, reportOperationalDates };
}
function screenMonitorDataProjection(state, operationalDate) {
  const month = String(operationalDate || '').slice(0, 7);
  const reportProjection = report => ({
    id: String(report?.id || ''),
    date: String(report?.date || ''),
    createdAt: String(report?.createdAt || ''),
    segmentEndedAt: String(report?.segmentEndedAt || ''),
    correctedByPic: report?.correctedByPic === true,
    action: String(report?.action || ''),
    status: String(report?.status || ''),
    validationStatus: String(report?.validationStatus || ''),
    approvalStatus: String(report?.approvalStatus || ''),
    hostId: String(report?.hostId || ''),
    hostIds: Array.isArray(report?.hostIds) ? report.hostIds.map(String) : [],
    sharedHostIds: Array.isArray(report?.sharedHostIds) ? report.sharedHostIds.map(String) : [],
    hostName: String(report?.hostName || ''),
    specialTalentName: String(report?.specialTalentName || ''),
    reportType: String(report?.reportType || ''),
    hostCategory: String(report?.hostCategory || ''),
    fromStudio: String(report?.fromStudio || ''),
    toStudio: String(report?.toStudio || ''),
    studio: String(report?.studio || ''),
    hostContributionGmv: reportContributionGmv(report)
  });
  const liveReports = (Array.isArray(state?.liveReports) ? state.liveReports : []).filter(report => {
    const date = screenMonitorReportDate(report);
    return date && date.startsWith(month) && date <= operationalDate;
  }).map(reportProjection);
  return {
    hosts: (Array.isArray(state?.hosts) ? state.hosts : []).map(host => ({
      id: String(host?.id || ''), name: String(host?.name || ''), employment: String(host?.employment || ''),
      accountStatus: String(host?.accountStatus || 'Aktif'), profilePhoto: String(host?.profilePhoto || '')
    })),
    studios: (Array.isArray(state?.studios) ? state.studios : []).map(studio => ({ id: String(studio?.id || ''), name: String(studio?.name || ''), status: String(studio?.status || 'Aktif') })),
    schedules: (Array.isArray(state?.schedules) ? state.schedules : []).filter(row => String(row?.date || '').slice(0, 10) === operationalDate).map(row => ({ date: String(row?.date || ''), studio: String(row?.studio || ''), start: String(row?.start || ''), hostId: String(row?.hostId || ''), hostIds: Array.isArray(row?.hostIds) ? row.hostIds.map(String) : [] })),
    liveSessions: Object.fromEntries(Object.entries(state?.liveSessions || {}).map(([studio, live]) => [String(studio), {
      active: live?.active === true, reserved: live?.reserved === true, status: String(live?.status || ''), hostId: String(live?.hostId || ''),
      hostIds: liveAssignedHostIds(live).map(String)
    }])),
    liveReports,
    cleaningDutySchedules: (Array.isArray(state?.cleaningDutySchedules) ? state.cleaningDutySchedules : []).filter(row => String(row?.date || '').slice(0, 10) === operationalDate).map(row => ({
      date: String(row?.date || ''), studio: String(row?.studio || ''), start: String(row?.start || ''), startTime: String(row?.startTime || ''), end: String(row?.end || ''), endTime: String(row?.endTime || ''),
      hostId: String(row?.hostId || ''), hostIds: Array.isArray(row?.hostIds) ? row.hostIds.map(String) : []
    }))
  };
}

function publicStrategyCalendarEvent(event) {
  const item = normalizeCampaignEvent(event);
  return {
    id: item.id,
    date: item.date,
    title: item.title,
    startTime: item.startTime,
    endTime: item.endTime,
    durationHours: item.durationHours,
    platform: item.platform,
    accountName: item.accountName,
    requirements: item.requirements,
    details: item.details,
    activityTypes: item.activityTypes,
    picName: item.picName,
    ...(Array.isArray(item.promos) ? { promos: item.promos } : {})
  };
}

function requestIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || String(req.socket?.remoteAddress || '-').replace(/^::ffff:/, '');
}

function isSecureRequest(req) {
  if (HTTPS_ENABLED || req.socket?.encrypted) return true;
  if (!TRUST_PROXY) return false;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return forwardedProto === 'https' || String(req.headers['x-forwarded-ssl'] || '').toLowerCase() === 'on';
}

function constantTimeSecretMatch(candidate, expected) {
  const left = Buffer.from(String(candidate || ''), 'utf8');
  const right = Buffer.from(String(expected || ''), 'utf8');
  return left.length >= 32 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (HTTPS_ENABLED || REQUIRE_HTTPS_FOR_AUTH) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

function cleanupLoginAttempts() {
  const cutoff = Date.now() - LOGIN_RATE_WINDOW_MS;
  for (const [key, value] of loginAttempts.entries()) {
    if (!value || Number(value.startedAt || 0) < cutoff) loginAttempts.delete(key);
  }
}

function loginRateKey(req, role, identity = '') {
  return `${requestIp(req)}|${String(role || '').toUpperCase()}|${String(identity || '').trim().toLowerCase().slice(0, 160)}`;
}

function loginRateAllowed(req, role, identity = '') {
  cleanupLoginAttempts();
  const key = loginRateKey(req, role, identity);
  const current = loginAttempts.get(key);
  if (!current) return { allowed: true, key };
  return { allowed: current.count < LOGIN_RATE_MAX_ATTEMPTS, key, retryAfter: Math.max(1, Math.ceil((Number(current.startedAt || Date.now()) + LOGIN_RATE_WINDOW_MS - Date.now()) / 1000)) };
}

function registerLoginFailure(key) {
  const current = loginAttempts.get(key);
  if (!current || Date.now() - current.startedAt > LOGIN_RATE_WINDOW_MS) {
    loginAttempts.set(key, { count: 1, startedAt: Date.now() });
    return;
  }
  current.count += 1;
}

function clearLoginFailures(key) {
  if (key) loginAttempts.delete(key);
}

function freeStockAccessCodeMatches(candidate) {
  const submitted = Buffer.from(String(candidate || '').trim(), 'utf8');
  const expected = Buffer.from(String(process.env.CIOMY_FREE_STOCK_ACCESS_CODE || 'TeamGudang26').trim(), 'utf8');
  return submitted.length > 0 && submitted.length === expected.length && crypto.timingSafeEqual(submitted, expected);
}

function freeStockAccessSession(req) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const session = freeStockAccessTokens.get(token);
  if (!session || Number(session.expiresAt || 0) <= Date.now()) {
    if (session) freeStockAccessTokens.delete(token);
    return null;
  }
  return session;
}

function publicFreeStockInputState(state) {
  const settings = normalizeFreeAllocationSettings(state.freeAllocationSettings);
  return {
    version: Math.max(0, Number(state.version) || 0),
    freeAllocationSettings: {
      items: settings.items.map(item => ({ id: item.id, date: item.date, name: item.name, purchaseCondition: item.purchaseCondition, noMultiple: item.noMultiple, active: item.active, image: item.image || '' })),
      allocations: settings.allocations.map(item => ({ id: item.id, date: item.date, warehouseName: item.warehouseName, accountId: item.accountId, channel: item.channel, platform: item.platform, items: item.items })),
      updatedAt: String(settings.updatedAt || '')
    },
    campaignEvents: (Array.isArray(state.campaignEvents) ? state.campaignEvents : []).map((event, index) => {
      const item = normalizeCampaignEvent(event, index);
      return { id: item.id, date: item.date, title: item.title, status: item.status, startTime: item.startTime };
    }).filter(item => item.date && item.title),
    liveAccounts: (Array.isArray(state.liveAccounts) ? state.liveAccounts : []).map(account => ({
      id: String(account?.id || '').trim(),
      name: String(account?.name || '').trim(),
      platform: String(account?.platform || '').trim()
    })).filter(account => account.id && account.name),
    freeStockAbsorptions: normalizeFreeStockAbsorptions(state.freeStockAbsorptions).map(record => ({
      id: record.id, date: record.date, campaignName: record.campaignName, campaignStatus: record.campaignStatus,
      warehouseName: record.warehouseName, accountId: record.accountId, channel: record.channel,
      platform: record.platform, picName: record.picName, status: record.status, createdAt: record.createdAt,
      items: record.items.map(item => ({ freeItemId: item.freeItemId, freeName: item.freeName, quantity: item.quantity }))
    }))
  };
}

function closeManagerAccessLog(session, status = 'Selesai', at = new Date().toISOString()) {
  if (!session?.accessLogId) return null;
  const state = readState();
  const index = state.managerAccess.accessLogs.findIndex(item => item.id === session.accessLogId);
  if (index < 0) return null;
  const log = state.managerAccess.accessLogs[index];
  const lastAt = at || log.lastSeenAt || log.loginAt;
  state.managerAccess.accessLogs[index] = {
    ...log,
    lastSeenAt: lastAt,
    logoutAt: lastAt,
    durationSeconds: Math.max(0, Math.floor((new Date(lastAt).getTime() - new Date(log.loginAt).getTime()) / 1000)),
    status
  };
  return writeState(state);
}

function isStudioOccupied(session) {
  if (!session || typeof session !== 'object') return false;
  if (session.active || session.reserved) return true;
  if (session.status === 'Istirahat' && session.breakUntil) {
    return new Date(session.breakUntil).getTime() > Date.now();
  }
  return false;
}


function completedAttendanceStatus(status) {
  return ['Selesai', 'Selesai Backup', 'Dibatalkan'].includes(String(status || ''));
}

function queueEntryFromAttendance(attendance, state) {
  const studio = attendance.waitingStudio || attendance.studio;
  if (!validStudio(state, studio, true) || attendance.status !== 'Menunggu') return null;
  const host = state.hosts.find(item => item.id === attendance.hostId);
  const joinedAt = attendance.waitingSince || attendance.createdAt || new Date().toISOString();
  return {
    id: attendance.waitingQueueId || `hq-${attendance.id}`,
    attendanceId: attendance.id,
    scheduleId: attendance.scheduleId,
    studio,
    hostId: attendance.hostId,
    hostName: host?.name || attendance.hostName || 'Host',
    selfie: attendance.selfie || '',
    joinedAt,
    queueMode: 'studio-until-empty',
    waitUntilStudioEmpty: true,
    eligibleAt: '',
    handoverEligibleAt: '',
    status: 'Menunggu'
  };
}

function rebuildHandoverQueuesForHost(state, hostId) {
  for (const studio of studioNames(state)) {
    state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => item.hostId !== hostId);
  }
  for (const attendance of state.attendance.filter(item => item.hostId === hostId && item.status === 'Menunggu')) {
    const entry = queueEntryFromAttendance(attendance, state);
    if (!entry) continue;
    state.handoverQueues[entry.studio].push(entry);
  }
  for (const studio of studioNames(state)) {
    state.handoverQueues[studio].sort((a, b) => String(a.joinedAt).localeCompare(String(b.joinedAt)));
  }
  return state;
}

function eligibleBackupForStudio(state, studio) {
  const queue = Array.isArray(state.handoverQueues?.[studio]) ? state.handoverQueues[studio] : [];
  return queue.find(entry => {
    if (entry.status !== 'Menunggu') return false;
    const attendance = state.attendance.find(item => item.id === entry.attendanceId && item.hostId === entry.hostId);
    return attendance?.status === 'Menunggu';
  }) || null;
}

/* Ketika host benar-benar mematikan seluruh akun, studio menjadi kosong.
   Host pertama dalam antrean langsung dipromosikan tanpa menunggu timer
   handover manual. Ini adalah satu-satunya jalur normal untuk Host baru. */
function autoPromoteWaitingHostForEmptyStudio(state, studio, at = new Date().toISOString(), previousLive = null, meta = {}) {
  if (!state || !validStudio(state, studio, true) || isStudioOccupied(state.liveSessions?.[studio])) return null;
  const preferredHostId = String(meta.preferredHostId || '').trim();
  const queue = [...(state.handoverQueues?.[studio] || [])]
    .filter(entry => entry.status === 'Menunggu')
    .sort((a, b) => {
      if (preferredHostId && String(a.hostId || '') !== String(b.hostId || '')) {
        if (String(a.hostId || '') === preferredHostId) return -1;
        if (String(b.hostId || '') === preferredHostId) return 1;
      }
      return String(a.joinedAt || '').localeCompare(String(b.joinedAt || ''));
    });
  for (const entry of queue) {
    const attendance = state.attendance.find(item => item.id === entry.attendanceId
      && item.hostId === entry.hostId
      && item.status === 'Menunggu');
    const host = state.hosts.find(item => item.id === entry.hostId && item.accountStatus === 'Aktif');
    if (!attendance || !host) continue;

    const preferredAccountIds = uniqueStringIds([
      ...(Array.isArray(attendance.selectedAccountIds) ? attendance.selectedAccountIds : []),
      ...(Array.isArray(previousLive?.accounts) ? previousLive.accounts.map(item => item.accountId || item.id) : [])
    ]);
    const selected = state.liveAccounts.filter(account => account.status === 'Aktif'
      && account.studio === studio
      && preferredAccountIds.includes(String(account.id)));
    if (!selected.length) continue;

    const schedule = attendanceScheduleSource(attendance, state.schedules);
    const timing = liveStartTiming(schedule, new Date(at));
    const attendanceType = String(attendance?.scheduleType || attendance?.assignmentType || schedule?.scheduleType || schedule?.assignmentType || '').trim().toLowerCase();
    const explicitIndividual = ['individual','personal','single','orang'].includes(attendanceType);
    const teamSchedule = !explicitIndividual && (isTeamSchedule(schedule) || (attendance.coHostMode === true && liveAssignedHostIds(attendance).length > 1));
    const assignedHostIds = teamSchedule ? uniqueStringIds([
      ...(Array.isArray(attendance.hostIds) ? attendance.hostIds : []),
      ...(Array.isArray(schedule?.hostIds) ? schedule.hostIds : []),
      attendance.hostId
    ]) : [host.id];
    const accounts = selected.map(account => ({
      accountId: String(account.id),
      accountName: String(account.name),
      platform: String(account.platform || 'Lainnya'),
      active: true,
      cumulativeGmv: 0,
      cumulativeOrders: 0,
      startedAt: at,
      lastUpdatedAt: at
    }));
    const nextLive = {
      active: true,
      reserved: false,
      status: 'Live',
      studio,
      hostId: host.id,
      hostName: host.name,
      scheduleId: attendance.scheduleId,
      attendanceId: attendance.id,
      hostIds: assignedHostIds,
      sharedHostIds: teamSchedule && assignedHostIds.length > 1 ? assignedHostIds : [],
      scheduleType: teamSchedule ? 'team' : 'individual',
      assignmentType: teamSchedule ? 'team' : 'individual',
      isTeamSchedule: teamSchedule,
      teamId: teamSchedule ? String(attendance.teamId || schedule?.teamId || schedule?.id || '') : '',
      primaryHostId: attendance.primaryHostId || schedule?.primaryHostId || host.id,
      reportDelegateHostId: teamSchedule ? (attendance.reportDelegateHostId || schedule?.reportDelegateHostId || host.id) : '',
      accountId: accounts[0].accountId,
      accountName: accounts.map(item => item.accountName).join(', '),
      platform: [...new Set(accounts.map(item => item.platform))].join(', '),
      accounts,
      segmentBaseline: Object.fromEntries(accounts.map(item => [item.accountId, 0])),
      segmentOrderBaseline: Object.fromEntries(accounts.map(item => [item.accountId, 0])),
      segmentBaselineLocked: true,
      segmentId: `seg-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      selfie: attendance.selfie || '',
      startAt: at,
      segmentStartedAt: at,
      actualGmv: 0,
      actualOrders: 0,
      scheduledStartAt: timing.scheduledStartAt,
      earlyMinutes: timing.earlyMinutes,
      lateMinutes: timing.lateMinutes,
      isEarly: timing.isEarly,
      isLate: timing.isLate,
      punctualityStatus: timing.punctualityStatus,
      assignedDurationMinutes: attendance.assignedDurationMinutes || attendance.scheduledMinutes || scheduleEffectiveMinutes(schedule),
      autoPromoted: true,
      autoPromotedAt: at,
      autoPromotedFromHostId: String(previousLive?.hostId || meta.fromHostId || ''),
      autoPromotedFromHostName: String(previousLive?.hostName || meta.fromHostName || ''),
      autoPromotedReason: String(meta.reason || 'Studio kosong setelah seluruh akun host sebelumnya dimatikan.')
    };
    state.attendance = state.attendance.map(item => item.id === attendance.id ? {
      ...item,
      studio,
      status: 'Live',
      waitingEndedAt: at,
      waitingReleasedAt: at,
      waitingReleaseReason: 'Studio kosong. Sistem otomatis memulai host pertama dalam antrean.',
      waitingStudio: '',
      waitingMode: '',
      queueMode: '',
      waitUntilStudioEmpty: false,
      waitingEligibleAt: '',
      handoverEligibleAt: '',
      waitingForHostId: '',
      waitingForHostName: '',
      liveStartedAt: item.liveStartedAt || at,
      selectedAccountIds: accounts.map(item => item.accountId),
      accountId: accounts[0].accountId,
      accountName: accounts.map(item => item.accountName).join(', '),
      platform: [...new Set(accounts.map(item => item.platform))].join(', '),
      actualGmv: 0,
      actualOrders: 0,
      scheduledStartAt: timing.scheduledStartAt || item.scheduledStartAt || '',
      earlyMinutes: timing.earlyMinutes,
      lateMinutes: timing.lateMinutes,
      isEarly: timing.isEarly,
      isLate: timing.isLate,
      punctualityStatus: timing.punctualityStatus,
      backupAutoStarted: true,
      backupAutoStartedAt: at,
      backupForHostId: String(previousLive?.hostId || meta.fromHostId || ''),
      backupForHostName: String(previousLive?.hostName || meta.fromHostName || '')
    } : item);
    state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => item.id !== entry.id && item.attendanceId !== attendance.id);
    state.returnRequests[studio] = null;
    state.liveSessions[studio] = nextLive;
    state.handoverHistory.push({
      id: `hh-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      studio,
      action: 'automatic-empty-studio-handover',
      fromHostId: String(previousLive?.hostId || meta.fromHostId || ''),
      fromHostName: String(previousLive?.hostName || meta.fromHostName || ''),
      toHostId: host.id,
      toHostName: host.name,
      at,
      reportId: String(meta.reportId || ''),
      queueId: entry.id,
      reason: String(meta.reason || 'Studio kosong setelah seluruh akun host sebelumnya dimatikan.')
    });
    return { entry, attendance: state.attendance.find(item => item.id === attendance.id), host, live: nextLive };
  }
  return null;
}

const WAITING_HOST_CONDITIONAL_HANDOVER = 'waiting-host-conditional-handover';

function isStudioUntilEmptyQueue(entry) {
  return String(entry?.queueMode || '') === 'studio-until-empty';
}

/* Jalur legacy untuk handover terkontrol. Tidak dipakai oleh antrean Host baru:
   Host baru wajib menunggu sampai studio kosong. Fungsi dipertahankan untuk
   kompatibilitas data lama dan hanya boleh berjalan jika caller secara eksplisit
   mengizinkan takeover berbasis waktu. */
function forcePromoteWaitingHostAfterWait(state, studio, at = new Date().toISOString(), previousLive = null, meta = {}) {
  /* Compatibility symbol only. The former timed takeover implementation was
     removed so no caller can promote a waiting Host while the studio is live.
     The active implementation is autoPromoteWaitingHostForEmptyStudio(). */
  void state;
  void studio;
  void at;
  void previousLive;
  void meta;
  return null;
}

function updateLastBreakHistory(attendance, patch) {
  const history = Array.isArray(attendance.breakHistory) ? [...attendance.breakHistory] : [];
  if (history.length) history[history.length - 1] = { ...history[history.length - 1], ...patch };
  return history;
}

function normalizedSessionAccounts(live) {
  const accounts = Array.isArray(live?.accounts) ? live.accounts : [];
  if (accounts.length) return accounts.map(account => ({
    accountId: String(account.accountId || account.id || ''),
    accountName: String(account.accountName || account.name || 'Akun Live'),
    platform: String(account.platform || 'Lainnya'),
    active: account.active !== false,
    cumulativeGmv: Math.max(0, Number(account.cumulativeGmv) || 0),
    cumulativeOrders: Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0)),
    startedAt: account.startedAt || live?.startAt || '',
    lastUpdatedAt: account.lastUpdatedAt || live?.startAt || ''
  }));
  if (live?.accountId || live?.accountName) return [{
    accountId: String(live.accountId || 'legacy-account'),
    accountName: String(live.accountName || 'Akun Live'),
    platform: String(live.platform || 'Lainnya'),
    active: live.active !== false,
    cumulativeGmv: Math.max(0, Number(live.actualGmv) || 0),
    cumulativeOrders: Math.max(0, Math.trunc(Number(live.actualOrders) || 0)),
    startedAt: live.startAt || '',
    lastUpdatedAt: live.startAt || ''
  }];
  return [];
}

function applyAccountSnapshots(live, snapshots, at = new Date().toISOString()) {
  const input = new Map((Array.isArray(snapshots) ? snapshots : []).map(item => [String(item.accountId || ''), item]));
  const baseline = live?.segmentBaseline && typeof live.segmentBaseline === 'object' ? live.segmentBaseline : {};
  const orderBaseline = live?.segmentOrderBaseline && typeof live.segmentOrderBaseline === 'object' ? live.segmentOrderBaseline : {};
  const currentAccounts = normalizedSessionAccounts(live);
  const accountReports = [];
  const accounts = currentAccounts.map(account => {
    if (account.active === false) return account;
    const snapshot = input.get(account.accountId);
    if (!snapshot) {
      const error = new Error(`Data report akun ${account.accountName} belum diisi.`);
      error.code = 'ACCOUNT_REPORT_REQUIRED';
      throw error;
    }
    const cumulativeGmv = Math.max(0, Number(snapshot.cumulativeGmv) || 0);
    const cumulativeOrders = Math.max(0, Math.trunc(Number(snapshot.cumulativeOrders) || 0));
    const currentGmv = Math.max(0, Number(account.cumulativeGmv) || 0);
    const currentOrders = Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0));
    const baselineGmv = Math.max(0, Number(baseline[account.accountId]) || 0);
    const baselineOrders = Math.max(0, Math.trunc(Number(orderBaseline[account.accountId]) || 0));
    if (cumulativeGmv < currentGmv || cumulativeGmv < baselineGmv) {
      const error = new Error(`Omset kumulatif ${account.accountName} tidak boleh lebih kecil dari data sebelumnya.`);
      error.code = 'INVALID_CUMULATIVE_GMV';
      throw error;
    }
    if (cumulativeOrders < currentOrders || cumulativeOrders < baselineOrders) {
      const error = new Error(`Pesanan kumulatif ${account.accountName} tidak boleh lebih kecil dari data sebelumnya.`);
      error.code = 'INVALID_CUMULATIVE_ORDERS';
      throw error;
    }
    const liveTurnedOff = Boolean(snapshot.liveTurnedOff);
    accountReports.push({
      accountId: account.accountId,
      accountName: account.accountName,
      platform: account.platform,
      baselineGmv,
      previousCumulativeGmv: currentGmv,
      cumulativeGmv,
      contributionGmv: Math.max(0, cumulativeGmv - baselineGmv),
      baselineOrders,
      previousCumulativeOrders: currentOrders,
      cumulativeOrders,
      contributionOrders: Math.max(0, cumulativeOrders - baselineOrders),
      liveTurnedOff
    });
    return { ...account, active: !liveTurnedOff, cumulativeGmv, cumulativeOrders, lastUpdatedAt: at };
  });
  const activeAccounts = accounts.filter(account => account.active !== false);
  return {
    accounts,
    activeAccounts,
    accountReports,
    hostContributionGmv: accountReports.reduce((sum, item) => sum + item.contributionGmv, 0),
    totalCumulativeGmv: accounts.reduce((sum, item) => sum + Number(item.cumulativeGmv || 0), 0),
    hostContributionOrders: accountReports.reduce((sum, item) => sum + item.contributionOrders, 0),
    totalCumulativeOrders: accounts.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0)), 0),
    nextBaseline: Object.fromEntries(activeAccounts.map(account => [account.accountId, Number(account.cumulativeGmv) || 0])),
    nextOrderBaseline: Object.fromEntries(activeAccounts.map(account => [account.accountId, Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0))]))
  };
}

function forcedCloseAccountTotals(live, snapshots, at = new Date().toISOString()) {
  const input = new Map((Array.isArray(snapshots) ? snapshots : []).map(item => [String(item?.accountId || ''), item]));
  const baseline = live?.segmentBaseline && typeof live.segmentBaseline === 'object' ? live.segmentBaseline : {};
  const orderBaseline = live?.segmentOrderBaseline && typeof live.segmentOrderBaseline === 'object' ? live.segmentOrderBaseline : {};
  const currentAccounts = normalizedSessionAccounts(live);
  const accountReports = [];
  const accounts = currentAccounts.map(account => {
    const snapshot = input.get(account.accountId) || {};
    const cumulativeGmv = Object.prototype.hasOwnProperty.call(snapshot, 'cumulativeGmv')
      ? Math.max(0, Number(snapshot.cumulativeGmv) || 0)
      : Math.max(0, Number(account.cumulativeGmv) || 0);
    const cumulativeOrders = Object.prototype.hasOwnProperty.call(snapshot, 'cumulativeOrders')
      ? Math.max(0, Math.trunc(Number(snapshot.cumulativeOrders) || 0))
      : Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0));
    const currentGmv = Math.max(0, Number(account.cumulativeGmv) || 0);
    const currentOrders = Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0));
    const baselineGmv = Math.max(0, Number(baseline[account.accountId]) || 0);
    const baselineOrders = Math.max(0, Math.trunc(Number(orderBaseline[account.accountId]) || 0));
    if (cumulativeGmv < currentGmv || cumulativeGmv < baselineGmv) {
      const error = new Error(`Omset kumulatif ${account.accountName} tidak boleh lebih kecil dari data live terakhir atau baseline.`);
      error.code = 'INVALID_CUMULATIVE_GMV';
      throw error;
    }
    if (cumulativeOrders < currentOrders || cumulativeOrders < baselineOrders) {
      const error = new Error(`Pesanan kumulatif ${account.accountName} tidak boleh lebih kecil dari data live terakhir atau baseline.`);
      error.code = 'INVALID_CUMULATIVE_ORDERS';
      throw error;
    }
    const contributionGmv = Math.max(0, cumulativeGmv - baselineGmv);
    const contributionOrders = Math.max(0, cumulativeOrders - baselineOrders);
    accountReports.push({
      accountId: account.accountId,
      accountName: account.accountName,
      platform: account.platform,
      baselineGmv,
      previousCumulativeGmv: currentGmv,
      cumulativeGmv,
      contributionGmv,
      baselineOrders,
      previousCumulativeOrders: currentOrders,
      cumulativeOrders,
      contributionOrders,
      liveTurnedOff: true
    });
    return { ...account, active: false, cumulativeGmv, cumulativeOrders, lastUpdatedAt: at };
  });
  return {
    accounts,
    activeAccounts: [],
    accountReports,
    hostContributionGmv: accountReports.reduce((sum, item) => sum + item.contributionGmv, 0),
    totalCumulativeGmv: accounts.reduce((sum, item) => sum + Math.max(0, Number(item.cumulativeGmv) || 0), 0),
    hostContributionOrders: accountReports.reduce((sum, item) => sum + item.contributionOrders, 0),
    totalCumulativeOrders: accounts.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0)), 0),
    nextBaseline: {},
    nextOrderBaseline: {}
  };
}

function currentSessionReportForLive(state, live, attendance) {
  const segmentId = String(live?.segmentId || '');
  return [...(state.liveReports || [])]
    .filter(report => report.attendanceId === attendance?.id
      && (!segmentId || report.segmentId === segmentId || report.segmentStartedAt === (live.segmentStartedAt || live.startAt)))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null;
}

function buildPicRepairReport({ state, live, attendance, totals, existing, now, editorName, correctionNote }) {
  const hostId = String(live?.hostId || attendance?.hostId || '').trim();
  const host = state.hosts.find(item => item.id === hostId);
  const schedule = state.schedules.find(item => item.id === String(live?.scheduleId || attendance?.scheduleId || ''));
  const assignedHostIds = liveAssignedHostIds(live).length ? liveAssignedHostIds(live) : uniqueStringIds([hostId]);
  const scheduleType = String(schedule?.scheduleType || schedule?.assignmentType || '').trim().toLowerCase();
  const liveType = String(live?.scheduleType || live?.assignmentType || '').trim().toLowerCase();
  const explicitIndividual = ['individual','personal','single','orang'].includes(scheduleType) || ['individual','personal','single','orang'].includes(liveType);
  const teamSchedule = !explicitIndividual && (isTeamSchedule(schedule) || isTeamSchedule(live) || ['team','team-live','shared','bersama','kelompok'].includes(scheduleType) || ['team','team-live','shared','bersama','kelompok'].includes(liveType));
  const participatingHostIds = liveParticipatingHostIds(live).filter(id => assignedHostIds.includes(id));
  const hostIds = teamSchedule ? (participatingHostIds.length ? participatingHostIds : assignedHostIds) : [hostId].filter(Boolean);
  const previousSummary = existing ? {
    editedAt: now,
    editor: editorName || 'PIC',
    correctionNote,
    previousAction: existing.action || '',
    previousHostContributionGmv: reportContributionGmv(existing),
    previousHostContributionOrders: reportContributionOrders(existing)
  } : null;
  return {
    ...(existing || {}),
    id: existing?.id || `lr-pic-control-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    reportRequestId: existing?.reportRequestId || `pic-control-${live?.studio || attendance?.studio || 'studio'}-${live?.segmentId || attendance?.id || Date.now()}`,
    date: attendance?.date || existing?.date || localDateInJakarta(),
    hostId,
    hostName: host?.name || live?.hostName || attendance?.hostName || 'Host',
    hostIds,
    sharedHostIds: teamSchedule && hostIds.length > 1 ? hostIds : [],
    scheduleType: teamSchedule && hostIds.length > 1 ? 'team' : 'individual',
    assignmentType: teamSchedule && hostIds.length > 1 ? 'team' : 'individual',
    isTeamSchedule: teamSchedule && hostIds.length > 1,
    teamId: teamSchedule && hostIds.length > 1 ? String(live?.teamId || schedule?.teamId || schedule?.id || '') : '',
    reportDelegateHostId: teamSchedule && hostIds.length > 1 ? String(live?.reportDelegateHostId || attendance?.reportDelegateHostId || hostId) : '',
    attendanceId: String(attendance?.id || existing?.attendanceId || ''),
    scheduleId: String(live?.scheduleId || attendance?.scheduleId || existing?.scheduleId || ''),
    action: existing?.action || 'pic-repair-live-off',
    controlAction: 'repair-live-off',
    fromStudio: String(live?.studio || attendance?.studio || existing?.fromStudio || ''),
    toStudio: '',
    segmentId: String(live?.segmentId || existing?.segmentId || ''),
    segmentStartedAt: live?.segmentStartedAt || live?.startAt || existing?.segmentStartedAt || now,
    segmentEndedAt: now,
    values: existing?.values && typeof existing.values === 'object' ? existing.values : {},
    fieldSnapshot: Array.isArray(existing?.fieldSnapshot) && existing.fieldSnapshot.length ? existing.fieldSnapshot : state.reportSettings,
    metricSnapshot: reportMetricSnapshotFromReport(existing || { values: {}, fieldSnapshot: state.reportSettings }, state.reportSettings),
    accountReports: totals.accountReports,
    hostContributionGmv: totals.hostContributionGmv,
    totalCumulativeGmv: totals.totalCumulativeGmv,
    hostContributionOrders: totals.hostContributionOrders,
    totalCumulativeOrders: totals.totalCumulativeOrders,
    shortfallNote: existing?.shortfallNote || '',
    bottleneck: existing?.bottleneck || '',
    continuousImprovement: existing?.continuousImprovement || 'Status live ditutup oleh PIC karena sesi sebenarnya sudah berakhir di platform.',
    supportActivities: normalizeSupportActivities(existing?.supportActivities),
    correctedByPic: true,
    correctedAt: now,
    correctedBy: editorName || 'PIC',
    correctionNote,
    editHistory: [...(Array.isArray(existing?.editHistory) ? existing.editHistory : []), ...(previousSummary ? [previousSummary] : [])].slice(-50),
    shareStatus: existing?.shareStatus === 'Dibagikan' ? 'Dibagikan' : 'Belum dibagikan',
    shareType: 'report-image',
    evidenceVersion: existing?.evidenceVersion || '1.0',
    sharedAt: existing?.sharedAt || '',
    sharedBy: existing?.sharedBy || '',
    evidenceGeneratedAt: existing?.evidenceGeneratedAt || '',
    createdAt: existing?.createdAt || now
  };
}

function createLiveReport({ live, hostId, hostName, hostIds = [], reportDelegateHostId = '', attendanceId, action, fromStudio, toStudio = '', values = {}, fieldSnapshot = [], accountResult, createdAt, shortfallNote = '', bottleneck = '', continuousImprovement = '', supportActivities = {}, reportRequestId = '' }) {
  const assignedHostIds = uniqueStringIds([...(Array.isArray(hostIds) ? hostIds : []), hostId]);
  const explicitType = String(live?.scheduleType || live?.assignmentType || '').trim().toLowerCase();
  const teamReport = assignedHostIds.length > 1 && !['individual', 'personal', 'single', 'orang'].includes(explicitType);
  return {
    id: `lr${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    reportRequestId: String(reportRequestId || '').trim().slice(0, 160),
    date: localDateInJakarta(),
    hostId,
    hostName,
    hostIds: assignedHostIds,
    sharedHostIds: teamReport ? assignedHostIds : [],
    scheduleType: teamReport ? 'team' : 'individual',
    assignmentType: teamReport ? 'team' : 'individual',
    isTeamSchedule: teamReport,
    teamId: teamReport ? String(live?.teamId || live?.scheduleId || '') : '',
    reportDelegateHostId: teamReport ? String(reportDelegateHostId || hostId || '').trim() : '',
    attendanceId,
    scheduleId: live.scheduleId || '',
    action,
    fromStudio,
    toStudio,
    segmentId: String(live.segmentId || ''),
    segmentStartedAt: live.segmentStartedAt || live.startAt || '',
    segmentEndedAt: createdAt,
    values: values && typeof values === 'object' ? values : {},
    fieldSnapshot: Array.isArray(fieldSnapshot) ? fieldSnapshot : [],
    metricSnapshot: reportMetricSnapshotFromValues(values, fieldSnapshot),
    accountReports: accountResult.accountReports,
    hostContributionGmv: accountResult.hostContributionGmv,
    totalCumulativeGmv: accountResult.totalCumulativeGmv,
    hostContributionOrders: accountResult.hostContributionOrders,
    totalCumulativeOrders: accountResult.totalCumulativeOrders,
    shortfallNote,
    bottleneck: String(bottleneck || ''),
    continuousImprovement: String(continuousImprovement || ''),
    supportActivities: normalizeSupportActivities(supportActivities),
    shareStatus: 'Belum dibagikan',
    shareType: 'report-image',
    evidenceVersion: '1.0',
    sharedAt: '',
    sharedBy: '',
    evidenceGeneratedAt: '',
    createdAt,
    auditHistory: [{
      at: createdAt,
      action: 'created',
      actorRole: 'Host',
      actorId: String(hostId || ''),
      actorName: String(hostName || 'Host'),
      requestId: String(reportRequestId || ''),
      note: 'Report final disimpan melalui endpoint canonical Host.'
    }]
  };
}

function reportContributionGmv(report) {
  const accountTotal = (Array.isArray(report?.accountReports) ? report.accountReports : [])
    .reduce((sum, item) => sum + parseMoneyValue(item?.contributionGmv), 0);
  const rawHostValue = report?.hostContributionGmv;
  const parsedHostValue = rawHostValue === undefined || rawHostValue === null || rawHostValue === '' ? NaN : parseMoneyValue(rawHostValue);
  /* Some legacy records contain hostContributionGmv: 0 while the account
     snapshot already contains the real contribution. Prefer the non-zero
     account total so the same report cannot show Rp0 in analytics. */
  if (accountTotal > 0 && (!Number.isFinite(parsedHostValue) || parsedHostValue <= 0)) return accountTotal;
  if (Number.isFinite(parsedHostValue)) return Math.max(0, parsedHostValue);
  return accountTotal;
}

function reportContributionOrders(report) {
  const accountTotal = (Array.isArray(report?.accountReports) ? report.accountReports : [])
    .reduce((sum, item) => sum + Math.max(0, Math.trunc(reportMetricSnapshotNumber(item?.contributionOrders, 'views'))), 0);
  const rawHostValue = report?.hostContributionOrders;
  const parsedHostValue = rawHostValue === undefined || rawHostValue === null || rawHostValue === '' ? NaN : Math.max(0, Math.trunc(reportMetricSnapshotNumber(rawHostValue, 'views')));
  if (accountTotal > 0 && (!Number.isFinite(parsedHostValue) || parsedHostValue <= 0)) return accountTotal;
  if (Number.isFinite(parsedHostValue)) return parsedHostValue;
  return accountTotal;
}

function recalculateAttendanceReportTotals(state, attendanceId, editedAt = '') {
  if (!attendanceId) return;
  const sourceAttendance = state.attendance.find(item => item.id === attendanceId);
  const sourceReports = state.liveReports.filter(item => item.attendanceId === attendanceId);
  const sourceSchedule = sourceAttendance?.scheduleId
    ? state.schedules.find(item => item.id === sourceAttendance.scheduleId)
    : null;
  const attendanceType = String(sourceAttendance?.scheduleType || sourceAttendance?.assignmentType || sourceSchedule?.scheduleType || sourceSchedule?.assignmentType || '').trim().toLowerCase();
  const explicitIndividual = ['individual', 'personal', 'single', 'orang'].includes(attendanceType);
  const linkedSharedReports = sourceReports.filter(item => {
    const reportType = String(item?.scheduleType || item?.assignmentType || '').trim().toLowerCase();
    return !['individual', 'personal', 'single', 'orang'].includes(reportType) && reportAssignedHostIds(item).length > 1;
  });
  const groupHostIds = uniqueStringIds([
    ...(Array.isArray(sourceAttendance?.hostIds) ? sourceAttendance.hostIds : []),
    ...(Array.isArray(sourceAttendance?.sharedHostIds) ? sourceAttendance.sharedHostIds : []),
    ...scheduleAssignedHostIds(sourceSchedule),
    ...linkedSharedReports.flatMap(reportAssignedHostIds)
  ]);
  const isSharedGroup = !explicitIndividual && (groupHostIds.length > 1 || linkedSharedReports.length > 0);
  const affectedAttendance = isSharedGroup
    ? state.attendance.filter(item => item.status !== 'Dibatalkan'
      && (!sourceAttendance?.scheduleId || item.scheduleId === sourceAttendance.scheduleId)
      && groupHostIds.includes(String(item.hostId || '').trim()))
    : state.attendance.filter(item => item.id === attendanceId);
  const totalsForAttendance = attendance => {
    const ownReports = state.liveReports.filter(item => item.attendanceId === attendance.id && reportAssignedHostIds(item).length < 2);
    let reportGmv = ownReports.reduce((sum, item) => sum + reportContributionGmv(item), 0);
    let reportOrders = ownReports.reduce((sum, item) => sum + reportContributionOrders(item), 0);
    if (isSharedGroup) {
      state.liveReports.filter(item => {
        const ids = reportAssignedHostIds(item);
        if (ids.length < 2 || !ids.includes(String(attendance.hostId || '').trim())) return false;
        if (sourceAttendance?.scheduleId && item.scheduleId) return item.scheduleId === sourceAttendance.scheduleId;
        return item.attendanceId === attendanceId || item.date === sourceAttendance?.date;
      }).forEach(item => {
        const ids = reportAssignedHostIds(item);
        const hostIndex = ids.indexOf(String(attendance.hostId || '').trim());
        if (hostIndex < 0) return;
        const count = Math.max(1, ids.length);
        const totalOrders = reportContributionOrders(item);
        reportGmv += splitIntegerGmv(reportContributionGmv(item), hostIndex, count);
        reportOrders += Math.floor(totalOrders / count) + (hostIndex < totalOrders % count ? 1 : 0);
      });
    }
    return { reportGmv, reportOrders };
  };
  state.attendance = state.attendance.map(item => {
    if (!affectedAttendance.some(affected => affected.id === item.id)) return item;
    const { reportGmv, reportOrders } = totalsForAttendance(item);
    const hasGmvOverride = item.actualGmvOverride !== '' && item.actualGmvOverride != null && Number.isFinite(Number(item.actualGmvOverride));
    const hasOrdersOverride = item.actualOrdersOverride !== '' && item.actualOrdersOverride != null && Number.isFinite(Number(item.actualOrdersOverride));
    return enrichAttendanceRecord({
      ...item,
      actualGmv: hasGmvOverride ? Math.max(0, Number(item.actualGmvOverride) || 0) : reportGmv,
      actualOrders: hasOrdersOverride ? Math.max(0, Math.trunc(Number(item.actualOrdersOverride) || 0)) : reportOrders,
      reportCorrectedAt: editedAt || item.reportCorrectedAt || ''
    }, state.schedules);
  });
}

function sanitizePicReportValues(report, incomingValues) {
  const fields = normalizeReportSettings(
    Array.isArray(report?.fieldSnapshot) && report.fieldSnapshot.length ? report.fieldSnapshot : [],
    []
  );
  const source = incomingValues && typeof incomingValues === 'object' ? incomingValues : {};
  const existing = report?.values && typeof report.values === 'object' ? report.values : {};
  const next = { ...existing };
  for (const field of fields.filter(item => item.source !== 'accountMetric')) {
    if (!Object.prototype.hasOwnProperty.call(source, field.id)) continue;
    const raw = source[field.id];
    if (field.type === 'number' || field.type === 'currency' || field.type === 'percentage') {
      next[field.id] = raw === '' || raw == null ? '' : Math.max(0, Number(raw) || 0);
    } else if (field.type === 'yesno') {
      next[field.id] = raw === '' || raw == null ? '' : raw === true || raw === 'true' || raw === 'Ya';
    } else if (field.type === 'image') {
      const validImage = value => /^(?:data:image\/(?:jpeg|jpg|png|webp);base64,|https?:\/\/|\/api\/media\/)/i.test(String(value || '').trim());
      next[field.id] = Array.isArray(raw)
        ? raw.filter(validImage).slice(0, 8)
        : (validImage(raw) ? [String(raw)] : []);
    } else {
      next[field.id] = String(raw ?? '');
    }
  }
  return next;
}

function applyPicReportCorrection(report, body, editorName, editedAt) {
  const incomingAccounts = Array.isArray(body.accountReports) ? body.accountReports : [];
  const incomingById = new Map(incomingAccounts.map(item => [String(item?.accountId || ''), item]));
  const accountReports = (Array.isArray(report.accountReports) ? report.accountReports : []).map((existing, index) => {
    const incoming = incomingAccounts[index] || incomingById.get(String(existing.accountId || ''));
    if (!incoming) return { ...existing };
    const accountId = String(incoming.accountId || existing.accountId || '');
    const baselineGmv = Math.max(0, Number(incoming.baselineGmv ?? existing.baselineGmv) || 0);
    const baselineOrders = Math.max(0, Math.trunc(Number(incoming.baselineOrders ?? existing.baselineOrders) || 0));
    const cumulativeGmv = Math.max(0, Number(incoming.cumulativeGmv) || 0);
    const cumulativeOrders = Math.max(0, Math.trunc(Number(incoming.cumulativeOrders) || 0));
    return {
      ...existing,
      accountId,
      platform: String(incoming.platform ?? existing.platform ?? '').trim().slice(0, 80),
      accountName: String(incoming.accountName ?? existing.accountName ?? '').trim().slice(0, 180),
      baselineGmv,
      baselineOrders,
      cumulativeGmv,
      contributionGmv: Math.max(0, cumulativeGmv - baselineGmv),
      cumulativeOrders,
      contributionOrders: Math.max(0, cumulativeOrders - baselineOrders)
    };
  });
  const values = sanitizePicReportValues(report, body.values);
  const correctionNote = String(body.correctionNote || '').trim();
  const previousSummary = {
    editedAt,
    editor: editorName || 'PIC',
    correctionNote,
    previousHostContributionGmv: reportContributionGmv(report),
    previousHostContributionOrders: reportContributionOrders(report),
    previousTotalCumulativeGmv: Math.max(0, Number(report.totalCumulativeGmv) || 0),
    previousTotalCumulativeOrders: Math.max(0, Math.trunc(Number(report.totalCumulativeOrders) || 0)),
    previousBottleneck: String(report.bottleneck || ''),
    previousContinuousImprovement: String(report.continuousImprovement || ''),
    previousSegmentStartedAt: String(report.segmentStartedAt || ''),
    previousSegmentEndedAt: String(report.segmentEndedAt || ''),
    previousBreakIntervals: Array.isArray(report.breakIntervals) ? report.breakIntervals : [],
    previousActualDurationMinutes: Math.max(0, Number(report.actualDurationMinutes) || 0)
  };
  return {
    ...report,
    values,
    metricSnapshot: reportMetricSnapshotFromValues(values, report.fieldSnapshot || []),
    accountReports,
    shortfallNote: Object.prototype.hasOwnProperty.call(body, 'shortfallNote') ? String(body.shortfallNote || '') : String(report.shortfallNote || ''),
    bottleneck: Object.prototype.hasOwnProperty.call(body, 'bottleneck') ? String(body.bottleneck || '').trim().slice(0, 1200) : String(report.bottleneck || ''),
    continuousImprovement: Object.prototype.hasOwnProperty.call(body, 'continuousImprovement') ? String(body.continuousImprovement || '').trim().slice(0, 1200) : String(report.continuousImprovement || ''),
    hostContributionGmv: accountReports.reduce((sum, item) => sum + Math.max(0, Number(item.contributionGmv) || 0), 0),
    totalCumulativeGmv: accountReports.reduce((sum, item) => sum + Math.max(0, Number(item.cumulativeGmv) || 0), 0),
    hostContributionOrders: accountReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.contributionOrders) || 0)), 0),
    totalCumulativeOrders: accountReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0)), 0),
    correctedByPic: true,
    correctedAt: editedAt,
    correctedBy: editorName || 'PIC',
    correctionNote,
    editHistory: [...(Array.isArray(report.editHistory) ? report.editHistory : []), previousSummary].slice(-50),
    auditHistory: [...normalizeReportAuditHistory(report.auditHistory), {
      at: editedAt,
      action: 'pic-correction',
      actorRole: 'PIC',
      actorName: editorName || 'PIC',
      requestId: String(report.reportRequestId || ''),
      note: correctionNote
    }].slice(-100)
  };
}

function validIsoOrEmpty(value, fieldName) {
  if (value === '' || value == null) return '';
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) {
    const error = new Error(`${fieldName} tidak valid.`);
    error.code = 'INVALID_ATTENDANCE_TIME';
    throw error;
  }
  return new Date(timestamp).toISOString();
}

function applyPicAttendanceCorrection(attendance, patch, state, editorName, editedAt, correctionNote) {
  const source = patch && typeof patch === 'object' ? patch : {};
  const allowedStatuses = ['Hadir', 'Menunggu', 'Live', 'Istirahat', 'Selesai', 'Selesai Backup', 'Dibatalkan', 'Sakit', 'Ijin', 'Izin', 'Tidak Hadir', 'Tidak hadir'];
  const selectedHost = state.hosts.find(item => String(item.id) === String(source.hostId || ''));
  const nextStatus = source.status === 'Belum Dimulai' ? 'Hadir' : (allowedStatuses.includes(source.status) ? source.status : attendance.status);
  const createdAt = Object.prototype.hasOwnProperty.call(source, 'createdAt') ? validIsoOrEmpty(source.createdAt, 'Waktu absensi') : attendance.createdAt;
  const liveStartedAt = Object.prototype.hasOwnProperty.call(source, 'liveStartedAt') ? validIsoOrEmpty(source.liveStartedAt, 'Waktu mulai live') : attendance.liveStartedAt;
  const liveEndedAt = Object.prototype.hasOwnProperty.call(source, 'liveEndedAt') ? validIsoOrEmpty(source.liveEndedAt, 'Waktu selesai live') : attendance.liveEndedAt;
  if (liveStartedAt && liveEndedAt && new Date(liveEndedAt).getTime() < new Date(liveStartedAt).getTime()) {
    const error = new Error('Waktu selesai live tidak boleh lebih awal dari waktu mulai live.');
    error.code = 'INVALID_ATTENDANCE_TIME';
    throw error;
  }
  const assignedDurationMinutes = Object.prototype.hasOwnProperty.call(source, 'assignedDurationMinutes')
    ? Math.max(0, Math.round(Number(source.assignedDurationMinutes) || 0))
    : Math.max(0, Number(attendance.assignedDurationMinutes ?? attendance.scheduledMinutes) || 0);
  const durationOverrideProvided = Object.prototype.hasOwnProperty.call(source, 'actualLiveMinutesOverride');
  const actualLiveMinutesOverride = durationOverrideProvided
    ? (source.actualLiveMinutesOverride === '' || source.actualLiveMinutesOverride == null ? '' : Math.max(0, Math.round(Number(source.actualLiveMinutesOverride) || 0)))
    : attendance.actualLiveMinutesOverride;
  let breakHistory = Array.isArray(attendance.breakHistory) ? attendance.breakHistory : [];
  if (Object.prototype.hasOwnProperty.call(source, 'breakHistory')) {
    if (!Array.isArray(source.breakHistory) || source.breakHistory.length > 100) {
      const error = new Error('Riwayat istirahat tidak valid.');
      error.code = 'INVALID_ATTENDANCE_TIME';
      throw error;
    }
    breakHistory = source.breakHistory.map((item, index) => {
      const startedAt = validIsoOrEmpty(item?.startedAt, `Waktu mulai istirahat ${index + 1}`);
      const resumedAt = validIsoOrEmpty(item?.resumedAt || item?.endedAt, `Waktu selesai istirahat ${index + 1}`);
      if (!startedAt || !resumedAt || new Date(resumedAt).getTime() <= new Date(startedAt).getTime()) {
        const error = new Error(`Rentang istirahat ${index + 1} tidak valid.`);
        error.code = 'INVALID_ATTENDANCE_TIME';
        throw error;
      }
      return {
        ...item,
        startedAt,
        resumedAt,
        endedAt:resumedAt,
        durationMinutes:Math.max(0, Math.round((new Date(resumedAt).getTime() - new Date(startedAt).getTime()) / 60000))
      };
    }).sort((a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime());
    for (let index = 1; index < breakHistory.length; index += 1) {
      if (new Date(breakHistory[index].startedAt).getTime() < new Date(breakHistory[index - 1].resumedAt).getTime()) {
        const error = new Error('Waktu istirahat tidak boleh tumpang tindih.');
        error.code = 'INVALID_ATTENDANCE_TIME';
        throw error;
      }
    }
  }
  const gmvOverrideProvided = Object.prototype.hasOwnProperty.call(source, 'actualGmvOverride');
  const ordersOverrideProvided = Object.prototype.hasOwnProperty.call(source, 'actualOrdersOverride');
  const previousSummary = {
    editedAt,
    editor: editorName || 'PIC',
    correctionNote,
    previousStatus: attendance.status,
    previousCreatedAt: attendance.createdAt,
    previousLiveStartedAt: attendance.liveStartedAt || '',
    previousLiveEndedAt: attendance.liveEndedAt || '',
    previousActualLiveMinutes: attendance.actualLiveMinutes || 0,
    previousAssignedDurationMinutes: attendance.assignedDurationMinutes ?? attendance.scheduledMinutes ?? 0,
    previousActualGmv: attendance.actualGmv || 0,
    previousActualOrders: attendance.actualOrders || 0
  };
  const correctedScheduleStart = normalizeScheduleTimeValue(source.scheduleStart);
  const correctedScheduleEnd = normalizeScheduleTimeValue(source.scheduleEnd);
  const corrected = enrichAttendanceRecord({
    ...attendance,
    hostId: selectedHost ? String(selectedHost.id) : attendance.hostId,
    hostName: selectedHost ? String(selectedHost.name || '') : attendance.hostName,
    hostIds: selectedHost ? [String(selectedHost.id)] : attendance.hostIds,
    hostNames: selectedHost ? [String(selectedHost.name || '')] : attendance.hostNames,
    sharedHostIds: selectedHost ? [] : attendance.sharedHostIds,
    scheduleType: selectedHost ? 'individual' : attendance.scheduleType,
    assignmentType: selectedHost ? 'individual' : attendance.assignmentType,
    isTeamSchedule: selectedHost ? false : attendance.isTeamSchedule,
    teamId: selectedHost ? '' : attendance.teamId,
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(source.date || '')) ? String(source.date) : attendance.date,
    status: nextStatus,
    studio: validStudio(state, source.studio) ? source.studio : attendance.studio,
    accountName: Object.prototype.hasOwnProperty.call(source, 'accountName') ? String(source.accountName || '') : attendance.accountName,
    scheduleStart: correctedScheduleStart || attendance.scheduleStart,
    scheduledStart: correctedScheduleStart || attendance.scheduledStart,
    scheduleEnd: correctedScheduleEnd || attendance.scheduleEnd,
    scheduledEnd: correctedScheduleEnd || attendance.scheduledEnd,
    createdAt,
    liveCheckInAt: createdAt,
    liveStartedAt,
    liveEndedAt,
    breakHistory,
    breakDurationMinutes:breakHistory.reduce((sum, item) => sum + Math.max(0, Number(item.durationMinutes) || 0), 0),
    assignedDurationMinutes,
    scheduledMinutes: assignedDurationMinutes,
    actualLiveMinutesOverride,
    actualGmvOverride: gmvOverrideProvided ? (source.actualGmvOverride === '' || source.actualGmvOverride == null ? '' : parseMoneyValue(source.actualGmvOverride)) : attendance.actualGmvOverride,
    actualOrdersOverride: ordersOverrideProvided ? (source.actualOrdersOverride === '' || source.actualOrdersOverride == null ? '' : Math.max(0, Math.trunc(Number(source.actualOrdersOverride) || 0))) : attendance.actualOrdersOverride,
    shareStatus: ['Belum dibagikan', 'Dibagikan'].includes(source.shareStatus) ? source.shareStatus : attendance.shareStatus,
    correctedByPic: true,
    correctedAt: editedAt,
    correctedBy: editorName || 'PIC',
    correctionNote,
    attendanceEditHistory: [...(Array.isArray(attendance.attendanceEditHistory) ? attendance.attendanceEditHistory : []), previousSummary].slice(-50)
  }, state.schedules);
  if (corrected.actualGmvOverride !== '' && corrected.actualGmvOverride != null) corrected.actualGmv = Math.max(0, Number(corrected.actualGmvOverride) || 0);
  if (corrected.actualOrdersOverride !== '' && corrected.actualOrdersOverride != null) corrected.actualOrders = Math.max(0, Math.trunc(Number(corrected.actualOrdersOverride) || 0));
  return corrected;
}

function reconcileAttendanceLiveSession(state, attendance) {
  const existingStudio = studioNames(state).find(studio => state.liveSessions?.[studio]?.attendanceId === attendance.id);
  if (attendance.status !== 'Live') {
    if (existingStudio) state.liveSessions[existingStudio] = { active: false, reserved: false, status: 'Tidak Aktif', accounts: [], segmentBaseline: {}, segmentOrderBaseline: {}, lastSession: state.liveSessions[existingStudio] };
    return;
  }
  const studio = attendance.studio;
  const occupied = state.liveSessions?.[studio];
  if (isStudioOccupied(occupied) && occupied.attendanceId !== attendance.id) {
    const error = new Error(`${studio} sedang digunakan host lain. Status tidak dapat diubah menjadi Live.`);
    error.code = 'STUDIO_OCCUPIED';
    throw error;
  }
  if (existingStudio && existingStudio !== studio) state.liveSessions[existingStudio] = { active: false, reserved: false, status: 'Tidak Aktif', accounts: [], segmentBaseline: {}, segmentOrderBaseline: {}, lastSession: state.liveSessions[existingStudio] };
  const accountIds = Array.isArray(attendance.selectedAccountIds) ? attendance.selectedAccountIds : [];
  const accounts = state.liveAccounts.filter(account => accountIds.includes(String(account.id))).map(account => ({ accountId: String(account.id), accountName: account.name, platform: account.platform, active: true, cumulativeGmv: 0, cumulativeOrders: 0 }));
  const schedule = state.schedules.find(item => item.id === String(attendance.scheduleId || ''));
  const verifiedPresence = verifiedPresenceForAttendance(state, attendance);
  const liveSelfie = String(attendance.selfie || verifiedPresence?.selfie || state.liveSessions?.[studio]?.selfie || '').trim();
  const attendanceType = String(attendance.scheduleType || attendance.assignmentType || schedule?.scheduleType || schedule?.assignmentType || '').trim().toLowerCase();
  const explicitIndividual = ['individual','personal','single','orang'].includes(attendanceType);
  const assignedHostIds = uniqueStringIds([
    ...(Array.isArray(attendance.hostIds) ? attendance.hostIds : []),
    ...(Array.isArray(schedule?.hostIds) ? schedule.hostIds : []),
    attendance.hostId
  ]);
  const teamSchedule = !explicitIndividual && (isTeamSchedule(schedule) || assignedHostIds.length > 1);
  const sessionHostIds = teamSchedule ? assignedHostIds : [String(attendance.hostId || '').trim()].filter(Boolean);
  state.liveSessions[studio] = {
    ...(state.liveSessions[studio] || {}), active: true, reserved: false, status: 'Live', studio,
    hostId: attendance.hostId, hostName: attendance.hostName, scheduleId: attendance.scheduleId, attendanceId: attendance.id,
    hostIds: sessionHostIds,
    sharedHostIds: teamSchedule && sessionHostIds.length > 1 ? sessionHostIds : [],
    scheduleType: teamSchedule && sessionHostIds.length > 1 ? 'team' : 'individual',
    assignmentType: teamSchedule && sessionHostIds.length > 1 ? 'team' : 'individual',
    isTeamSchedule: teamSchedule && sessionHostIds.length > 1,
    teamId: teamSchedule && sessionHostIds.length > 1 ? String(attendance.teamId || schedule?.teamId || schedule?.id || '') : '',
    reportDelegateHostId: teamSchedule && sessionHostIds.length > 1 ? String(attendance.reportDelegateHostId || schedule?.reportDelegateHostId || sessionHostIds[0] || '') : '',
    accountId: accounts[0]?.accountId || attendance.accountId || '', accountName: attendance.accountName || accounts.map(item => item.accountName).join(', '),
    accounts: accounts.length ? accounts : (state.liveSessions[studio]?.accounts || []), selfie: liveSelfie, startAt: attendance.liveStartedAt || new Date().toISOString(),
    scheduledStartAt: attendance.scheduledStartAt || '', lateMinutes: attendance.lateMinutes || 0,
    punctualityStatus: attendance.punctualityStatus || 'Tepat Waktu', actualGmv: attendance.actualGmv || 0, actualOrders: attendance.actualOrders || 0
  };
}

function validateReportValues(state, values, fieldSnapshot) {
  const fields = normalizeReportSettings(
    Array.isArray(fieldSnapshot) && fieldSnapshot.length ? fieldSnapshot : state.reportSettings,
    state.reportSettings
  );
  const safeValues = values && typeof values === 'object' ? values : {};
  for (const field of fields.filter(item => item.source !== 'accountMetric')) {
    const value = safeValues[field.id];
    if (field.required && (value === '' || value == null || (field.type === 'image' && (!Array.isArray(value) ? !String(value || '').trim() : !value.length)))) {
      const error = new Error(`${field.label} wajib diisi.`);
      error.code = 'REPORT_FIELD_REQUIRED';
      throw error;
    }
  }
  return fields;
}

function finalizeLiveReportDraft(state, { draftId = '', reportRequestId = '', report, actorRole = 'Host', actorId = '', actorName = '' } = {}) {
  const normalizedDraftId = String(draftId || '').trim();
  const normalizedRequestId = String(reportRequestId || '').trim();
  const index = (state.liveReportDrafts || []).findIndex(item =>
    (normalizedDraftId && item.id === normalizedDraftId)
    || (normalizedRequestId && item.idempotencyKey === normalizedRequestId)
  );
  if (index < 0) return null;
  const existing = state.liveReportDrafts[index];
  if (existing.hostId && actorId && existing.hostId !== actorId) return null;
  const now = new Date().toISOString();
  state.liveReportDrafts[index] = normalizeLiveReportDraft({
    ...existing,
    status: 'Finalized',
    finalReportId: report?.id || existing.finalReportId || '',
    finalizedAt: now,
    updatedAt: now,
    lastSyncedAt: now,
    updatedBy: actorName || actorRole,
    revision: Math.max(existing.revision || 0, Number(existing.revision) || 0) + 1
  }, index);
  return state.liveReportDrafts[index];
}

function validateHostStudioUpdate(current, incoming, hostId) {
  for (const studio of studioNames(current)) {
    const existing = current.liveSessions?.[studio] || { active: false };
    const proposed = incoming.liveSessions?.[studio];
    if (!proposed || typeof proposed !== 'object') continue;
    const hostOwnsProposed = liveAssignedHostIds(proposed).includes(String(hostId));
    if (!hostOwnsProposed || !isStudioOccupied(proposed)) continue;
    if (isStudioOccupied(existing) && existing.hostId && !liveAssignedHostIds(existing).includes(String(hostId)) && existing.attendanceId !== proposed.attendanceId) {
      const error = new Error(`${studio} sedang digunakan oleh ${existing.hostName || 'host lain'}.`);
      error.code = 'STUDIO_OCCUPIED';
      throw error;
    }
  }

  const occupiedByHost = studioNames(current).filter(studio => {
    const proposed = incoming.liveSessions?.[studio];
    return liveAssignedHostIds(proposed).includes(String(hostId)) && isStudioOccupied(proposed);
  });
  if (occupiedByHost.length > 1) {
    const error = new Error('Satu host tidak dapat mengisi dua studio pada waktu yang sama.');
    error.code = 'MULTIPLE_STUDIOS';
    throw error;
  }
}

function mergeHostUpdate(current, incoming, hostId) {
  validateHostStudioUpdate(current, incoming, hostId);
  const next = normalizeState(current);
  const currentHostPresence = next.presenceRecords.filter(item => item.hostId === hostId);
  const incomingPresence = Array.isArray(incoming.presenceRecords) ? incoming.presenceRecords.filter(item => item.hostId === hostId) : [];
  const officialByDate = new Map(
    currentHostPresence
      .filter(item => item.status !== 'Dibatalkan' && item.date)
      .map(item => [item.date, item])
  );
  for (const record of incomingPresence) {
    if (!record?.date) continue;
    const existing = officialByDate.get(record.date);
    if (!existing) officialByDate.set(record.date, record);
    else if (existing.id === record.id) officialByDate.set(record.date, { ...existing, ...record });
  }
  const cancelledPresence = incomingPresence.filter(item => item.status === 'Dibatalkan');
  next.presenceRecords = dedupePresenceRecords([
    ...next.presenceRecords.filter(item => item.hostId !== hostId),
    ...officialByDate.values(),
    ...cancelledPresence
  ]);

  const incomingAttendance = Array.isArray(incoming.attendance) ? incoming.attendance.filter(item => item.hostId === hostId) : [];
  next.attendance = [
    ...next.attendance.filter(item => item.hostId !== hostId),
    ...incomingAttendance
  ];
  rebuildHandoverQueuesForHost(next, hostId);

  const incomingAbsenceRequests = Array.isArray(incoming.absenceRequests) ? incoming.absenceRequests.filter(item => item.hostId === hostId) : [];
  next.absenceRequests = [
    ...next.absenceRequests.filter(item => item.hostId !== hostId),
    ...incomingAbsenceRequests
  ];

  /* Host tidak pernah menjadi pemilik write untuk liveReports. Report final
     hanya boleh masuk lewat endpoint report khusus yang memvalidasi baseline,
     studio, akun, dan idempotency. Ini mencegah PUT state lama menimpa GMV
     atau metrik Host yang baru saja diterima server. */
  next.liveReports = dedupeReports([...next.liveReports]);

  for (const studio of studioNames(next)) {
    const existing = next.liveSessions[studio] || { active: false };
    const proposed = incoming.liveSessions?.[studio];
    if (!proposed || typeof proposed !== 'object') continue;
    const hostOwnsExisting = liveAssignedHostIds(existing).includes(String(hostId));
    const hostOwnsProposed = liveAssignedHostIds(proposed).includes(String(hostId));
    if (hostOwnsExisting || hostOwnsProposed) next.liveSessions[studio] = proposed;
  }
  return next;
}

function acceptsGzip(req) {
  return String(req?.headers?.['accept-encoding'] || '').split(',').some(entry => {
    const [encoding, ...params] = entry.trim().toLowerCase().split(';');
    if (encoding.trim() !== 'gzip') return false;
    const quality = params.find(param => /^\s*q\s*=/.test(param));
    return !quality || Number(quality.split('=')[1]) > 0;
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  const send = async (code, responseBody) => {
    if (res.destroyed || res.headersSent) return;
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    // Compress large state responses for this request only. Keep the original
    // MySQL acknowledgement boundary. No private response enters the asset cache.
    if (code === 200 && payload?.state && responseBody.length >= 4096) {
      res.appendHeader('Vary', 'Accept-Encoding');
      if (acceptsGzip(res.req)) {
        try {
          responseBody = await gzipAsync(responseBody, { level: 1 });
          headers['Content-Encoding'] = 'gzip';
        } catch { /* fall back to the uncompressed JSON */ }
      }
    }
    if (res.destroyed || res.headersSent) return;
    headers['Content-Length'] = Buffer.byteLength(responseBody);
    res.writeHead(code, headers);
    res.end(responseBody);
  };
  if (mysqlStateStore.isEnabled() && mysqlStateStore.getStatus().pendingWrites > 0) {
    mysqlStateStore.waitForWrites().then(
      () => send(statusCode, body),
      () => send(503, JSON.stringify({
        ok: false,
        code: 'DATABASE_WRITE_FAILED',
        message: 'Data lokal sudah dicadangkan, tetapi MySQL belum mengonfirmasi penyimpanan. Periksa koneksi database lalu coba lagi.'
      }))
    );
    return;
  }
  send(statusCode, body);
}

function sendDownload(res, statusCode, body, contentType, fileName) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const safeName = String(fileName || 'download').replace(/[\r\n"\\]/g, '_');
  res.writeHead(statusCode, {
    'Content-Type': contentType || 'application/octet-stream',
    'Content-Length': buffer.length,
    'Content-Disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    'Cache-Control': 'no-store'
  });
  res.end(buffer);
}

function sendMedia(res, statusCode, body, contentType, fileName, disposition = 'inline') {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const safeName = String(fileName || 'media').replace(/[\r\n"\\]/g, '_');
  res.writeHead(statusCode, {
    'Content-Type': contentType || 'application/octet-stream',
    'Content-Length': buffer.length,
    'Content-Disposition': `${disposition}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    'Cache-Control': 'no-store',
    'Accept-Ranges': 'bytes'
  });
  res.end(buffer);
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      if (size > MAX_BODY_SIZE) return;
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        chunks.length = 0;
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('aborted', () => reject(new Error('UPLOAD_ABORTED')));
    req.on('end', () => {
      if (size > MAX_BODY_SIZE) return;
      try { resolve(JSON.parse(Buffer.concat(chunks, size).toString('utf8') || '{}')); }
      catch { reject(new Error('INVALID_JSON')); }
    });
    req.on('error', reject);
  });
}

function broadcastState(state, source) {
  for (const client of [...sseClients]) {
    try {
      const payload = {
        state: filterStateForRealtime(state, client.session),
        source,
        updatedAt: new Date().toISOString()
      };
      client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }
}

function localIPv4Addresses() {
  const candidates = [];
  let interfaces = {};
  try {
    interfaces = os.networkInterfaces() || {};
  } catch {
    return candidates;
  }
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal || !entry.address) continue;
      let score = 0;
      if (/^192\.168\./.test(entry.address)) score += 100;
      else if (/^10\./.test(entry.address)) score += 90;
      else {
        const match = /^172\.(\d+)\./.exec(entry.address);
        if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) score += 80;
      }
      if (/wi-?fi|wlan|wireless|ethernet|^en\d|^eth\d/i.test(name)) score += 25;
      if (/docker|wsl|virtual|vethernet|vmware|hyper-v|loopback|bridge/i.test(name)) score -= 80;
      candidates.push({ address: entry.address, score, name });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return [...new Set(candidates.map(item => item.address))];
}

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.cer': 'application/pkix-cert'
};

// Only allowlisted static text passes through this cache. Concurrent requests
// share compression work, and replacements invalidate it without a restart.
const compressedAssets = new Map();
function compressedAsset(filePath, stat) {
  const key = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
  const cached = compressedAssets.get(filePath);
  if (cached?.key === key) return cached.promise;
  const promise = fs.promises.readFile(filePath).then(bytes => gzipAsync(bytes, { level: 5 }));
  compressedAssets.set(filePath, { key, promise });
  promise.catch(() => {
    if (compressedAssets.get(filePath)?.promise === promise) compressedAssets.delete(filePath);
  });
  return promise;
}

function serveFile(res, filePath) {
  fs.stat(filePath, async (error, stat) => {
    if (error || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('File tidak ditemukan.');
      return;
    }
    const extension = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': mimeTypes[extension] || 'application/octet-stream' };
    if (['.html', '.js', '.css', '.webmanifest'].includes(extension)) {
      headers['Cache-Control'] = 'no-store, no-cache, max-age=0, must-revalidate';
      headers['CDN-Cache-Control'] = 'no-store';
      headers['Surrogate-Control'] = 'no-store';
      headers.Pragma = 'no-cache';
      headers.Expires = '0';
      res.appendHeader('Vary', 'Accept-Encoding');
      if (stat.size > 1024 && acceptsGzip(res.req)) {
        let bytes;
        try { bytes = await compressedAsset(filePath, stat); }
        catch { /* serve the source below if compression is unavailable */ }
        if (res.destroyed || res.headersSent) return;
        if (bytes) {
          res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': bytes.length });
          res.end(bytes);
          return;
        }
      }
    } else headers['Cache-Control'] = 'public, max-age=3600';
    if (res.destroyed) return;
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  });
}


const INDONESIAN_MONTHS = {
  januari:1, februari:2, maret:3, april:4, mei:5, juni:6,
  juli:7, agustus:8, september:9, oktober:10, november:11, desember:12
};

function normalizeScheduleDateValue(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0,10);
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const serial = Number(raw);
    if (serial > 20000 && serial < 80000) {
      const utc = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000;
      return new Date(utc).toISOString().slice(0,10);
    }
  }
  let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw);
  if (match) return `${match[1]}-${String(match[2]).padStart(2,'0')}-${String(match[3]).padStart(2,'0')}`;
  match = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(raw);
  if (match) return `${match[3]}-${String(match[2]).padStart(2,'0')}-${String(match[1]).padStart(2,'0')}`;
  match = /(\d{1,2})\s+([A-Za-zÀ-ÿ]+)\s+(\d{4})/i.exec(raw);
  if (match) {
    const month = INDONESIAN_MONTHS[String(match[2]).toLowerCase()];
    if (month) return `${match[3]}-${String(month).padStart(2,'0')}-${String(match[1]).padStart(2,'0')}`;
  }
  return '';
}

function normalizeScheduleTimeValue(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const number = Number(raw);
    if (number >= 0 && number < 1) {
      return formatClockSeconds(Math.round(number * 86400));
    }
  }
  const seconds = parseClockSeconds(raw);
  return seconds === null ? '' : formatClockSeconds(seconds);
}

function shiftScheduleTime(time, shiftMinutes = 0) {
  const baseSeconds = parseClockSeconds(time);
  if (baseSeconds === null) return '';
  return formatClockSeconds(baseSeconds + Math.trunc(Number(shiftMinutes) || 0) * 60);
}

function normalizedHostLookup(value) {
  return String(value || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b(?:teh|a|aa|akang|kak|host)\b/gi, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim().toLowerCase();
}

function importedTextTokens(value) {
  const raw = String(value || '').replace(/\r/g, '\n').trim();
  if (!raw) return [];
  return raw
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s*(?:&|\/|,|;|\n|\bdan\b)\s*/i)
    .map(item => item.trim())
    .filter(item => item && !['-', 'off', 'on', 'kosong', 'libur', 'n/a', 'na'].includes(normalizedHostLookup(item)));
}

function importedCellNotes(value) {
  const raw = String(value || '').trim();
  const notes = [];
  const parenthetical = raw.match(/\(([^)]*)\)/g) || [];
  parenthetical.forEach(item => {
    const clean = item.replace(/^\(|\)$/g, '').trim();
    if (clean) notes.push(clean);
  });
  return notes;
}

function importedScheduleMetaCell(value) {
  const normalized = normalizedHostLookup(value);
  return !normalized || normalized === 'pindahan studio' || normalized === 'pindah studio' || normalized === 'jadwal piket' || normalized === 't mall live ba' || normalized === 'tmall live ba' || normalized === 'live ba';
}

function canonicalImportedStudioName(value) {
  const raw = String(value || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const match = raw.match(/\bstudio\s*(\d+)\b/i);
  if (match) return `Studio ${Number(match[1])}`;
  return raw;
}

function importedStudioHeader(value) {
  const raw = String(value || '').replace(/\s+/g, ' ').trim();
  if (!raw || /^waktu$/i.test(raw) || /^(keterangan|catatan|note)$/i.test(raw)) return '';
  return canonicalImportedStudioName(raw);
}

function importedHostNameCandidates(value) {
  return importedTextTokens(value).filter(item => !importedScheduleMetaCell(item));
}

function importedHostDistance(first, second) {
  const a = normalizedHostLookup(first);
  const b = normalizedHostLookup(second);
  if (!a || !b) return 99;
  const matrix = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i += 1) matrix[i][0] = i;
  for (let j = 0; j <= b.length; j += 1) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return matrix[a.length][b.length];
}

function findImportedHost(state, value) {
  const target = normalizedHostLookup(value);
  if (!target || ['-', 'off', 'kosong'].includes(target)) return null;
  const exact = state.hosts.find(host => {
    const candidates = [host.name, host.username, host.email].map(normalizedHostLookup).filter(Boolean);
    return candidates.some(candidate => candidate === target || candidate.endsWith(` ${target}`) || target.endsWith(` ${candidate}`));
  });
  if (exact) return exact;
  if (target.length < 5) return null;
  const fuzzy = state.hosts
    .map(host => ({ host, distance: Math.min(...[host.name, host.username, host.email].map(normalizedHostLookup).filter(Boolean).map(candidate => importedHostDistance(candidate, target))) }))
    .filter(item => Number.isFinite(item.distance) && item.distance <= (target.length >= 7 ? 2 : 1))
    .sort((a, b) => a.distance - b.distance)[0];
  return fuzzy?.host || null;
}

function findImportedHosts(state, value, result) {
  const names = importedHostNameCandidates(value);
  return names.map(name => {
    const host = findImportedHost(state, name);
    if (!host) {
      result.unmatchedHosts.add(name);
      result.importedHostNames.add(name);
    }
    return { name, host };
  });
}

function importedHostAssignment(value, state, result) {
  const raw = String(value || '').trim();
  const resolved = findImportedHosts(state, value, result);
  const hostIds = resolved.map(item => item.host?.id).filter(Boolean);
  const hostNames = resolved.map(item => item.host?.name || item.name).filter(Boolean);
  /* Nama yang digabung di satu sel adalah team secara eksplisit. Ini
     sengaja dideteksi dari isi file, bukan dari pilihan default form, supaya
     "Mila&Bila", "Mila dan Bila", atau "Mila/Bila" tidak pernah terpecah
     menjadi dua sesi individu. */
  const teamHint = /&|\b(?:dan)\b|\/|;|,/i.test(raw) && hostNames.length > 1;
  return { hostIds: [...new Set(hostIds)], hostNames: [...new Set(hostNames)], teamHint };
}

function importedStudioBlockColumns(rows, headerRow, baseColumn) {
  const header = rows[headerRow] || [];
  const nextBlock = header.findIndex((value, index) => index > baseColumn && /^waktu$/i.test(String(value || '').trim()));
  const blockEnd = nextBlock >= 0 ? nextBlock : header.length;
  const columns = [];
  let noteColumn = -1;
  for (let column = baseColumn + 1; column < blockEnd; column += 1) {
    const value = String(header[column] || '').trim();
    if (/^(keterangan|catatan|note)$/i.test(value)) { noteColumn = column; break; }
    const studio = importedStudioHeader(value);
    if (!studio) {
      if (columns.length) break;
      continue;
    }
    columns.push({ column, studio, label: value });
  }
  const lastStudioColumn = columns.length ? columns[columns.length - 1].column : baseColumn;
  return { columns, noteColumn, blockEnd, lastStudioColumn };
}

function importedRowNote(row, block, extraNotes = []) {
  const notes = [...extraNotes];
  const start = block.noteColumn >= 0 ? block.noteColumn : block.lastStudioColumn + 1;
  for (let column = start; column < block.blockEnd; column += 1) {
    const value = String(row?.[column] || '').trim();
    if (!value || importedTimeRange(value)) continue;
    if (importedHostNameCandidates(value).length && !importedScheduleMetaCell(value)) continue;
    notes.push(value);
  }
  return [...new Set(notes.map(item => String(item || '').trim()).filter(Boolean))].join(' · ');
}

function importedTimeRange(value) {
  const raw = String(value || '').trim();
  const parts = raw.split(/[–—-]/).map(normalizeScheduleTimeValue).filter(Boolean);
  return parts.length >= 2 ? { start: parts[0], end: parts[1] } : null;
}

function scheduleImportHeaderMap(row) {
  const aliases = {
    date:['tanggal','date','hari/tanggal'], host:['host','nama host','nama'], studio:['studio','ruangan'],
    start:['mulai','jam mulai','start','start time'], end:['selesai','jam selesai','end','end time'],
    breakStart:['istirahat mulai','break mulai','break start'], breakEnd:['istirahat selesai','break selesai','break end'], note:['keterangan','catatan','note']
  };
  const normalized = row.map(value => String(value || '').trim().toLowerCase());
  const map = {};
  Object.entries(aliases).forEach(([key,names]) => {
    const index = normalized.findIndex(value => names.includes(value));
    if (index >= 0) map[key] = index;
  });
  return map;
}

function parseTabularScheduleRows(rows, state, options, result) {
  const headerIndex = rows.findIndex(row => {
    const map = scheduleImportHeaderMap(row);
    return map.date != null && map.host != null && map.studio != null && (map.start != null || row.some(cell => /^waktu$/i.test(String(cell||'').trim())));
  });
  if (headerIndex < 0) return [];
  const map = scheduleImportHeaderMap(rows[headerIndex]);
  const schedules = [];
  for (const [offset,row] of rows.slice(headerIndex + 1).entries()) {
    const date = normalizeScheduleDateValue(row[map.date]);
    const assignment = importedHostAssignment(row[map.host], state, result);
    const studioText = String(row[map.studio] || '').trim();
    const studio = canonicalImportedStudioName(studioNames(state).find(name => name.toLowerCase() === studioText.toLowerCase()) || studioNames(state).find(name => studioText.toLowerCase().includes(name.toLowerCase())) || studioText);
    let start = normalizeScheduleTimeValue(row[map.start]);
    let end = normalizeScheduleTimeValue(row[map.end]);
    if (!start && map.start != null) {
      const range = importedTimeRange(row[map.start]);
      if (range) ({start,end} = range);
    }
    if (!date || !assignment.hostNames.length || !studio || !start || !end) {
      if (row.some(cell => String(cell||'').trim())) result.skippedRows.push(`Baris ${headerIndex + offset + 2}: tanggal/host/studio/waktu tidak valid.`);
      continue;
    }
    const breakStart = normalizeScheduleTimeValue(row[map.breakStart]);
    const breakEnd = normalizeScheduleTimeValue(row[map.breakEnd]);
    schedules.push({ date, hostId:assignment.hostIds[0] || '', hostIds:assignment.hostIds, hostNames:assignment.hostNames, teamHint: assignment.teamHint === true, primaryHostId:assignment.hostIds[0] || '', reportDelegateHostId:assignment.hostIds[0] || '', studio, start, end, breakMode:breakStart&&breakEnd?'1 kali istirahat':'Tanpa istirahat', breakStart, breakEnd, note:[String(row[map.note]||'').trim(), ...importedCellNotes(row[map.host])].filter(Boolean).join(' · '), source:`Upload Jadwal ${result.fileName}` });
  }
  return schedules;
}

function parseMatrixScheduleRows(rows, state, options, result) {
  const schedules = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] || [];
    for (let col = 0; col < row.length; col += 1) {
      const date = normalizeScheduleDateValue(row[col]);
      if (!date) continue;
      let headerRow = rowIndex + 1;
      while (headerRow < Math.min(rows.length, rowIndex + 4) && !/^waktu$/i.test(String(rows[headerRow]?.[col] || '').trim())) headerRow += 1;
      if (headerRow >= rows.length || !/^waktu$/i.test(String(rows[headerRow]?.[col] || '').trim())) continue;
      const block = importedStudioBlockColumns(rows, headerRow, col);
      if (!block.columns.length) continue;
      block.columns.forEach(item => result.importedStudioNames.add(item.studio));
      for (let dataRow = headerRow + 1; dataRow < rows.length; dataRow += 1) {
        const range = importedTimeRange(rows[dataRow]?.[col]);
        if (!range) break;
        for (const studioColumn of block.columns) {
          const hostValue = rows[dataRow]?.[studioColumn.column];
          const rawHost = String(hostValue || '').trim();
          if (importedScheduleMetaCell(rawHost)) {
            if (rawHost && !/^[-–—]$/.test(rawHost)) result.skippedRows.push(`Sheet ${result.currentSheet || ''} baris ${dataRow + 1}: ${rawHost} disimpan sebagai catatan, bukan host.`.trim());
            continue;
          }
          const assignment = importedHostAssignment(rawHost, state, result);
          if (!assignment.hostNames.length) continue;
          schedules.push({ date, hostId:assignment.hostIds[0] || '', hostIds:assignment.hostIds, hostNames:assignment.hostNames, teamHint: assignment.teamHint === true, primaryHostId:assignment.hostIds[0] || '', reportDelegateHostId:assignment.hostIds[0] || '', studio:studioColumn.studio, studioLabel:studioColumn.label, start:range.start, end:range.end, breakMode:'Tanpa istirahat', breakStart:'', breakEnd:'', note:importedRowNote(rows[dataRow], block, importedCellNotes(rawHost)), source:`Upload Jadwal ${result.fileName}` });
        }
      }
    }
  }
  return schedules;
}

async function fetchScheduleGoogleSheetCsv(sourceUrl) {
  let input;
  try { input = new URL(String(sourceUrl || '')); } catch { throw new Error('Tautan Google Sheets tidak valid.'); }
  if (input.protocol !== 'https:' || input.hostname !== 'docs.google.com') throw new Error('Tautan harus berasal dari https://docs.google.com/spreadsheets.');
  const match = input.pathname.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  if (!match) throw new Error('Format tautan Google Sheets belum dikenali. Salin tautan spreadsheet standar.');
  const gid = input.searchParams.get('gid') || (input.hash.match(/gid=(\d+)/)?.[1] || '0');
  let current = new URL('/spreadsheets/d/' + match[1] + '/export?format=csv&gid=' + encodeURIComponent(gid), 'https://docs.google.com');
  let response = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    response = await fetch(current, { redirect:'manual', signal:AbortSignal.timeout(15000) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Google Sheets tidak mengembalikan file CSV. Pastikan akses berbagi aktif.');
      const next = new URL(location, current);
      if (next.protocol !== 'https:' || !(next.hostname === 'docs.google.com' || next.hostname.endsWith('.googleusercontent.com'))) throw new Error('Tautan unduhan Google Sheets tidak diizinkan.');
      current = next;
      continue;
    }
    break;
  }
  if (!response || !response.ok) throw new Error('Google Sheets tidak dapat dibaca. Aktifkan akses berbagi baca atau unggah CSV/XLSX.');
  const text = await response.text();
  if (!text.trim() || /<html|accounts\.google\.com|sign in/i.test(text.slice(0, 1000))) throw new Error('Google Sheets tidak dapat dibaca dengan akses saat ini. Pastikan spreadsheet dapat dibuka melalui tautan.');
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length > 20 * 1024 * 1024) throw new Error('Data Google Sheets melebihi batas 20 MB.');
  return buffer;
}

function importedPeriodBounds(period, start) {
  const normalizedStart = normalizeScheduleDateValue(start);
  if (!normalizedStart) return null;
  const mode = ['day', 'week', 'month'].includes(String(period || '')) ? String(period) : '';
  if (!mode) return null;
  if (mode === 'day') return { period: mode, start: normalizedStart, end: normalizedStart };
  if (mode === 'week') return { period: mode, start: normalizedStart, end: isoDatePlusDays(normalizedStart, 6) };
  const month = normalizedStart.slice(0, 7);
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return { period: mode, start: `${month}-01`, end: `${month}-${String(lastDay).padStart(2, '0')}` };
}

function applyImportedScheduleType(items, options, result) {
  const explicit = String(options.scheduleType || '').trim().toLowerCase();
  const output = [];
  for (const item of items) {
    const names = [...new Set((Array.isArray(item.hostNames) ? item.hostNames : []).map(value => String(value || '').trim()).filter(Boolean))];
    const ids = [...new Set((Array.isArray(item.hostIds) ? item.hostIds : []).map(value => String(value || '').trim()).filter(Boolean))];
    const requestedTeam = explicit === 'team' || explicit === 'auto' || item.teamHint === true || (!explicit && names.length > 1);
    if (explicit === 'team' && names.length < 2) {
      result.skippedRows.push(`${item.date || 'Baris jadwal'}: jenis team memerlukan minimal 2 Host pada satu jadwal.`);
      continue;
    }
    if (!requestedTeam && names.length > 1) {
      names.forEach((name, index) => {
        const hostId = ids.length === names.length ? ids[index] : '';
        output.push({ ...item, hostNames: [name], hostIds: hostId ? [hostId] : [], hostId, primaryHostId: hostId, reportDelegateHostId: '', scheduleType: 'individual', assignmentType: 'individual', isTeamSchedule: false, teamId: '' });
      });
      continue;
    }
    output.push({ ...item, scheduleType: requestedTeam && names.length > 1 ? 'team' : 'individual', assignmentType: requestedTeam && names.length > 1 ? 'team' : 'individual', isTeamSchedule: requestedTeam && names.length > 1, teamId: requestedTeam && names.length > 1 ? `team-import-${item.date || 'date'}-${item.studio || 'studio'}-${item.start || 'time'}` : '', reportDelegateHostId: requestedTeam && names.length > 1 ? (ids[0] || '') : '', hostIds: ids, hostId: ids[0] || '', primaryHostId: ids[0] || '' });
  }
  return output;
}

function mergeAdjacentImportedSchedules(items) {
  const hostKey = item => [...new Set([...(Array.isArray(item?.hostIds) ? item.hostIds : []), item?.hostId, ...(Array.isArray(item?.hostNames) ? item.hostNames : [])].map(value => String(value || '').trim()).filter(Boolean))].sort().join(',');
  const sorted = [...items].sort((a,b) => `${a.date}|${hostKey(a)}|${a.studio}|${a.start}`.localeCompare(`${b.date}|${hostKey(b)}|${b.studio}|${b.start}`));
  const merged = [];
  for (const item of sorted) {
    const previous = merged[merged.length-1];
    if (previous && previous.date===item.date && hostKey(previous)===hostKey(item) && previous.studio===item.studio && previous.end===item.start && previous.breakMode==='Tanpa istirahat' && item.breakMode==='Tanpa istirahat') {
      previous.end = item.end;
      previous.note = [previous.note,item.note].filter(Boolean).filter((value,index,array)=>array.indexOf(value)===index).join(' · ');
    } else merged.push({...item});
  }
  return merged;
}

function importedScheduleOverlap(first, second) {
  const normalize = item => {
    const start = parseClockSeconds(item.start); let end = parseClockSeconds(item.end);
    if (start === null || end === null) return [0, 0];
    if (end <= start) end += 86400;
    return [start, end];
  };
  const [a,b]=normalize(first), [c,d]=normalize(second); return a<d&&c<b;
}

function scheduleConflictForPic(state, candidate, ignoredId = '') {
  const candidateHostIds = new Set(scheduleAssignedHostIds(candidate));
  return (Array.isArray(state?.schedules) ? state.schedules : []).find(item => {
    if (!item || String(item.id || '') === String(ignoredId || '') || String(item.date || '') !== String(candidate.date || '')) return false;
    if (!importedScheduleOverlap(item, candidate)) return false;
    if (String(item.studio || '') === String(candidate.studio || '')) return true;
    return scheduleAssignedHostIds(item).some(hostId => candidateHostIds.has(hostId));
  }) || null;
}

function scheduleHasActiveUse(state, scheduleId) {
  const id = String(scheduleId || '').trim();
  if (!id) return false;
  const liveUse = Object.values(state?.liveSessions || {}).some(live => String(live?.scheduleId || '') === id && isStudioOccupied(live));
  const attendanceUse = (Array.isArray(state?.attendance) ? state.attendance : [])
    .some(item => String(item?.scheduleId || '') === id && !completedAttendanceStatus(item?.status));
  return liveUse || attendanceUse;
}

function buildPicScheduleRecord(state, body, existing = null, index = 0, actor = 'PIC') {
  const source = body && typeof body === 'object' ? body : {};
  const requestedType = String(source.scheduleType || source.assignmentType || existing?.scheduleType || 'individual').trim().toLowerCase();
  const scheduleType = ['team', 'team-live', 'shared', 'bersama', 'kelompok'].includes(requestedType) ? 'team' : 'individual';
  const hostIds = uniqueStringIds([
    ...(Array.isArray(source.hostIds) ? source.hostIds : []),
    source.hostId,
    source.primaryHostId
  ]);
  if (!hostIds.length) return { error: 'Pilih minimal satu Host untuk jadwal live.' };
  if (scheduleType === 'individual' && hostIds.length !== 1) return { error: 'Jadwal individu hanya boleh memilih satu Host.' };
  if (scheduleType === 'team' && hostIds.length < 2) return { error: 'Jadwal team wajib memilih minimal dua Host.' };
  const activeHostIds = new Set((Array.isArray(state?.hosts) ? state.hosts : [])
    .filter(host => String(host?.accountStatus || 'Aktif') !== 'Nonaktif')
    .map(host => String(host?.id || '').trim())
    .filter(Boolean));
  const invalidHost = hostIds.find(hostId => !activeHostIds.has(hostId));
  if (invalidHost) return { error: 'Ada Host yang tidak aktif atau tidak ditemukan.' };

  const date = normalizeScheduleDateValue(source.date || existing?.date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Tanggal jadwal wajib valid.' };
  const dateCheck = new Date(`${date}T12:00:00Z`);
  if (!Number.isFinite(dateCheck.getTime()) || dateCheck.toISOString().slice(0, 10) !== date) return { error: 'Tanggal jadwal tidak valid.' };
  const start = normalizeScheduleTimeValue(source.start || existing?.start);
  const end = normalizeScheduleTimeValue(source.end || existing?.end);
  if (!start || !end || clockDurationMinutes(start, end) <= 0) return { error: 'Jam mulai dan selesai wajib valid, dengan durasi lebih dari 0 menit.' };
  const breakMode = String(source.breakMode ?? existing?.breakMode ?? 'Tanpa istirahat').trim() || 'Tanpa istirahat';
  const breakStart = breakMode === 'Tanpa istirahat' ? '' : normalizeScheduleTimeValue(source.breakStart || existing?.breakStart);
  const breakEnd = breakMode === 'Tanpa istirahat' ? '' : normalizeScheduleTimeValue(source.breakEnd || existing?.breakEnd);
  if (breakMode !== 'Tanpa istirahat' && (!breakStart || !breakEnd || clockDurationMinutes(breakStart, breakEnd) <= 0)) {
    return { error: 'Jam istirahat wajib valid dan lebih dari 0 menit.' };
  }
  const studio = String(source.studio || existing?.studio || '').trim();
  if (!validStudio(state, studio, true)) return { error: 'Studio tidak ditemukan atau sedang nonaktif.' };

  const id = String(existing?.id || source.id || `schedule-pic-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`).trim();
  const hostNames = hostIds.map(hostId => state.hosts.find(host => String(host?.id || '') === hostId)?.name || '').filter(Boolean);
  const now = new Date().toISOString();
  const isTeam = scheduleType === 'team' && hostIds.length > 1;
  const reportDelegateHostId = isTeam
    ? (hostIds.includes(String(source.reportDelegateHostId || existing?.reportDelegateHostId || ''))
      ? String(source.reportDelegateHostId || existing?.reportDelegateHostId)
      : hostIds[0])
    : '';
  const record = normalizeSchedule({
    ...(existing || {}),
    ...source,
    id,
    date,
    studio,
    start,
    end,
    breakMode,
    breakStart,
    breakEnd,
    hostIds,
    hostNames,
    hostId: hostIds[0],
    primaryHostId: hostIds[0],
    scheduleType: isTeam ? 'team' : 'individual',
    assignmentType: isTeam ? 'team' : 'individual',
    isTeamSchedule: isTeam,
    teamId: isTeam ? String(existing?.teamId || source.teamId || `team-${id}`) : '',
    reportDelegateHostId,
    reportDelegateHostName: state.hosts.find(host => String(host?.id || '') === reportDelegateHostId)?.name || '',
    note: String(source.note ?? existing?.note ?? '').trim().slice(0, 1200),
    source: String(source.source || existing?.source || 'Input PIC').trim() || 'Input PIC',
    createdAt: String(existing?.createdAt || source.createdAt || now),
    createdBy: String(existing?.createdBy || source.createdBy || actor).trim().slice(0, 160),
    updatedAt: now,
    updatedBy: String(actor || 'PIC').trim().slice(0, 160)
  }, index);
  return { record };
}

function parseScheduleImport({ fileName, sheets, sourceType, state, options = {} }) {
  const result={fileName:String(fileName||'jadwal'),sourceType,skippedRows:[],unmatchedHosts:new Set(),importedHostNames:new Set(),importedStudioNames:new Set(),currentSheet:''};
  let imported=[];
  for(const sheet of sheets){
    result.currentSheet = sheet.name;
    const tabular=parseTabularScheduleRows(sheet.rows,state,options,result);
    imported.push(...(tabular.length?tabular:parseMatrixScheduleRows(sheet.rows,state,options,result)));
  }
  if (options.preserveRows !== true) imported=mergeAdjacentImportedSchedules(imported);
  imported=applyImportedScheduleType(imported, options, result);
  const shift=Math.max(-720,Math.min(720,Math.trunc(Number(options.shiftMinutes)||0)));
  imported=imported.map(item=>({
    ...item,
    start:options.overrideStart?normalizeScheduleTimeValue(options.overrideStart):shiftScheduleTime(item.start,shift),
    end:options.overrideEnd?normalizeScheduleTimeValue(options.overrideEnd):shiftScheduleTime(item.end,shift),
    breakStart:item.breakStart?shiftScheduleTime(item.breakStart,shift):'',breakEnd:item.breakEnd?shiftScheduleTime(item.breakEnd,shift):''
  })).filter(item=>item.start&&item.end);
  const bounds = importedPeriodBounds(options.period, options.periodStart || options.anchorDate);
  if (bounds) {
    imported = imported.filter(item => {
      const keep = item.date >= bounds.start && item.date <= bounds.end;
      if (!keep) result.skippedRows.push(`${item.date || 'Tanggal kosong'}: berada di luar periode upload ${bounds.start} sampai ${bounds.end}.`);
      return keep;
    });
    result.period = bounds.period;
    result.periodStart = bounds.start;
    result.periodEnd = bounds.end;
  }
  imported.forEach(item => {
    result.importedStudioNames.add(item.studio);
    (item.hostNames || []).forEach(name => result.importedHostNames.add(name));
  });
  const unmatchedHosts = [...new Map([...result.unmatchedHosts]
    .map(name => [normalizedHostLookup(name), importedHostDisplayName(name)])
    .filter(([key, name]) => key && name)).values()];
  return {...result,unmatchedHosts,importedHostNames:[...result.importedHostNames],importedStudioNames:[...result.importedStudioNames],currentSheet:'',schedules:imported};
}

function importedStableId(prefix, value) {
  return `${prefix}-${crypto.createHash('sha1').update(normalizedHostLookup(value) || String(value || '').trim().toLowerCase()).digest('hex').slice(0, 12)}`;
}

function importedHostDisplayName(value) {
  const raw = String(value || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  return raw.split(' ').map(word => {
    if (/^[A-Z]{2,}$/.test(word)) return `${word.slice(0, 1)}${word.slice(1).toLowerCase()}`;
    return word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase();
  }).join(' ');
}

function ensureImportedHostRecords(state, importedNames, fileName, editorName = 'PIC') {
  const created = [];
  const names = [...new Set((Array.isArray(importedNames) ? importedNames : []).map(importedHostDisplayName).filter(Boolean))];
  for (const name of names) {
    if (findImportedHost(state, name)) continue;
    const base = normalizedHostLookup(name).replace(/\s+/g, '-') || `host-${Date.now()}`;
    const id = importedStableId('host-import', name);
    if (state.hosts.some(item => item.id === id)) continue;
    let username = `${base}.import`;
    let suffix = 2;
    while (state.hosts.some(item => String(item.username || '').toLowerCase() === username.toLowerCase())) username = `${base}${suffix++}.import`;
    const now = new Date().toISOString();
    const record = {
      id,
      name,
      username,
      email: `${base.replace(/-/g, '.')}@import.ciomy.local`,
      phone: '',
      passwordHash: '',
      employment: 'Freelance',
      dailyTarget: 0,
      monthlyTarget: 0,
      dailyHoursTarget: 0,
      accountStatus: 'Nonaktif',
      profilePhoto: '',
      profileUpdatedAt: '',
      importedPlaceholder: true,
      importedFrom: String(fileName || 'Upload Jadwal').slice(0, 180),
      importedBy: String(editorName || 'PIC').slice(0, 120),
      createdAt: now,
      updatedAt: now
    };
    state.hosts.push(record);
    created.push({ id: record.id, name: record.name, username: record.username, status: record.accountStatus });
  }
  return created;
}

function ensureImportedStudioRecords(state, importedNames, fileName, editorName = 'PIC') {
  const created = [];
  const names = [...new Set((Array.isArray(importedNames) ? importedNames : []).map(canonicalImportedStudioName).filter(Boolean))];
  state.studios = normalizeStudios(state.studios, state.liveSessions, state.operationalSettings?.dailyStudioHoursTarget || 23);
  state.liveSessions = state.liveSessions && typeof state.liveSessions === 'object' ? state.liveSessions : {};
  state.handoverQueues = state.handoverQueues && typeof state.handoverQueues === 'object' ? state.handoverQueues : {};
  state.returnRequests = state.returnRequests && typeof state.returnRequests === 'object' ? state.returnRequests : {};
  for (const name of names) {
    const existing = state.studios.find(item => item.name.toLowerCase() === name.toLowerCase());
    if (existing) continue;
    const now = new Date().toISOString();
    const record = {
      id: importedStableId('studio-import', name),
      name,
      status: 'Aktif',
      dailyHoursTarget: Number(state.operationalSettings?.dailyStudioHoursTarget) || 23,
      importedPlaceholder: true,
      importedFrom: String(fileName || 'Upload Jadwal').slice(0, 180),
      importedBy: String(editorName || 'PIC').slice(0, 120),
      createdAt: now,
      updatedAt: now
    };
    state.studios.push(record);
    state.liveSessions[name] = { active: false, reserved: false, status: 'Tidak Aktif', studio: name, accounts: [], segmentBaseline: {}, segmentOrderBaseline: {} };
    state.handoverQueues[name] = [];
    state.returnRequests[name] = null;
    created.push({ id: record.id, name: record.name, status: record.status });
  }
  return created;
}

function bindImportedScheduleHosts(state, schedules) {
  return (Array.isArray(schedules) ? schedules : []).map(item => {
    const names = [...new Set((Array.isArray(item.hostNames) ? item.hostNames : []).map(importedHostDisplayName).filter(Boolean))];
    const ids = names.map(name => findImportedHost(state, name)?.id).filter(Boolean);
    const fallbackIds = Array.isArray(item.hostIds) ? item.hostIds.filter(Boolean) : [];
    const hostIds = [...new Set([...ids, ...fallbackIds])];
    return {
      ...item,
      hostNames: names,
      hostIds,
      hostId: hostIds[0] || String(item.hostId || '').trim(),
      primaryHostId: hostIds[0] || String(item.primaryHostId || '').trim(),
      reportDelegateHostId: hostIds[0] || String(item.reportDelegateHostId || '').trim()
    };
  });
}

function picAttendanceFromManualInput({source,profile,existing=null}) {
  const date=normalizeScheduleDateValue(source.date);
  if(!date) throw new Error('Tanggal absensi PIC tidak valid.');
  const workDayType=source.workDayType==='Hari Libur'?'Hari Libur':'Hari Kerja';
  const clockIn=normalizeScheduleTimeValue(source.clockInTime || source.clockInAt);
  const clockOut=normalizeScheduleTimeValue(source.clockOutTime || source.clockOutAt);
  if(!clockIn) throw new Error('Jam Clock In wajib diisi.');
  const clockInAt=new Date(`${date}T${clockIn}+07:00`).toISOString();
  const clockOutAt=clockOut?new Date(`${date}T${clockOut}+07:00`).toISOString():'';
  const clockInMinutes=Math.floor((parseClockSeconds(clockIn) || 0) / 60);
  const clockOutMinutes=clockOut?Math.floor((parseClockSeconds(clockOut) || 0) / 60):0;
  const lateMinutes=workDayType==='Hari Libur'?0:Math.max(0,clockInMinutes-(7*60+30));
  let overtimeMinutes=0,effectiveClockOutAt='',workedMinutes=0;
  if(clockOut){
    let actualOut=clockOutMinutes; if(actualOut<clockInMinutes)actualOut+=1440;
    workedMinutes=Math.max(0,actualOut-clockInMinutes);
    if(workDayType==='Hari Libur') overtimeMinutes=workedMinutes;
    else if(actualOut>17*60+20) overtimeMinutes=Math.max(0,actualOut-17*60);
    const effectiveMinutes=workDayType==='Hari Libur'?actualOut:(actualOut<=17*60+20?17*60:actualOut);
    const effectiveDate=effectiveMinutes>=1440?new Date(`${date}T00:00:00+07:00`).getTime()+86400000:new Date(`${date}T00:00:00+07:00`).getTime();
    const localMinutes=effectiveMinutes%1440;
    effectiveClockOutAt=new Date(effectiveDate+localMinutes*60000).toISOString();
  }
  const now=new Date().toISOString();
  return normalizePicAttendanceRecord({
    ...(existing||{}),id:existing?.id||`pic-att-${profile.id}-${date}`,picId:profile.id,picName:profile.name,date,workDayType,clockInAt,clockOutAt,effectiveClockOutAt,lateMinutes,overtimeMinutes,workedMinutes,createdAt:existing?.createdAt||now,updatedAt:now
  });
}


function ensurePicQrSetting(state, profile, updatedBy = 'PIC') {
  state.picQrAttendanceSettings = Array.isArray(state.picQrAttendanceSettings) ? state.picQrAttendanceSettings : [];
  let index = state.picQrAttendanceSettings.findIndex(item => item.picId === profile.id);
  if (index < 0) {
    const now = new Date().toISOString();
    const setting = normalizePicQrAttendanceSetting({
      id: `pic-qr-setting-${profile.id}`,
      picId: profile.id,
      picName: profile.name,
      code: crypto.randomBytes(24).toString('hex'),
      enabled: true,
      maxDevices: 1,
      devices: [],
      createdAt: now,
      updatedAt: now,
      updatedBy
    });
    state.picQrAttendanceSettings.push(setting);
    index = state.picQrAttendanceSettings.length - 1;
  } else {
    state.picQrAttendanceSettings[index] = normalizePicQrAttendanceSetting({
      ...state.picQrAttendanceSettings[index],
      picName: profile.name,
      code: state.picQrAttendanceSettings[index].code || crypto.randomBytes(24).toString('hex')
    }, index);
  }
  return { setting: state.picQrAttendanceSettings[index], index };
}

function publicPicQrSummary(state, setting) {
  const profile = (state.picProfiles || []).find(item => item.id === setting.picId) || { id: setting.picId, name: setting.picName || 'PIC', profilePhoto: '' };
  const today = localDateInJakarta();
  const attendance = (state.picAttendance || []).find(item => item.picId === setting.picId && item.date === today) || null;
  return {
    picId: profile.id,
    picName: profile.name,
    profilePhoto: profile.profilePhoto || '',
    enabled: setting.enabled !== false,
    maxDevices: setting.maxDevices,
    boundDevices: setting.devices.length,
    date: today,
    attendance: attendance ? {
      clockInAt: attendance.clockInAt,
      clockOutAt: attendance.clockOutAt,
      effectiveClockOutAt: attendance.effectiveClockOutAt,
      overtimeMinutes: attendance.overtimeMinutes,
      workDayType: attendance.workDayType,
      status: attendance.clockOutAt ? 'Selesai' : 'Clock In'
    } : null,
    nextAction: !attendance ? 'clock-in' : attendance.clockOutAt ? 'completed' : 'clock-out'
  };
}

function createPicClockInRecord(state, profile, { forceHoliday = false, now = new Date() } = {}) {
  const clock = jakartaClockParts(now);
  const existing = (state.picAttendance || []).find(item => item.picId === profile.id && item.date === clock.date);
  if (existing) {
    const error = new Error('Clock in hari ini sudah tercatat.');
    error.code = 'PIC_CLOCK_ALREADY_EXISTS';
    error.record = existing;
    throw error;
  }
  const dateObj = new Date(`${clock.date}T12:00:00+07:00`);
  const holiday = Boolean(forceHoliday) || [0, 6].includes(dateObj.getDay());
  const lateMinutes = holiday ? 0 : Math.max(0, clock.minutes - (7 * 60 + 30));
  const nowIso = now.toISOString();
  const record = normalizePicAttendanceRecord({
    id: `pic-att-${profile.id}-${clock.date}`,
    picId: profile.id,
    picName: profile.name || 'PIC',
    date: clock.date,
    workDayType: holiday ? 'Hari Libur' : 'Hari Kerja',
    clockInAt: nowIso,
    lateMinutes,
    status: 'Clock In',
    createdAt: nowIso,
    updatedAt: nowIso
  });
  state.picAttendance.push(record);
  return record;
}

function completePicClockOutRecord(state, profile, { now = new Date() } = {}) {
  const clock = jakartaClockParts(now);
  const index = (state.picAttendance || []).findIndex(item => item.picId === profile.id && item.date === clock.date);
  if (index < 0) {
    const error = new Error('Clock in hari ini belum dilakukan.');
    error.code = 'PIC_CLOCK_IN_REQUIRED';
    throw error;
  }
  const current = state.picAttendance[index];
  if (current.clockOutAt) {
    const error = new Error('Clock out hari ini sudah tercatat.');
    error.code = 'PIC_CLOCK_OUT_EXISTS';
    error.record = current;
    throw error;
  }
  const nowIso = now.toISOString();
  const inMs = new Date(current.clockInAt).getTime();
  const outMs = now.getTime();
  const actualWorked = Math.max(0, Math.floor((outMs - inMs) / 60000));
  const isHoliday = current.workDayType === 'Hari Libur';
  const overtimeMinutes = isHoliday ? actualWorked : (clock.minutes > 17 * 60 + 20 ? Math.max(0, clock.minutes - 17 * 60) : 0);
  const effectiveClockOutAt = (!isHoliday && clock.minutes <= 17 * 60 + 20) ? `${clock.date}T10:00:00.000Z` : nowIso;
  const record = normalizePicAttendanceRecord({
    ...current,
    clockOutAt: nowIso,
    effectiveClockOutAt,
    overtimeMinutes,
    workedMinutes: isHoliday ? actualWorked : Math.max(0, (17 * 60) - (7 * 60 + 30)),
    status: 'Selesai',
    updatedAt: nowIso
  }, index);
  state.picAttendance[index] = record;
  return record;
}

function findLiveAccount(state, accountId) {
  return (state.liveAccounts || []).find(item => String(item.id) === String(accountId));
}


function isoDatePlusDays(dateString, days) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(dateString || '')) ? new Date(`${dateString}T12:00:00Z`) : new Date();
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return date.toISOString().slice(0, 10);
}

function isoDatePlusMonths(dateString, months) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString || ''));
  if (!match) return '';
  const totalMonth = Number(match[1]) * 12 + Number(match[2]) - 1 + Math.trunc(Number(months) || 0);
  const year = Math.floor(totalMonth / 12);
  const month = ((totalMonth % 12) + 12) % 12 + 1;
  const day = Math.min(Number(match[3]), new Date(Date.UTC(year, month, 0)).getUTCDate());
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dateRangeInclusive(start, end) {
  const values = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(end || '')) || start > end) return values;
  let current = start;
  while (current <= end && values.length < 5000) { values.push(current); current = isoDatePlusDays(current, 1); }
  return values;
}

function hostOperationalOnDateServer(state, hostId, date) {
  const hasRecordedAbsence = (state.absenceRequests || []).some(item => item.hostId === hostId && item.date === date && item.status !== 'Dibatalkan');
  const hasActualActivity = (state.attendance || []).some(item => item.hostId === hostId && item.date === date && item.status !== 'Dibatalkan')
    || (state.liveReports || []).some(item => item.date === date && reportAssignedHostIds(item).includes(String(hostId)))
    || (state.presenceRecords || []).some(item => item.hostId === hostId && item.date === date && item.status !== 'Dibatalkan');
  if (hasRecordedAbsence && !hasActualActivity) return false;
  return (state.schedules || []).some(item => item.date === date && scheduleIncludesHost(item, hostId))
    || hasActualActivity;
}

function hostDailyActualServer(state, hostId, date) {
  const attendance = (state.attendance || []).filter(item => item.hostId === hostId && item.date === date && item.status !== 'Dibatalkan');
  const reports = (state.liveReports || []).filter(item => item.date === date && reportAssignedHostIds(item).includes(String(hostId)));
  const reportActualGmv = reports.reduce((sum, item) => {
    const ids = reportAssignedHostIds(item);
    const divisor = String(item.scheduleType || item.assignmentType || '').toLowerCase() === 'team' && ids.length > 1 ? ids.length : 1;
    if (divisor <= 1) return sum + reportContributionGmv(item);
    return sum + splitIntegerGmv(reportContributionGmv(item), ids.indexOf(String(hostId)), divisor);
  }, 0);
  const reportLiveMinutes = reports.reduce((sum, item) => {
    const minutes = reportDateDurationMinutesServer(item);
    const ids = reportAssignedHostIds(item);
    const divisor = String(item.scheduleType || item.assignmentType || '').toLowerCase() === 'team' && ids.length > 1 ? ids.length : 1;
    return sum + minutes / divisor;
  }, 0);
  const attendanceGmv = attendance.reduce((sum, item) => sum + Math.max(0, Number(item.actualGmv) || 0), 0);
  const actualGmv = reports.length ? reportActualGmv : attendanceGmv;
  const attendanceMinutes = attendance.reduce((sum, item) => {
    if (Number.isFinite(Number(item.liveMinutes))) return sum + Math.max(0, Number(item.liveMinutes));
    if (Number.isFinite(Number(item.actualLiveMinutes))) return sum + Math.max(0, Number(item.actualLiveMinutes));
    if (item.liveStartedAt && item.liveEndedAt) return sum + Math.max(0, Math.floor((new Date(item.liveEndedAt).getTime() - new Date(item.liveStartedAt).getTime()) / 60000));
    return sum;
  }, 0);
  return { actualGmv, liveMinutes: reports.length ? reportLiveMinutes : attendanceMinutes };
}

const freelanceTargetProjectionCacheServer = new WeakMap();

function freelanceTargetMonthProjectionServer(state, month, settingsValue = state?.targets?.freelanceAutoSettings) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) return { month: '', rows: [], dates: [] };
  const settings = freelanceTargetEngine.normalizeSettings(settingsValue);
  const asOfDate = localDateInJakarta();
  let cache = freelanceTargetProjectionCacheServer.get(state);
  if (!cache) { cache = new Map(); freelanceTargetProjectionCacheServer.set(state, cache); }
  const key = `${month}|${JSON.stringify(settings)}|${asOfDate}`;
  const cached = cache.get(key);
  if (cached
    && cached.hosts === state.hosts
    && cached.schedules === state.schedules
    && cached.liveReports === state.liveReports
    && cached.attendance === state.attendance
    && cached.liveSessions === state.liveSessions
    && cached.targets === state.targets) return cached.value;

  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const actuals = {};
  const addActual = (date, hostId, value) => {
    const day = String(date || '').slice(0, 10);
    const id = String(hostId || '').trim();
    if (!day.startsWith(month) || !id) return;
    if (!actuals[day]) actuals[day] = {};
    actuals[day][id] = Math.max(0, Math.round(Number(value) || 0));
  };
  for (let day = 1; day <= days; day += 1) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const liveByHost = new Map();
    Object.values(state.liveSessions || {}).forEach(live => {
      if (live?.active !== true) return;
      const hostIds = liveAssignedHostIds(live);
      if (!hostIds.length) return;
      const attendance = (state.attendance || []).find(item => String(item?.id || '') === String(live?.attendanceId || ''));
      const schedule = (state.schedules || []).find(item => String(item?.id || '') === String(live?.scheduleId || ''));
      const liveDate = String(live?.date || attendance?.date || schedule?.date || asOfDate).slice(0, 10);
      if (liveDate !== date) return;
      const baseline = live?.segmentBaseline && typeof live.segmentBaseline === 'object' ? live.segmentBaseline : {};
      const total = (Array.isArray(live?.accounts) ? live.accounts : []).filter(account => account?.active !== false)
        .reduce((sum, account) => {
          const accountId = String(account?.accountId || account?.id || '');
          return sum + Math.max(0, Number(account?.cumulativeGmv || 0) - Number(baseline[accountId] || 0));
        }, 0);
      hostIds.forEach((hostId, index) => {
        const amount = hostIds.length > 1 ? splitIntegerGmv(total, index, hostIds.length) : Math.round(total);
        liveByHost.set(hostId, (liveByHost.get(hostId) || 0) + amount);
      });
    });
    (state.hosts || []).forEach(host => {
      if (!String(host?.employment || '').toLocaleLowerCase('id-ID').includes('freelance')) return;
      const hostId = String(host.id || '');
      const actual = hostDailyActualServer(state, hostId, date).actualGmv;
      const hasReport = (state.liveReports || []).some(report => String(report?.date || '').slice(0, 10) === date && reportAssignedHostIds(report).includes(hostId));
      const liveGmv = liveByHost.get(hostId) || 0;
      const amount = hasReport ? actual + liveGmv : liveGmv > 0 ? Math.max(actual, liveGmv) : actual;
      addActual(date, hostId, amount);
    });
  }
  const value = freelanceTargetEngine.computeMonthTargets({
    ...state,
    freelanceActualGmvByHostDate: actuals,
    freelanceTargetAsOfDate: asOfDate
  }, month, settings);
  cache.set(key, {
    hosts: state.hosts, schedules: state.schedules, liveReports: state.liveReports,
    attendance: state.attendance, liveSessions: state.liveSessions, targets: state.targets, value
  });
  return value;
}

function reportDateDurationMinutesServer(report) {
  const explicit = Number(report?.actualDurationMinutes ?? report?.durationMinutes ?? report?.liveMinutes);
  if (Number.isFinite(explicit) && explicit >= 0 && (report?.actualDurationMinutes != null || report?.durationMinutes != null || report?.liveMinutes != null)) {
    return Math.max(0, Math.round(explicit));
  }
  const started = new Date(report?.segmentStartedAt || report?.startAt || '').getTime();
  const ended = new Date(report?.segmentEndedAt || report?.endAt || '').getTime();
  return Number.isFinite(started) && Number.isFinite(ended) && ended >= started ? Math.floor((ended - started) / 60000) : 0;
}

function hostMonthlyOvertimeSummaryServer(state, hostId, month) {
  const host = (state.hosts || []).find(item => item.id === String(hostId));
  if (!host || !/^\d{4}-\d{2}$/.test(String(month || ''))) return null;
  const [year, monthNumber] = String(month).split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const dates = dateRangeInclusive(`${month}-01`, `${month}-${String(lastDay).padStart(2, '0')}`);
  const details = dates.map(date => {
    const target = targetForHostOnDateServer(state, host, date);
    const eligible = hostOperationalOnDateServer(state, host.id, date);
    const actual = hostDailyActualServer(state, host.id, date);
    const actualGmv = target.gmvMode === 'automatic' ? target.actualGmv : actual.actualGmv;
    const reports = (state.liveReports || []).filter(item => item.date === date && reportAssignedHostIds(item).includes(host.id));
    const targetGmv = eligible ? target.gmv : 0;
    const targetMinutes = eligible ? target.durationMinutes : 0;
    return {
      date,
      eligible,
      targetGmv,
      targetMinutes,
      carryInGmv: Math.max(0, Math.round(Number(target.carryInGmv) || 0)),
      performanceAdjustmentGmv: Math.round(Number(target.performanceAdjustmentGmv) || 0),
      actualGmv: Math.max(0, Math.round(actualGmv)),
      actualMinutes: Math.max(0, Math.round(actual.liveMinutes)),
      overtimeGmv: Math.max(0, Math.round(actualGmv - targetGmv)),
      overtimeMinutes: Math.max(0, Math.round(actual.liveMinutes - targetMinutes)),
      shortfallGmv: Math.max(0, Math.round(targetGmv - actualGmv)),
      shortfallMinutes: Math.max(0, Math.round(targetMinutes - actual.liveMinutes)),
      sourceTypes: [...new Set(reports.map(item => String(item.scheduleType || item.assignmentType || '').toLowerCase() === 'team' ? 'team' : 'individual'))]
    };
  });
  const eligibleRows = details.filter(item => item.eligible);
  const autoFreelanceTarget = state.targets?.hostTargetMode === 'automatic' && String(host.employment || '').toLocaleLowerCase('id-ID').includes('freelance');
  const automaticMonthRow = autoFreelanceTarget
    ? freelanceTargetMonthProjectionServer(state, month, state.targets.freelanceAutoSettings).rows.find(item => String(item.hostId) === String(host.id))
    : null;
  const targetDurationMinutes = autoFreelanceTarget
    ? Math.max(0, Math.round(Number(automaticMonthRow?.durationMinutes) || 0))
    : eligibleRows.reduce((sum, item) => sum + item.targetMinutes, 0);
  const actualDurationMinutes = details.reduce((sum, item) => sum + item.actualMinutes, 0);
  const targetGmvByDay = eligibleRows.reduce((sum, item) => sum + item.targetGmv, 0);
  const monthlyTargetGmv = autoFreelanceTarget
    ? Math.max(0, Math.round(Number(automaticMonthRow?.targetGmv) || 0))
    : (parseMoneyValue(host.monthlyTarget) || targetGmvByDay);
  const actualGmv = autoFreelanceTarget
    ? Math.max(0, Math.round(Number(automaticMonthRow?.actualGmv) || 0))
    : details.reduce((sum, item) => sum + item.actualGmv, 0);
  const rawOvertimeMinutes = Math.max(0, actualDurationMinutes - targetDurationMinutes);
  const rawOvertimeGmv = Math.max(0, actualGmv - monthlyTargetGmv);
  const durationShortfallMinutes = Math.max(0, targetDurationMinutes - actualDurationMinutes);
  const gmvShortfall = Math.max(0, monthlyTargetGmv - actualGmv);
  const monthEnd = `${month}-${String(lastDay).padStart(2, '0')}`;
  const finalized = localDateInJakarta() > monthEnd;
  return {
    hostId: host.id,
    hostName: host.name,
    month: String(month),
    finalized,
    status: finalized ? 'Final · bulan ditutup' : 'Ditahan sampai akhir bulan',
    targetDurationMinutes,
    actualDurationMinutes,
    rawOvertimeMinutes,
    durationShortfallMinutes,
    overtimeMinutes: finalized ? rawOvertimeMinutes : 0,
    estimatedOvertimeMinutes: rawOvertimeMinutes,
    targetGmv: monthlyTargetGmv,
    actualGmv,
    remainingGmv: Math.max(0, monthlyTargetGmv - actualGmv),
    nextTargetDate: String(automaticMonthRow?.nextTargetDate || ''),
    nextTargetGmv: Math.max(0, Math.round(Number(automaticMonthRow?.nextTargetGmv) || 0)),
    carriedDebtGmv: Math.max(0, Math.round(Number(automaticMonthRow?.carriedDebtGmv) || 0)),
    rawOvertimeGmv,
    gmvShortfall,
    overtimeGmv: finalized ? rawOvertimeGmv : 0,
    estimatedOvertimeGmv: rawOvertimeGmv,
    details: details.filter(item => item.eligible || item.actualGmv > 0 || item.actualMinutes > 0)
  };
}

function hostMonthlyOvertimeSummariesServer(state, month = localDateInJakarta().slice(0, 7), hostIds = null) {
  const selected = Array.isArray(hostIds) && hostIds.length ? hostIds : (state.hosts || []).map(host => host.id);
  return Object.fromEntries(selected.map(hostId => [String(hostId), hostMonthlyOvertimeSummaryServer(state, hostId, month)]).filter(([, summary]) => summary));
}

function hostEffectiveTargetForDateServer(state, hostId, targetDate) {
  const host = (state.hosts || []).find(item => item.id === hostId);
  if (!host || !/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate || ''))) return { effectiveGmvTarget: 0, effectiveDurationTargetMinutes: 0, carryInGmv: 0, carryInDurationMinutes: 0 };
  // V19.10: carry-over tidak menyeberangi batas bulan. Setiap bulan dimulai
  // dari target dasar agar hutang bulan lama tidak terbawa ke bulan baru.
  const startDate = `${targetDate.slice(0, 7)}-01`;
  const rows = dateRangeInclusive(startDate, targetDate).map(date => {
    const actual = hostDailyActualServer(state, hostId, date);
    return { date, eligible: hostOperationalOnDateServer(state, hostId, date), actualGmv: actual.actualGmv, actualDurationMinutes: actual.liveMinutes };
  });
  /* Carry-over memakai target weekday masing-masing tanggal.  Dengan begitu
     target Senin yang berbeda dari target Selasa tetap dihitung benar tanpa
     mengubah kontrak carry-over lama untuk Host yang masih memakai target
     dasar tunggal. */
  let carryGmv = 0;
  let carryDurationMinutes = 0;
  const freelanceUsesSameDateDistribution = state.targets?.hostTargetMode === 'automatic' && String(host.employment || '').toLocaleLowerCase('id-ID').includes('freelance');
  const computed = rows.map(source => {
    const target = targetForHostOnDateServer(state, host, source.date);
    const eligible = Boolean(source.eligible);
    const actualGmv = freelanceUsesSameDateDistribution ? target.actualGmv : source.actualGmv;
    const carryInGmv = eligible ? (freelanceUsesSameDateDistribution ? Math.max(0, Math.round(Number(target.carryInGmv) || 0)) : carryGmv) : 0;
    const carryInDurationMinutes = eligible && !freelanceUsesSameDateDistribution ? carryDurationMinutes : 0;
    const effectiveGmvTarget = eligible ? (freelanceUsesSameDateDistribution ? target.gmv : target.gmv + carryInGmv) : 0;
    const effectiveDurationTargetMinutes = eligible ? target.durationMinutes + carryInDurationMinutes : 0;
    const currentGmvGap = eligible ? Math.max(0, effectiveGmvTarget - actualGmv) : 0;
    const currentDurationGapMinutes = eligible ? Math.max(0, effectiveDurationTargetMinutes - source.actualDurationMinutes) : 0;
    const isCompleted = eligible && source.date < targetDate;
    if (freelanceUsesSameDateDistribution) {
      carryGmv = 0;
      carryDurationMinutes = 0;
    } else if (isCompleted) {
      carryGmv = currentGmvGap;
      carryDurationMinutes = currentDurationGapMinutes;
    } else if (eligible) {
      carryGmv = 0;
      carryDurationMinutes = 0;
    }
    return {
      ...source,
      actualGmv,
      baseGmv: target.gmv,
      baseDurationMinutes: target.durationMinutes,
      carryInGmv,
      carryInDurationMinutes,
      effectiveGmvTarget,
      effectiveDurationTargetMinutes,
      currentGmvGap,
      currentDurationGapMinutes,
      isCompleted
    };
  });
  return computed.find(item => item.date === targetDate) || { effectiveGmvTarget: Math.max(0, Number(host.dailyTarget) || 0), effectiveDurationTargetMinutes: Math.max(0, Number(host.dailyHoursTarget) || 0) * 60, carryInGmv: 0, carryInDurationMinutes: 0 };
}

function rupiahPlain(value) { return `Rp${Math.round(Number(value) || 0).toLocaleString('id-ID')}`; }
function durationPlain(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(total / 60), m = total % 60;
  return `${h} jam${m ? ` ${m} menit` : ''}`;
}

function reminderScheduleSummary(state, hostId, date) {
  const rows = (state.schedules || []).filter(item => item.date === date && scheduleIncludesHost(item, hostId)).sort((a,b) => String(a.start || '').localeCompare(String(b.start || '')));
  return rows.map((item, index) => `${index + 1}. ${item.start || '--:--'}–${item.end || '--:--'} · ${item.studio || '-'}${item.note ? ` · ${item.note}` : ''}`).join('\n');
}

function reminderCampaignSummary(state, date) {
  const events = (state.campaignEvents || []).filter(item => item.date === date).sort((a,b) => String(a.startTime || '').localeCompare(String(b.startTime || '')));
  return events.length ? events.map(item => `${item.title}${item.startTime ? ` (${item.startTime}${item.endTime ? `–${item.endTime}` : ''})` : ''}`).join('; ') : 'Tidak ada campaign khusus.';
}

function reminderLongDate(date) {
  try {
    return new Date(`${date}T12:00:00+07:00`).toLocaleDateString('id-ID', { weekday:'long', day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Jakarta' });
  } catch { return String(date || ''); }
}

function emailHtmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

function reminderAccountsForSchedules(state, schedules) {
  const studios = [...new Set((schedules || []).map(item => item.studio).filter(Boolean))];
  const rows = (state.liveAccounts || []).filter(item => item.status !== 'Nonaktif' && studios.includes(item.studio));
  return [...new Set(rows.map(item => `${item.name}${item.platform ? ` (${item.platform})` : ''}`))];
}

function renderScheduleReminderTemplate(template, context) {
  return String(template || '').replace(/\{([a-z_]+)\}/gi, (match, key) => Object.prototype.hasOwnProperty.call(context, key.toLowerCase()) ? String(context[key.toLowerCase()]) : match);
}

function renderReminderHtmlEmail({ host, date, schedules, accounts, target, campaign, messageText }) {
  const logoCid = 'ciomy-logo';
  const rows = schedules.map((item,index) => {
    const studioAccounts = (accounts.byStudio[item.studio] || []).join(', ') || 'Mengikuti akun aktif studio';
    return `<tr><td style="padding:14px 0;border-bottom:1px solid #f0e5e5;vertical-align:top;width:34px"><div style="width:26px;height:26px;border-radius:8px;background:#fff0f0;color:#b80a11;text-align:center;line-height:26px;font-size:12px;font-weight:800">${index+1}</div></td><td style="padding:14px 0;border-bottom:1px solid #f0e5e5;vertical-align:top"><div style="font-size:15px;font-weight:800;color:#20242c">${emailHtmlEscape(item.start || '--:--')}–${emailHtmlEscape(item.end || '--:--')} WIB</div><div style="margin-top:4px;font-size:12px;color:#696f79;line-height:1.5">${emailHtmlEscape(item.studio || '-')} · ${emailHtmlEscape(studioAccounts)}</div>${item.note ? `<div style="margin-top:5px;font-size:11px;color:#9a6b14">Catatan: ${emailHtmlEscape(item.note)}</div>` : ''}</td></tr>`;
  }).join('');
  const bodyHtml = emailHtmlEscape(messageText).replace(/\r?\n/g,'<br>');
  const carryGmv = Math.max(0, Number(target.carryInGmv) || 0);
  const carryMinutes = Math.max(0, Number(target.carryInDurationMinutes) || 0);
  const targetNote = (carryGmv || carryMinutes)
    ? `Sudah termasuk carry-over ${carryGmv ? rupiahPlain(carryGmv) : 'Rp0'} dan ${durationPlain(carryMinutes)} dari gap sebelumnya.`
    : 'Tidak ada carry-over gap dari hari operasional sebelumnya.';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#f5f3f3;font-family:Arial,Helvetica,sans-serif;color:#252832"><div style="display:none;max-height:0;overflow:hidden;opacity:0">Pengingat jadwal live ${emailHtmlEscape(host.name)} untuk ${emailHtmlEscape(reminderLongDate(date))}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f5f3f3"><tr><td align="center" style="padding:28px 12px"><table role="presentation" width="620" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:620px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #eadede"><tr><td style="padding:26px 28px;background:#bf0a0f"><table role="presentation" width="100%"><tr><td style="vertical-align:middle"><img src="cid:${logoCid}" alt="Ciomy" width="130" style="display:block;width:130px;max-width:42%;height:auto;border:0"></td><td align="right" style="vertical-align:middle"><span style="display:inline-block;background:#ffcc29;color:#7b090d;border-radius:999px;padding:8px 12px;font-size:11px;font-weight:900;letter-spacing:.08em">● LIVE REMINDER</span></td></tr></table><div style="margin-top:22px;color:#fff;font-size:12px;font-weight:700;letter-spacing:.08em">JADWAL LIVE BESOK</div><div style="margin-top:7px;color:#fff;font-size:28px;line-height:1.15;font-weight:900">Halo, ${emailHtmlEscape(host.name)}</div><div style="margin-top:7px;color:#ffd9da;font-size:13px;line-height:1.5">${emailHtmlEscape(reminderLongDate(date))}</div></td></tr><tr><td style="padding:26px 28px"><div style="font-size:13px;color:#60656f;line-height:1.75">${bodyHtml}</div><div style="height:22px"></div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #eee4e4;border-radius:14px"><tr><td style="padding:17px 18px 4px"><div style="font-size:11px;color:#a20b11;font-weight:900;letter-spacing:.08em">DETAIL JADWAL</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${rows}</table></td></tr></table><div style="height:14px"></div><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td width="49%" style="padding:16px;border-radius:14px;background:#fff7f7;vertical-align:top"><div style="font-size:10px;color:#8b6f70;font-weight:800">TARGET GMV EFEKTIF</div><div style="margin-top:6px;font-size:20px;color:#b70a11;font-weight:900">${emailHtmlEscape(rupiahPlain(target.effectiveGmvTarget))}</div></td><td width="2%"></td><td width="49%" style="padding:16px;border-radius:14px;background:#fffbea;vertical-align:top"><div style="font-size:10px;color:#80724b;font-weight:800">TARGET DURASI EFEKTIF</div><div style="margin-top:6px;font-size:20px;color:#725d0a;font-weight:900">${emailHtmlEscape(durationPlain(target.effectiveDurationTargetMinutes))}</div></td></tr></table><div style="margin-top:9px;font-size:11px;color:#81858d;line-height:1.55">${emailHtmlEscape(targetNote)}</div><div style="height:14px"></div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8f9fb;border-radius:14px"><tr><td style="padding:17px 18px"><div style="font-size:10px;color:#737985;font-weight:900;letter-spacing:.08em">CAMPAIGN / PROGRAM</div><div style="margin-top:6px;font-size:13px;color:#252832;font-weight:700;line-height:1.55">${emailHtmlEscape(campaign)}</div></td></tr></table><div style="height:14px"></div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3faf6;border:1px solid #dcefe4;border-radius:14px"><tr><td style="padding:16px 18px"><div style="font-size:11px;color:#197348;font-weight:900">CHECKLIST SEBELUM LIVE</div><div style="margin-top:7px;font-size:12px;line-height:1.7;color:#50645a">✓ Hadir sebelum sesi dimulai &nbsp; ✓ Isi absensi &nbsp; ✓ Pastikan studio/akun benar &nbsp; ✓ Isi report setelah live selesai</div></td></tr></table></td></tr><tr><td style="padding:18px 28px;background:#25282f;color:#bfc3ca;font-size:10px;line-height:1.6">Email ini dikirim otomatis oleh <b style="color:#fff">Ciomy Live Operations</b> berdasarkan Jadwal Host yang tersimpan di dashboard. Jika jadwal berubah, konfirmasi ke PIC Live Streaming.</td></tr></table></td></tr></table></body></html>`;
}

function buildScheduleReminderMessage(state, hostId, date, settingsInput) {
  const settings = normalizeScheduleReminderSettings(settingsInput || state.scheduleReminderSettings);
  const host = (state.hosts || []).find(item => item.id === hostId);
  if (!host) throw new Error('Host untuk reminder tidak ditemukan.');
  const schedules = (state.schedules || []).filter(item => item.date === date && scheduleIncludesHost(item, hostId)).sort((a,b) => String(a.start || '').localeCompare(String(b.start || '')));
  if (!schedules.length) throw new Error('Host terpilih tidak memiliki jadwal pada tanggal reminder.');
  const target = hostEffectiveTargetForDateServer(state, hostId, date);
  const accountRows = reminderAccountsForSchedules(state, schedules);
  const accountNames = accountRows.length ? accountRows : ['Mengikuti akun aktif pada studio'];
  const byStudio = {};
  for (const schedule of schedules) {
    const items = (state.liveAccounts || []).filter(item => item.status !== 'Nonaktif' && item.studio === schedule.studio).map(item => `${item.name}${item.platform ? ` (${item.platform})` : ''}`);
    byStudio[schedule.studio] = [...new Set(items)];
  }
  const campaign = reminderCampaignSummary(state, date);
  const summary = reminderScheduleSummary(state, hostId, date);
  const context = {
    nama: host.name,
    tanggal: date.split('-').reverse().join('/'),
    tanggal_lengkap: reminderLongDate(date),
    jadwal: summary || 'Belum ada rincian sesi.',
    studio: [...new Set(schedules.map(item => item.studio).filter(Boolean))].join(', ') || '-',
    jam: schedules.map(item => `${item.start}-${item.end} WIB`).join(', '),
    akun: accountNames.join(', '),
    target_gmv: rupiahPlain(target.effectiveGmvTarget),
    target_durasi: durationPlain(target.effectiveDurationTargetMinutes),
    carry_gmv: rupiahPlain(target.carryInGmv),
    carry_durasi: durationPlain(target.carryInDurationMinutes),
    campaign
  };
  const subject = renderScheduleReminderTemplate(settings.subjectTemplate, context);
  const text = renderScheduleReminderTemplate(settings.bodyTemplate, context);
  const whatsappText = renderScheduleReminderTemplate(settings.whatsappBodyTemplate || settings.bodyTemplate, context);
  const html = renderReminderHtmlEmail({ host, date, schedules, accounts:{ all:accountNames, byStudio }, target, campaign, messageText:text });
  const inlineAttachments = [];
  const logoPath = path.join(ROOT, 'assets', 'ciomy-logo.png');
  if (fs.existsSync(logoPath)) inlineAttachments.push({ cid:'ciomy-logo', filename:'ciomy-logo.png', contentType:'image/png', content:fs.readFileSync(logoPath) });
  return { host, schedules, target, context, subject, text, whatsappText, html, inlineAttachments, summary };
}

const REMINDER_CONTEXT_KEYS = new Set(['nama','tanggal','tanggal_lengkap','jadwal','studio','jam','akun','target_gmv','target_durasi','carry_gmv','carry_durasi','campaign']);

function whatsappTemplateParameterKeys(settings) {
  const keys = String(settings?.whatsappParameterKeys || DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappParameterKeys)
    .split(',')
    .map(value => value.trim().toLowerCase())
    .filter((value, index, list) => REMINDER_CONTEXT_KEYS.has(value) && list.indexOf(value) === index)
    .slice(0, 20);
  return keys.length ? keys : DEFAULT_SCHEDULE_REMINDER_SETTINGS.whatsappParameterKeys.split(',');
}

async function sendWhatsAppScheduleMessage({ config, settings, message }) {
  const recipient = normalizeWhatsAppNumber(message?.host?.whatsappNumber || message?.host?.phone);
  if (!recipient) throw new Error('Nomor WhatsApp Host belum diisi atau tidak valid.');
  if (!config.phoneNumberId || !config.accessToken) throw new Error('Meta WhatsApp Cloud API belum dikonfigurasi oleh PIC.');
  const templateName = String(settings.whatsappTemplateName || config.templateName || '').trim();
  if (!templateName) throw new Error('Nama template WhatsApp belum diisi.');
  const parameters = whatsappTemplateParameterKeys(settings).map(key => ({ type:'text', text:String(message.context?.[key] ?? '') }));
  const endpoint = `${normalizeWhatsAppApiBaseUrl(config.apiBaseUrl)}/${encodeURIComponent(String(config.apiVersion || 'v23.0'))}/${encodeURIComponent(String(config.phoneNumberId))}/messages`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.accessToken}` },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: recipient,
        type: 'template',
        template: {
          name: templateName,
          language: { code: String(settings.whatsappLanguageCode || config.languageCode || 'id') },
          components: [{ type: 'body', parameters }]
        }
      }),
      signal: controller.signal
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const apiMessage = payload?.error?.message || payload?.error?.error_data?.details || `Meta API HTTP ${response.status}`;
      throw new Error(String(apiMessage).slice(0, 1000));
    }
    return { recipient, messageId: String(payload?.messages?.[0]?.id || '') };
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('Meta WhatsApp Cloud API tidak merespons dalam 20 detik.');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

let scheduleReminderInFlight = null;

async function sendTomorrowScheduleReminders(options = {}) {
  if (scheduleReminderInFlight) return scheduleReminderInFlight;
  const pending = sendTomorrowScheduleRemindersInternal(options);
  scheduleReminderInFlight = pending;
  try {
    return await pending;
  } finally {
    if (scheduleReminderInFlight === pending) scheduleReminderInFlight = null;
  }
}

async function sendTomorrowScheduleRemindersInternal({ automatic = true, force = false } = {}) {
  const state = readState();
  const settings = normalizeScheduleReminderSettings(state.scheduleReminderSettings);
  const today = localDateInJakarta();
  const tomorrow = localDateInJakarta(1);
  const smtp = readPrivateEmailConfig();
  const whatsapp = readPrivateWhatsAppConfig();
  const hostIds = [...new Set((state.schedules || []).filter(item => item.date === tomorrow).flatMap(scheduleAssignedHostIds))];
  const results = [];
  if (!hostIds.length) return { state, results, date: tomorrow };
  const emailActive = settings.enabled === true;
  const whatsappActive = settings.whatsappEnabled === true;
  if (!emailActive && !whatsappActive) return { state, results, date: tomorrow };
  const nowClock = jakartaClockParts();
  const sendTimeDue = time => force || !automatic || nowClock.minutes >= (Number(String(time || '18:00').split(':')[0]) * 60 + Number(String(time || '18:00').split(':')[1]));
  for (const hostId of hostIds) {
    const host = state.hosts.find(item => item.id === hostId);
    if (!host || host.accountStatus === 'Nonaktif') continue;
    const message = buildScheduleReminderMessage(state, hostId, tomorrow, settings);
    const { subject, text, whatsappText, html, inlineAttachments, summary } = message;
    const attemptedAt = new Date().toISOString();
    const priorLogs = (state.scheduleReminderLogs || []).filter(item => item.hostId === hostId && item.scheduleDate === tomorrow);
    const emailSent = priorLogs.some(item => item.emailStatus === 'Terkirim' || (!item.emailStatus && item.status === 'Terkirim'));
    const whatsappSent = priorLogs.some(item => item.whatsappStatus === 'Terkirim');
    const emailAttemptedToday = priorLogs.some(item => jakartaDateFromIso(item.attemptedAt) === today && (item.emailStatus || item.status) !== 'Dilewati');
    const whatsappAttemptedToday = priorLogs.some(item => jakartaDateFromIso(item.attemptedAt) === today && item.whatsappStatus && item.whatsappStatus !== 'Dilewati');
    const shouldEmail = emailActive && sendTimeDue(settings.sendTime) && !emailSent && !(automatic && emailAttemptedToday && !force);
    const shouldWhatsApp = whatsappActive && sendTimeDue(settings.whatsappSendTime) && !whatsappSent && !(automatic && whatsappAttemptedToday && !force);
    if (!shouldEmail && !shouldWhatsApp) { results.push({ hostId, status: 'Dilewati', reason: 'not-due-or-already-sent' }); continue; }
    let emailStatus = emailActive ? (emailSent ? 'Terkirim' : 'Dilewati') : 'Dilewati';
    let whatsappStatus = whatsappActive ? (whatsappSent ? 'Terkirim' : 'Dilewati') : 'Dilewati';
    let emailError = '';
    let whatsappError = '';
    let sentAt = '';
    let whatsappSentAt = '';
    let whatsappMessageId = '';
    if (shouldEmail) {
      try {
        if (!String(host.email || '').trim()) throw new Error('Email Host belum diisi.');
        if (!smtp.host || !smtp.user || !smtp.password) throw new Error('SMTP belum dikonfigurasi oleh PIC.');
        await sendSmtpMail(smtp, { to: host.email, subject, text, html, inlineAttachments });
        emailStatus = 'Terkirim'; sentAt = new Date().toISOString();
      } catch (error) { emailStatus = 'Gagal'; emailError = error.message || 'Email gagal dikirim.'; }
    }
    if (shouldWhatsApp) {
      try {
        const sent = await sendWhatsAppScheduleMessage({ config: whatsapp, settings, message });
        whatsappStatus = 'Terkirim'; whatsappSentAt = new Date().toISOString(); whatsappMessageId = sent.messageId;
      } catch (error) { whatsappStatus = 'Gagal'; whatsappError = error.message || 'WhatsApp gagal dikirim.'; }
    }
    const status = (emailActive && emailStatus === 'Terkirim') || (whatsappActive && whatsappStatus === 'Terkirim') ? 'Terkirim' : 'Gagal';
    const errors = [emailError && `Email: ${emailError}`, whatsappError && `WhatsApp: ${whatsappError}`].filter(Boolean);
    const log = normalizeScheduleReminderLog({
      id:`schedule-reminder-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, hostId, hostName:host.name, email:host.email || '', whatsappNumber:normalizeWhatsAppNumber(host.whatsappNumber || host.phone), scheduleDate:tomorrow, reminderForDate:tomorrow,
      attemptedAt, sentAt, status, emailStatus, whatsappStatus, whatsappSentAt, whatsappMessageId, whatsappPreview:whatsappText, subject,
      error:errors.join(' · '), whatsappError, scheduleSummary:summary, automatic
    });
    state.scheduleReminderLogs.unshift(log);
    results.push(log);
  }
  state.scheduleReminderLogs = state.scheduleReminderLogs.slice(0, 3000);
  const next = writeState(state);
  if (results.some(item => item.status === 'Terkirim' || item.status === 'Gagal')) broadcastState(next, automatic ? 'schedule-reminder-auto' : 'schedule-reminder-manual');
  return { state: next, results, date: tomorrow };
}

function isAllowedLocalCorsOrigin(origin) {
  const value = String(origin || '').trim();
  if (value === 'null') return true; // local AKSES-DARI-HP.html opened as a file
  try {
    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return false;
    const hostname = String(parsed.hostname || '').toLowerCase();
    const isPrivateIpv4 = /^(?:127\.0\.0\.1|localhost|10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.(?:\d{1,3}\.)\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.(?:\d{1,3}\.)\d{1,3})$/.test(hostname);
    return isPrivateIpv4 || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

function applyLocalCors(req, res) {
  if (ONLINE_ONLY) return false;
  const origin = String(req.headers.origin || '').trim();
  if (!origin || !isAllowedLocalCorsOrigin(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Screen-Monitor-Token');
  res.setHeader('Access-Control-Max-Age', '600');
  return true;
}

const requestHandler = async (req, res) => {
  applySecurityHeaders(res);
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const corsAllowed = applyLocalCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(corsAllowed ? 204 : 403, { 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  if (requestUrl.pathname.startsWith('/api/') && ['POST', 'PUT'].includes(req.method)
      && Number(req.headers['content-length']) > MAX_BODY_SIZE) {
    req.resume();
    sendJson(res, 413, { ok: false, code: 'PAYLOAD_TOO_LARGE', message: 'Ukuran data unggahan melebihi batas server.' });
    return;
  }
  let authSession;
  try {
    authSession = await parseAuthorization(req, requestUrl);
  } catch (error) {
    console.error('Sesi persisten tidak dapat dibaca:', error.message || error);
    sendJson(res, 503, { ok: false, code: 'SESSION_STORE_UNAVAILABLE', message: 'Sesi belum dapat diperiksa. Coba lagi sebentar.' });
    return;
  }
  let eventTokenHash = '';
  if (!authSession && requestUrl.pathname === '/api/events') {
    /* Browser EventSource cannot attach Authorization headers. The one-time
       ticket is therefore transported in an HttpOnly SameSite cookie rather
       than a URL query string; the legacy query branch remains test-only. */
    const ticket = String(requestCookie(req, eventTicketCookie(requestUrl)) || (TEST_MODE ? requestUrl.searchParams.get('ticket') || '' : '')).trim();
    const ticketRecord = ticket ? sseTickets.get(ticket) : null;
    if (ticket) sseTickets.delete(ticket);
    if (ticket) res.setHeader('Set-Cookie', `${eventTicketCookie(requestUrl)}=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/api/events${isSecureRequest(req) ? '; Secure' : ''}`);
    if (ticketRecord && Number(ticketRecord.expiresAt || 0) >= Date.now()) {
      authSession = { ...ticketRecord.session };
      eventTokenHash = ticketRecord.tokenHash;
    }
    if (!authSession && requestUrl.searchParams.has('channel')) {
      sendJson(res, 401, { ok: false, code: 'SSE_TICKET_INVALID', message: 'Perbarui tiket koneksi langsung.' });
      return;
    }
  }

  const authPath = ['/api/login', '/api/manager/login', '/api/pic/invitation/accept'].includes(requestUrl.pathname);
  if (authPath && REQUIRE_HTTPS_FOR_AUTH && !isSecureRequest(req)) {
    sendJson(res, 426, { ok: false, code: 'HTTPS_REQUIRED', message: 'Login wajib menggunakan HTTPS.' });
    return;
  }

  if (requestUrl.pathname === '/api/cron/tasks') {
    const cronSecret = String(process.env.CIOMY_CRON_SECRET || '');
    const suppliedSecret = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!cronSecret || !constantTimeSecretMatch(suppliedSecret, cronSecret)) {
      sendJson(res, 404, { ok: false, message: 'Endpoint tidak ditemukan.' });
      return;
    }
    if (!isSecureRequest(req)) {
      sendJson(res, 426, { ok: false, code: 'HTTPS_REQUIRED', message: 'Tugas terjadwal wajib menggunakan HTTPS.' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: 'Gunakan metode POST.' });
      return;
    }
    const task = String(requestUrl.searchParams.get('task') || '').trim().toLowerCase();
    try {
      if (task === 'reminders') {
        const result = await sendTomorrowScheduleReminders({ automatic: true, force: false });
        sendJson(res, 200, { ok: true, task, date: result.date, processed: result.results.length });
        return;
      }
      if (task === 'backup') {
        const file = backupStateSnapshot(readState(), 'scheduled');
        sendJson(res, 200, { ok: true, task, file });
        return;
      }
      sendJson(res, 400, { ok: false, message: 'Tugas cron tidak dikenal.' });
    } catch (error) {
      console.error(`Tugas cron ${task || 'unknown'} gagal:`, error?.message || error);
      sendJson(res, 500, { ok: false, message: 'Tugas terjadwal gagal dijalankan.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/pic/manager-access/reveal') {
    if (!authSession) {
      sendJson(res, 401, { ok: false, message: 'Sesi login diperlukan.' });
      return;
    }
    if (authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Kode akses hanya dapat dilihat oleh PIC.' });
      return;
    }
    const id = String(requestUrl.searchParams.get('id') || '').trim();
    if (!id) {
      sendJson(res, 400, { ok: false, message: 'Kode akses tidak valid.' });
      return;
    }
    const managerCode = readState().managerAccess.codes.find(item => item.id === id);
    if (!managerCode) {
      sendJson(res, 404, { ok: false, message: 'Kode akses tidak ditemukan.' });
      return;
    }
    const code = decryptHostPassword(managerCode.codeVault);
    if (!code) {
      sendJson(res, 409, { ok: false, code: 'MANAGER_CODE_NOT_REVEALABLE', message: 'Kode lama tersimpan sebagai hash dan tidak dapat dibaca. Ganti kode satu kali untuk mengaktifkan fitur lihat.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, max-age=0, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    sendJson(res, 200, { ok: true, code });
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'ciomy-live-dashboard',
      appVersion: APP_VERSION,
      stateVersion: STATE_VERSION,
      protocol: SERVER_PROTOCOL,
      secure: isSecureRequest(req),
      onlineOnly: ONLINE_ONLY,
      loginMode: 'username-password',
      persistence: mysqlStateStore.isEnabled()
        ? { driver: 'mysql', mode: 'compressed-state-snapshot', ...mysqlStateStore.getStatus() }
        : { driver: 'json-file', mode: 'private-local-state', enabled: false, healthy: true },
      time: new Date().toISOString()
    });
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/network-info') {
    const forwardedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    const forwardedProto = String(req.headers['x-forwarded-proto'] || SERVER_PROTOCOL).split(',')[0].trim().toLowerCase();
    const publicUrl = forwardedHost
      ? `${forwardedProto === 'https' ? 'https' : SERVER_PROTOCOL}://${forwardedHost}`
      : `${SERVER_PROTOCOL}://${req.headers.host || `localhost:${PORT}`}`;
    sendJson(res, 200, {
      ok: true,
      protocol: SERVER_PROTOCOL,
      httpsEnabled: HTTPS_ENABLED,
      port: PORT,
      urls: ONLINE_ONLY ? [publicUrl] : localIPv4Addresses().map(address => `${SERVER_PROTOCOL}://${address}:${PORT}`),
      publicUrl,
      onlineOnly: ONLINE_ONLY
    });
    return;
  }

  if (authSession?.role === 'PIC' && authSession.mustChangePassword === true
    && !['/api/pic/profile/update', '/api/logout'].includes(requestUrl.pathname)) {
    sendJson(res, 403, {
      ok: false,
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'Ganti password sementara sebelum membuka dashboard.'
    });
    return;
  }

  /* Backward-compatible response for old local access pages. No token is
     created or consumed; online users use the normal login form at this URL. */
  if (requestUrl.pathname.startsWith('/api/qr-login/')) {
    sendJson(res, 410, {
      ok: false,
      code: 'ONLINE_LOGIN_ONLY',
      message: 'Metode akses ini tidak tersedia. Login melalui halaman website dengan username dan password.'
    });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/public/strategy-calendar/access') {
    try {
      const body = await parseJsonBody(req);
      const codeInput = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 80);
      if (!codeInput) {
        sendJson(res, 400, { ok: false, message: 'Kode akses kalender wajib diisi.' });
        return;
      }
      const state = readState();
      const codeIndex = (state.strategyCalendarAccess?.codes || []).findIndex(item => item.status === 'Aktif' && item.code === codeInput);
      if (codeIndex < 0) {
        sendJson(res, 401, { ok: false, message: 'Kode kalender tidak valid atau sudah dinonaktifkan.' });
        return;
      }
      const code = state.strategyCalendarAccess.codes[codeIndex];
      const now = new Date().toISOString();
      const accessLog = normalizeStrategyCalendarAccessLog({
        id: `strategy-calendar-log-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        codeId: code.id,
        codeLabel: code.label,
        visitorName: 'Akses otomatis',
        loginAt: now,
        lastSeenAt: now,
        ip: requestIp(req),
        userAgent: String(req.headers['user-agent'] || '-').slice(0, 500),
        status: 'Berhasil'
      });
      state.strategyCalendarAccess.accessLogs = [accessLog, ...(state.strategyCalendarAccess.accessLogs || [])].slice(0, 5000);
      state.strategyCalendarAccess.codes[codeIndex] = normalizeStrategyCalendarAccessCode({
        ...code,
        lastUsedAt: now,
        usageCount: Math.max(0, Number(code.usageCount) || 0) + 1,
        updatedAt: code.updatedAt || now
      });
      const next = writeState(state);
      broadcastState(next, 'strategy-calendar-public-access');
      sendJson(res, 200, {
        ok: true,
        calendar: (next.campaignEvents || []).map(publicStrategyCalendarEvent),
        dayStyles: (next.campaignCalendarDays || []).map(item => ({ id: item.id, date: item.date, color: item.color })),
        accessLog: { id: accessLog.id, visitorName: accessLog.visitorName, loginAt: accessLog.loginAt, codeLabel: accessLog.codeLabel },
        codeLabel: code.label,
        serverTime: now
      });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Akses kalender strategi tidak dapat diproses.' });
    }
    return;
  }


  if (req.method === 'GET' && requestUrl.pathname === '/api/pic/qr/info') {
    const code = String(requestUrl.searchParams.get('code') || '').trim();
    const state = readState();
    const setting = (state.picQrAttendanceSettings || []).find(item => item.code === code);
    if (!setting || !setting.enabled) {
      sendJson(res, 404, { ok: false, message: 'QR Absensi PIC tidak ditemukan atau sedang dinonaktifkan.' });
      return;
    }
    sendJson(res, 200, { ok: true, ...publicPicQrSummary(state, setting), serverTime: new Date().toISOString() });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/qr/attendance') {
    try {
      const body = await parseJsonBody(req);
      const code = String(body.code || '').trim();
      const deviceId = String(body.deviceId || '').trim().slice(0, 160);
      const deviceLabel = String(body.deviceLabel || 'HP PIC').trim().slice(0, 120);
      const action = ['auto', 'clock-in', 'clock-out'].includes(body.action) ? body.action : 'auto';
      if (!code || !deviceId || deviceId.length < 12) {
        sendJson(res, 400, { ok: false, message: 'Kode QR atau identitas perangkat tidak valid.' });
        return;
      }
      const state = readState();
      const settingIndex = (state.picQrAttendanceSettings || []).findIndex(item => item.code === code);
      if (settingIndex < 0 || state.picQrAttendanceSettings[settingIndex].enabled === false) {
        sendJson(res, 404, { ok: false, message: 'QR Absensi PIC tidak ditemukan atau sedang dinonaktifkan.' });
        return;
      }
      const setting = state.picQrAttendanceSettings[settingIndex];
      const profile = (state.picProfiles || []).find(item => item.id === setting.picId);
      if (!profile || profile.status === 'Nonaktif') {
        sendJson(res, 409, { ok: false, message: 'Profil PIC untuk QR ini tidak aktif.' });
        return;
      }
      let device = setting.devices.find(item => item.id === deviceId);
      if (!device) {
        if (setting.devices.length >= setting.maxDevices) {
          sendJson(res, 403, { ok: false, code: 'DEVICE_LIMIT_REACHED', message: `QR ini dibatasi untuk ${setting.maxDevices} perangkat. Hubungi PIC untuk mereset perangkat.` });
          return;
        }
        device = {
          id: deviceId,
          label: deviceLabel || `HP ${setting.devices.length + 1}`,
          boundAt: new Date().toISOString(),
          lastUsedAt: new Date().toISOString(),
          userAgent: String(req.headers['user-agent'] || '').slice(0, 300)
        };
        setting.devices.push(device);
      } else {
        device.label = deviceLabel || device.label;
        device.lastUsedAt = new Date().toISOString();
        device.userAgent = String(req.headers['user-agent'] || device.userAgent || '').slice(0, 300);
      }
      const todayRecord = (state.picAttendance || []).find(item => item.picId === profile.id && item.date === localDateInJakarta());
      const resolvedAction = action === 'auto' ? (!todayRecord ? 'clock-in' : todayRecord.clockOutAt ? 'completed' : 'clock-out') : action;
      if (resolvedAction === 'completed') {
        sendJson(res, 409, { ok: false, code: 'ATTENDANCE_COMPLETED', message: 'Clock In dan Clock Out hari ini sudah lengkap.', ...publicPicQrSummary(state, setting) });
        return;
      }
      const record = resolvedAction === 'clock-in'
        ? createPicClockInRecord(state, profile, { forceHoliday: Boolean(body.forceHoliday) })
        : completePicClockOutRecord(state, profile);
      setting.updatedAt = new Date().toISOString();
      setting.updatedBy = `QR · ${device.label}`;
      state.picQrAttendanceSettings[settingIndex] = normalizePicQrAttendanceSetting(setting, settingIndex);
      const next = writeState(state);
      const savedSetting = next.picQrAttendanceSettings.find(item => item.code === code);
      broadcastState(next, resolvedAction === 'clock-in' ? 'pic-qr-clock-in' : 'pic-qr-clock-out');
      sendJson(res, 200, { ok: true, action: resolvedAction, record, ...publicPicQrSummary(next, savedSetting), serverTime: new Date().toISOString() });
    } catch (error) {
      const known = ['PIC_CLOCK_ALREADY_EXISTS', 'PIC_CLOCK_IN_REQUIRED', 'PIC_CLOCK_OUT_EXISTS'];
      sendJson(res, known.includes(error.code) ? 409 : error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, code: error.code || '', message: error.message || 'Absensi QR PIC tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/login') {
    try {
      const body = await parseJsonBody(req);
      const codeInput = String(body.code || '').trim();
      if (!codeInput) {
        sendJson(res, 400, { ok: false, message: 'Kode akses wajib diisi.' });
        return;
      }
      const rate = loginRateAllowed(req, 'MANAGER', codeInput);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfter));
        sendJson(res, 429, { ok: false, code: 'LOGIN_RATE_LIMITED', message: 'Terlalu banyak percobaan login. Coba lagi setelah beberapa menit.' });
        return;
      }
      const state = readState();
      const code = state.managerAccess.codes.find(item => item.status === 'Aktif'
        && !item.revokedAt
        && (!item.startsAt || new Date(item.startsAt).getTime() <= Date.now())
        && (!item.expiresAt || new Date(item.expiresAt).getTime() > Date.now())
        && (!item.maxUses || Number(item.usageCount) < Number(item.maxUses))
        && verifyPicPassword(codeInput, item.codeHash));
      if (!code) {
        registerLoginFailure(rate.key);
        sendJson(res, 401, { ok: false, message: 'Kode akses tidak valid, kedaluwarsa, atau sudah dicabut.' });
        return;
      }
      clearLoginFailures(rate.key);
      const now = new Date().toISOString();
      const accessLog = {
        id: `manager-log-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        codeId: code.id,
        codeLabel: code.label,
        loginAt: now,
        lastSeenAt: now,
        logoutAt: '',
        durationSeconds: 0,
        ip: requestIp(req),
        userAgent: String(req.headers['user-agent'] || '-').slice(0, 500),
        status: 'Aktif'
      };
      state.managerAccess.accessLogs.unshift(accessLog);
      state.managerAccess.accessLogs = state.managerAccess.accessLogs.slice(0, 1000);
      state.managerAccess.codes = state.managerAccess.codes.map(item => item.id === code.id ? {
        ...item,
        lastUsedAt: now,
        usageCount: Math.max(0, Number(item.usageCount) || 0) + 1,
        failedAttempts: 0,
        lastFailedAt: '',
        updatedAt: item.updatedAt || now
      } : item);
      const next = writeState(state);
      const syncRevision = currentSyncRevision();
      const token = await createSession({ role: 'Manager', managerId: code.managerId, name: code.managerName || code.label || 'SPV / Manager', accessLogId: accessLog.id, codeId: code.id, codeLabel: code.label });
      const managerSession = { role: 'Manager', managerId: code.managerId, name: code.managerName || code.label || 'SPV / Manager', accessLogId: accessLog.id, codeLabel: code.label };
      broadcastState(next, 'manager-access-login');
      sendJson(res, 200, { ok: true, token, session: managerSession, syncRevision, state: filterOpeningState(next, managerSession, requestUrl) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Akses SPV / Manager tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/heartbeat') {
    if (!authSession || authSession.role !== 'Manager') {
      sendJson(res, 401, { ok: false, message: 'Sesi SPV / Manager tidak valid.' });
      return;
    }
    const state = readState();
    const index = state.managerAccess.accessLogs.findIndex(item => item.id === authSession.accessLogId);
    if (index < 0) {
      sendJson(res, 409, { ok: false, message: 'Log akses tidak ditemukan.' });
      return;
    }
    const now = new Date().toISOString();
    const log = state.managerAccess.accessLogs[index];
    state.managerAccess.accessLogs[index] = {
      ...log,
      lastSeenAt: now,
      durationSeconds: Math.max(0, Math.floor((new Date(now).getTime() - new Date(log.loginAt).getTime()) / 1000)),
      status: 'Aktif'
    };
    const next = writeState(state);
    // Only the PIC audit view uses these timestamps. Keep the normal write
    // and MySQL acknowledgement, without rebuilding every dashboard.
    const updatedLog = next.managerAccess.accessLogs.find(row => row.id === log.id);
    if (updatedLog) {
      const message = `data: ${JSON.stringify({ source: 'manager-access-heartbeat', managerLog: updatedLog })}\n\n`;
      for (const client of sseClients) {
        if (client.session?.role !== 'PIC') continue;
        try { client.res.write(message); } catch { sseClients.delete(client); }
      }
    }
    sendJson(res, 200, { ok: true, lastSeenAt: now, durationSeconds: state.managerAccess.accessLogs[index].durationSeconds });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/invitation/accept') {
    try {
      const body = await parseJsonBody(req);
      const inviteToken = String(body.inviteToken || '').trim();
      const configuredInvite = String(process.env.CIOMY_PIC_INVITE_TOKEN || '').trim();
      if (!configuredInvite) {
        sendJson(res, 404, { ok: false, code: 'PIC_INVITE_NOT_CONFIGURED', message: 'Undangan PIC belum dikonfigurasi oleh administrator.' });
        return;
      }
      const rate = loginRateAllowed(req, 'PIC_INVITE', inviteToken);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfter));
        sendJson(res, 429, { ok: false, code: 'LOGIN_RATE_LIMITED', message: 'Terlalu banyak percobaan undangan.' });
        return;
      }
      const configuredBuffer = Buffer.from(configuredInvite);
      const suppliedBuffer = Buffer.from(inviteToken);
      if (configuredBuffer.length !== suppliedBuffer.length || !crypto.timingSafeEqual(configuredBuffer, suppliedBuffer)) {
        registerLoginFailure(rate.key);
        sendJson(res, 401, { ok: false, code: 'PIC_INVITE_INVALID', message: 'Undangan PIC tidak valid.' });
        return;
      }
      const state = readState();
      if (state.security?.picInviteConsumedAt) {
        sendJson(res, 409, { ok: false, code: 'PIC_INVITE_USED', message: 'Undangan PIC ini sudah digunakan.' });
        return;
      }
      const username = String(body.username || '').trim().slice(0, 120);
      const name = String(body.name || username).trim().slice(0, 160);
      const email = normalizeEmail(body.email);
      const password = String(body.password || '');
      if (username.length < 3 || name.length < 2 || !email || password.length < 8) {
        sendJson(res, 400, { ok: false, code: 'PIC_INVITE_DATA_INVALID', message: 'Nama, username, email valid, dan password minimal 8 karakter wajib diisi.' });
        return;
      }
      const existingIndex = (state.picProfiles || []).findIndex(item => String(item.username || '').toLowerCase() === username.toLowerCase() || String(item.email || '').toLowerCase() === email);
      const existing = existingIndex >= 0 ? state.picProfiles[existingIndex] : null;
      if (existing?.passwordHash) {
        sendJson(res, 409, { ok: false, code: 'PIC_ACCOUNT_EXISTS', message: 'Username atau email PIC sudah digunakan.' });
        return;
      }
      const now = new Date().toISOString();
      const profile = normalizePicProfile({
        ...(existing || {}),
        id: existing?.id || picProfileId(username), name, username, email, passwordHash: hashPicPassword(password),
        emailVerified: false, status: 'Aktif', createdAt: existing?.createdAt || now, updatedAt: now
      }, existingIndex >= 0 ? existingIndex : state.picProfiles.length);
      if (existingIndex >= 0) state.picProfiles[existingIndex] = profile;
      else state.picProfiles.push(profile);
      state.security = { ...(state.security && typeof state.security === 'object' ? state.security : {}), picInviteConsumedAt: now, picInviteConsumedBy: profile.id };
      const next = writeState(state);
      clearLoginFailures(rate.key);
      sendJson(res, 201, { ok: true, profile: sanitizePicProfile(profile, false), message: 'Akun PIC berhasil dibuat dari undangan. Verifikasi email dari menu profil sebelum memakai recovery.' });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Undangan PIC tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/login') {
    try {
      const body = await parseJsonBody(req);
      const role = String(body.role || '').toUpperCase();
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      if (!username || !password || !['PIC', 'HOST'].includes(role)) {
        sendJson(res, 400, { ok: false, message: 'Data login belum lengkap.' });
        return;
      }

      const rate = loginRateAllowed(req, role, username);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfter));
        sendJson(res, 429, { ok: false, code: 'LOGIN_RATE_LIMITED', message: 'Terlalu banyak percobaan login. Coba lagi setelah beberapa menit.' });
        return;
      }

      const state = readState();
      if (role === 'PIC') {
        const normalizedLogin = username.toLowerCase();
        const now = new Date().toISOString();
        let existingIndex = (state.picProfiles || []).findIndex(item => String(item.username||'').trim().toLowerCase() === normalizedLogin || String(item.name||'').trim().toLowerCase() === normalizedLogin || (item.emailVerified === true && String(item.email||'').trim().toLowerCase() === normalizedLogin));
        const picId = existingIndex >= 0 ? state.picProfiles[existingIndex].id : picProfileId(username);
        if (existingIndex < 0) existingIndex = (state.picProfiles || []).findIndex(item => item.id === picId);
        const existing = existingIndex >= 0 ? state.picProfiles[existingIndex] : null;
        if (!existing && !TEST_MODE) {
          registerLoginFailure(rate.key);
          sendJson(res, 403, { ok: false, code: 'PIC_INVITE_REQUIRED', message: 'Akun PIC belum diundang atau disetujui. Gunakan undangan PIC dari administrator.' });
          return;
        }
        if (existing?.status === 'Nonaktif') {
          registerLoginFailure(rate.key);
          sendJson(res, 403, { ok: false, message: 'Akun PIC sedang nonaktif.' });
          return;
        }
        const temporaryRecovery = existing?.passwordChangeRequired === true;
        if (temporaryRecovery) {
          const expiresAt = new Date(existing.temporaryPasswordExpiresAt || '').getTime();
          if (existing.temporaryPasswordUsedAt || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
            registerLoginFailure(rate.key);
            sendJson(res, 401, { ok: false, code: 'TEMPORARY_PASSWORD_EXPIRED', message: 'Password sementara sudah kedaluwarsa atau telah digunakan. Ajukan pemulihan ulang.' });
            return;
          }
        }
        if (existing?.passwordHash && !verifyPicPassword(password, existing.passwordHash)) {
          registerLoginFailure(rate.key);
          sendJson(res, 401, { ok: false, message: 'Username/email atau password PIC salah.' });
          return;
        }
        const firstPassword = !existing?.passwordHash;
        if (firstPassword && !TEST_MODE) {
          registerLoginFailure(rate.key);
          sendJson(res, 403, { ok: false, code: 'PIC_ACTIVATION_REQUIRED', message: 'Akun PIC belum diaktifkan. Selesaikan undangan/setup PIC terlebih dahulu.' });
          return;
        }
        clearLoginFailures(rate.key);
        const profile = normalizePicProfile({
          ...(existing || {}),
          id: picId,
          name: existing?.name || username,
          username: existing?.username || username,
          passwordHash: firstPassword ? hashPicPassword(password) : existing.passwordHash,
          passwordUpdatedAt: firstPassword ? now : existing?.passwordUpdatedAt || now,
          passwordChangeRequired: temporaryRecovery,
          temporaryPasswordExpiresAt: existing?.temporaryPasswordExpiresAt || '',
          temporaryPasswordUsedAt: temporaryRecovery ? now : existing?.temporaryPasswordUsedAt || '',
          status: 'Aktif',
          createdAt: existing?.createdAt || now,
          updatedAt: now
        }, existingIndex >= 0 ? existingIndex : state.picProfiles.length);
        if (existingIndex >= 0) state.picProfiles[existingIndex] = { ...existing, ...profile };
        else state.picProfiles.push(profile);
        const next = writeState(state);
        const syncRevision = currentSyncRevision();
        const token = await createSession({ role: 'PIC', picId, name: profile.name, username: profile.username, mustChangePassword: temporaryRecovery });
        const picSession = { role: 'PIC', picId, name: profile.name, username: profile.username, mustChangePassword: temporaryRecovery };
        broadcastState(next, 'pic-profile-login');
        sendJson(res, 200, {
          ok: true,
          token,
          session: picSession,
          ...(temporaryRecovery ? {} : { syncRevision, state: filterOpeningState(next, picSession, requestUrl) })
        });
        return;
      }

      const normalized = username.toLowerCase();
      const host = state.hosts.find(item => String(item.username || '').toLowerCase() === normalized || String(item.email || '').toLowerCase() === normalized);
      if (!host) {
        registerLoginFailure(rate.key);
        sendJson(res, 401, { ok: false, message: 'Akun host tidak ditemukan.' });
        return;
      }
      if (host.accountStatus !== 'Aktif') {
        registerLoginFailure(rate.key);
        sendJson(res, 403, { ok: false, message: 'Akun host sedang nonaktif.' });
        return;
      }
      if (!host.passwordHash || !verifyPicPassword(password, host.passwordHash)) {
        registerLoginFailure(rate.key);
        sendJson(res, 401, { ok: false, message: 'Password host salah.' });
        return;
      }
      clearLoginFailures(rate.key);
      /* Existing accounts created before the encrypted vault was introduced
         only have a one-way hash.  A successful Host login is the only safe
         moment when the current plaintext password is available, so migrate
         it into the encrypted vault without exposing it in state or events. */
      if (!host.passwordVault) {
        host.passwordVault = encryptHostPassword(password);
        host.passwordSecret = '';
        writeState(state);
      }
      const syncRevision = currentSyncRevision();
      const token = await createSession({ role: 'Host', hostId: host.id, name: host.name });
      const session = { role: 'Host', hostId: host.id, name: host.name };
      sendJson(res, 200, { ok: true, token, session, syncRevision, state: filterOpeningState(state, session, requestUrl) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Login tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/logout') {
    if (authSession?.role === 'Manager') {
      const next = closeManagerAccessLog(authSession, 'Selesai');
      if (next) broadcastState(next, 'manager-access-logout');
    }
    if (authSession?.token) {
      sessions.delete(authSession.token);
      // End other tabs for this session only. Do not close independent logins.
      const tokenHash = hashSessionToken(authSession.token);
      for (const [ticket, record] of sseTickets) {
        if (record.tokenHash === tokenHash) sseTickets.delete(ticket);
      }
      for (const client of sseClients) {
        if (client.tokenHash !== tokenHash) continue;
        sseClients.delete(client);
        client.res.end();
      }
      try { await deletePersistedAuthSession(authSession.token); }
      catch (error) { console.error('Sesi persisten tidak dapat dihapus saat logout:', error.message || error); }
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  /* Public asset-loan flow.  The generated code is the only access key; no
     account or login is required, and only the matching request is returned. */
  if (req.method === 'POST' && requestUrl.pathname === '/api/public/asset-loans/code') {
    try {
      const state = readState();
      let code = '';
      do {
        code = `ASET-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      } while ((state.assetLoanCodes || []).some(item => item.code === code));
      const now = new Date().toISOString();
      state.assetLoanCodes = [
        normalizeAssetLoanCode({ code, status: 'Tersedia', createdAt: now, updatedAt: now, expiresAt: '', createdBy: 'Publik' }),
        ...(state.assetLoanCodes || [])
      ].slice(0, 10000);
      const next = writeState(state);
      broadcastState(next, 'asset-loan-code-created');
      sendJson(res, 200, { ok: true, code, assets: activeAssetRows(next).map(asset => publicAsset(asset, next)), receiptTemplate: next.assetLoanReceiptTemplate, createdAt: now });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Kode peminjaman aset tidak dapat dibuat.' });
    }
    return;
  }

  if (req.method === 'POST' && ['/api/public/asset-loans/access', '/api/public/asset-loans/status'].includes(requestUrl.pathname)) {
    try {
      const body = await parseJsonBody(req);
      const code = String(body.code || '').trim().toUpperCase().slice(0, 32);
      const state = readState();
      const reservation = (state.assetLoanCodes || []).find(item => item.code === code);
      const loan = (state.assetLoans || []).find(item => item.code === code);
      if (!code || (!reservation && !loan)) {
        sendJson(res, 404, { ok: false, message: 'Kode peminjaman tidak ditemukan. Buat atau masukkan kode yang benar.' });
        return;
      }
      const requestedRange = assetLoanRange(body.borrowStart, body.borrowEnd);
      const range = loan ? { borrowStart: loan.borrowStart, borrowEnd: loan.borrowEnd } : requestedRange;
      sendJson(res, 200, { ok: true, code, loan: sanitizeAssetLoan(loan), assets: activeAssetRows(state).map(asset => publicAsset(asset, state, range, loan?.id || '')), receiptTemplate: state.assetLoanReceiptTemplate, serverTime: new Date().toISOString() });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Kode peminjaman tidak dapat diperiksa.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/public/asset-loans/submit') {
    try {
      const body = await parseJsonBody(req);
      const code = String(body.code || '').trim().toUpperCase().slice(0, 32);
      const state = readState();
      const codeIndex = (state.assetLoanCodes || []).findIndex(item => item.code === code);
      const existingLoan = (state.assetLoans || []).find(item => item.code === code);
      if (codeIndex < 0 && !existingLoan) {
        sendJson(res, 404, { ok: false, message: 'Kode peminjaman tidak valid atau belum dibuat.' });
        return;
      }
      if (existingLoan) {
        sendJson(res, 409, { ok: false, message: `Kode ini sudah memiliki pengajuan dengan status ${existingLoan.status}.`, loan: sanitizeAssetLoan(existingLoan) });
        return;
      }
      const requesterName = String(body.requesterName || '').trim().slice(0, 160);
      const division = String(body.division || '').trim().slice(0, 160);
      const purpose = String(body.purpose || '').trim().slice(0, 2400);
      const borrowStart = String(body.borrowStart || '').trim().slice(0, 40);
      const borrowEnd = String(body.borrowEnd || '').trim().slice(0, 40);
      const selfie = String(body.selfie || '').trim();
      const requesterSignature = String(body.requesterSignature || '').trim();
      const startMs = assetLoanDateMs(borrowStart);
      const endMs = assetLoanDateMs(borrowEnd);
      if (!requesterName || !division || !purpose || !startMs || !endMs || endMs <= startMs) {
        sendJson(res, 400, { ok: false, message: 'Nama, divisi, tujuan, dan rentang waktu peminjaman wajib valid.' });
        return;
      }
      if (!validateEvidenceImage(selfie, 2 * 1024 * 1024) || !selfie) {
        sendJson(res, 400, { ok: false, message: 'Foto selfie peminjam wajib diunggah dan harus berupa gambar yang valid.' });
        return;
      }
      if (!validateEvidenceImage(requesterSignature, 700 * 1024) || !requesterSignature) {
        sendJson(res, 400, { ok: false, message: 'Tanda tangan peminjam wajib diisi.' });
        return;
      }
      const rawItems = Array.isArray(body.items) ? body.items : [];
      const itemMap = new Map();
      for (const rawItem of rawItems) {
        const assetId = String(rawItem?.assetId || '').trim();
        const quantity = Math.max(1, Math.trunc(Number(rawItem?.quantity) || 0));
        if (!assetId || quantity < 1) continue;
        itemMap.set(assetId, (itemMap.get(assetId) || 0) + quantity);
      }
      if (!itemMap.size) {
        sendJson(res, 400, { ok: false, message: 'Pilih minimal satu jenis aset dan jumlahnya.' });
        return;
      }
      const candidate = { borrowStart, borrowEnd };
      const items = [];
      for (const [assetId, quantity] of itemMap.entries()) {
        const asset = (state.assets || []).find(item => item.id === assetId);
        if (!asset) {
          sendJson(res, 409, { ok: false, message: 'Ada aset yang sudah tidak ditemukan di inventaris.' });
          return;
        }
        const unavailableReason = assetLoanUnavailableReason(asset);
        if (unavailableReason) {
          sendJson(res, 409, { ok: false, message: `${asset.name}: tidak dapat dipinjam. ${unavailableReason}` });
          return;
        }
        const reserved = reservedAssetQuantity(state, assetId, candidate);
        const available = Math.max(0, asset.quantity - reserved);
        if (quantity > available) {
          sendJson(res, 409, { ok: false, message: `${asset.name} hanya tersisa ${available} unit pada waktu tersebut.` });
          return;
        }
        items.push({ assetId: asset.id, assetName: asset.name, studioName: asset.studioName, quantity, unitPrice: asset.unitPrice });
      }
      const now = new Date().toISOString();
      const loan = normalizeAssetLoan({
        id: `asset-loan-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        code,
        status: 'Menunggu',
        requesterName,
        division,
        purpose,
        borrowStart,
        borrowEnd,
        selfie,
        requesterSignature,
        items,
        requestedAt: now,
        createdAt: now,
        updatedAt: now,
        updatedBy: 'Publik'
      }, state.assetLoans.length);
      state.assetLoans = [loan, ...(state.assetLoans || [])].slice(0, 10000);
      state.assetLoanCodes[codeIndex] = normalizeAssetLoanCode({ ...state.assetLoanCodes[codeIndex], status: 'Menunggu', loanId: loan.id, updatedAt: now });
      const next = writeState(state);
      broadcastState(next, 'asset-loan-submitted');
      sendJson(res, 200, { ok: true, code, loan: sanitizeAssetLoan(next.assetLoans.find(item => item.id === loan.id)), assets: activeAssetRows(next).map(asset => publicAsset(asset, next, candidate, loan.id)), receiptTemplate: next.assetLoanReceiptTemplate });
    } catch (error) {
      const status = error.message === 'PAYLOAD_TOO_LARGE' ? 413 : error.message === 'INVALID_JSON' ? 400 : 500;
      sendJson(res, status, { ok: false, message: status === 413 ? 'Foto atau data pengajuan terlalu besar.' : 'Pengajuan peminjaman aset tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/asset-loan/receipt-template') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur format bukti peminjaman aset.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const incoming = body.template && typeof body.template === 'object' ? body.template : body;
      state.assetLoanReceiptTemplate = normalizeAssetLoanReceiptTemplate({
        ...(state.assetLoanReceiptTemplate || DEFAULT_ASSET_LOAN_RECEIPT_TEMPLATE),
        ...incoming,
        updatedAt: new Date().toISOString(),
        updatedBy: authSession.name || 'PIC'
      });
      const next = writeState(state);
      broadcastState(next, 'asset-loan-receipt-template-updated-by-pic');
      sendJson(res, 200, { ok: true, template: next.assetLoanReceiptTemplate, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Format bukti peminjaman tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/assets/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola aset.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = state.assets.findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? state.assets[existingIndex] : null;
      const name = String(body.name || '').trim().slice(0, 240);
      const quantity = Math.max(0, Math.min(100000, Math.trunc(Number(body.quantity) || 0)));
      const unitPrice = parseMoneyValue(body.unitPrice ?? body.price);
      if (!name || quantity < 1) {
        sendJson(res, 400, { ok: false, message: 'Nama aset dan jumlah aset wajib diisi.' });
        return;
      }
      const location = assetStudioInfo(body, state.studios);
      if (location.scope !== 'support' && !state.studios.some(item => item.id === location.studioId)) {
        sendJson(res, 400, { ok: false, message: 'Studio aset tidak ditemukan. Pilih studio yang aktif atau Support / Umum.' });
        return;
      }
      const incomingImage = Object.prototype.hasOwnProperty.call(body, 'image') ? String(body.image || '').trim() : (existing?.image || '');
      if (!validateEvidenceImage(incomingImage, 2 * 1024 * 1024)) {
        sendJson(res, 400, { ok: false, message: 'Gambar aset harus JPG, PNG, atau WEBP maksimal 2 MB.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeAsset({
        ...(existing || {}),
        ...body,
        id: existing?.id || `asset-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        scope: location.scope,
        studioId: location.studioId,
        studioName: location.studioName,
        name,
        quantity,
        unitPrice,
        image: incomingImage,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.assets.length, state.studios);
      if (existingIndex >= 0) state.assets[existingIndex] = record;
      else state.assets.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'asset-updated-by-pic' : 'asset-created-by-pic');
      sendJson(res, 200, { ok: true, asset: next.assets.find(item => item.id === record.id), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500, { ok: false, message: 'Data aset tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/assets/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus aset.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const asset = state.assets.find(item => item.id === id);
      if (!asset) { sendJson(res, 404, { ok: false, message: 'Aset tidak ditemukan.' }); return; }
      if ((state.assetLoans || []).some(item => ['Menunggu', 'Disetujui'].includes(item.status) && (item.items || []).some(row => row.assetId === id))) {
        sendJson(res, 409, { ok: false, message: 'Aset masih tercantum pada pengajuan aktif. Selesaikan atau tolak pengajuan terlebih dahulu.' });
        return;
      }
      state.assets = state.assets.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'asset-deleted-by-pic');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Aset tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/support/export') {
    if (!authSession || !['PIC', 'Host', 'Manager'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Login diperlukan untuk mengunduh report Support Host.' });
      return;
    }
    const month = /^\d{4}-\d{2}$/.test(String(requestUrl.searchParams.get('month') || ''))
      ? String(requestUrl.searchParams.get('month')) : '';
    const suffix = month || 'semua';
    sendDownload(res, 200, supportReportCsv(readState(), authSession, month), 'text/csv; charset=utf-8', `support-host-${suffix}.csv`);
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/support/catalog/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola katalog Support Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = state.supportCatalog.findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? state.supportCatalog[existingIndex] : null;
      const name = String(body.name || '').trim().slice(0, 240);
      const category = String(body.category || 'Lainnya').trim().slice(0, 120) || 'Lainnya';
      const unit = String(body.unit || 'unit').trim().slice(0, 40) || 'unit';
      const stockQuantity = Math.max(0, Math.min(100000, Math.trunc(Number(body.stockQuantity) || 0)));
      const lowStockThreshold = Math.max(0, Math.min(100000, Math.trunc(Number(body.lowStockThreshold) || 0)));
      const inventoryMode = normalizeSupportInventoryMode(body.inventoryMode || body.inventoryType || body.stockMode);
      const sharingStatus = SUPPORT_SHARING_STATUSES.includes(String(body.sharingStatus || '')) ? String(body.sharingStatus) : 'Tersedia';
      if (name.length < 2) {
        sendJson(res, 400, { ok: false, message: 'Nama item Support Host minimal 2 karakter.' });
        return;
      }
      if (existing && state.supportReports.some(report => report.itemId === existing.id)
        && inventoryMode !== normalizeSupportInventoryMode(existing.inventoryMode)) {
        sendJson(res, 409, { ok: false, message: 'Jenis stok tidak dapat diubah setelah item memiliki riwayat. Buat item baru agar histori tetap akurat.' });
        return;
      }
      const committed = supportCommittedQuantity(state, id);
      if (stockQuantity < committed) {
        sendJson(res, 409, { ok: false, message: `Stok tidak boleh lebih kecil dari jumlah yang sudah dipesan (${committed} ${unit}).` });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeSupportCatalogItem({
        ...(existing || {}), ...body,
        id: existing?.id || `support-item-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        category, name, unit, stockQuantity, lowStockThreshold,
        inventoryMode, sharingStatus,
        active: body.active !== false,
        createdAt: existing?.createdAt || now, updatedAt: now, updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.supportCatalog.length);
      if (existingIndex >= 0) state.supportCatalog[existingIndex] = record;
      else state.supportCatalog.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'support-catalog-updated-by-pic' : 'support-catalog-created-by-pic');
      sendJson(res, 200, { ok: true, item: sanitizeSupportCatalogItem(next, record), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Katalog Support Host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/support/catalog/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola katalog Support Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const index = state.supportCatalog.findIndex(item => item.id === id);
      if (index < 0) { sendJson(res, 404, { ok: false, message: 'Item Support Host tidak ditemukan.' }); return; }
      const hasHistory = state.supportReports.some(item => item.itemId === id);
      if (hasHistory) {
        state.supportCatalog[index] = normalizeSupportCatalogItem({
          ...state.supportCatalog[index], active: false, updatedAt: new Date().toISOString(), updatedBy: authSession.name || 'PIC'
        }, index);
      } else {
        state.supportCatalog.splice(index, 1);
      }
      const next = writeState(state);
      broadcastState(next, hasHistory ? 'support-catalog-deactivated-by-pic' : 'support-catalog-deleted-by-pic');
      sendJson(res, 200, { ok: true, deactivated: hasHistory, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Item Support Host tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/support/catalog/toggle-sharing') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengubah status Support Sharing.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const index = state.supportCatalog.findIndex(item => item.id === id);
      if (index < 0) { sendJson(res, 404, { ok: false, message: 'Item Support Host tidak ditemukan.' }); return; }
      const current = normalizeSupportCatalogItem(state.supportCatalog[index], index);
      if (current.inventoryMode !== 'sharing') {
        sendJson(res, 400, { ok: false, message: 'Tombol Tersedia / Habis hanya berlaku untuk item sharing.' });
        return;
      }
      const sharingStatus = String(body.sharingStatus || '') === 'Habis' ? 'Habis' : 'Tersedia';
      state.supportCatalog[index] = normalizeSupportCatalogItem({
        ...current,
        sharingStatus,
        updatedAt: new Date().toISOString(),
        updatedBy: authSession.name || 'PIC'
      }, index);
      const next = writeState(state);
      broadcastState(next, 'support-sharing-status-updated-by-pic');
      sendJson(res, 200, { ok: true, item: sanitizeSupportCatalogItem(next, state.supportCatalog[index]), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Status Support Sharing tidak dapat diperbarui.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/support/pickup/confirm') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 403, { ok: false, message: 'Konfirmasi ambil Support Host hanya dapat dilakukan dari akun Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const host = state.hosts.find(item => item.id === authSession.hostId && item.accountStatus !== 'Nonaktif');
      if (!host) { sendJson(res, 400, { ok: false, message: 'Akun Host tidak ditemukan atau sudah nonaktif.' }); return; }
      const reports = createSupportPickupReports(state, host, body, host.name || authSession.name || 'Host');
      state.supportReports = [...reports, ...(state.supportReports || [])];
      const next = writeState(state);
      broadcastState(next, 'support-pickup-confirmed-by-host');
      sendJson(res, 200, {
        ok: true,
        pickupId: reports[0]?.pickupId || '',
        reports: reports.map(supportReportSummary),
        state: filterStateForSession(next, authSession)
      });
    } catch (error) {
      const status = Number(error.statusCode) || (error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500);
      sendJson(res, status, { ok: false, message: error.message || 'Pengambilan Support Host tidak dapat dikonfirmasi.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/pic/support/report/detail') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Detail riwayat Support Host hanya dapat dilihat PIC.' });
      return;
    }
    const id = String(requestUrl.searchParams.get('id') || '').trim();
    const state = readState();
    const selected = state.supportReports.find(item => item.id === id);
    if (!selected) { sendJson(res, 404, { ok: false, message: 'Riwayat Support Host tidak ditemukan.' }); return; }
    const pickupId = String(selected.pickupId || '').trim();
    const reports = pickupId
      ? state.supportReports.filter(item => String(item.pickupId || '') === pickupId)
      : [selected];
    sendJson(res, 200, { ok: true, pickupId, reports });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/support/report/save') {
    if (!authSession || !['PIC', 'Host'].includes(authSession.role)) {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC atau Host yang dapat menyimpan report Support Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = state.supportReports.findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? state.supportReports[existingIndex] : null;
      const hostId = authSession.role === 'Host' ? String(authSession.hostId || '') : String(body.hostId || '').trim();
      const host = state.hosts.find(item => item.id === hostId && item.accountStatus !== 'Nonaktif');
      if (!host) { sendJson(res, 400, { ok: false, message: 'Host report Support Host tidak ditemukan atau sudah nonaktif.' }); return; }
      if (authSession.role === 'Host') {
        if (id || existing) {
          sendJson(res, 409, { ok: false, message: 'Pickup Support Host yang sudah dikonfirmasi tidak dapat diedit atau diulang oleh Host.' });
          return;
        }
        const reports = createSupportPickupReports(state, host, body, host.name || authSession.name || 'Host');
        state.supportReports = [...reports, ...(state.supportReports || [])];
        const next = writeState(state);
        broadcastState(next, 'support-pickup-confirmed-by-host');
        sendJson(res, 200, { ok: true, pickupId: reports[0]?.pickupId || '', reports: reports.map(supportReportSummary), report: supportReportSummary(reports[0]), state: filterStateForSession(next, authSession) });
        return;
      }
      if (authSession.role === 'Host' && existing && (existing.hostId !== hostId || existing.status !== 'Diajukan')) {
        sendJson(res, 403, { ok: false, message: 'Host hanya dapat mengubah report miliknya yang masih Diajukan.' }); return;
      }
      if (authSession.role === 'Host' && existingIndex < 0 && id) {
        sendJson(res, 403, { ok: false, message: 'Report Support Host tidak ditemukan.' }); return;
      }
      const itemId = String(body.itemId || existing?.itemId || '').trim();
      const item = state.supportCatalog.find(row => row.id === itemId);
      if (!item || (item.active === false && !existing)) {
        sendJson(res, 400, { ok: false, message: 'Pilih item Support Host yang aktif.' }); return;
      }
      const date = String(body.date || existing?.date || localDateInJakarta()).trim();
      const quantity = Math.max(1, Math.min(100000, Math.trunc(Number(body.quantity ?? existing?.quantity) || 0)));
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || quantity < 1) {
        sendJson(res, 400, { ok: false, message: 'Tanggal dan jumlah Support Host wajib valid.' }); return;
      }
      const requestedStatus = SUPPORT_REPORT_STATUSES.includes(String(body.status || '')) ? String(body.status) : (existing?.status || 'Diajukan');
      const status = authSession.role === 'Host' ? 'Diajukan' : requestedStatus;
      if (SUPPORT_COMMITTED_STATUSES.has(status)) {
        const availability = supportCatalogWithAvailability(state, item, existing?.id || '');
        const available = availability.availableQuantity;
        if (item.inventoryMode === 'sharing' && item.sharingStatus !== 'Tersedia') {
          sendJson(res, 409, { ok: false, message: `${item.name} sedang ditandai Habis oleh PIC.` }); return;
        }
        if (item.inventoryMode !== 'sharing' && quantity > available) {
          sendJson(res, 409, { ok: false, message: `Stok ${item.name} tersisa ${available} ${item.unit}; jumlah ${quantity} tidak dapat disetujui.` }); return;
        }
      }
      const studio = String(body.studio || existing?.studio || '').trim().slice(0, 120);
      if (studio && !validStudio(state, studio, false)) {
        sendJson(res, 400, { ok: false, message: 'Studio Support Host tidak ditemukan.' }); return;
      }
      const now = new Date().toISOString();
      const record = normalizeSupportReport({
        ...(existing || {}), ...body,
        id: existing?.id || `support-report-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        date, hostId, hostName: host.name, studio,
        itemId: item.id, itemName: item.name, category: item.category, unit: item.unit, inventoryMode: item.inventoryMode, quantity, status,
        purpose: String(body.purpose || existing?.purpose || 'Support Host').trim().slice(0, 240),
        note: String(body.note || existing?.note || '').trim().slice(0, 1200),
        requestedAt: existing?.requestedAt || now, createdAt: existing?.createdAt || now, updatedAt: now,
        updatedBy: authSession.name || authSession.role
      }, existingIndex >= 0 ? existingIndex : state.supportReports.length);
      if (existingIndex >= 0) state.supportReports[existingIndex] = record;
      else state.supportReports.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'support-report-updated' : 'support-report-created');
      sendJson(res, 200, { ok: true, report: record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Report Support Host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/support/report/delete') {
    if (!authSession || !['PIC', 'Host'].includes(authSession.role)) {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC atau Host yang dapat menghapus report Support Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const index = state.supportReports.findIndex(item => item.id === id);
      if (index < 0) { sendJson(res, 404, { ok: false, message: 'Report Support Host tidak ditemukan.' }); return; }
      const report = state.supportReports[index];
      if (authSession.role === 'Host') {
        sendJson(res, 403, { ok: false, message: 'Riwayat pickup yang sudah dikonfirmasi tidak dapat dihapus oleh Host.' }); return;
      }
      state.supportReports.splice(index, 1);
      const next = writeState(state);
      broadcastState(next, 'support-report-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Report Support Host tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/asset-loans/view') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat melihat pengajuan aset.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const requestedId = String(body.id || '').trim();
      const state = readState();
      const now = new Date().toISOString();
      let changed = false;
      state.assetLoans = (state.assetLoans || []).map(item => {
        if (item.status !== 'Menunggu' || (requestedId && item.id !== requestedId)) return item;
        changed = true;
        return normalizeAssetLoan({ ...item, picViewedAt: now, viewedBy: authSession.name || 'PIC', lastReminderAt: now, updatedAt: now, updatedBy: authSession.name || 'PIC' });
      });
      const next = changed ? writeState(state) : state;
      if (changed) broadcastState(next, 'asset-loan-viewed-by-pic');
      sendJson(res, 200, { ok: true, changed, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Status notifikasi pengajuan aset tidak dapat diperbarui.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/asset-loans/decision') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat memutuskan pengajuan aset.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const action = String(body.action || '').toLowerCase() === 'approve' ? 'approve' : String(body.action || '').toLowerCase() === 'reject' ? 'reject' : '';
      const picSignature = String(body.picSignature || '').trim();
      const decisionNote = String(body.decisionNote || '').trim().slice(0, 1600);
      const state = readState();
      const index = state.assetLoans.findIndex(item => item.id === id);
      if (index < 0) { sendJson(res, 404, { ok: false, message: 'Pengajuan peminjaman aset tidak ditemukan.' }); return; }
      const loan = state.assetLoans[index];
      if (loan.status !== 'Menunggu') { sendJson(res, 409, { ok: false, message: `Pengajuan sudah berstatus ${loan.status}.`, loan: sanitizeAssetLoan(loan) }); return; }
      if (!action) { sendJson(res, 400, { ok: false, message: 'Keputusan PIC tidak valid.' }); return; }
      if (action === 'approve' && (!picSignature || !validateEvidenceImage(picSignature, 700 * 1024))) {
        sendJson(res, 400, { ok: false, message: 'Tanda tangan PIC wajib diisi untuk ACC.' });
        return;
      }
      if (action === 'approve') {
        for (const row of loan.items || []) {
          const asset = state.assets.find(item => item.id === row.assetId);
          if (!asset) { sendJson(res, 409, { ok: false, message: `Aset ${row.assetName} sudah tidak tersedia.` }); return; }
          const unavailableReason = assetLoanUnavailableReason(asset);
          if (unavailableReason) { sendJson(res, 409, { ok: false, message: `Aset ${asset.name} tidak dapat di-ACC. ${unavailableReason}` }); return; }
          const available = Math.max(0, asset.quantity - reservedAssetQuantity(state, asset.id, loan, loan.id));
          if (row.quantity > available) { sendJson(res, 409, { ok: false, message: `${asset.name} hanya tersisa ${available} unit.` }); return; }
        }
      }
      const now = new Date().toISOString();
      state.assetLoans[index] = normalizeAssetLoan({
        ...loan,
        status: action === 'approve' ? 'Disetujui' : 'Ditolak',
        picId: authSession.picId || '',
        picName: authSession.name || 'PIC',
        picSignature: action === 'approve' ? picSignature : '',
        decisionNote,
        picViewedAt: loan.picViewedAt || now,
        viewedBy: loan.viewedBy || authSession.name || 'PIC',
        lastReminderAt: now,
        decidedAt: now,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      });
      const codeIndex = state.assetLoanCodes.findIndex(item => item.code === loan.code);
      if (codeIndex >= 0) state.assetLoanCodes[codeIndex] = normalizeAssetLoanCode({ ...state.assetLoanCodes[codeIndex], status: state.assetLoans[index].status, updatedAt: now });
      const next = writeState(state);
      broadcastState(next, action === 'approve' ? 'asset-loan-approved-by-pic' : 'asset-loan-rejected-by-pic');
      sendJson(res, 200, { ok: true, loan: sanitizeAssetLoan(next.assetLoans[index]), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500, { ok: false, message: 'Keputusan peminjaman aset tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/cleaning-duty/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur jadwal piket.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = (state.cleaningDutySchedules || []).findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? state.cleaningDutySchedules[existingIndex] : null;
      const date = String(body.date || '').trim();
      const startTime = normalizeScheduleTimeValue(body.startTime || body.start);
      const endTime = normalizeScheduleTimeValue(body.endTime || body.end);
      const hostIds = uniqueStringIds(body.hostIds || body.hostId);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        sendJson(res, 400, { ok: false, message: 'Tanggal piket wajib valid.' });
        return;
      }
      if (!startTime || !endTime) {
        sendJson(res, 400, { ok: false, message: 'Jam mulai dan selesai piket wajib diisi.' });
        return;
      }
      if (!hostIds.length) {
        sendJson(res, 400, { ok: false, message: 'Pilih minimal satu Host untuk jadwal piket.' });
        return;
      }
      const activeHosts = new Set(state.hosts.filter(host => host.accountStatus !== 'Nonaktif').map(host => host.id));
      const invalidHost = hostIds.find(hostId => !activeHosts.has(hostId));
      if (invalidHost) {
        sendJson(res, 400, { ok: false, message: 'Ada Host yang tidak aktif atau tidak ditemukan.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeCleaningDutySchedule({
        ...(existing || {}),
        id: existing?.id || `cleaning-duty-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        date,
        startTime,
        endTime,
        hostIds,
        note: body.note,
        createdAt: existing?.createdAt || now,
        createdBy: existing?.createdBy || authSession.name || 'PIC',
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.cleaningDutySchedules.length);
      if (existingIndex >= 0) state.cleaningDutySchedules[existingIndex] = record;
      else state.cleaningDutySchedules.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'cleaning-duty-updated-by-pic' : 'cleaning-duty-created-by-pic');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Jadwal piket tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/cleaning-duty/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus jadwal piket.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      if (!state.cleaningDutySchedules.some(item => item.id === id)) {
        sendJson(res, 404, { ok: false, message: 'Jadwal piket tidak ditemukan.' });
        return;
      }
      /* Report tidak ikut dihapus agar dokumentasi hasil piket tetap menjadi
         riwayat PIC meskipun jadwal dikoreksi atau dibersihkan. */
      state.cleaningDutySchedules = state.cleaningDutySchedules.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'cleaning-duty-deleted-by-pic');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Jadwal piket tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'GET' && /^\/api\/live-sop\/tutorial\/[^/]+$/.test(requestUrl.pathname)) {
    if (!authSession || !['PIC', 'Host', 'Manager'].includes(authSession.role)) {
      sendJson(res, 403, { ok: false, message: 'Login diperlukan untuk membuka video tutorial.' });
      return;
    }
    try {
      const tutorialId = decodeURIComponent(requestUrl.pathname.split('/').pop() || '').trim();
      const state = readState();
      const tutorial = (state.liveTutorialVideos || []).find(item => item.id === tutorialId);
      if (!tutorial) {
        sendJson(res, 404, { ok: false, message: 'Video tutorial tidak ditemukan.' });
        return;
      }
      const video = decodeBase64Payload(tutorial.videoData);
      const mimeType = normalizeTutorialMime(tutorial.mimeType);
      if (!video || !mimeType) {
        sendJson(res, 410, { ok: false, message: 'Data video tutorial tidak tersedia.' });
        return;
      }
      const fileName = tutorial.fileName || `tutorial-live-streaming-${tutorial.id}.mp4`;
      const disposition = requestUrl.searchParams.get('download') === '1' ? 'attachment' : 'inline';
      sendMedia(res, 200, video, mimeType, fileName, disposition);
    } catch (error) {
      sendJson(res, 500, { ok: false, message: 'Video tutorial tidak dapat dibuka.' });
    }
    return;
  }

  if (req.method === 'GET' && /^\/api\/live-sop\/document\/[^/]+$/.test(requestUrl.pathname)) {
    if (!authSession || !['PIC', 'Host', 'Manager'].includes(authSession.role)) {
      sendJson(res, 403, { ok: false, message: 'Login diperlukan untuk membuka SOP.' });
      return;
    }
    try {
      const documentId = decodeURIComponent(requestUrl.pathname.split('/').pop() || '').trim();
      const state = readState();
      const document = (state.liveSopDocuments || []).find(item => item.id === documentId);
      if (!document || (document.sourceType !== 'pdf' && !/\.pdf$/i.test(document.sourceFileName || ''))) {
        sendJson(res, 404, { ok: false, message: 'Dokumen PDF SOP tidak ditemukan.' });
        return;
      }
      const pdf = decodeBase64Payload(document.fileData || document.pdfData);
      if (!pdf || pdf.length < 5 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
        sendJson(res, 410, { ok: false, message: 'File PDF SOP tidak tersedia atau tidak valid.' });
        return;
      }
      const fileName = document.sourceFileName || `${document.title || 'SOP Live Streaming'}.pdf`;
      const disposition = requestUrl.searchParams.get('download') === '1' ? 'attachment' : 'inline';
      sendMedia(res, 200, pdf, 'application/pdf', fileName, disposition);
    } catch (error) {
      sendJson(res, 500, { ok: false, message: 'PDF SOP tidak dapat dibuka.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-sop/document/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola SOP Live Streaming.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = (state.liveSopDocuments || []).findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? state.liveSopDocuments[existingIndex] : null;
      const sourceFileName = String(body.fileName || body.sourceFileName || existing?.sourceFileName || '').trim().slice(0, 240);
      const incomingFileData = String(body.fileData || body.dataBase64 || '').trim();
      let text = String(body.text || body.content || '').replace(/\r\n?/g, '\n').trim();
      let sourceType = String(body.sourceType || existing?.sourceType || (/\.pdf$/i.test(sourceFileName) ? 'pdf' : 'docx')).toLowerCase() === 'pdf' ? 'pdf' : 'docx';
      let mimeType = sourceType === 'pdf' ? 'application/pdf' : '';
      let fileData = sourceType === 'pdf' ? String(existing?.fileData || existing?.pdfData || '') : '';
      let fileSizeBytes = sourceType === 'pdf' ? Number(existing?.fileSizeBytes) || decodeBase64Payload(fileData)?.length || 0 : 0;
      if (incomingFileData) {
        const documentBuffer = decodeBase64Payload(incomingFileData);
        if (!documentBuffer || documentBuffer.length > LIVE_SOP_DOCUMENT_MAX_BYTES) {
          sendJson(res, 413, { ok: false, message: 'File SOP maksimal 10 MB dan harus dapat dibaca.' });
          return;
        }
        if (/\.pdf$/i.test(sourceFileName) || sourceType === 'pdf') {
          if (!/\.pdf$/i.test(sourceFileName) || documentBuffer.length < 5 || documentBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
            sendJson(res, 400, { ok: false, message: 'Isi file tidak dikenali sebagai PDF yang valid.' });
            return;
          }
          sourceType = 'pdf';
          mimeType = 'application/pdf';
          fileData = incomingFileData;
          fileSizeBytes = documentBuffer.length;
          text = '';
        } else if (/\.docx$/i.test(sourceFileName)) {
          /* Keep the legacy upload route usable for older clients while the
             current PIC form accepts PDF only. Legacy records stay readable. */
          sourceType = 'docx';
          text = parseDocxText(documentBuffer);
          fileData = '';
          fileSizeBytes = 0;
        } else {
          sendJson(res, 400, { ok: false, message: 'File SOP harus PDF.' });
          return;
        }
      }
      if (text.length > LIVE_SOP_TEXT_MAX_CHARS) text = text.slice(0, LIVE_SOP_TEXT_MAX_CHARS).trim();
      const title = String(body.title || sourceFileName.replace(/\.(?:pdf|docx)$/i, '') || existing?.title || '').trim().slice(0, 240);
      const existingPdf = Boolean(existing && (existing.sourceType === 'pdf' || /\.pdf$/i.test(existing.sourceFileName || '')) && (existing.fileData || existing.pdfData || existing.hasFile));
      if (!title || (sourceType === 'pdf' ? !(incomingFileData || existingPdf) : !text)) {
        sendJson(res, 400, { ok: false, message: 'Judul dan file PDF SOP wajib diisi.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeLiveSopDocument({
        ...(existing || {}),
        id: existing?.id || `live-sop-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        title,
        text: sourceType === 'pdf' ? '' : text,
        sourceType,
        mimeType,
        fileData: sourceType === 'pdf' ? fileData : '',
        fileSizeBytes,
        sourceFileName: sourceFileName || existing?.sourceFileName || `${title}.${sourceType === 'pdf' ? 'pdf' : 'docx'}`,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.liveSopDocuments.length);
      if (existingIndex >= 0) state.liveSopDocuments[existingIndex] = record;
      else state.liveSopDocuments.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'live-sop-document-updated-by-pic' : 'live-sop-document-created-by-pic');
      sendJson(res, 200, { ok: true, record: sanitizeLiveSopDocument(record), state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = error.message === 'PAYLOAD_TOO_LARGE' ? 413 : error.message === 'INVALID_JSON' ? 400 : 400;
      sendJson(res, status, { ok: false, message: error.message || 'SOP PDF tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-sop/document/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola SOP Live Streaming.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      if (!(state.liveSopDocuments || []).some(item => item.id === id)) {
        sendJson(res, 404, { ok: false, message: 'SOP Live Streaming tidak ditemukan.' });
        return;
      }
      state.liveSopDocuments = state.liveSopDocuments.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'live-sop-document-deleted-by-pic');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'SOP Live Streaming tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-sop/tutorial/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola video tutorial.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = (state.liveTutorialVideos || []).findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? state.liveTutorialVideos[existingIndex] : null;
      const fileName = String(body.fileName || existing?.fileName || '').trim().slice(0, 240);
      const incomingFileData = String(body.fileData || body.dataBase64 || '').trim();
      let videoData = existing?.videoData || '';
      let mimeType = inferTutorialMime(body.mimeType, fileName) || normalizeTutorialMime(existing?.mimeType);
      let fileSizeBytes = Number(existing?.fileSizeBytes) || 0;
      if (incomingFileData) {
        const videoBuffer = decodeBase64Payload(incomingFileData);
        mimeType = inferTutorialMime(body.mimeType || incomingFileData.match(/^data:([^;]+);/i)?.[1], fileName);
        if (!videoBuffer || !mimeType) {
          sendJson(res, 400, { ok: false, message: 'Video harus berformat MP4, WebM, OGG, atau MOV.' });
          return;
        }
        if (videoBuffer.length > LIVE_TUTORIAL_VIDEO_MAX_BYTES) {
          sendJson(res, 413, { ok: false, message: 'Ukuran video tutorial maksimal 24 MB.' });
          return;
        }
        videoData = `data:${mimeType};base64,${videoBuffer.toString('base64')}`;
        fileSizeBytes = videoBuffer.length;
      }
      const title = String(body.title || '').trim().slice(0, 240);
      if (!title || !videoData || !mimeType) {
        sendJson(res, 400, { ok: false, message: 'Nama tutorial wajib diisi dan video tutorial harus tersedia.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeLiveTutorialVideo({
        ...(existing || {}),
        id: existing?.id || `live-tutorial-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        title,
        description: String(body.description || existing?.description || '').trim().slice(0, 1200),
        fileName: fileName || existing?.fileName || `tutorial-live-streaming-${Date.now()}.mp4`,
        mimeType,
        videoData,
        fileSizeBytes,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.liveTutorialVideos.length);
      if (!record.videoData) {
        sendJson(res, 400, { ok: false, message: 'Data video tutorial tidak valid atau kosong.' });
        return;
      }
      if (existingIndex >= 0) state.liveTutorialVideos[existingIndex] = record;
      else state.liveTutorialVideos.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'live-sop-tutorial-updated-by-pic' : 'live-sop-tutorial-created-by-pic');
      sendJson(res, 200, { ok: true, tutorial: sanitizeLiveTutorialVideo(record), state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = error.message === 'PAYLOAD_TOO_LARGE' ? 413 : error.message === 'INVALID_JSON' ? 400 : 400;
      sendJson(res, status, { ok: false, message: error.message || 'Video tutorial tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-sop/tutorial/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola video tutorial.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      if (!(state.liveTutorialVideos || []).some(item => item.id === id)) {
        sendJson(res, 404, { ok: false, message: 'Video tutorial tidak ditemukan.' });
        return;
      }
      state.liveTutorialVideos = state.liveTutorialVideos.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'live-sop-tutorial-deleted-by-pic');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Video tutorial tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/host/summary-gmv') {
    if (!authSession) {
      sendJson(res, 401, { ok: false, message: 'Sesi login diperlukan.' });
      return;
    }
    if (authSession.mustChangePassword === true) {
      sendJson(res, 403, { ok: false, code: 'PASSWORD_CHANGE_REQUIRED', message: 'Password baru wajib dibuat sebelum dashboard dapat dibuka.' });
      return;
    }
    if (authSession.role !== 'Host') {
      sendJson(res, 403, { ok: false, message: 'Ringkasan GMV Team hanya tersedia untuk akun Host.' });
      return;
    }
    const start = String(requestUrl.searchParams.get('start') || '').trim();
    const end = String(requestUrl.searchParams.get('end') || '').trim();
    if (!validHostSummaryDate(start) || !validHostSummaryDate(end) || start > end) {
      sendJson(res, 400, { ok: false, message: 'Rentang tanggal Ringkasan Host tidak valid.' });
      return;
    }
    const dayCount = Math.floor((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400000) + 1;
    if (dayCount > 4000) {
      sendJson(res, 400, { ok: false, message: 'Rentang tanggal maksimal 4.000 hari.' });
      return;
    }
    const currentState = readState();
    res.setHeader('Cache-Control', 'no-store, no-cache, max-age=0, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    sendJson(res, 200, { ok: true, ...buildHostSummaryGmv(currentState, start, end) });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/public/free-stock/access') {
    if (REQUIRE_HTTPS_FOR_AUTH && !isSecureRequest(req)) {
      sendJson(res, 403, { ok: false, message: 'Kode akses hanya dapat diproses melalui koneksi HTTPS.' });
      return;
    }
    const rate = loginRateAllowed(req, 'FREE_STOCK', 'shared-code');
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfter || Math.ceil(LOGIN_RATE_WINDOW_MS / 1000)));
      sendJson(res, 429, { ok: false, message: 'Terlalu banyak percobaan. Coba lagi beberapa menit.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      if (!freeStockAccessCodeMatches(body?.code)) {
        registerLoginFailure(rate.key);
        sendJson(res, 401, { ok: false, message: 'Kode akses tidak sesuai.' });
        return;
      }
      clearLoginFailures(rate.key);
      const now = Date.now();
      for (const [token, value] of freeStockAccessTokens) if (Number(value?.expiresAt || 0) <= now) freeStockAccessTokens.delete(token);
      const token = crypto.randomBytes(32).toString('base64url');
      const expiresAt = now + FREE_STOCK_ACCESS_TOKEN_TTL_MS;
      freeStockAccessTokens.set(token, { expiresAt, ip: requestIp(req) });
      res.setHeader('Cache-Control', 'no-store, no-cache, max-age=0, must-revalidate, private');
      sendJson(res, 200, { ok: true, token, expiresAt });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500, { ok: false, message: 'Akses input stok Free tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/public/free-stock/state') {
    if (!freeStockAccessSession(req)) {
      sendJson(res, 401, { ok: false, message: 'Kode akses berakhir. Masukkan kembali kode untuk melanjutkan.' });
      return;
    }
    const state = readState();
    res.setHeader('Cache-Control', 'no-store, no-cache, max-age=0, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    sendJson(res, 200, { ok: true, state: publicFreeStockInputState(state), updatedAt: new Date().toISOString() });
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/state') {
    if (!authSession && req.headers.authorization) {
      sendJson(res, 401, { ok: false, code: 'SESSION_EXPIRED', message: 'Sesi telah berakhir. Silakan login kembali.' });
      return;
    }
    const state = readState();
    sendJson(res, 200, { state: filterOpeningState(state, authSession, requestUrl), syncRevision: authSession ? currentSyncRevision() : undefined, updatedAt: new Date().toISOString() });
    return;
  }

  if (requestUrl.pathname === '/api/pic/screen-monitor/access-code' && req.method === 'GET') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola kode akses Ringkasan Layar.' }); return; }
    const state = readState();
    const managed = state.security?.screenMonitorAccess;
    const configured = managed && typeof managed === 'object'
      ? managed.enabled === true
      : Boolean(process.env.RINGKASAN_LAYAR_ACCESS_CODE);
    sendJson(res, 200, { ok: true, configured, source: managed ? (managed.enabled === true ? 'pic' : 'disabled') : (configured ? 'legacy' : 'none'), updatedAt: String(managed?.updatedAt || '') });
    return;
  }
  if (requestUrl.pathname === '/api/pic/screen-monitor/access-code' && ['POST', 'DELETE'].includes(req.method)) {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola kode akses Ringkasan Layar.' }); return; }
    try {
      const body = req.method === 'POST' ? await parseJsonBody(req) : {};
      const code = String(body.code || '').trim();
      if (req.method === 'POST' && (code.length < 4 || code.length > 64)) { sendJson(res, 400, { ok: false, message: 'Kode akses harus terdiri dari 4 sampai 64 karakter.' }); return; }
      const state = readState();
      const now = new Date().toISOString();
      state.security = { ...(state.security || {}) };
      if (req.method === 'POST') {
        const salt = crypto.randomBytes(16).toString('hex');
        const digest = crypto.pbkdf2Sync(code, salt, SCREEN_MONITOR_CODE_PBKDF2_ITERATIONS, 32, 'sha256').toString('hex');
        state.security.screenMonitorAccess = { enabled: true, salt, digest, revision: crypto.randomBytes(16).toString('hex'), updatedAt: now, updatedBy: String(authSession.name || 'PIC') };
      } else {
        state.security.screenMonitorAccess = { enabled: false, revision: crypto.randomBytes(16).toString('hex'), updatedAt: now, updatedBy: String(authSession.name || 'PIC') };
      }
      const next = writeState(state);
      broadcastState(next, req.method === 'POST' ? 'pic-screen-monitor-access-code-updated' : 'pic-screen-monitor-access-code-deleted');
      sendJson(res, 200, { ok: true, configured: req.method === 'POST', updatedAt: now, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Kode akses Ringkasan Layar tidak dapat disimpan.' });
    }
    return;
  }

  if (requestUrl.pathname === '/api/screen/monitor/clock' && req.method === 'GET') {
    const now = Date.now();
    sendJson(res, 200, { ok: true, serverTime: new Date(now).toISOString(), operationalDate: screenMonitorOperationalDate(now) });
    return;
  }
  if (requestUrl.pathname === '/api/screen/monitor/access' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const credential = screenMonitorCredential(state);
      if (!credential) { sendJson(res, 503, { ok: false, message: 'Kode akses Ringkasan Layar belum diatur oleh PIC.' }); return; }
      let accessToken = String(body.accessToken || '').trim();
      if (!verifyScreenMonitorAccessToken(accessToken, credential)) {
        accessToken = '';
        const suppliedCode = String(body.code || '').trim();
        if (!verifyScreenMonitorCode(suppliedCode, credential)) { sendJson(res, 401, { ok: false, code: 'INVALID_SCREEN_ACCESS_CODE', message: 'Kode akses tidak sesuai.' }); return; }
        accessToken = createScreenMonitorAccessToken(credential);
      }
      const now = Date.now();
      sendJson(res, 200, { ok: true, accessToken, expiresAt: new Date(now + SCREEN_MONITOR_TOKEN_TTL_MS).toISOString(), serverTime: new Date(now).toISOString(), operationalDate: screenMonitorOperationalDate(now) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Kode akses tidak dapat diverifikasi.' });
    }
    return;
  }
  if (requestUrl.pathname === '/api/screen/monitor/snapshot' && req.method === 'GET') {
    const state = readState();
    const credential = screenMonitorCredential(state);
    const token = String(req.headers['x-screen-monitor-token'] || '').trim();
    if (!credential || !verifyScreenMonitorAccessToken(token, credential)) { sendJson(res, 403, { ok: false, code: 'SCREEN_ACCESS_REQUIRED', message: 'Masukkan kembali kode akses Ringkasan Layar.' }); return; }
    const now = Date.now();
    const meta = screenMonitorSnapshotMeta(state, now);
    sendJson(res, 200, { ok: true, serverTime: new Date(now).toISOString(), ...meta, monitorState: screenMonitorDataProjection(state, meta.operationalDate), version: Number(state.version || 0) });
    return;
  }

  if (['GET', 'POST'].includes(req.method) && requestUrl.pathname === '/api/pic/report-export') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengunduh report Word atau PowerPoint.' });
      return;
    }
    try {
      const requestBody = req.method === 'POST' ? await parseJsonBody(req) : {};
      const getInput = key => Object.prototype.hasOwnProperty.call(requestBody, key) ? requestBody[key] : requestUrl.searchParams.get(key);
      const kind = getInput('kind') === 'imc' ? 'imc' : 'weekly';
      const format = getInput('format') === 'pptx' ? 'pptx' : 'docx';
      const month = String(getInput('month') || '').trim();
      const week = Math.max(1, Math.min(4, Math.trunc(Number(getInput('week')) || 1)));
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        sendJson(res, 400, { ok: false, message: 'Bulan report tidak valid.' });
        return;
      }
      const payrollInput = getInput('payrollRows');
      const payrollJson = typeof payrollInput === 'string' ? payrollInput : payrollInput == null ? '' : JSON.stringify(payrollInput);
      if (Buffer.byteLength(payrollJson, 'utf8') > 2 * 1024 * 1024) {
        sendJson(res, 413, { ok: false, message: 'Rincian Ujroh terlalu besar untuk disertakan dalam report.' });
        return;
      }
      let payrollRows = [];
      if (payrollJson) {
        const incomingPayroll = Array.isArray(payrollInput) ? payrollInput : JSON.parse(payrollJson);
        if (!Array.isArray(incomingPayroll)) throw new Error('Rincian Ujroh report tidak valid.');
        payrollRows = incomingPayroll.slice(0, 300).map(row => ({
          hostId: String(row?.hostId || '').slice(0, 120), hostName: String(row?.hostName || 'Host').slice(0, 160), employment: String(row?.employment || '-').slice(0, 80),
          days: (Array.isArray(row?.days) ? row.days : []).slice(0, 35).map(day => ({
            date: /^\d{4}-\d{2}-\d{2}$/.test(String(day?.date || '')) ? String(day.date) : '', attended: day?.attended === true,
            actualMinutes: Math.max(0, Math.round(Number(day?.actualMinutes) || 0)), baseAmount: Math.max(0, Number(day?.baseAmount) || 0),
            shiftBonus: Math.max(0, Number(day?.shiftBonus) || 0), transportAmount: Math.max(0, Number(day?.transportAmount) || 0),
            overtimeMinutes: Math.max(0, Math.round(Number(day?.overtimeMinutes) || 0)), overtimeAmount: Math.max(0, Number(day?.overtimeAmount) || 0),
            deficitRemaining: Math.max(0, Math.round(Number(day?.deficitRemaining) || 0))
          }))
        })).filter(row => row.hostId);
      }
      const rankingInput = getInput('hostRankingRows');
      const hostRankingRows = (Array.isArray(rankingInput) ? rankingInput : []).slice(0, 300).map(row => ({
        rankPosition: Math.max(1, Math.trunc(Number(row?.rankPosition || row?.rank) || 1)),
        hostId: String(row?.hostId || '').slice(0, 120), hostName: String(row?.hostName || row?.host || 'Host').slice(0, 160), employment: String(row?.employment || '-').slice(0, 80),
        hasData: row?.hasData !== false, score: Math.max(0, Math.min(100, Number(row?.score) || 0)), tier: String(row?.tier || '—').slice(0, 80),
        reports: Math.max(0, Math.trunc(Number(row?.reports) || 0)), gmv: Math.max(0, Number(row?.gmv) || 0), durationMinutes: Math.max(0, Number(row?.durationMinutes) || 0),
        attendanceRate: Math.max(0, Math.min(100, Number(row?.attendanceRate) || 0)), violationPenalty: Math.max(0, Number(row?.violationPenalty) || 0),
        lateLivePenalty: Math.max(0, Number(row?.lateLivePenalty) || 0), supportBonus: Math.max(0, Number(row?.supportBonus) || 0),
        manualScore: row?.manualScore == null || row.manualScore === '' ? null : Math.max(0, Math.min(100, Number(row.manualScore) || 0))
      })).filter(row => row.hostId && row.hasData);
      const artifact = buildReportArtifact(readState(), { kind, month, week, format, payrollRows, hostRankingRows });
      const suffix = kind === 'imc' ? `imc-${month}` : `week-${week}-${month}`;
      sendDownload(res, 200, artifact.buffer, artifact.mime, `ciomy-report-${suffix}.${artifact.extension}`);
    } catch (error) {
      const status = error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      sendJson(res, status, { ok: false, message: error.message || 'Report tidak dapat dibuat.' });
    }
    return;
  }

  if (req.method === 'GET' && ['/api/pic/violation-history-export', '/api/pic/host-violations-export'].includes(requestUrl.pathname)) {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengunduh riwayat pelanggaran Host.' });
      return;
    }
    try {
      const period = ['week', 'month', 'custom'].includes(requestUrl.searchParams.get('period')) ? requestUrl.searchParams.get('period') : 'month';
      const anchor = String(requestUrl.searchParams.get('date') || localDateInJakarta()).trim();
      const requestedMonth = String(requestUrl.searchParams.get('month') || anchor.slice(0, 7)).trim();
      let start = String(requestUrl.searchParams.get('start') || '').trim();
      let end = String(requestUrl.searchParams.get('end') || '').trim();
      if (period === 'week') {
        const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(anchor) ? anchor : localDateInJakarta();
        const parsed = new Date(`${baseDate}T12:00:00+07:00`);
        const day = parsed.getUTCDay() || 7;
        parsed.setUTCDate(parsed.getUTCDate() - day + 1);
        start = jakartaDateFromIso(parsed.toISOString());
        parsed.setUTCDate(parsed.getUTCDate() + 6);
        end = jakartaDateFromIso(parsed.toISOString());
      } else if (period === 'month') {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)) {
          sendJson(res, 400, { ok: false, message: 'Bulan riwayat tidak valid.' });
          return;
        }
        const [year, month] = requestedMonth.split('-').map(Number);
        start = `${requestedMonth}-01`;
        end = `${requestedMonth}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end) {
        sendJson(res, 400, { ok: false, message: 'Rentang tanggal riwayat tidak valid.' });
        return;
      }
      if (new Date(`${start}T00:00:00Z`).toISOString().slice(0, 10) !== start || new Date(`${end}T00:00:00Z`).toISOString().slice(0, 10) !== end) {
        sendJson(res, 400, { ok: false, message: 'Tanggal mulai atau tanggal akhir tidak valid.' });
        return;
      }
      const state = readState();
      const requestedAccountId = String(requestUrl.searchParams.get('accountId') || '').trim();
      const requestedFormat = String(requestUrl.searchParams.get('format') || 'docx').toLowerCase();
      if (!['docx', 'xlsx'].includes(requestedFormat)) { sendJson(res, 400, { ok: false, message: 'Format riwayat tidak didukung.' }); return; }
      const selectedAccount = requestedAccountId ? findLiveAccount(state, requestedAccountId) : null;
      if (requestedAccountId && !selectedAccount) { sendJson(res, 404, { ok: false, message: 'Akun yang dipilih tidak ditemukan.' }); return; }
      const hostsById = new Map((state.hosts || []).map(host => [host.id, host]));
      const categoriesById = new Map((state.hostViolationCategories || []).map(category => [category.id, category]));
      const accountRows = (state.accountHealthRecords || [])
        .filter(item => !requestedAccountId || String(item.accountId) === requestedAccountId)
        .map(item => ({
          source: 'Akun Live',
          recordStatus: item.voided ? 'Dibatalkan' : 'Aktif',
          date: jakartaDateFromIso(item.recordedAt) || item.date || String(item.recordedAt || '').slice(0, 10),
          dateTime: item.recordedAt || '',
          host: item.hostName || hostsById.get(item.hostId)?.name || '—',
          account: item.accountName || '—',
          platform: item.platform || findLiveAccount(state, item.accountId)?.platform || '—',
          studio: item.studio || findLiveAccount(state, item.accountId)?.studio || '—',
          category: item.violationType || 'Pelanggaran',
          points: Number(item.penaltyPoints || 0),
          appealStatus: item.appealStatus || 'Catatan lama',
          appealNarrative: item.appealNarrative || '',
          decisionNote: item.decisionNote || item.actionTaken || '',
          accountPointBefore: item.accountPointBefore,
          accountPointAfter: item.accountPointAfter ?? item.remainingPoints,
          accountPointDelta: item.accountPointDelta,
          hostPenaltyBefore: item.hostPenaltyBefore,
          hostPenaltyAfter: item.hostPenaltyAfter ?? item.hostPenaltyPoints ?? item.penaltyPoints,
          hostPenaltyPoints: item.hostPenaltyPoints ?? item.penaltyPoints,
          hostPenaltyStatus: item.hostPenaltyStatus || '',
          actor: item.createdBy || 'PIC',
          updatedAt: item.updatedAt || item.createdAt || '',
          auditHistory: Array.isArray(item.auditHistory) ? item.auditHistory : [],
          detail: item.violationDetail || '',
          action: item.actionTaken || '',
          evidenceImage: item.evidenceImage || '',
          evidenceFileName: item.evidenceFileName || '',
          evidenceNote: item.evidenceNote || ''
        }));
      const hostRows = (state.hostViolations || []).map(item => ({
        source: 'Pelanggaran Host',
        date: item.date || String(item.createdAt || '').slice(0, 10),
        host: hostsById.get(item.hostId)?.name || item.hostId || '—',
        account: '—',
        category: categoriesById.get(item.category)?.name || item.category || 'Pelanggaran',
        points: Number(item.points || 0),
        detail: item.detail || '',
        action: item.evidenceNote || '',
        evidenceImage: item.evidenceImage || '',
        evidenceFileName: item.evidenceFileName || '',
        evidenceNote: item.evidenceNote || ''
      }));
      const rows = [...accountRows, ...hostRows]
        .filter(item => /^\d{4}-\d{2}-\d{2}$/.test(String(item.date || '')) && item.date >= start && item.date <= end)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(a.host).localeCompare(String(b.host), 'id-ID'));
      if (requestedFormat === 'xlsx') {
        const reportRows = accountRows.filter(item => /^\d{4}-\d{2}-\d{2}$/.test(String(item.date || '')) && item.date >= start && item.date <= end)
          .sort((a, b) => String(a.dateTime || a.date).localeCompare(String(b.dateTime || b.date)));
        const workbook = buildViolationHistoryWorkbook({ rows: reportRows, start, end, accountLabel: selectedAccount ? `${selectedAccount.name} · ${selectedAccount.platform}` : 'Semua akun', generatedAt: new Date().toISOString() });
        sendDownload(res, 200, workbook, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `riwayat-pelanggaran-akun-${start}-${end}.xlsx`);
        return;
      }
      const docx = buildViolationHistoryDocx({ rows, start, end, generatedAt: new Date().toISOString() });
      sendDownload(res, 200, docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', `riwayat-pelanggaran-host-${period}-${start}-${end}.docx`);
    } catch (error) {
      sendJson(res, 500, { ok: false, message: error.message || 'Dokumen riwayat pelanggaran tidak dapat dibuat.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/pic/database-backup') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengunduh backup database.' });
      return;
    }
    try {
      const workbook = buildDatabaseBackupWorkbook(readState());
      sendDownload(res, 200, workbook, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `ciomy-database-backup-${new Date().toISOString().slice(0, 10)}.xlsx`);
    } catch (error) {
      sendJson(res, 500, { ok: false, message: error.message || 'Backup database tidak dapat dibuat.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/pic/backup/status') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat melihat status backup.' });
      return;
    }
    try {
      const backupRoot = path.resolve(RESET_BACKUP_DIR);
      const files = fs.existsSync(backupRoot)
        ? fs.readdirSync(backupRoot).filter(name => /^ciomy-(?:reset|scheduled)-.*\.json$/.test(name)).map(name => {
          let updatedAt = '';
          try { updatedAt = fs.statSync(path.join(backupRoot, name)).mtime.toISOString(); } catch {}
          return { name, updatedAt };
        }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        : [];
      sendJson(res, 200, {
        ok: true,
        scheduled: SCHEDULED_BACKUP_INTERVAL_MS > 0,
        intervalMs: SCHEDULED_BACKUP_INTERVAL_MS,
        retentionCount: BACKUP_RETENTION_COUNT,
        lastScheduledBackupAt,
        lastScheduledBackupFile,
        files: files.slice(0, BACKUP_RETENTION_COUNT).map(item => ({ updatedAt: item.updatedAt, kind: item.name.includes('-reset-') ? 'reset-before' : 'scheduled' }))
      });
    } catch (error) {
      sendJson(res, 500, { ok: false, message: error.message || 'Status backup tidak dapat dibaca.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/analysis/settings') {
    if (!authSession || !['PIC', 'Host', 'Manager'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Login diperlukan untuk mengatur periode analisis.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const incoming = normalizeAnalysisSettings({
        ...state.analysisSettings,
        period: body.period,
        anchorDate: body.anchorDate,
        rangeStart: body.rangeStart,
        rangeEnd: body.rangeEnd,
        compareDate: body.compareDate,
        updatedAt: new Date().toISOString(),
        updatedBy: authSession.name || authSession.role
      });
      state.analysisSettings = incoming;
      const next = writeState(state);
      broadcastState(next, 'analysis-settings-updated');
      sendJson(res, 200, { ok: true, settings: next.analysisSettings, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Periode analisis tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/analysis/view-settings') {
    if (!authSession || !['PIC', 'Host', 'Manager'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Login diperlukan untuk mengatur periode halaman.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const viewId = String(body.viewId || '').trim();
      const prefix = authSession.role === 'PIC' ? 'pic-' : authSession.role === 'Host' ? 'host-' : 'manager-';
      if (!ANALYSIS_VIEW_IDS.includes(viewId) || !viewId.startsWith(prefix)) {
        sendJson(res, 403, { ok: false, message: 'Halaman analisis tidak sesuai dengan role aktif.' });
        return;
      }
      const state = readState();
      const viewSettings = normalizeAnalysisViewSettings(state.analysisViewSettings, state.analysisSettings);
      const incoming = body.settings && typeof body.settings === 'object' ? body.settings : body;
      viewSettings[viewId] = normalizeAnalysisSettings({
        ...viewSettings[viewId],
        period: incoming.period,
        anchorDate: incoming.anchorDate,
        rangeStart: incoming.rangeStart,
        rangeEnd: incoming.rangeEnd,
        compareDate: incoming.compareDate,
        updatedAt: new Date().toISOString(),
        updatedBy: authSession.name || authSession.role
      });
      state.analysisViewSettings = viewSettings;
      const next = writeState(state);
      broadcastState(next, 'analysis-view-settings-updated');
      sendJson(res, 200, { ok: true, viewId, settings: next.analysisViewSettings[viewId], state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Periode halaman tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/targets') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur target Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const currentTargets = state.targets || {};
      const hasHostTargetMode = Object.prototype.hasOwnProperty.call(body, 'hostTargetMode');
      const hasFreelanceAutoSettings = Object.prototype.hasOwnProperty.call(body, 'freelanceAutoSettings');
      if (hasHostTargetMode && !['manual', 'automatic'].includes(body.hostTargetMode)) {
        sendJson(res, 400, { ok: false, message: 'Mode target Host tidak valid.' });
        return;
      }
      const nextHostTargetMode = hasHostTargetMode ? body.hostTargetMode : (currentTargets.hostTargetMode === 'automatic' ? 'automatic' : 'manual');
      let freelanceAutoSettings = freelanceTargetEngine.normalizeSettings(currentTargets.freelanceAutoSettings);
      if (hasFreelanceAutoSettings) {
        const raw = body.freelanceAutoSettings;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)
          || !Number.isSafeInteger(raw.referenceMinutes) || raw.referenceMinutes < 1 || raw.referenceMinutes > 1440
          || !Number.isSafeInteger(raw.gmvPerReference) || raw.gmvPerReference < 0 || raw.gmvPerReference > 1000000000000
          || !Number.isSafeInteger(raw.defaultShiftMinutes) || raw.defaultShiftMinutes < 0 || raw.defaultShiftMinutes > 1440
          || !Number.isFinite(raw.twinDateMultiplier) || raw.twinDateMultiplier < 1 || raw.twinDateMultiplier > 10
          || !Number.isFinite(raw.day25Multiplier) || raw.day25Multiplier < 1 || raw.day25Multiplier > 10) {
          sendJson(res, 400, { ok: false, message: 'Nilai acuan, durasi, atau pengali tanggal target freelance tidak valid.' });
          return;
        }
        freelanceAutoSettings = freelanceTargetEngine.normalizeSettings(raw);
      }
      if (nextHostTargetMode === 'automatic' && freelanceAutoSettings.gmvPerReference < 1) {
        sendJson(res, 400, { ok: false, message: 'Target GMV per acuan freelance harus lebih dari Rp0 untuk mengaktifkan mode Otomatis.' });
        return;
      }
      const accountGmvTargets = calculateStudioAccountGmvTargets(state.liveAccounts, state.studios);
      const expectedDailyGmv = accountGmvTargets.daily;
      const expectedMonthlyGmv = accountGmvTargets.monthly;
      const formatGmvRupiah = amount => `Rp${new Intl.NumberFormat('id-ID').format(amount)}`;
      if ((body.companyMonthly !== undefined || body.globalMonthly !== undefined)
        && parseMoneyValue(body.companyMonthly ?? body.globalMonthly) !== expectedMonthlyGmv) {
        sendJson(res, 400, { ok: false, message: `Target GMV bulanan harus mengikuti total akun di semua studio (${formatGmvRupiah(expectedMonthlyGmv)}).` });
        return;
      }
      if (body.companyWeekly !== undefined && parseMoneyValue(body.companyWeekly) !== expectedDailyGmv * 7) {
        sendJson(res, 400, { ok: false, message: `Target GMV mingguan harus sama dengan total target harian semua studio × 7 (${formatGmvRupiah(expectedDailyGmv * 7)}).` });
        return;
      }
      if (body.globalDaily !== undefined && parseMoneyValue(body.globalDaily) !== expectedDailyGmv) {
        sendJson(res, 400, { ok: false, message: `Target GMV harian harus sama dengan total target akun di semua studio (${formatGmvRupiah(expectedDailyGmv)}).` });
        return;
      }
      if (body.specialTalentMonthlyTargets !== undefined) {
        const plans = body.specialTalentMonthlyTargets;
        const selectedMonth = String(body.month || '');
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth) || !plans || typeof plans !== 'object' || Array.isArray(plans) || Object.keys(plans).some(key => !/^\d{4}-(0[1-9]|1[0-2])$/.test(key))) {
          sendJson(res, 400, { ok: false, message: 'Periode target Special Talent tidak valid.' });
          return;
        }
        for (const [targetMonth, rows] of Object.entries(plans)) {
          if (!Array.isArray(rows) || rows.length > 500) { sendJson(res, 400, { ok: false, message: 'Daftar target Special Talent tidak valid.' }); return; }
          const maxDays = new Date(Number(targetMonth.slice(0, 4)), Number(targetMonth.slice(5, 7)), 0).getDate();
          const seen = new Set();
          for (const row of rows) {
            const name = String(row?.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
            const key = name.normalize('NFKC').toLocaleLowerCase('id-ID');
            const gmv = Number(row?.gmv), durationMinutes = Number(row?.durationMinutes), activeDays = Number(row?.activeDays);
            if (name.length < 2 || name.length > 80 || typeof row?.gmv !== 'number' || !Number.isSafeInteger(gmv) || gmv < 0 || typeof row?.durationMinutes !== 'number' || !Number.isSafeInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > maxDays * 1440 || durationMinutes % 15 !== 0 || typeof row?.activeDays !== 'number' || !Number.isInteger(activeDays) || activeDays < 1 || activeDays > maxDays || !validateHostProfilePhoto(row?.profilePhoto) || seen.has(key)) {
              sendJson(res, 400, { ok: false, message: 'Nama, hari aktif, GMV, atau durasi target Special Talent tidak valid atau duplikat.' });
              return;
            }
            seen.add(key);
          }
        }
      }
      const incomingHosts = Array.isArray(body.hosts) ? body.hosts : [];
      const incomingById = new Map(incomingHosts.map(item => [String(item?.hostId || item?.id || ''), item]));
      const hasCompanyMonthlyAllocations = body.companyMonthlyAllocations !== undefined;
      const hasCompanyMonthlyTarget = body.companyMonthly !== undefined || body.globalMonthly !== undefined;
      const monthlyTargetPatches = incomingHosts.filter(item => item?.monthlyTarget !== undefined);
      if (monthlyTargetPatches.length && !hasCompanyMonthlyAllocations) {
        sendJson(res, 400, { ok: false, message: 'Target GMV bulanan Host hanya dapat diubah melalui pembagian Target GMV Perusahaan / Bulan.' });
        return;
      }
      let companyAllocationMap = null;
      if (hasCompanyMonthlyAllocations) {
        const rawAllocations = body.companyMonthlyAllocations;
        const activeHosts = state.hosts.filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif');
        const activeHostIds = new Set(activeHosts.map(host => String(host.id)));
        if (!rawAllocations || typeof rawAllocations !== 'object' || Array.isArray(rawAllocations)) {
          sendJson(res, 400, { ok: false, message: 'Daftar alokasi target Host tidak valid.' });
          return;
        }
        const allocationIds = Object.keys(rawAllocations);
        if (allocationIds.length !== activeHostIds.size || allocationIds.some(id => !activeHostIds.has(id))) {
          sendJson(res, 400, { ok: false, message: 'Alokasi harus mencakup semua Host aktif, tanpa Host yang tidak aktif.' });
          return;
        }
        const parseAllocationAmount = value => {
          if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
          const text = String(value ?? '').trim();
          if (!text) return 0;
          const digits = text.replace(/^Rp\s*/i, '').replace(/[.\s]/g, '');
          if (!/^\d+$/.test(digits)) return null;
          const amount = Number(digits);
          return Number.isSafeInteger(amount) ? amount : null;
        };
        companyAllocationMap = new Map();
        for (const host of activeHosts) {
          const hostId = String(host.id);
          const amount = parseAllocationAmount(rawAllocations[hostId]);
          if (amount === null) {
            sendJson(res, 400, { ok: false, message: `Nominal alokasi untuk ${host.name || 'Host'} harus berupa angka rupiah nonnegatif.` });
            return;
          }
          companyAllocationMap.set(hostId, amount);
        }
        const companyMonthly = parseMoneyValue(body.companyMonthly ?? body.globalMonthly ?? expectedMonthlyGmv);
        const totalAllocation = [...companyAllocationMap.values()].reduce((total, amount) => total + amount, 0);
        if (companyMonthly !== expectedMonthlyGmv || totalAllocation !== expectedMonthlyGmv) {
          sendJson(res, 400, { ok: false, message: `Total alokasi host (${formatGmvRupiah(totalAllocation)}) harus sama persis dengan target akun semua studio (${formatGmvRupiah(expectedMonthlyGmv)}).` });
          return;
        }
        for (const targetPatch of monthlyTargetPatches) {
          const requestedMonthlyTarget = parseAllocationAmount(targetPatch.monthlyTarget);
          const targetHostId = String(targetPatch.hostId || targetPatch.id || '');
          if (requestedMonthlyTarget === null || requestedMonthlyTarget !== companyAllocationMap.get(targetHostId)) {
            sendJson(res, 400, { ok: false, message: 'Nilai Target GMV bulanan Host harus mengikuti alokasi perusahaan yang tersimpan.' });
            return;
          }
        }
      }
      const updatedAt = new Date().toISOString();
      for (const patch of incomingHosts) {
        const hostId = String(patch?.hostId || patch?.id || '');
        if (!hostId || !state.hosts.some(host => String(host.id) === hostId)) {
          sendJson(res, 404, { ok: false, message: 'Host yang dipilih tidak ditemukan.' });
          return;
        }
        if (patch.dailyTargetPlan !== undefined) {
          const planError = hostTargetPlanEngine.validateDatePlan(patch.dailyTargetPlan);
          if (planError) {
            sendJson(res, 400, { ok: false, message: planError });
            return;
          }
        }
      }
      const hasDailyHostTargetPatches = incomingHosts.some(item => item?.dailyTarget !== undefined);
      if (nextHostTargetMode !== 'automatic' && (hasDailyHostTargetPatches || body.companyWeekly !== undefined || body.globalDaily !== undefined)) {
        const activeHosts = state.hosts.filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif');
        const totalDailyHostAllocation = activeHosts.reduce((sum, host) => {
          const patch = incomingById.get(String(host.id));
          return sum + parseMoneyValue(patch?.dailyTarget === undefined ? host.dailyTarget : patch.dailyTarget);
        }, 0);
        if (totalDailyHostAllocation !== expectedDailyGmv) {
          sendJson(res, 400, { ok: false, message: `Total alokasi harian Host (${formatGmvRupiah(totalDailyHostAllocation)}) harus sama persis dengan target harian semua studio (${formatGmvRupiah(expectedDailyGmv)}).` });
          return;
        }
      }
      if (nextHostTargetMode !== 'automatic' && hasCompanyMonthlyTarget && !hasCompanyMonthlyAllocations) {
        const activeHosts = state.hosts.filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif');
        const totalMonthlyHostAllocation = activeHosts.reduce((sum, host) => sum + parseMoneyValue(host.monthlyTarget), 0);
        if (totalMonthlyHostAllocation !== expectedMonthlyGmv) {
          sendJson(res, 400, { ok: false, message: `Total alokasi bulanan Host (${formatGmvRupiah(totalMonthlyHostAllocation)}) harus sama persis dengan target akun semua studio (${formatGmvRupiah(expectedMonthlyGmv)}).` });
          return;
        }
      }
      state.hosts = state.hosts.map(host => {
        const patch = incomingById.get(String(host.id));
        const hasCompanyAllocation = companyAllocationMap?.has(String(host.id));
        if (!patch && !hasCompanyAllocation) return host;
        const targetPatch = patch || {};
        const monthlyDurationValue = targetPatch.monthlyDurationMinutes !== undefined
          ? targetPatch.monthlyDurationMinutes
          : targetPatch.monthlyHoursTarget !== undefined
            ? Number(targetPatch.monthlyHoursTarget) * 60
            : host.monthlyDurationMinutes;
        const monthlyDurationMinutes = normalizeMonthlyDurationMinutes(monthlyDurationValue, host.monthlyDurationMinutes ?? null);
        return {
          ...host,
          dailyTarget: targetPatch.dailyTarget === undefined ? host.dailyTarget : parseMoneyValue(targetPatch.dailyTarget),
          monthlyTarget: companyAllocationMap?.has(String(host.id)) ? companyAllocationMap.get(String(host.id)) : host.monthlyTarget,
          dailyHoursTarget: targetPatch.dailyHoursTarget === undefined ? host.dailyHoursTarget : Math.min(24, Math.max(0, Number(targetPatch.dailyHoursTarget) || 0)),
          monthlyDurationMinutes,
          monthlyHoursTarget: monthlyDurationMinutes == null ? null : monthlyDurationMinutes / 60,
          weekdayTargets: targetPatch.weekdayTargets === undefined ? host.weekdayTargets : normalizeWeekdayTargets(targetPatch.weekdayTargets, host),
          dailyTargetPlan: targetPatch.dailyTargetPlan === undefined ? host.dailyTargetPlan : normalizeDailyTargetPlan(targetPatch.dailyTargetPlan),
          targetUpdatedAt: updatedAt,
          targetUpdatedBy: authSession.name || 'PIC'
        };
      });
      const hasCompanyTarget = body.companyMonthly !== undefined || body.globalMonthly !== undefined;
      const hasTargetConfig = hasCompanyTarget || hasCompanyMonthlyAllocations || body.month !== undefined || body.teamMonthly !== undefined || body.companyWeekly !== undefined || body.globalDaily !== undefined || body.specialTalentMonthlyTargets !== undefined || hasHostTargetMode || hasFreelanceAutoSettings;
      if (hasTargetConfig) {
        const companyMonthly = hasCompanyTarget
          ? parseMoneyValue(body.companyMonthly ?? body.globalMonthly)
          : parseMoneyValue(currentTargets.companyMonthly ?? currentTargets.globalMonthly);
        const companyWeekly = body.companyWeekly !== undefined
          ? parseMoneyValue(body.companyWeekly)
          : body.globalDaily !== undefined
            ? parseMoneyValue(body.globalDaily) * 7
            : parseMoneyValue(currentTargets.companyWeekly ?? parseMoneyValue(currentTargets.globalDaily) * 7);
        state.targets = normalizeGmvTargets({
          ...currentTargets,
          ...(body.month !== undefined ? { month: /^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.month)) ? String(body.month) : currentTargets.month || localDateInJakarta().slice(0, 7) } : {}),
          ...(hasCompanyTarget ? { globalMonthly: companyMonthly, companyMonthly } : {}),
          ...(companyAllocationMap ? { companyMonthlyAllocations: Object.fromEntries(companyAllocationMap) } : {}),
          ...(body.teamMonthly !== undefined ? { teamMonthly: Math.min(companyMonthly, parseMoneyValue(body.teamMonthly)) } : {}),
          ...(body.companyWeekly !== undefined || body.globalDaily !== undefined ? { companyWeekly, globalDaily: Math.floor(companyWeekly / 7) } : {}),
          ...(hasHostTargetMode ? { hostTargetMode: nextHostTargetMode } : {}),
          ...(hasFreelanceAutoSettings ? { freelanceAutoSettings } : {}),
          ...(body.specialTalentMonthlyTargets !== undefined ? { specialTalentMonthlyTargets: body.specialTalentMonthlyTargets } : {}),
          updatedAt,
          updatedBy: authSession.name || 'PIC'
        });
      }
      const next = writeState(state);
      broadcastState(next, 'host-targets-updated-by-pic');
      sendJson(res, 200, { ok: true, targets: next.targets, hosts: next.hosts.map(host => ({ id: host.id, dailyTarget: host.dailyTarget, monthlyTarget: host.monthlyTarget, dailyHoursTarget: host.dailyHoursTarget, monthlyDurationMinutes: host.monthlyDurationMinutes ?? null, monthlyHoursTarget: host.monthlyDurationMinutes == null ? null : host.monthlyDurationMinutes / 60, weekdayTargets: host.weekdayTargets, dailyTargetPlan: host.dailyTargetPlan })), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Target Host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/performance/settings') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur bobot performa Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const now = new Date().toISOString();
      state.performanceSettings = normalizePerformanceSettings({
        ...(state.performanceSettings || DEFAULT_PERFORMANCE_SETTINGS),
        ...(body.settings && typeof body.settings === 'object' ? body.settings : body),
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      });
      const appliedViolationWeights = applyPendingAccountHealthHostWeights(state, authSession, now);
      const next = writeState(state);
      broadcastState(next, 'host-performance-settings-updated');
      sendJson(res, 200, { ok: true, settings: next.performanceSettings, appliedViolationWeights, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Setting performa Host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/performance/assessment/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat memberi penilaian Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const hostId = String(body.hostId || '').trim();
      const month = String(body.month || '').trim();
      if (!hostId || !month || !/^\d{4}-\d{2}$/.test(month)) {
        sendJson(res, 400, { ok: false, message: 'Host dan bulan penilaian wajib diisi.' });
        return;
      }
      const state = readState();
      const host = state.hosts.find(item => item.id === hostId && item.accountStatus !== 'Nonaktif');
      if (!host) {
        sendJson(res, 404, { ok: false, message: 'Host aktif tidak ditemukan.' });
        return;
      }
      const score = Number(body.score);
      if (!Number.isFinite(score) || score < 0 || score > 100) {
        sendJson(res, 400, { ok: false, message: 'Nilai PIC harus berada pada rentang 0 sampai 100.' });
        return;
      }
      const now = new Date().toISOString();
      const current = Array.isArray(state.performanceAssessments) ? state.performanceAssessments : [];
      const existingIndex = current.findIndex(item => item.hostId === hostId && item.month === month);
      const record = normalizePerformanceAssessment({
        ...(existingIndex >= 0 ? current[existingIndex] : {}),
        id: existingIndex >= 0 ? current[existingIndex].id : `performance-assessment-${hostId}-${month}`,
        hostId,
        month,
        score,
        note: String(body.note || ''),
        picId: authSession.picId || '',
        picName: authSession.name || 'PIC',
        createdAt: existingIndex >= 0 ? current[existingIndex].createdAt : now,
        updatedAt: now
      }, existingIndex >= 0 ? existingIndex : current.length);
      if (existingIndex >= 0) current[existingIndex] = record;
      else current.unshift(record);
      state.performanceAssessments = current.slice(0, 5000);
      const next = writeState(state);
      broadcastState(next, 'host-performance-assessment-updated');
      sendJson(res, 200, { ok: true, assessment: record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Penilaian PIC tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/performance/assessment/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus penilaian Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const exists = (state.performanceAssessments || []).some(item => item.id === id);
      if (!exists) {
        sendJson(res, 404, { ok: false, message: 'Penilaian PIC tidak ditemukan.' });
        return;
      }
      state.performanceAssessments = (state.performanceAssessments || []).filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'host-performance-assessment-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Penilaian PIC tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/notification/settings') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur notifikasi performa.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      state.notificationSettings = normalizeNotificationSettings({
        ...(state.notificationSettings || DEFAULT_NOTIFICATION_SETTINGS),
        ...(body.settings && typeof body.settings === 'object' ? body.settings : body),
        updatedAt: new Date().toISOString(),
        updatedBy: authSession.name || 'PIC'
      });
      const next = writeState(state);
      broadcastState(next, 'notification-settings-updated-by-pic');
      sendJson(res, 200, { ok: true, settings: next.notificationSettings, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Pengaturan notifikasi tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/notifications/dismiss') {
    if (!authSession || !['PIC', 'Host', 'Manager'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Login diperlukan untuk menutup notifikasi.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim().slice(0, 240);
      if (!id) { sendJson(res, 400, { ok: false, message: 'ID notifikasi tidak valid.' }); return; }
      const scope = authSession.role === 'Host' ? `Host:${authSession.hostId || ''}` : authSession.role === 'PIC' ? `PIC:${authSession.picId || ''}` : `Manager:${authSession.accessLogId || 'manager'}`;
      const state = readState();
      const dismissed = [...new Set([...(state.notificationDismissals?.[scope] || []), id])].slice(-300);
      state.notificationDismissals = { ...(state.notificationDismissals || {}), [scope]: dismissed };
      const next = writeState(state);
      broadcastState(next, 'notification-dismissed');
      sendJson(res, 200, { ok: true, scope, id, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Notifikasi tidak dapat ditutup.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host-violation-category/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur kategori pelanggaran Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const now = new Date().toISOString();
      const existingId = String(body.id || '').trim();
      const existingIndex = existingId ? state.hostViolationCategories.findIndex(item => item.id === existingId) : -1;
      const record = normalizeHostViolationCategories([{
        ...(existingIndex >= 0 ? state.hostViolationCategories[existingIndex] : {}),
        ...body,
        id: existingIndex >= 0 ? state.hostViolationCategories[existingIndex].id : existingId || `violation-category-${Date.now()}`,
        name: String(body.name || body.label || '').trim(),
        penalty: Math.min(100, Math.max(0, Number(body.penalty ?? body.points) || 0)),
        createdAt: existingIndex >= 0 ? state.hostViolationCategories[existingIndex].createdAt : now,
        updatedAt: now
      }])[0];
      if (!record?.name) { sendJson(res, 400, { ok: false, message: 'Nama kategori wajib diisi.' }); return; }
      const duplicate = state.hostViolationCategories.find(item => item.id !== record.id && item.name.toLowerCase() === record.name.toLowerCase());
      if (duplicate) { sendJson(res, 409, { ok: false, message: 'Nama kategori sudah digunakan.' }); return; }
      if (existingIndex >= 0) state.hostViolationCategories[existingIndex] = record;
      else state.hostViolationCategories.push(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'host-violation-category-updated-by-pic' : 'host-violation-category-added-by-pic');
      sendJson(res, 200, { ok: true, category: record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Kategori pelanggaran tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host-violation-category/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus kategori pelanggaran Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      if (!state.hostViolationCategories.some(item => item.id === id)) { sendJson(res, 404, { ok: false, message: 'Kategori pelanggaran tidak ditemukan.' }); return; }
      state.hostViolationCategories = state.hostViolationCategories.filter(item => item.id !== id);
      if (!state.hostViolationCategories.length) state.hostViolationCategories = normalizeHostViolationCategories(DEFAULT_HOST_VIOLATION_CATEGORIES);
      const next = writeState(state);
      broadcastState(next, 'host-violation-category-deleted-by-pic');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Kategori pelanggaran tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host-violation/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mencatat pelanggaran Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const hostId = String(body.hostId || '').trim();
      if (!state.hosts.some(host => host.id === hostId)) {
        sendJson(res, 404, { ok: false, message: 'Host pelanggaran tidak ditemukan.' });
        return;
      }
      const now = new Date().toISOString();
      const existingId = String(body.id || '').trim();
      const existingIndex = existingId ? state.hostViolations.findIndex(item => item.id === existingId) : -1;
      const categories = normalizeHostViolationCategories(state.hostViolationCategories);
      const selectedCategory = categories.find(item => item.id === String(body.category || '').trim() || item.name === String(body.category || '').trim());
      const evidenceImage = String(body.evidenceImage || body.evidence || '');
      if (!validateEvidenceImage(evidenceImage, 2 * 1024 * 1024)) {
        sendJson(res, 400, { ok: false, message: 'Bukti foto harus JPG/PNG/WEBP maksimal 2 MB.' });
        return;
      }
      const record = normalizeHostViolation({
        ...(existingIndex >= 0 ? state.hostViolations[existingIndex] : {}),
        ...body,
        id: existingIndex >= 0 ? state.hostViolations[existingIndex].id : `host-violation-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        hostId,
        category: selectedCategory?.id || String(body.category || 'other').trim(),
        points: Object.prototype.hasOwnProperty.call(body, 'points') ? body.points : (selectedCategory?.penalty || 0),
        evidenceImage,
        evidenceFileName: body.evidenceFileName,
        evidenceNote: body.evidenceNote,
        createdBy: existingIndex >= 0 ? state.hostViolations[existingIndex].createdBy : (authSession.name || 'PIC'),
        createdAt: existingIndex >= 0 ? state.hostViolations[existingIndex].createdAt : now,
        updatedAt: now
      });
      if (existingIndex >= 0) state.hostViolations[existingIndex] = record;
      else state.hostViolations.unshift(record);
      state.hostViolations = state.hostViolations.slice(0, 5000);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'host-violation-updated-by-pic' : 'host-violation-added-by-pic');
      sendJson(res, 200, { ok: true, violation: record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Pelanggaran Host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host-violation/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus pelanggaran Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const exists = state.hostViolations.some(item => item.id === id);
      if (!exists) {
        sendJson(res, 404, { ok: false, message: 'Catatan pelanggaran tidak ditemukan.' });
        return;
      }
      state.hostViolations = state.hostViolations.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'host-violation-deleted-by-pic');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Pelanggaran Host tidak dapat dihapus.' });
    }
    return;
  }



  if (req.method === 'GET' && requestUrl.pathname === '/api/pic/email-config') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok:false, message:'Hanya PIC yang dapat melihat konfigurasi email.' }); return; }
    sendJson(res, 200, { ok:true, config: publicEmailConfigSummary() });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/email-config') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok:false, message:'Hanya PIC yang dapat mengatur SMTP.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const user = String(body.user || '').trim();
      const host = String(body.host || '').trim();
      if (!host || !user) { sendJson(res,400,{ok:false,message:'SMTP host dan username/email pengirim wajib diisi.'}); return; }
      const saved = writePrivateEmailConfig(body);
      sendJson(res,200,{ok:true,config:publicEmailConfigSummary(),message:saved.password?'Konfigurasi SMTP tersimpan.':'Konfigurasi tersimpan, password SMTP masih kosong.'});
    } catch (error) { sendJson(res,error.message==='INVALID_JSON'?400:500,{ok:false,message:error.message||'Konfigurasi email tidak dapat disimpan.'}); }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/pic/whatsapp-config') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok:false, message:'Hanya PIC yang dapat melihat konfigurasi WhatsApp.' }); return; }
    sendJson(res, 200, { ok:true, config: publicWhatsAppConfigSummary() });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/whatsapp-config') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok:false, message:'Hanya PIC yang dapat mengatur WhatsApp Cloud API.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const current = readPrivateWhatsAppConfig();
      const phoneNumberId = String(body.phoneNumberId ?? current.phoneNumberId ?? '').trim().replace(/\D/g, '');
      const accessToken = String(body.accessToken || current.accessToken || '').trim();
      if (!phoneNumberId) { sendJson(res, 400, { ok:false, message:'Phone Number ID Meta wajib diisi.' }); return; }
      if (!accessToken) { sendJson(res, 400, { ok:false, message:'Access Token Meta wajib diisi.' }); return; }
      if (phoneNumberId.length < 5) { sendJson(res, 400, { ok:false, message:'Phone Number ID Meta tidak valid.' }); return; }
      const saved = writePrivateWhatsAppConfig(body);
      sendJson(res, 200, { ok:true, config:publicWhatsAppConfigSummary(), message:saved.accessToken ? 'Konfigurasi Meta WhatsApp tersimpan aman di server.' : 'Konfigurasi tersimpan, Access Token masih kosong.' });
    } catch (error) { sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok:false, message:error.message || 'Konfigurasi WhatsApp tidak dapat disimpan.' }); }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/schedule-reminder/settings') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat mengatur email pengingat.'}); return; }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      state.scheduleReminderSettings = normalizeScheduleReminderSettings({
        ...state.scheduleReminderSettings,
        enabled: Boolean(body.enabled),
        sendTime: body.sendTime,
        subjectTemplate: body.subjectTemplate,
        bodyTemplate: body.bodyTemplate,
        whatsappEnabled: Boolean(body.whatsappEnabled),
        whatsappSendTime: body.whatsappSendTime,
        whatsappTemplateName: body.whatsappTemplateName,
        whatsappLanguageCode: body.whatsappLanguageCode,
        whatsappParameterKeys: body.whatsappParameterKeys,
        whatsappBodyTemplate: body.whatsappBodyTemplate,
        updatedAt: new Date().toISOString(),
        updatedBy: authSession.name || 'PIC'
      });
      const next = writeState(state);
      broadcastState(next,'schedule-email-settings-updated');
      sendJson(res,200,{ok:true,settings:next.scheduleReminderSettings,state:filterStateForSession(next,authSession)});
    } catch (error) { sendJson(res,error.message==='INVALID_JSON'?400:500,{ok:false,message:error.message||'Pengaturan email pengingat tidak dapat disimpan.'}); }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/schedule-reminder/send-now') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat mengirim email pengingat.'}); return; }
    try {
      const result = await sendTomorrowScheduleReminders({ automatic:false, force:Boolean((await parseJsonBody(req)).force) });
      sendJson(res,200,{ok:true,date:result.date,results:result.results,state:filterStateForSession(result.state,authSession)});
    } catch (error) { sendJson(res,500,{ok:false,message:error.message||'Email pengingat tidak dapat dikirim.'}); }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/email-test') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat menguji SMTP.'}); return; }
    try {
      const body = await parseJsonBody(req);
      const to = String(body.to || '').trim();
      if (!/^\S+@\S+\.\S+$/.test(to)) { sendJson(res,400,{ok:false,message:'Email tujuan test tidak valid.'}); return; }
      const state = readState();
      const tomorrow = localDateInJakarta(1);
      const scheduledHostIds = [...new Set((state.schedules || []).filter(item => item.date === tomorrow).map(item => item.hostId))];
      const hostId = String(body.hostId || scheduledHostIds[0] || '').trim();
      if (!hostId) { sendJson(res,400,{ok:false,message:'Belum ada Host yang memiliki jadwal besok untuk dijadikan template test.'}); return; }
      const message = buildScheduleReminderMessage(state, hostId, tomorrow, state.scheduleReminderSettings);
      const smtp = readPrivateEmailConfig();
      await sendSmtpMail(smtp,{to,subject:message.subject,text:message.text,html:message.html,inlineAttachments:message.inlineAttachments});
      sendJson(res,200,{ok:true,message:'Email test template Host berhasil dikirim.',hostId,date:tomorrow,subject:message.subject});
    } catch (error) { sendJson(res,500,{ok:false,message:error.message||'Email test gagal dikirim.'}); }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/whatsapp-test') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat menguji WhatsApp Cloud API.'}); return; }
    try {
      const body = await parseJsonBody(req);
      const to = normalizeWhatsAppNumber(body.to);
      if (!to) { sendJson(res,400,{ok:false,message:'Nomor WhatsApp tujuan test tidak valid. Gunakan 08… atau 628….'}); return; }
      const state = readState();
      const tomorrow = localDateInJakarta(1);
      const scheduledHostIds = [...new Set((state.schedules || []).filter(item => item.date === tomorrow).flatMap(scheduleAssignedHostIds))];
      const hostId = String(body.hostId || scheduledHostIds[0] || '').trim();
      if (!hostId) { sendJson(res,400,{ok:false,message:'Belum ada Host yang memiliki jadwal besok untuk dijadikan template test.'}); return; }
      const message = buildScheduleReminderMessage(state, hostId, tomorrow, state.scheduleReminderSettings);
      const sent = await sendWhatsAppScheduleMessage({ config:readPrivateWhatsAppConfig(), settings:state.scheduleReminderSettings, message:{...message, host:{...message.host, whatsappNumber:to}} });
      sendJson(res,200,{ok:true,message:'Test template WhatsApp berhasil dikirim.',hostId,date:tomorrow,recipient:sent.recipient,messageId:sent.messageId,templateName:state.scheduleReminderSettings.whatsappTemplateName,preview:message.whatsappText});
    } catch (error) { sendJson(res,500,{ok:false,message:error.message || 'Test WhatsApp gagal dikirim.'}); }
    return;
  }


  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/operational-request/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat membuat pengajuan operasional.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const category = String(body.category || 'Lainnya').trim().slice(0, 120);
      const itemType = String(body.itemType || '').trim();
      const purpose = String(body.purpose || '').trim();
      const quantity = Math.max(1, Math.trunc(Number(body.quantity) || 1));
      const price = parseMoneyValue(body.price);
      const purchaseLink = String(body.purchaseLink || '').trim();
      if (!itemType || !purpose) {
        sendJson(res, 400, { ok: false, message: 'Nama barang/kebutuhan dan tujuan pengajuan wajib diisi.' });
        return;
      }
      if (purchaseLink && !/^https?:\/\//i.test(purchaseLink)) {
        sendJson(res, 400, { ok: false, message: 'Link pembelian harus diawali http:// atau https://.' });
        return;
      }
      const state = readState();
      const now = new Date().toISOString();
      const id = String(body.id || '').trim();
      const existingIndex = id ? state.operationalRequests.findIndex(item => item.id === id && item.picId === authSession.picId) : -1;
      if (id && existingIndex < 0) {
        sendJson(res, 404, { ok: false, message: 'Pengajuan tidak ditemukan.' });
        return;
      }
      const existing = existingIndex >= 0 ? state.operationalRequests[existingIndex] : null;
      if (existing && ['Disetujui', 'Ditolak', 'Sudah Dibeli'].includes(existing.status)) {
        sendJson(res, 409, { ok: false, message: 'Pengajuan yang sudah diputuskan tidak dapat diubah.' });
        return;
      }
      const record = normalizeOperationalRequest({
        ...(existing || {}),
        id: existing?.id || `operational-request-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        picId: authSession.picId,
        picName: authSession.name || existing?.picName || 'PIC',
        category,
        itemType,
        price,
        quantity,
        purpose,
        purchaseLink,
        status: 'Diajukan',
        managerReadAt: '',
        reviewedAt: '',
        reviewedBy: '',
        decisionNote: '',
        purchasedAt: '',
        purchasedBy: '',
        createdAt: existing?.createdAt || now,
        updatedAt: now
      }, existingIndex >= 0 ? existingIndex : state.operationalRequests.length);
      if (existingIndex >= 0) state.operationalRequests[existingIndex] = record;
      else state.operationalRequests.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'operational-request-updated' : 'operational-request-created');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Pengajuan operasional tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/operational-request/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus pengajuan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const record = state.operationalRequests.find(item => item.id === id && item.picId === authSession.picId);
      if (!record) {
        sendJson(res, 404, { ok: false, message: 'Pengajuan tidak ditemukan.' });
        return;
      }
      if (['Disetujui', 'Ditolak', 'Sudah Dibeli'].includes(record.status)) {
        sendJson(res, 409, { ok: false, message: 'Pengajuan yang sudah diputuskan tidak dapat dihapus.' });
        return;
      }
      state.operationalRequests = state.operationalRequests.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'operational-request-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Pengajuan tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/operational-request/read') {
    if (!authSession || authSession.role !== 'Manager') {
      sendJson(res, 403, { ok: false, message: 'Akses SPV/Manager diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const ids = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null;
      const now = new Date().toISOString();
      const state = readState();
      let changed = false;
      state.operationalRequests = state.operationalRequests.map(item => {
        if (item.managerReadAt || (ids && !ids.has(item.id))) return item;
        changed = true;
        return normalizeOperationalRequest({ ...item, managerReadAt: now, status: item.status === 'Diajukan' ? 'Dibaca' : item.status, updatedAt: now });
      });
      const next = changed ? writeState(state) : state;
      if (changed) broadcastState(next, 'operational-requests-read');
      sendJson(res, 200, { ok: true, changed, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Status baca tidak dapat diperbarui.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/operational-request/decision') {
    if (!authSession || authSession.role !== 'Manager') {
      sendJson(res, 403, { ok: false, message: 'Akses SPV/Manager diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const action = String(body.action || '').toLowerCase();
      if (!['approve', 'reject'].includes(action)) {
        sendJson(res, 400, { ok: false, message: 'Keputusan pengajuan tidak valid.' });
        return;
      }
      const state = readState();
      const index = state.operationalRequests.findIndex(item => item.id === id);
      if (index < 0) {
        sendJson(res, 404, { ok: false, message: 'Pengajuan tidak ditemukan.' });
        return;
      }
      if (state.operationalRequests[index].status === 'Sudah Dibeli') {
        sendJson(res, 409, { ok: false, message: 'Pengajuan yang sudah dibeli tidak dapat diubah.' });
        return;
      }
      const now = new Date().toISOString();
      state.operationalRequests[index] = normalizeOperationalRequest({
        ...state.operationalRequests[index],
        status: action === 'approve' ? 'Disetujui' : 'Ditolak',
        managerReadAt: state.operationalRequests[index].managerReadAt || now,
        reviewedAt: now,
        reviewedBy: authSession.name || 'SPV / Manager',
        decisionNote: String(body.decisionNote || '').trim(),
        purchasedAt: '',
        purchasedBy: '',
        updatedAt: now
      }, index);
      const next = writeState(state);
      broadcastState(next, action === 'approve' ? 'operational-request-approved' : 'operational-request-rejected');
      sendJson(res, 200, { ok: true, record: next.operationalRequests[index], state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Keputusan pengajuan tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/operational-request/purchased') {
    if (!authSession || authSession.role !== 'Manager') {
      sendJson(res, 403, { ok: false, message: 'Akses SPV/Manager diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const index = state.operationalRequests.findIndex(item => item.id === id);
      if (index < 0) {
        sendJson(res, 404, { ok: false, message: 'Pengajuan tidak ditemukan.' });
        return;
      }
      if (state.operationalRequests[index].status !== 'Disetujui') {
        sendJson(res, 409, { ok: false, message: 'Hanya pengajuan yang disetujui yang dapat ditandai sudah dibeli.' });
        return;
      }
      const now = new Date().toISOString();
      state.operationalRequests[index] = normalizeOperationalRequest({
        ...state.operationalRequests[index], status: 'Sudah Dibeli', purchasedAt: now,
        purchasedBy: authSession.name || 'SPV / Manager', updatedAt: now
      }, index);
      const next = writeState(state);
      broadcastState(next, 'operational-request-purchased');
      sendJson(res, 200, { ok: true, record: next.operationalRequests[index], state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Status pembelian tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/strategy-calendar-access/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur kode kalender strategi.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const existingId = String(body.id || '').trim();
      const existingIndex = existingId ? state.strategyCalendarAccess.codes.findIndex(item => item.id === existingId) : -1;
      if (existingId && existingIndex < 0) {
        sendJson(res, 404, { ok: false, message: 'Kode kalender tidak ditemukan.' });
        return;
      }
      const current = existingIndex >= 0 ? state.strategyCalendarAccess.codes[existingIndex] : null;
      let code = String(body.code || current?.code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 80);
      if (!code) {
        do { code = `KAL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`; }
        while (state.strategyCalendarAccess.codes.some(item => item.code === code));
      }
      if (code.length < 6) {
        sendJson(res, 400, { ok: false, message: 'Kode kalender minimal 6 karakter.' });
        return;
      }
      const duplicate = state.strategyCalendarAccess.codes.find(item => item.code === code && item.id !== current?.id);
      if (duplicate) {
        sendJson(res, 409, { ok: false, message: 'Kode kalender sudah digunakan. Gunakan kode lain.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeStrategyCalendarAccessCode({
        ...(current || {}),
        ...body,
        id: current?.id || `strategy-calendar-code-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        label: String(body.label || current?.label || 'Akses Kalender Strategi').trim(),
        code,
        status: body.status === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
        createdAt: current?.createdAt || now,
        updatedAt: now,
        createdByPicId: current?.createdByPicId || authSession.picId || '',
        createdBy: current?.createdBy || authSession.name || 'PIC'
      });
      if (!record.label) {
        sendJson(res, 400, { ok: false, message: 'Nama kode kalender wajib diisi.' });
        return;
      }
      if (existingIndex >= 0) state.strategyCalendarAccess.codes[existingIndex] = record;
      else state.strategyCalendarAccess.codes.unshift(record);
      state.strategyCalendarAccess = normalizeStrategyCalendarAccess(state.strategyCalendarAccess);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'strategy-calendar-access-updated' : 'strategy-calendar-access-created');
      sendJson(res, 200, { ok: true, code: record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Kode kalender tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/strategy-calendar-access/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus kode kalender strategi.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      if (!state.strategyCalendarAccess.codes.some(item => item.id === id)) {
        sendJson(res, 404, { ok: false, message: 'Kode kalender tidak ditemukan.' });
        return;
      }
      state.strategyCalendarAccess.codes = state.strategyCalendarAccess.codes.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'strategy-calendar-access-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Kode kalender tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/campaign/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur kalender campaign.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const title = String(body.title || '').trim();
      const date = String(body.date || '').trim();
      if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        sendJson(res, 400, { ok: false, message: 'Tanggal dan nama campaign wajib diisi.' });
        return;
      }
      const state = readState();
      const id = String(body.id || '').trim();
      const index = id ? state.campaignEvents.findIndex(item => item.id === id) : -1;
      if (id && index < 0) {
        sendJson(res, 404, { ok: false, message: 'Campaign tidak ditemukan.' });
        return;
      }
      if (index >= 0 && state.campaignEvents[index].picId !== authSession.picId) {
        sendJson(res, 403, { ok: false, message: 'Campaign ini dibuat oleh PIC lain dan tidak dapat diubah.' });
        return;
      }
      const existingCampaign = index >= 0 ? state.campaignEvents[index] : null;
      if (Array.isArray(body.promos)) {
        body.promos = normalizeCampaignPromos(body.promos);
        body.requirements = String(body.promos[0]?.requirements || '').slice(0, 2200);
      } else if (Array.isArray(existingCampaign?.promos) && Object.hasOwn(body, 'requirements')) {
        body.promos = normalizeCampaignPromos(existingCampaign.promos.map((promo, promoIndex) => promoIndex === 0 ? { ...promo, requirements: body.requirements } : promo));
      }
      const now = new Date().toISOString();
      const record = normalizeCampaignEvent({
        ...(index >= 0 ? state.campaignEvents[index] : {}),
        ...body,
        id: index >= 0 ? state.campaignEvents[index].id : `campaign-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        picId: authSession.picId,
        picName: authSession.name || 'PIC',
        title,
        date,
        createdAt: index >= 0 ? state.campaignEvents[index].createdAt : now,
        updatedAt: now
      }, index >= 0 ? index : state.campaignEvents.length);
      if (index >= 0) state.campaignEvents[index] = record;
      else state.campaignEvents.push(record);
      state.campaignEvents.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
      const next = writeState(state);
      broadcastState(next, index >= 0 ? 'campaign-updated' : 'campaign-created');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Campaign tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/campaign/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus campaign.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const record = state.campaignEvents.find(item => item.id === id);
      if (!record) {
        sendJson(res, 404, { ok: false, message: 'Campaign tidak ditemukan.' });
        return;
      }
      if (record.picId !== authSession.picId) {
        sendJson(res, 403, { ok: false, message: 'Campaign ini dibuat oleh PIC lain dan tidak dapat dihapus.' });
        return;
      }
      state.campaignEvents = state.campaignEvents.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'campaign-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Campaign tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/campaign/day-style/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur warna kalender strategi.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const date = String(body.date || '').trim();
      const color = normalizeCampaignColor(body.color);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !color) {
        sendJson(res, 400, { ok: false, message: 'Tanggal dan warna kalender wajib valid.' });
        return;
      }
      const state = readState();
      const id = `campaign-day-${date}`;
      const existingIndex = state.campaignCalendarDays.findIndex(item => item.id === id || item.date === date);
      const now = new Date().toISOString();
      const record = normalizeCampaignDayStyle({
        ...(existingIndex >= 0 ? state.campaignCalendarDays[existingIndex] : {}),
        ...body,
        id,
        date,
        color,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.campaignCalendarDays.length);
      if (existingIndex >= 0) state.campaignCalendarDays[existingIndex] = record;
      else state.campaignCalendarDays.push(record);
      state.campaignCalendarDays.sort((a, b) => a.date.localeCompare(b.date));
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'campaign-day-style-updated' : 'campaign-day-style-created');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Warna tanggal tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/campaign/day-style/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus warna kalender strategi.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const date = String(body.date || '').trim();
      const before = state.campaignCalendarDays.length;
      state.campaignCalendarDays = state.campaignCalendarDays.filter(item => item.id !== id && (!date || item.date !== date));
      const next = writeState(state);
      broadcastState(next, 'campaign-day-style-deleted');
      sendJson(res, 200, { ok: true, deleted: before !== state.campaignCalendarDays.length, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Warna tanggal tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/campaign/conditional/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola strategi kondisional.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const title = String(body.title || '').trim();
      const condition = String(body.condition || '').trim();
      if (!title || !condition) {
        sendJson(res, 400, { ok: false, message: 'Nama strategi dan kondisi pemicu wajib diisi.' });
        return;
      }
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = id ? state.campaignConditionalItems.findIndex(item => item.id === id) : -1;
      if (id && existingIndex < 0) {
        sendJson(res, 404, { ok: false, message: 'Strategi kondisional tidak ditemukan.' });
        return;
      }
      if (existingIndex >= 0 && state.campaignConditionalItems[existingIndex].picId && state.campaignConditionalItems[existingIndex].picId !== authSession.picId) {
        sendJson(res, 403, { ok: false, message: 'Strategi ini dibuat oleh PIC lain dan tidak dapat diubah.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeCampaignConditional({
        ...(existingIndex >= 0 ? state.campaignConditionalItems[existingIndex] : {}),
        ...body,
        id: existingIndex >= 0 ? state.campaignConditionalItems[existingIndex].id : `campaign-conditional-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        picId: authSession.picId,
        picName: authSession.name || 'PIC',
        title,
        condition,
        createdAt: existingIndex >= 0 ? state.campaignConditionalItems[existingIndex].createdAt : now,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.campaignConditionalItems.length);
      if (existingIndex >= 0) state.campaignConditionalItems[existingIndex] = record;
      else state.campaignConditionalItems.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'campaign-conditional-updated' : 'campaign-conditional-created');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Strategi kondisional tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/campaign/conditional/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus strategi kondisional.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const record = state.campaignConditionalItems.find(item => item.id === id);
      if (!record) {
        sendJson(res, 404, { ok: false, message: 'Strategi kondisional tidak ditemukan.' });
        return;
      }
      if (record.picId && record.picId !== authSession.picId) {
        sendJson(res, 403, { ok: false, message: 'Strategi ini dibuat oleh PIC lain dan tidak dapat dihapus.' });
        return;
      }
      state.campaignConditionalItems = state.campaignConditionalItems.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'campaign-conditional-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Strategi kondisional tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/maintenance/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur maintenance halaman.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const role = String(body.targetRole || '');
      const sectionId = String(body.sectionId || '');
      const state = readState();
      const locks = normalizeMaintenanceLocks(state.maintenanceLocks);
      if (!Object.hasOwn(MAINTENANCE_SECTION_IDS, role)) {
        sendJson(res, 400, { ok: false, message: 'Pilih halaman Host atau SPV / Manager.' });
        return;
      }
      if (body.action === 'reset-role') {
        locks[role] = {};
      } else {
        if (!MAINTENANCE_SECTION_IDS[role].includes(sectionId) || typeof body.locked !== 'boolean') {
          sendJson(res, 400, { ok: false, message: 'Pilihan halaman atau status maintenance tidak valid.' });
          return;
        }
        if (body.locked) locks[role][sectionId] = { locked: true, updatedAt: new Date().toISOString(), updatedBy: authSession.name || 'PIC' };
        else delete locks[role][sectionId];
      }
      state.maintenanceLocks = locks;
      const next = writeState(state);
      broadcastState(next, 'maintenance-locks-updated');
      sendJson(res, 200, { ok: true, maintenanceLocks: next.maintenanceLocks, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Pengaturan maintenance tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/operational-settings') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur target jam live studio.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const target = Number(body.dailyStudioHoursTarget);
      if (!Number.isFinite(target) || target < 1 || target > 24) {
        sendJson(res, 400, { ok: false, message: 'Target jam live harian harus antara 1 sampai 24 jam.' });
        return;
      }
      const state = readState();
      state.operationalSettings = normalizeOperationalSettings({
        ...state.operationalSettings,
        dailyStudioHoursTarget: target,
        updatedAt: new Date().toISOString(),
        updatedBy: authSession.name || 'PIC'
      });
      state.studios = normalizeStudios(state.studios, state.liveSessions, target).map(studio => ({
        ...studio,
        dailyHoursTarget: target,
        updatedAt: new Date().toISOString()
      }));
      const next = writeState(state);
      broadcastState(next, 'operational-hours-target-updated');
      sendJson(res, 200, { ok: true, settings: next.operationalSettings, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Target jam live tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/studio-control') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengatur studio dan handover.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const studio = String(body.studio || '').trim();
      const action = ['activate', 'deactivate', 'repair-live-off', 'release-queue'].includes(String(body.action || ''))
        ? String(body.action)
        : '';
      if (!studio || !action) {
        sendJson(res, 400, { ok: false, message: 'Studio dan tindakan kontrol wajib dipilih.' });
        return;
      }
      const state = readState();
      if (!validStudio(state, studio)) {
        sendJson(res, 404, { ok: false, message: 'Studio tidak ditemukan.' });
        return;
      }
      const currentStudio = state.studios.find(item => item.name === studio);
      const currentLive = state.liveSessions?.[studio] || { active: false, reserved: false, status: 'Tidak Aktif', accounts: [], segmentBaseline: {}, segmentOrderBaseline: {} };
      const queue = Array.isArray(state.handoverQueues?.[studio]) ? state.handoverQueues[studio].filter(item => item.status === 'Menunggu') : [];
      const now = new Date().toISOString();
      const suppliedNote = String(body.note || '').trim().slice(0, 1200);
      if (action === 'repair-live-off' && suppliedNote.length < 3) {
        const error = new Error('Catatan koreksi PIC wajib diisi minimal 3 karakter.');
        error.code = 'CORRECTION_NOTE_REQUIRED';
        throw error;
      }
      const note = suppliedNote || (action === 'activate' ? 'Studio diaktifkan oleh PIC.' : action === 'deactivate' ? 'Studio dinonaktifkan oleh PIC.' : 'Antrean diproses oleh PIC.');
      const previousHostId = String(currentLive.hostId || '').trim();
      const previousHostName = String(currentLive.hostName || state.hosts.find(item => item.id === previousHostId)?.name || '').trim();
      let autoPromotion = null;
      let report = null;
      let correctedAttendance = null;
      let message = '';

      const updateStudioControlMeta = status => {
        state.studios = normalizeStudios(state.studios, state.liveSessions, state.operationalSettings?.dailyStudioHoursTarget || 23).map(item => item.name === studio ? {
          ...item,
          status: status || item.status,
          controlUpdatedAt: now,
          controlUpdatedBy: authSession.name || 'PIC',
          controlAction: action,
          controlNote: note,
          updatedAt: now
        } : item);
      };

      if (action === 'activate') {
        updateStudioControlMeta('Aktif');
        message = `${studio} diaktifkan. Jadwal dan akun live studio tetap tersimpan.`;
      }

      if (action === 'deactivate') {
        if (isStudioOccupied(currentLive)) {
          sendJson(res, 409, { ok: false, code: 'STUDIO_OCCUPIED', message: `${studio} masih digunakan atau dikunci. Tutup sesi live terlebih dahulu.` });
          return;
        }
        if (queue.length) {
          sendJson(res, 409, { ok: false, code: 'QUEUE_NOT_EMPTY', message: `${studio} masih memiliki ${queue.length} host dalam antrean. Proses antrean atau batalkan absennya terlebih dahulu.` });
          return;
        }
        updateStudioControlMeta('Nonaktif');
        message = `${studio} dinonaktifkan. Jadwal dan histori tetap aman.`;
      }

      if (action === 'release-queue') {
        if (currentStudio.status === 'Nonaktif') {
          sendJson(res, 409, { ok: false, code: 'STUDIO_NOT_ACTIVE', message: `${studio} masih nonaktif. Aktifkan studio sebelum memproses antrean.` });
          return;
        }
        if (isStudioOccupied(currentLive)) {
          sendJson(res, 409, { ok: false, code: 'STUDIO_OCCUPIED', message: `${studio} belum kosong. Antrean akan berjalan otomatis setelah seluruh akun live dimatikan.` });
          return;
        }
        if (!queue.length) {
          sendJson(res, 409, { ok: false, code: 'QUEUE_EMPTY', message: `Belum ada host berstatus Menunggu di ${studio}.` });
          return;
        }
        const preferredHostId = String(body.nextHostId || '').trim();
        if (preferredHostId && !queue.some(item => String(item.hostId) === preferredHostId)) {
          sendJson(res, 400, { ok: false, message: 'Host pilihan PIC tidak ada di antrean studio tersebut.' });
          return;
        }
        autoPromotion = autoPromoteWaitingHostForEmptyStudio(state, studio, now, null, {
          preferredHostId,
          reason: preferredHostId ? 'Antrean diproses manual oleh PIC dengan host pilihan.' : 'Antrean diproses manual oleh PIC karena studio sudah kosong.'
        });
        if (!autoPromotion) {
          sendJson(res, 409, { ok: false, code: 'QUEUE_HOST_NOT_READY', message: 'Host antrean belum memiliki akun aktif yang dapat dijalankan di studio ini.' });
          return;
        }
        updateStudioControlMeta('Aktif');
        message = `${autoPromotion.host.name} otomatis masuk ke ${studio}.`;
      }

      if (action === 'repair-live-off') {
        if (!isStudioOccupied(currentLive)) {
          sendJson(res, 409, { ok: false, code: 'LIVE_SESSION_NOT_FOUND', message: `${studio} tidak memiliki sesi live atau kunci istirahat yang perlu ditutup.` });
          return;
        }
        const attendance = state.attendance.find(item => item.id === currentLive.attendanceId)
          || state.attendance.find(item => item.hostId === currentLive.hostId && item.status === 'Live' && item.studio === studio);
        const defaultSnapshots = normalizedSessionAccounts(currentLive).map(account => ({
          accountId: account.accountId,
          cumulativeGmv: account.cumulativeGmv,
          cumulativeOrders: account.cumulativeOrders,
          liveTurnedOff: true
        }));
        const accountSnapshots = Array.isArray(body.accountSnapshots) && body.accountSnapshots.length ? body.accountSnapshots : defaultSnapshots;
        const totals = forcedCloseAccountTotals(currentLive, accountSnapshots, now);
        const existing = currentSessionReportForLive(state, currentLive, attendance);
        report = buildPicRepairReport({ state, live: currentLive, attendance, totals, existing, now, editorName: authSession.name || 'PIC', correctionNote: note });
        if (existing) state.liveReports = state.liveReports.map(item => item.id === existing.id ? report : item);
        else state.liveReports.push(report);

        const repairHostIds = reportAssignedHostIds(report);
        const isTeamRepair = report.isTeamSchedule === true && repairHostIds.length > 1;
        if (isTeamRepair) {
          state.attendance = state.attendance.map(item => {
            if (String(item.scheduleId || '') !== String(currentLive.scheduleId || '')
              || !repairHostIds.includes(String(item.hostId || ''))
              || item.status === 'Dibatalkan') return item;
            return {
              ...item,
              status: 'Selesai',
              studio,
              liveEndedAt: item.liveEndedAt || now,
              activeBreak: null,
              breakStartedAt: '',
              breakUntil: '',
              breakHistory: item.activeBreak?.teamMemberMode
                ? updateLastBreakHistory(item, { endedAt: now, closedByStudioControl: true, reportId: report.id })
                : (Array.isArray(item.breakHistory) ? item.breakHistory : []),
              finalReportId: report.id,
              correctedByPic: true,
              correctedAt: now,
              correctedBy: authSession.name || 'PIC',
              correctionNote: note,
              waitingStudio: '',
              waitingForHostId: '',
              waitingForHostName: ''
            };
          });
        } else if (attendance) {
          correctedAttendance = enrichAttendanceRecord({
            ...attendance,
            status: 'Selesai',
            studio,
            liveEndedAt: now,
            actualGmv: totals.hostContributionGmv,
            actualOrders: totals.hostContributionOrders,
            finalReportId: report.id,
            correctedByPic: true,
            correctedAt: now,
            correctedBy: authSession.name || 'PIC',
            correctionNote: note,
            waitingStudio: '',
            waitingForHostId: '',
            waitingForHostName: ''
          }, state.schedules);
          state.attendance = state.attendance.map(item => item.id === attendance.id ? correctedAttendance : item);
        }
        state.returnRequests[studio] = null;
        state.liveSessions[studio] = {
          active: false,
          reserved: false,
          status: 'Tidak Aktif',
          studio,
          accounts: [],
          segmentBaseline: {},
          segmentOrderBaseline: {},
          actualGmv: 0,
          actualOrders: 0,
          lastSession: {
            ...currentLive,
            active: false,
            reserved: false,
            status: 'Tidak Aktif',
            accounts: totals.accounts,
            actualGmv: totals.totalCumulativeGmv,
            actualOrders: totals.totalCumulativeOrders,
            endAt: now,
            reportId: report.id,
            closedByPic: true,
            closedByPicName: authSession.name || 'PIC',
            correctionNote: note
          }
        };
        if (report.attendanceId) recalculateAttendanceReportTotals(state, report.attendanceId, now);
        correctedAttendance = state.attendance.find(item => item.id === attendance?.id) || correctedAttendance;
        autoPromotion = autoPromoteWaitingHostForEmptyStudio(state, studio, now, currentLive, {
          reportId: report.id,
          reason: 'Sesi live ditutup oleh PIC. Studio kosong dan antrean diproses otomatis.'
        });
        updateStudioControlMeta('Aktif');
        message = autoPromotion
          ? `Sesi ${previousHostName || 'host sebelumnya'} ditutup oleh PIC; ${autoPromotion.host.name} otomatis masuk ke ${studio}.`
          : `Sesi ${previousHostName || 'host sebelumnya'} ditutup oleh PIC dan report dikoreksi tanpa membuat data duplikat.`;
      }

      const event = normalizeStudioControlEvent({
        id: `studio-control-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        studio,
        action,
        at: now,
        by: authSession.name || 'PIC',
        picId: authSession.picId || '',
        note,
        previousStatus: currentStudio.status,
        nextStatus: state.studios.find(item => item.name === studio)?.status || currentStudio.status,
        previousHostId,
        previousHostName,
        nextHostId: autoPromotion?.host?.id || '',
        nextHostName: autoPromotion?.host?.name || '',
        reportId: report?.id || '',
        autoPromoted: Boolean(autoPromotion),
        autoPromotedHostId: autoPromotion?.host?.id || '',
        autoPromotedHostName: autoPromotion?.host?.name || '',
        correctedByPic: action === 'repair-live-off',
        accountSnapshotCount: action === 'repair-live-off' ? (report?.accountReports?.length || 0) : 0,
        actualGmv: report ? reportContributionGmv(report) : 0,
        actualOrders: report ? reportContributionOrders(report) : 0
      });
      state.studioControlHistory = [event, ...(Array.isArray(state.studioControlHistory) ? state.studioControlHistory : [])].slice(0, 500);
      const next = writeState(state);
      broadcastState(next, action === 'repair-live-off' ? 'pic-studio-repaired-and-auto-handover' : 'pic-studio-control-updated');
      sendJson(res, 200, {
        ok: true,
        action,
        studio,
        message,
        reportId: report?.id || '',
        autoPromoted: Boolean(autoPromotion),
        nextHostName: autoPromotion?.host?.name || '',
        report,
        attendance: correctedAttendance,
        state: filterStateForSession(next, authSession)
      });
    } catch (error) {
      const status = ['STUDIO_OCCUPIED', 'QUEUE_NOT_EMPTY', 'QUEUE_EMPTY', 'QUEUE_HOST_NOT_READY', 'STUDIO_NOT_ACTIVE', 'LIVE_SESSION_NOT_FOUND'].includes(error.code)
        ? 409
        : ['CORRECTION_NOTE_REQUIRED', 'INVALID_CUMULATIVE_GMV', 'INVALID_CUMULATIVE_ORDERS'].includes(error.code) || error.message === 'INVALID_JSON'
          ? 400
          : 500;
      sendJson(res, status, { ok: false, code: error.code || '', message: error.message || 'Kontrol studio tidak dapat diproses.' });
    }
    return;
  }


  const opPic=requestUrl.pathname.split('/').pop();

  if(req.method==='POST' &&
    ['create','update','delete'].includes(opPic)
    && requestUrl.pathname==='/api/pic/live-accounts/'+opPic){

    if(authSession?.role!=='PIC')
      return sendJson(res,authSession?403:401,{
        ok:false,
        message:'Akses khusus PIC.'
      });

    try{
      const b=await parseJsonBody(req);
      const s=readState();
      const id=picAccountChange(s,opPic,b);
      const next=writeState(s);

      broadcastState(next,b.source||'pic-account');

      sendJson(res,200,{
        ok:true,
        id,
        action:opPic,
        state:filterStateForRealtime(next,authSession)
      });

    }catch(e){
      sendJson(res,e.accountStatus||500,{
        ok:false,
        message:e.accountStatus?e.message:'Data akun gagal disimpan.'
      });
    }

    return;
  }
  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/account-health/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola kesehatan akun.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      if (body.pointRecordType) {
        const now = new Date().toISOString();
        const record = applyAccountHealthRecord(state, body, authSession, now);
        const next = writeState(state);
        broadcastState(next, 'account-health-ledger-updated');
        sendJson(res, 200, { ok: true, record, message: record.pointRecordType === 'violation' ? (record.appealStatus === 'Ditolak' ? 'Banding ditolak. Poin akun dan bobot performa Host sudah dicatat.' : 'Catatan disimpan. Poin belum berubah selama banding Menunggu atau Diterima.') : 'Perubahan poin akun tersimpan dengan jejak audit.', state: filterStateForSession(next, authSession) });
        return;
      }
      const account = findLiveAccount(state, body.accountId);
      if (!account) {
        sendJson(res, 404, { ok: false, message: 'Akun live tidak ditemukan.' });
        return;
      }
      const points = Number(body.remainingPoints);
      if (!Number.isFinite(points) || points < 0 || points > 1000) {
        sendJson(res, 400, { ok: false, message: 'Poin kesehatan akun harus antara 0 sampai 1000.' });
        return;
      }
      const hostId = String(body.hostId || '').trim();
      const host = hostId ? state.hosts.find(item => item.id === hostId) : null;
      if (hostId && !host) { sendJson(res, 404, { ok: false, message: 'Host untuk catatan akun live tidak ditemukan.' }); return; }
      const evidenceImage = String(body.evidenceImage || body.evidence || '');
      if (!validateEvidenceImage(evidenceImage, 2 * 1024 * 1024)) { sendJson(res, 400, { ok: false, message: 'Bukti foto harus JPG/PNG/WEBP maksimal 2 MB.' }); return; }
      const existingIndex = String(body.id || '') ? state.accountHealthRecords.findIndex(item => item.id === String(body.id)) : -1;
      const now = new Date().toISOString();
      const violationType = String(body.violationType || 'Tidak ada pelanggaran').trim();
      const requestedPenalty = Object.prototype.hasOwnProperty.call(body, 'penaltyPoints') ? Number(body.penaltyPoints) : NaN;
      const penaltyPoints = Number.isFinite(requestedPenalty) ? Math.min(100, Math.max(0, requestedPenalty)) : (violationType && violationType !== 'Tidak ada pelanggaran' ? Number(state.performanceSettings?.violationPenalty || 0) : 0);
      const record = normalizeAccountHealthRecord({
        ...(existingIndex >= 0 ? state.accountHealthRecords[existingIndex] : {}),
        id: existingIndex >= 0 ? state.accountHealthRecords[existingIndex].id : `account-health-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        accountId: account.id,
        accountName: account.name,
        hostId,
        hostName: host?.name || '',
        recordedAt: body.recordedAt || now,
        remainingPoints: points,
        violationType,
        violationDetail: body.violationDetail,
        actionTaken: body.actionTaken,
        penaltyPoints,
        evidenceImage,
        evidenceFileName: body.evidenceFileName,
        evidenceNote: body.evidenceNote,
        createdBy: authSession.name || 'PIC',
        createdAt: existingIndex >= 0 ? state.accountHealthRecords[existingIndex].createdAt : now,
        updatedAt: now
      }, existingIndex >= 0 ? existingIndex : state.accountHealthRecords.length);
      if (existingIndex >= 0) state.accountHealthRecords[existingIndex] = record;
      else state.accountHealthRecords.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'account-health-updated' : 'account-health-created');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.status || (error.message === 'INVALID_JSON' ? 400 : 500), { ok: false, message: error.message === 'INVALID_JSON' ? 'Format data tidak valid.' : error.message || 'Data kesehatan akun tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/account-health/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus data kesehatan akun.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '');
      const state = readState();
      if (!state.accountHealthRecords.some(item => item.id === id)) {
        sendJson(res, 404, { ok: false, message: 'Riwayat kesehatan akun tidak ditemukan.' });
        return;
      }
      const record = state.accountHealthRecords.find(item => item.id === id);
      if (record?.pointRecordType) {
        if (record.voided) { sendJson(res, 200, { ok: true, idempotent: true, state: filterStateForSession(state, authSession) }); return; }
        const account = findLiveAccount(state, record.accountId);
        if (account && Number(record.accountPointDelta || 0) !== 0) {
          const system = String(record.pointSystem || accountHealthPointSystem(account.platform));
          const current = accountHealthPointBalance(account, system);
          if (current == null) { sendJson(res, 409, { ok: false, message: 'Saldo akun belum tersedia untuk membatalkan catatan ini.' }); return; }
          const nextBalance = current - Number(record.accountPointDelta || 0);
          const maximum = Math.min(1000, Math.max(1, Number(account.healthPointsMaximum) || 1000));
          if (!Number.isSafeInteger(nextBalance) || nextBalance < 0 || (system === 'tiktok-health' && nextBalance > maximum)) { sendJson(res, 409, { ok: false, message: 'Catatan lanjutan perlu dibatalkan lebih dahulu agar saldo ini dapat dipulihkan dengan aman.' }); return; }
          if (system === 'shopee-violation') account.violationPoints = nextBalance;
          else account.healthPoints = nextBalance;
        }
        const now = new Date().toISOString();
        const actor = authSession.name || 'PIC';
        const auditEntry = { at: now, actorId: String(authSession.principalId || authSession.picId || ''), actor, action: 'voided', appealStatus: record.appealStatus || '', accountPointBefore: record.accountPointAfter, accountPointAfter: record.accountPointAfter == null ? null : Math.max(0, Number(record.accountPointAfter) - Number(record.accountPointDelta || 0)), accountPointDelta: -Number(record.accountPointDelta || 0), hostPenaltyBefore: Number(record.hostPenaltyPoints || 0), hostPenaltyAfter: 0, note: 'Catatan dibatalkan oleh PIC.' };
        record.voided = true; record.voidedAt = now; record.voidedBy = actor; record.hostPenaltyPoints = 0; record.penaltyPoints = 0; record.hostPenaltyStatus = 'voided'; record.updatedAt = now; record.auditHistory = [...(record.auditHistory || []), auditEntry].slice(-50);
        const next = writeState(state);
        broadcastState(next, 'account-health-ledger-voided');
        sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
        return;
      }
      state.accountHealthRecords = state.accountHealthRecords.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'account-health-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Data kesehatan akun tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/store-product/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menginput produk bestseller.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const account = findLiveAccount(state, body.accountId);
      const productName = String(body.productName || '').trim();
      if (!account || !productName) {
        sendJson(res, 400, { ok: false, message: 'Akun toko dan nama produk wajib diisi.' });
        return;
      }
      const existingIndex = String(body.id || '') ? state.storeProductRecords.findIndex(item => item.id === String(body.id)) : -1;
      const now = new Date().toISOString();
      const record = normalizeStoreProductRecord({
        ...(existingIndex >= 0 ? state.storeProductRecords[existingIndex] : {}),
        id: existingIndex >= 0 ? state.storeProductRecords[existingIndex].id : `store-product-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        date: body.date,
        accountId: account.id,
        accountName: account.name,
        productName,
        unitsSold: body.unitsSold,
        orders: body.orders,
        gmv: body.gmv,
        notes: body.notes,
        createdBy: authSession.name || 'PIC',
        createdAt: existingIndex >= 0 ? state.storeProductRecords[existingIndex].createdAt : now,
        updatedAt: now
      }, existingIndex >= 0 ? existingIndex : state.storeProductRecords.length);
      if (existingIndex >= 0) state.storeProductRecords[existingIndex] = record;
      else state.storeProductRecords.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'store-product-updated' : 'store-product-created');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Data bestseller tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/store-product/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus data bestseller.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '');
      const state = readState();
      if (!state.storeProductRecords.some(item => item.id === id)) {
        sendJson(res, 404, { ok: false, message: 'Data bestseller tidak ditemukan.' });
        return;
      }
      state.storeProductRecords = state.storeProductRecords.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'store-product-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Data bestseller tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/store-rating/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menginput rating toko.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const account = findLiveAccount(state, body.accountId);
      const rating = Math.trunc(Number(body.rating));
      const comment = String(body.comment || '').trim();
      if (!account || ![1, 2, 3].includes(rating) || !comment) {
        sendJson(res, 400, { ok: false, message: 'Akun, rating 1–3, dan komentar buyer wajib diisi.' });
        return;
      }
      const existingIndex = String(body.id || '') ? state.storeRatingRecords.findIndex(item => item.id === String(body.id)) : -1;
      const now = new Date().toISOString();
      const record = normalizeStoreRatingRecord({
        ...(existingIndex >= 0 ? state.storeRatingRecords[existingIndex] : {}),
        id: existingIndex >= 0 ? state.storeRatingRecords[existingIndex].id : `store-rating-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        occurredAt: body.occurredAt || now,
        accountId: account.id,
        accountName: account.name,
        rating,
        buyerName: body.buyerName,
        comment,
        productName: body.productName,
        followUp: body.followUp,
        createdBy: authSession.name || 'PIC',
        createdAt: existingIndex >= 0 ? state.storeRatingRecords[existingIndex].createdAt : now,
        updatedAt: now
      }, existingIndex >= 0 ? existingIndex : state.storeRatingRecords.length);
      if (existingIndex >= 0) state.storeRatingRecords[existingIndex] = record;
      else state.storeRatingRecords.unshift(record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'store-rating-updated' : 'store-rating-created');
      sendJson(res, 200, { ok: true, record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Data rating toko tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/store-rating/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus rating toko.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '');
      const state = readState();
      if (!state.storeRatingRecords.some(item => item.id === id)) {
        sendJson(res, 404, { ok: false, message: 'Rating toko tidak ditemukan.' });
        return;
      }
      state.storeRatingRecords = state.storeRatingRecords.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'store-rating-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Rating toko tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/qr/settings') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Login PIC diperlukan untuk mengatur QR absensi.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const profile = (state.picProfiles || []).find(item => item.id === authSession.picId);
      if (!profile) {
        sendJson(res, 404, { ok: false, message: 'Profil PIC tidak ditemukan.' });
        return;
      }
      const ensured = ensurePicQrSetting(state, profile, authSession.name || 'PIC');
      let setting = ensured.setting;
      const now = new Date().toISOString();
      if (body.regenerate === true) {
        setting.code = crypto.randomBytes(24).toString('hex');
        setting.devices = [];
      }
      if (body.resetDevices === true) setting.devices = [];
      if (body.maxDevices !== undefined) setting.maxDevices = Math.max(1, Math.min(10, Math.trunc(Number(body.maxDevices) || 1)));
      if (body.enabled !== undefined) setting.enabled = Boolean(body.enabled);
      setting.picName = profile.name;
      setting.updatedAt = now;
      setting.updatedBy = authSession.name || 'PIC';
      state.picQrAttendanceSettings[ensured.index] = normalizePicQrAttendanceSetting(setting, ensured.index);
      const next = writeState(state);
      const saved = next.picQrAttendanceSettings.find(item => item.picId === profile.id);
      broadcastState(next, 'pic-qr-settings-updated');
      sendJson(res, 200, { ok: true, setting: saved, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Pengaturan QR absensi tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host/password/reveal') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat melihat password aktif Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.hostId || body.id || '').trim();
      const state = readState();
      const host = state.hosts.find(item => String(item.id) === id);
      if (!host) {
        sendJson(res, 404, { ok: false, code: 'HOST_NOT_FOUND', message: 'Akun Host tidak ditemukan.' });
        return;
      }
      let password = decryptHostPassword(host.passwordVault);
      const suppliedCurrentPassword = String(body.currentPassword || '');
      if (!password && suppliedCurrentPassword && verifyPicPassword(suppliedCurrentPassword, host.passwordHash)) {
        password = suppliedCurrentPassword;
        host.passwordVault = encryptHostPassword(password);
        const next = writeState(state);
        broadcastState(next, 'host-password-vault-enabled-by-pic');
      }
      if (!password) {
        sendJson(res, 409, { ok: false, code: 'HOST_PASSWORD_VAULT_MISSING', needsPasswordSetup: true, message: 'Password lama akun ini sebelumnya hanya tersimpan sebagai hash dan tidak dapat dibaca kembali. Atur password baru sekali untuk mengaktifkan tampilan password aktif.' });
        return;
      }
      sendJson(res, 200, { ok: true, hostId: id, password, passwordUpdatedAt: host.passwordUpdatedAt || '' });
    } catch (error) {
      sendJson(res, 500, { ok: false, message: 'Password aktif Host tidak dapat ditampilkan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host/password') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengganti password Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.hostId || body.id || '').trim();
      const newPassword = String(body.newPassword || body.password || '');
      if (!id) {
        sendJson(res, 400, { ok: false, code: 'HOST_ID_REQUIRED', message: 'Akun Host yang akan diubah belum dipilih.' });
        return;
      }
      if (newPassword.length < 8) {
        sendJson(res, 400, { ok: false, code: 'HOST_PASSWORD_INVALID', message: 'Password Host minimal 8 karakter.' });
        return;
      }
      const state = readState();
      const index = state.hosts.findIndex(item => item.id === id);
      if (index < 0) {
        sendJson(res, 404, { ok: false, code: 'HOST_NOT_FOUND', message: 'Akun Host tidak ditemukan.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeHostRecord({
        ...state.hosts[index],
        passwordHash: hashPicPassword(newPassword),
        passwordVault: encryptHostPassword(newPassword),
        passwordUpdatedAt: now,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, index);
      state.hosts[index] = record;
      const next = writeState(state);
      broadcastState(next, 'host-password-updated-by-pic');
      sendJson(res, 200, {
        ok: true,
        passwordChanged: true,
        host: sanitizeHost(record, true),
        state: filterStateForSession(next, authSession)
      });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Password Host tidak dapat diganti.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola akun Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const id = String(body.id || '').trim();
      const existingIndex = state.hosts.findIndex(item => item.id === id);
      const existing = existingIndex >= 0 ? state.hosts[existingIndex] : null;
      const username = String(body.username || '').trim();
      const email = normalizeEmail(body.email);
      const name = String(body.name || '').trim();
      const newPassword = String(body.newPassword || body.password || '').trim();
      if (!name || username.length < 3 || !email) {
        sendJson(res, 400, { ok: false, code: 'HOST_DATA_INVALID', message: 'Nama, username, dan email Host wajib valid.' });
        return;
      }
      if (!existing && newPassword.length < 8) {
        sendJson(res, 400, { ok: false, code: 'HOST_PASSWORD_REQUIRED', message: 'Password Host baru minimal 8 karakter.' });
        return;
      }
      if (newPassword && newPassword.length < 8) {
        sendJson(res, 400, { ok: false, code: 'HOST_PASSWORD_INVALID', message: 'Password Host minimal 8 karakter.' });
        return;
      }
      if (state.hosts.some(item => item.id !== id && String(item.username || '').toLowerCase() === username.toLowerCase())) {
        sendJson(res, 409, { ok: false, code: 'HOST_USERNAME_EXISTS', message: 'Username Host sudah digunakan.' });
        return;
      }
      if (state.hosts.some(item => item.id !== id && String(item.email || '').toLowerCase() === email)) {
        sendJson(res, 409, { ok: false, code: 'HOST_EMAIL_EXISTS', message: 'Email Host sudah digunakan.' });
        return;
      }
      const now = new Date().toISOString();
      const record = normalizeHostRecord({
        ...(existing || {}),
        id: existing?.id || id || `host-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        name,
        username,
        email,
        phone: String(body.phone || '').trim().slice(0, 40),
        whatsappNumber: normalizeWhatsAppNumber(body.whatsappNumber || body.phone),
        employment: ['Karyawan', 'Training', 'Freelance'].includes(String(body.employment || '')) ? String(body.employment) : 'Karyawan',
        accountStatus: body.accountStatus === 'Nonaktif' ? 'Nonaktif' : 'Aktif',
        dailyTarget: existing ? parseMoneyValue(existing.dailyTarget) : 0,
        monthlyTarget: existing ? parseMoneyValue(existing.monthlyTarget) : parseMoneyValue(body.monthlyTarget),
        dailyHoursTarget: Math.min(24, Math.max(0, Number(body.dailyHoursTarget) || 0)),
        monthlyDurationMinutes: normalizeMonthlyDurationMinutes(body.monthlyDurationMinutes ?? (body.monthlyHoursTarget != null ? Number(body.monthlyHoursTarget) * 60 : existing?.monthlyDurationMinutes), existing?.monthlyDurationMinutes ?? null),
        weekdayTargets: normalizeWeekdayTargets(body.weekdayTargets, { dailyTarget: existing?.dailyTarget ?? 0, dailyHoursTarget: body.dailyHoursTarget }),
        passwordHash: newPassword ? hashPicPassword(newPassword) : existing?.passwordHash || '',
        passwordVault: newPassword ? encryptHostPassword(newPassword) : existing?.passwordVault || '',
        passwordUpdatedAt: newPassword ? now : existing?.passwordUpdatedAt || '',
        profilePhoto: existing?.profilePhoto || '',
        profileUpdatedAt: existing?.profileUpdatedAt || '',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        updatedBy: authSession.name || 'PIC'
      }, existingIndex >= 0 ? existingIndex : state.hosts.length);
      if (existingIndex >= 0) state.hosts[existingIndex] = record;
      else state.hosts.push(record);
      syncHostIdentityReferences(state, record.id, record);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'host-account-updated-by-pic' : 'host-account-created-by-pic');
      sendJson(res, 200, { ok: true, host: sanitizeHost(record, true), passwordChanged: Boolean(newPassword), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Akun Host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/platform-data/import') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengunggah data platform.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const dataBase64 = String(body.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!dataBase64) {
        sendJson(res, 400, { ok: false, message: 'File upload belum dipilih.' });
        return;
      }
      const fileBuffer = Buffer.from(dataBase64, 'base64');
      if (!fileBuffer.length || fileBuffer.length > 20 * 1024 * 1024) {
        sendJson(res, 413, { ok: false, message: 'Ukuran file harus di bawah 20 MB.' });
        return;
      }
      const parsed = await parseUploadedFile('platform', {
        platform: body.platform,
        month: body.month,
        accountName: body.accountName,
        fileName: body.fileName,
        buffer: fileBuffer
      });
      const state = readState();
      const uploadedAt = new Date().toISOString();
      const duplicateIndex = state.platformImports.findIndex(item =>
        item.month === parsed.month && item.platform === parsed.platform && item.accountName.toLowerCase() === parsed.accountName.toLowerCase()
      );
      const importRecord = normalizePlatformImport({
        ...parsed,
        id: duplicateIndex >= 0 ? state.platformImports[duplicateIndex].id : `platform-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        uploadedAt,
        uploadedBy: authSession.name || 'PIC'
      }, duplicateIndex >= 0 ? duplicateIndex : state.platformImports.length);
      if (duplicateIndex >= 0) state.platformImports[duplicateIndex] = importRecord;
      else state.platformImports.unshift(importRecord);
      state.platformImports.sort((a, b) => `${b.month}|${b.uploadedAt}`.localeCompare(`${a.month}|${a.uploadedAt}`));
      const next = writeState(state);
      broadcastState(next, duplicateIndex >= 0 ? 'platform-data-replaced' : 'platform-data-imported');
      sendJson(res, 200, {
        ok: true,
        replaced: duplicateIndex >= 0,
        importRecord,
        state: filterStateForSession(next, authSession)
      });
    } catch (error) {
      const status = error.message === 'INVALID_JSON' ? 400 : 422;
      sendJson(res, status, { ok: false, message: error.message || 'Data platform tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/platform-data/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus data platform.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '');
      const state = readState();
      const existing = state.platformImports.find(item => item.id === id);
      if (!existing) {
        sendJson(res, 404, { ok: false, message: 'Data upload tidak ditemukan.' });
        return;
      }
      state.platformImports = state.platformImports.filter(item => item.id !== id);
      const next = writeState(state);
      broadcastState(next, 'platform-data-deleted');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: 'Data platform tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-report/update') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengoreksi report dan absensi host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const reportId = String(body.reportId || '');
      const requestedAttendanceId = String(body.attendanceId || body.attendancePatch?.attendanceId || '');
      const state = readState();
      const reportIndex = reportId ? state.liveReports.findIndex(item => item.id === reportId) : -1;
      if (reportId && reportIndex < 0) {
        sendJson(res, 404, { ok: false, message: 'Report host tidak ditemukan.' });
        return;
      }
      const originalReport = reportIndex >= 0 ? state.liveReports[reportIndex] : null;
      const attendanceId = requestedAttendanceId || originalReport?.attendanceId || '';
      const attendanceIndex = attendanceId ? state.attendance.findIndex(item => item.id === attendanceId) : -1;
      if (attendanceId && attendanceIndex < 0) {
        sendJson(res, 404, { ok: false, message: 'Data absensi host tidak ditemukan.' });
        return;
      }
      if (reportIndex < 0 && attendanceIndex < 0) {
        sendJson(res, 400, { ok: false, message: 'Pilih report atau absensi yang akan dikoreksi.' });
        return;
      }
      const incomingReportPatch = body.reportPatch && typeof body.reportPatch === 'object' ? body.reportPatch : {};
      const incomingAttendancePatch = body.attendancePatch && typeof body.attendancePatch === 'object' ? body.attendancePatch : {};
      const requestedHostId = String(incomingReportPatch.hostId || incomingAttendancePatch.hostId || '').trim();
      const selectedHost = requestedHostId ? state.hosts.find(item => String(item.id) === requestedHostId) : null;
      const validReportStudio = value => validStudio(state, value) || (isSpecialTalentReportRecord(originalReport) && String(value || '') === 'Studio Eksternal');
      const existingHostIds = new Set([originalReport?.hostId, attendanceIndex >= 0 ? state.attendance[attendanceIndex]?.hostId : ''].filter(Boolean).map(String));
      if (requestedHostId && !selectedHost && !existingHostIds.has(requestedHostId)) {
        sendJson(res, 400, { ok: false, message: 'Host yang dipilih tidak ditemukan.' });
        return;
      }
      if (originalReport && Array.isArray(body.accountReports)) {
        const priorAccountIds = new Set((Array.isArray(originalReport.accountReports) ? originalReport.accountReports : []).map(item => String(item?.accountId || '')));
        const registeredAccountIds = new Set((Array.isArray(state.liveAccounts) ? state.liveAccounts : []).map(item => String(item?.id || '')));
        const invalidAccount = body.accountReports.find(item => {
          const accountId = String(item?.accountId || '');
          return !accountId || (!priorAccountIds.has(accountId) && !registeredAccountIds.has(accountId));
        });
        if (invalidAccount) {
          sendJson(res, 400, { ok: false, message: 'Pilih akun live yang terdaftar pada pengaturan Akun Host.' });
          return;
        }
      }
      const editedAt = new Date().toISOString();
      const correctionNote = String(body.correctionNote || '').trim();
      let corrected = null;
      if (reportIndex >= 0) {
        corrected = applyPicReportCorrection(originalReport, body, authSession.name || 'PIC', editedAt);
        corrected = {
          ...corrected,
          createdAt: Object.prototype.hasOwnProperty.call(incomingReportPatch, 'createdAt') ? validIsoOrEmpty(incomingReportPatch.createdAt, 'Waktu report') : corrected.createdAt,
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(incomingReportPatch.date || '')) ? String(incomingReportPatch.date) : corrected.date,
          action: ['move','move-handover','finish','handover','break-handover','break-off','finish-handover','return-auto','return-handover','manual-pic'].includes(incomingReportPatch.action) ? incomingReportPatch.action : corrected.action,
          fromStudio: validReportStudio(incomingReportPatch.fromStudio) ? incomingReportPatch.fromStudio : corrected.fromStudio,
          toStudio: incomingReportPatch.toStudio === '' || validReportStudio(incomingReportPatch.toStudio) ? incomingReportPatch.toStudio : corrected.toStudio,
          hostId: selectedHost ? String(selectedHost.id) : corrected.hostId,
          hostName: selectedHost ? String(selectedHost.name || '') : corrected.hostName,
          hostIds: selectedHost ? [String(selectedHost.id)] : corrected.hostIds,
          hostNames: selectedHost ? [String(selectedHost.name || '')] : corrected.hostNames,
          sharedHostIds: selectedHost ? [] : corrected.sharedHostIds,
          scheduleType: selectedHost ? 'individual' : corrected.scheduleType,
          assignmentType: selectedHost ? 'individual' : corrected.assignmentType,
          isTeamSchedule: selectedHost ? false : corrected.isTeamSchedule,
          teamId: selectedHost ? '' : corrected.teamId,
        };
        if (originalReport.action === 'manual-pic' && Object.prototype.hasOwnProperty.call(incomingReportPatch, 'segmentStartedAt')) {
          const segmentStartedAt = validIsoOrEmpty(incomingReportPatch.segmentStartedAt, 'Waktu mulai live');
          const segmentEndedAt = validIsoOrEmpty(incomingReportPatch.segmentEndedAt, 'Waktu selesai live');
          const startMs = new Date(segmentStartedAt || '').getTime();
          const endMs = new Date(segmentEndedAt || '').getTime();
          if (!segmentStartedAt || !segmentEndedAt || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
            const error = new Error('Waktu selesai live harus lebih akhir daripada waktu mulai live.');
            error.code = 'INVALID_ATTENDANCE_TIME';
            throw error;
          }
          const rawBreaks = Array.isArray(incomingReportPatch.breakIntervals) ? incomingReportPatch.breakIntervals : [];
          if (rawBreaks.length > 100) {
            const error = new Error('Maksimal 100 interval istirahat per report.');
            error.code = 'INVALID_ATTENDANCE_TIME';
            throw error;
          }
          const baseDate = jakartaDateFromIso(segmentStartedAt);
          const breaks = rawBreaks.map((item, index) => {
            const start = normalizeScheduleTimeValue(item?.start);
            const end = normalizeScheduleTimeValue(item?.end);
            const startSeconds = parseClockSeconds(start);
            const endSeconds = parseClockSeconds(end);
            if (!start || !end || startSeconds === null || endSeconds === null) {
              const error = new Error(`Jam istirahat ke-${index + 1} harus memakai format digital 24 jam yang valid.`);
              error.code = 'INVALID_ATTENDANCE_TIME';
              throw error;
            }
            const startBase = new Date(`${baseDate}T${start}+07:00`).getTime();
            let endBase = new Date(`${baseDate}T${end}+07:00`).getTime();
            if (endSeconds <= startSeconds) endBase += 86400000;
            const candidate = [startBase, startBase + 86400000]
              .map(candidateStart => ({ startAt:candidateStart, endAt:endBase + (candidateStart - startBase) }))
              .find(value => value.startAt >= startMs && value.endAt <= endMs && value.endAt > value.startAt);
            if (!candidate) {
              const error = new Error(`Istirahat ke-${index + 1} harus berada sepenuhnya di dalam waktu live.`);
              error.code = 'INVALID_ATTENDANCE_TIME';
              throw error;
            }
            return {
              start,
              end,
              startAt:new Date(candidate.startAt).toISOString(),
              endAt:new Date(candidate.endAt).toISOString(),
              durationMinutes:Math.max(0, Math.round((candidate.endAt - candidate.startAt) / 60000))
            };
          }).sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
          for (let index = 1; index < breaks.length; index += 1) {
            if (new Date(breaks[index].startAt).getTime() < new Date(breaks[index - 1].endAt).getTime()) {
              const error = new Error('Waktu istirahat tidak boleh tumpang tindih.');
              error.code = 'INVALID_ATTENDANCE_TIME';
              throw error;
            }
          }
          const grossDurationMinutes = Math.max(0, Math.round((endMs - startMs) / 60000));
          const breakDurationMinutes = breaks.reduce((sum, item) => sum + item.durationMinutes, 0);
          corrected = {
            ...corrected,
            segmentStartedAt,
            segmentEndedAt,
            grossDurationMinutes,
            breakIntervals:breaks,
            breakDurationMinutes,
            actualDurationMinutes:Math.max(0, grossDurationMinutes - breakDurationMinutes)
          };
        }
        state.liveReports[reportIndex] = corrected;
        recalculateAttendanceReportTotals(state, corrected.attendanceId, editedAt);
      }
      let correctedAttendance = null;
      if (attendanceIndex >= 0 && body.attendancePatch && typeof body.attendancePatch === 'object') {
        const currentIndex = state.attendance.findIndex(item => item.id === attendanceId);
        const attendancePatch = { ...body.attendancePatch, ...(selectedHost ? { hostId: selectedHost.id } : {}) };
        correctedAttendance = applyPicAttendanceCorrection(state.attendance[currentIndex], attendancePatch, state, authSession.name || 'PIC', editedAt, correctionNote);
        state.attendance[currentIndex] = correctedAttendance;
        reconcileAttendanceLiveSession(state, correctedAttendance);
        state.liveReports = state.liveReports.map(item => item.attendanceId === correctedAttendance.id ? {
          ...item,
          date: correctedAttendance.date || item.date,
          hostId: correctedAttendance.hostId || item.hostId,
          hostIds: correctedAttendance.hostIds || item.hostIds,
          sharedHostIds: selectedHost ? [] : item.sharedHostIds,
          scheduleType: selectedHost ? 'individual' : item.scheduleType,
          assignmentType: selectedHost ? 'individual' : item.assignmentType,
          isTeamSchedule: selectedHost ? false : item.isTeamSchedule,
          teamId: selectedHost ? '' : item.teamId,
          hostName: correctedAttendance.hostName || item.hostName,
          fromStudio: correctedAttendance.studio || item.fromStudio,
          correctedByPic: true,
          correctedAt: editedAt,
          correctedBy: authSession.name || 'PIC',
          correctionNote
        } : item);
      }
      if (attendanceId && reportIndex >= 0) recalculateAttendanceReportTotals(state, attendanceId, editedAt);
      const finalAttendanceIndex = attendanceId ? state.attendance.findIndex(item => item.id === attendanceId) : -1;
      if (finalAttendanceIndex >= 0) {
        const patched = state.attendance[finalAttendanceIndex];
        state.attendance[finalAttendanceIndex] = enrichAttendanceRecord(patched, state.schedules);
        if (patched.actualGmvOverride !== '' && patched.actualGmvOverride != null) state.attendance[finalAttendanceIndex].actualGmv = Math.max(0, Number(patched.actualGmvOverride) || 0);
        if (patched.actualOrdersOverride !== '' && patched.actualOrdersOverride != null) state.attendance[finalAttendanceIndex].actualOrders = Math.max(0, Math.trunc(Number(patched.actualOrdersOverride) || 0));
        correctedAttendance = state.attendance[finalAttendanceIndex];
        if (correctedAttendance.status === 'Live') reconcileAttendanceLiveSession(state, correctedAttendance);
      }
      const next = writeState(state);
      broadcastState(next, 'host-record-updated-by-pic');
      sendJson(res, 200, { ok: true, report: corrected, attendance: correctedAttendance, state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = ['REPORT_FIELD_REQUIRED', 'INVALID_ATTENDANCE_TIME', 'STUDIO_OCCUPIED'].includes(error.code) ? 400 : (error.message === 'INVALID_JSON' ? 400 : 500);
      sendJson(res, status, { ok: false, code: error.code || '', message: error.message || 'Data host tidak dapat diperbarui.' });
    }
    return;
  }




  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/schedule/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengelola jadwal Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const requestedId = String(body.id || '').trim();
      const existingIndex = requestedId ? state.schedules.findIndex(item => String(item.id || '') === requestedId) : -1;
      if (requestedId && existingIndex < 0) {
        sendJson(res, 404, { ok: false, message: 'Jadwal yang akan diedit tidak ditemukan. Muat ulang halaman lalu coba lagi.' });
        return;
      }
      const existing = existingIndex >= 0 ? state.schedules[existingIndex] : null;
      if (existing && scheduleHasActiveUse(state, existing.id)) {
        sendJson(res, 409, { ok: false, message: 'Jadwal sedang dipakai untuk live atau antrean aktif. Selesaikan sesi tersebut sebelum mengubah jadwal.' });
        return;
      }
      const built = buildPicScheduleRecord(state, body, existing, existingIndex >= 0 ? existingIndex : state.schedules.length, authSession.name || 'PIC');
      if (built.error) {
        sendJson(res, 400, { ok: false, message: built.error });
        return;
      }
      const conflict = scheduleConflictForPic(state, built.record, existing?.id || '');
      if (conflict) {
        const sameStudio = String(conflict.studio || '') === String(built.record.studio || '');
        const hostNames = scheduleAssignedHostIds(conflict)
          .map(hostId => state.hosts.find(host => String(host?.id || '') === hostId)?.name || hostId)
          .filter(Boolean);
        sendJson(res, 409, {
          ok: false,
          message: sameStudio
            ? `Jadwal bentrok dengan ${hostNames.join(', ') || 'jadwal lain'} di ${conflict.studio}, pukul ${conflict.start}–${conflict.end}.`
            : `Host sudah memiliki jadwal lain pada waktu yang sama (${conflict.studio}, ${conflict.start}–${conflict.end}).`
        });
        return;
      }
      if (existingIndex >= 0) state.schedules[existingIndex] = built.record;
      else state.schedules.push(built.record);
      state.scheduleSettings = {
        ...(state.scheduleSettings || {}),
        activeMonth: built.record.date.slice(0, 7),
        lastManualUpdateAt: new Date().toISOString(),
        lastManualUpdateBy: authSession.name || 'PIC'
      };
      const next = writeState(state);
      const eventType = existingIndex >= 0 ? 'schedule-updated-by-pic' : 'schedule-created-by-pic';
      broadcastState(next, eventType);
      sendJson(res, 200, { ok: true, action: existingIndex >= 0 ? 'updated' : 'created', schedule: built.record, state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      sendJson(res, status, { ok: false, message: error.message === 'INVALID_JSON' ? 'Data jadwal tidak valid.' : 'Jadwal Host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/schedule/bulk-save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat membuat jadwal Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const incomingSchedules = Array.isArray(body.schedules) ? body.schedules.slice(0, 1000) : [];
      if (!incomingSchedules.length) {
        sendJson(res, 400, { ok: false, message: 'Minimal satu jadwal wajib dikirim.' });
        return;
      }
      const conflictMode = body.conflictMode === 'replace' ? 'replace' : 'skip';
      const state = readState();
      let created = 0;
      let updated = 0;
      let replaced = 0;
      let skipped = 0;
      for (const input of incomingSchedules) {
        const requestedId = String(input?.id || '').trim();
        const existingIndex = requestedId ? state.schedules.findIndex(item => String(item.id || '') === requestedId) : -1;
        const existing = existingIndex >= 0 ? state.schedules[existingIndex] : null;
        if (existing && scheduleHasActiveUse(state, existing.id)) {
          sendJson(res, 409, { ok: false, message: 'Salah satu jadwal sedang dipakai untuk live atau antrean aktif. Selesaikan sesi tersebut sebelum membuat ulang jadwal.' });
          return;
        }
        const built = buildPicScheduleRecord(state, input, existing, existingIndex >= 0 ? existingIndex : state.schedules.length, authSession.name || 'PIC');
        if (built.error) {
          sendJson(res, 400, { ok: false, message: built.error });
          return;
        }
        const conflict = scheduleConflictForPic(state, built.record, existing?.id || '');
        if (conflict && conflictMode === 'skip') {
          skipped += 1;
          continue;
        }
        if (conflict && conflictMode === 'replace') {
          if (scheduleHasActiveUse(state, conflict.id)) {
            sendJson(res, 409, { ok: false, message: 'Jadwal yang akan diganti sedang dipakai untuk live atau antrean aktif.' });
            return;
          }
          state.schedules = state.schedules.filter(item => String(item.id || '') !== String(conflict.id || ''));
          replaced += 1;
        }
        const replacementIndex = state.schedules.findIndex(item => String(item.id || '') === String(built.record.id || ''));
        if (replacementIndex >= 0) {
          state.schedules[replacementIndex] = built.record;
          updated += 1;
        } else {
          state.schedules.push(built.record);
          created += 1;
        }
      }
      if (!created && !updated && !replaced) {
        sendJson(res, 409, { ok: false, message: 'Tidak ada jadwal baru yang dapat dibuat karena seluruh tanggal bentrok.' });
        return;
      }
      const firstSaved = incomingSchedules.find(input => input?.date) || {};
      state.scheduleSettings = {
        ...(state.scheduleSettings || {}),
        activeMonth: String(firstSaved.date || '').slice(0, 7) || state.scheduleSettings?.activeMonth,
        lastManualUpdateAt: new Date().toISOString(),
        lastManualUpdateBy: authSession.name || 'PIC'
      };
      const next = writeState(state);
      broadcastState(next, 'schedules-bulk-updated-by-pic');
      sendJson(res, 200, {
        ok: true,
        summary: { created, updated, replaced, skipped, conflictMode },
        state: filterStateForSession(next, authSession)
      });
    } catch (error) {
      const status = error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500;
      sendJson(res, status, { ok: false, message: error.message === 'INVALID_JSON' ? 'Data jadwal tidak valid.' : 'Jadwal bulanan tidak dapat dibuat.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/schedule/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus jadwal Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const found = state.schedules.find(item => String(item.id || '') === id);
      if (!found) {
        sendJson(res, 404, { ok: false, message: 'Jadwal Host tidak ditemukan. Muat ulang halaman lalu coba lagi.' });
        return;
      }
      if (scheduleHasActiveUse(state, id)) {
        sendJson(res, 409, { ok: false, message: 'Jadwal sedang dipakai untuk live atau antrean aktif sehingga belum dapat dihapus.' });
        return;
      }
      state.schedules = state.schedules.filter(item => String(item.id || '') !== id);
      state.scheduleSettings = {
        ...(state.scheduleSettings || {}),
        lastManualUpdateAt: new Date().toISOString(),
        lastManualUpdateBy: authSession.name || 'PIC'
      };
      const next = writeState(state);
      broadcastState(next, 'schedule-deleted-by-pic');
      sendJson(res, 200, { ok: true, deletedId: id, state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = error.message === 'INVALID_JSON' ? 400 : 500;
      sendJson(res, status, { ok: false, message: error.message === 'INVALID_JSON' ? 'Data penghapusan jadwal tidak valid.' : 'Jadwal Host tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/schedule/import') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat mengupload jadwal.'}); return; }
    try {
      const body=await parseJsonBody(req); let fileName=String(body.fileName||'').trim(); const encoded=String(body.dataBase64||''); const googleSheetsUrl=String(body.googleSheetsUrl||'').trim();
      let buffer;
      if (googleSheetsUrl) {
        buffer = await fetchScheduleGoogleSheetCsv(googleSheetsUrl);
        fileName = 'google-sheets.csv';
      } else {
        if(!/\.(xlsx|xls|csv|tsv|docx|doc|png|jpg|jpeg|webp|pdf)$/i.test(fileName)||!encoded){sendJson(res,400,{ok:false,message:'Pilih file JPG/PNG, PDF, Excel/Spreadsheet, Word, atau tautan Google Sheets.'});return;}
        buffer=Buffer.from(encoded,'base64');
      }
      if(!buffer?.length||buffer.length>20*1024*1024){sendJson(res,400,{ok:false,message:'File jadwal kosong atau lebih dari 20 MB.'});return;}
      const options = body.options && typeof body.options === 'object' ? body.options : {};
      const period = ['day','week','month'].includes(String(options.period || '')) ? String(options.period) : '';
      const periodStart = period ? normalizeScheduleDateValue(options.periodStart || options.anchorDate) : '';
      if (period && !periodStart) { sendJson(res,400,{ok:false,message:'Tanggal awal wajib diisi untuk periode upload.'}); return; }
      const decoded = await parseUploadedFile('schedule', { fileName, buffer });
      // Read after decoding so a concurrent save is not overwritten by an old snapshot.
      const state = readState();
      const parsed = parseScheduleImport({ fileName, ...decoded, state, options: { ...options, period, periodStart, preserveRows: options.preserveRows !== false } });
      if (googleSheetsUrl) parsed.sourceType = 'google-sheets';
      if (body.action === 'preview') {
        const activeIds = new Set((state.hosts || []).filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif').map(host => String(host.id)));
        const unmatched = new Set(parsed.unmatchedHosts || []);
        const rows = parsed.schedules.map(schedule => {
          const names = Array.isArray(schedule.hostNames) ? schedule.hostNames : [];
          const resolved = names.map(name => {
            const host = findImportedHost(state, name);
            if (!host || !activeIds.has(String(host.id))) { unmatched.add(String(name || 'Host belum dikenali')); return null; }
            return host;
          }).filter(Boolean);
          const hostIds = [...new Set(resolved.map(host => String(host.id)))];
          return { ...schedule, hostIds, hostNames:resolved.map(host => host.name), hostId:hostIds[0] || '', primaryHostId:hostIds[0] || '', scheduleType:hostIds.length > 1 ? 'team' : 'individual', assignmentType:hostIds.length > 1 ? 'team' : 'individual', isTeamSchedule:hostIds.length > 1, team:hostIds.length > 1 };
        });
        const studioNames = new Set((state.studios || []).filter(studio => String(studio.status || 'Aktif') !== 'Nonaktif').map(studio => String(studio.name || '').toLowerCase()));
        const unknownStudios = [...new Set(rows.map(row => String(row.studio || '')).filter(name => name && !studioNames.has(name.toLowerCase())))];
        sendJson(res,200,{ok:true,preview:{rows,summary:{fileName:googleSheetsUrl?'Google Sheets':String(body.fileName||fileName),sourceType:parsed.sourceType,skippedRows:(parsed.skippedRows||[]).slice(0,30),unmatchedHosts:[...unmatched],unknownStudios,period:parsed.period||'',periodStart:parsed.periodStart||'',periodEnd:parsed.periodEnd||'',note:['image','pdf-ocr'].includes(parsed.sourceType)?'Hasil OCR perlu diperiksa manual sebelum disimpan.':''}}});
        return;
      }
      const hostsCreated=ensureImportedHostRecords(state,parsed.importedHostNames,fileName,authSession.name||'PIC');
      const studiosCreated=ensureImportedStudioRecords(state,parsed.importedStudioNames,fileName,authSession.name||'PIC');
      parsed.schedules=bindImportedScheduleHosts(state,parsed.schedules);
      const conflictMode=body.options?.conflictMode==='replace'?'replace':'skip'; let created=0,replaced=0,skipped=0;
      for(const imported of parsed.schedules){
        const importedHostIds=new Set([...(Array.isArray(imported.hostIds)?imported.hostIds:[]), imported.hostId].filter(Boolean).map(String));
        const conflicts=state.schedules.filter(item=>{
          const existingHostIds=new Set([...(Array.isArray(item.hostIds)?item.hostIds:[]), item.hostId].filter(Boolean).map(String));
          const sameHost=[...importedHostIds].some(hostId=>existingHostIds.has(hostId));
          return item.date===imported.date&&(item.studio===imported.studio||sameHost)&&importedScheduleOverlap(item,imported);
        });
        if(conflicts.length&&conflictMode==='skip'){skipped+=1;continue;}
        if(conflicts.length&&conflictMode==='replace'){const ids=new Set(conflicts.map(item=>item.id));state.schedules=state.schedules.filter(item=>!ids.has(item.id));replaced+=conflicts.length;}
        const normalizedImported = normalizeSchedule({ ...imported, scheduleType: imported.scheduleType || (imported.hostIds?.length > 1 ? 'team' : 'individual'), assignmentType: imported.assignmentType || imported.scheduleType, sourceFormat: parsed.sourceType, importPeriod: parsed.period || '', importPeriodStart: parsed.periodStart || '', importPeriodEnd: parsed.periodEnd || '', importedAt: new Date().toISOString(), importedBy: authSession.name || 'PIC' });
        state.schedules.push({...normalizedImported,id:`su-${Date.now()}-${created}-${crypto.randomBytes(2).toString('hex')}`});created+=1;
      }
      if(created){const first=parsed.schedules[0];state.scheduleSettings={...(state.scheduleSettings||{}),activeMonth:first?.date?.slice(0,7)||state.scheduleSettings?.activeMonth,templateName:`Upload ${fileName}`,lastImportAt:new Date().toISOString(),lastImportBy:authSession.name||'PIC',lastImportPeriod:parsed.period || '',lastImportPeriodStart:parsed.periodStart || '',lastImportPeriodEnd:parsed.periodEnd || '',lastImportSourceType:parsed.sourceType || ''};}
      const next=writeState(state);broadcastState(next,'schedule-imported-by-pic');
      sendJson(res,200,{ok:true,summary:{created,replaced,skipped,hostsCreated,studiosCreated,sourceType:parsed.sourceType || '',period:parsed.period || '',periodStart:parsed.periodStart || '',periodEnd:parsed.periodEnd || '',unmatchedHosts:parsed.unmatchedHosts,skippedRows:parsed.skippedRows.slice(0,30)},state:filterStateForSession(next,authSession)});
    } catch(error){sendJson(res,error.message==='INVALID_JSON'?400:500,{ok:false,message:error.message||'Jadwal tidak dapat diimport.'});}
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/attendance/upsert') {
    if(!authSession||authSession.role!=='PIC'){sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat mengubah absensinya.'});return;}
    try{
      const body=await parseJsonBody(req);const state=readState();const profile=(state.picProfiles||[]).find(item=>item.id===authSession.picId);
      if(!profile){sendJson(res,404,{ok:false,message:'Profil PIC tidak ditemukan.'});return;}
      const existingId=String(body.id||'');const existing=existingId?(state.picAttendance||[]).find(item=>item.id===existingId&&item.picId===authSession.picId):null;
      const duplicate=(state.picAttendance||[]).find(item=>item.picId===authSession.picId&&item.date===normalizeScheduleDateValue(body.date)&&item.id!==existingId);
      if(duplicate){sendJson(res,409,{ok:false,message:'Absensi PIC pada tanggal tersebut sudah ada.'});return;}
      const record=picAttendanceFromManualInput({source:body,profile,existing});
      if(existing)state.picAttendance=state.picAttendance.map(item=>item.id===existing.id?record:item);else state.picAttendance.push(record);
      const next=writeState(state);broadcastState(next,existing?'pic-attendance-updated':'pic-attendance-added');sendJson(res,200,{ok:true,record,state:filterStateForSession(next,authSession)});
    }catch(error){sendJson(res,error.message==='INVALID_JSON'?400:400,{ok:false,message:error.message||'Absensi PIC tidak dapat disimpan.'});}
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/attendance/delete') {
    if(!authSession||authSession.role!=='PIC'){sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat menghapus absensinya.'});return;}
    try{const body=await parseJsonBody(req);const id=String(body.id||'');const state=readState();const found=(state.picAttendance||[]).find(item=>item.id===id&&item.picId===authSession.picId);if(!found){sendJson(res,404,{ok:false,message:'Absensi PIC tidak ditemukan.'});return;}state.picAttendance=state.picAttendance.filter(item=>item.id!==id);const next=writeState(state);broadcastState(next,'pic-attendance-deleted');sendJson(res,200,{ok:true,state:filterStateForSession(next,authSession)});}catch(error){sendJson(res,400,{ok:false,message:'Absensi PIC tidak dapat dihapus.'});}
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/credentials/recovery') {
    const genericMessage = 'Jika akun memenuhi syarat, petunjuk pemulihan akan dikirim ke email PIC terverifikasi. Pengiriman memerlukan konfigurasi SMTP aktif. Sistem tidak mengonfirmasi apakah username atau email cocok; bila tidak menerima email, pastikan alamat sudah diverifikasi dan hubungi administrator untuk memeriksa SMTP.';
    try {
      const body = await parseJsonBody(req);
      const identifier = String(body.identifier || body.username || body.email || '').trim().toLowerCase().slice(0, 160);
      const rate = loginRateAllowed(req, 'PIC-RECOVERY', identifier);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfter));
        sendJson(res, 429, { ok: false, code: 'RECOVERY_RATE_LIMITED', message: genericMessage });
        return;
      }
      registerLoginFailure(rate.key);
      if (!identifier) { sendJson(res, 202, { ok: true, message: genericMessage }); return; }
      const state = readState();
      const profile = (state.picProfiles || []).find(item => String(item.username || '').toLowerCase() === identifier || String(item.email || '').toLowerCase() === identifier);
      if (!profile || profile.status === 'Nonaktif' || profile.emailVerified !== true || !profile.email) {
        sendJson(res, 202, { ok: true, message: genericMessage });
        return;
      }
      const smtp = readPrivateEmailConfig();
      const temporaryPassword = crypto.randomBytes(18).toString('base64url');
      const expiresAt = new Date(Date.now() + PIC_RECOVERY_PASSWORD_TTL_MS);
      const safeName = String(profile.name || 'PIC').replace(/[\r\n]+/g, ' ').slice(0, 160);
      const safeUsername = String(profile.username || '').replace(/[\r\n]+/g, ' ').slice(0, 120);
      const subject = 'Pemulihan akun PIC Ciomy';
      const text = `Halo ${safeName},\n\nUsername PIC: ${safeUsername}\nPassword sementara: ${temporaryPassword}\n\nPassword ini hanya dapat digunakan sekali dan kedaluwarsa dalam 15 menit. Setelah login, buat password baru sebelum membuka dashboard.\n\nCiomy Live Operations`;
      const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#242832"><h2 style="color:#b80a11">Pemulihan Akun PIC</h2><p>Halo ${emailHtmlEscape(safeName)},</p><p>Gunakan kredensial sementara berikut untuk login:</p><p><b>Username:</b> ${emailHtmlEscape(safeUsername)}<br><b>Password sementara:</b> ${emailHtmlEscape(temporaryPassword)}</p><p>Password ini hanya dapat digunakan sekali dan kedaluwarsa dalam 15 menit. Anda wajib membuat password baru sebelum membuka dashboard.</p></body></html>`;
      await sendSmtpMail(smtp, { to: profile.email, subject, text, html });
      const index = state.picProfiles.findIndex(item => item.id === profile.id);
      const now = new Date().toISOString();
      state.picProfiles[index] = normalizePicProfile({
        ...profile,
        passwordHash: hashPicPassword(temporaryPassword),
        passwordUpdatedAt: now,
        passwordChangeRequired: true,
        temporaryPasswordExpiresAt: expiresAt.toISOString(),
        temporaryPasswordUsedAt: '',
        updatedAt: now
      }, index);
      const next = writeState(state);
      broadcastState(next, 'pic-credentials-recovered');
      sendJson(res, 202, { ok: true, message: genericMessage });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 202, { ok: error.message !== 'INVALID_JSON', message: genericMessage });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/profile/email-verification/request') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Login PIC diperlukan.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const index = (state.picProfiles || []).findIndex(item => item.id === authSession.picId);
      if (index < 0) { sendJson(res, 404, { ok: false, message: 'Profil PIC tidak ditemukan.' }); return; }
      const profile = state.picProfiles[index];
      const email = normalizeEmail(body.email || profile.email);
      if (!email) { sendJson(res, 400, { ok: false, message: 'Email PIC belum valid.' }); return; }
      const duplicate = state.picProfiles.find(item => item.id !== profile.id && String(item.email || '').toLowerCase() === email);
      if (duplicate) { sendJson(res, 409, { ok: false, message: 'Email sudah digunakan oleh PIC lain.' }); return; }
      const code = String(crypto.randomInt(100000, 1000000));
      const now = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      const smtp = readPrivateEmailConfig();
      const missingSmtp = ['host', 'user', 'password'].filter(key => !String(smtp[key] || '').trim());
      if (missingSmtp.length) {
        sendJson(res, 409, {
          ok: false,
          code: 'SMTP_NOT_CONFIGURED',
          message: 'Kode belum dapat dikirim karena SMTP belum lengkap. Buka PIC → Reminder Email → SMTP Pengirim, simpan host, email pengirim, dan App Password terlebih dahulu.'
        });
        return;
      }
      const subject = 'Kode verifikasi email Profil PIC Ciomy';
      const text = `Kode verifikasi email PIC Ciomy: ${code}\n\nKode berlaku 15 menit. Jika Anda tidak meminta verifikasi ini, abaikan email ini.`;
      const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#242832"><h2 style="color:#b80a11">Verifikasi Email PIC</h2><p>Gunakan kode berikut pada Profil PIC:</p><p style="font-size:32px;letter-spacing:8px;font-weight:900;color:#b80a11">${code}</p><p>Kode berlaku 15 menit.</p></body></html>`;
      /* Simpan permintaan sebelum SMTP. Jika jaringan merespons terlambat atau
         browser kehilangan respons, kode yang sudah dibuat tetap dapat dipakai
         dan tombol Kirim Kode dapat diulang tanpa merusak profil. */
      state.picProfiles[index] = normalizePicProfile({
        ...profile,
        email,
        emailVerified: false,
        emailVerifiedAt: '',
        emailVerification: { email, codeHash: hashRecoveryCode(code), expiresAt, requestedAt: now, sentAt: '' },
        updatedAt: now
      }, index);
      writeState(state);
      try {
        await sendSmtpMail(smtp, { to: email, subject, text, html });
      } catch (error) {
        console.error(`Pengiriman kode verifikasi PIC ke ${email} gagal:`, error.message || error);
        throw new Error(`Kode verifikasi belum terkirim. Periksa SMTP/App Password dan email tujuan. Detail: ${error.message || 'SMTP menolak pengiriman.'}`);
      }
      state.picProfiles[index] = normalizePicProfile({
        ...state.picProfiles[index],
        emailVerification: { ...state.picProfiles[index].emailVerification, sentAt: new Date().toISOString() },
        updatedAt: new Date().toISOString()
      }, index);
      const next = writeState(state);
      broadcastState(next, 'pic-email-verification-requested');
      sendJson(res, 200, { ok: true, message: `Kode verifikasi dikirim ke ${email}.`, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 502, { ok: false, message: error.message || 'Kode verifikasi tidak dapat dikirim.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/profile/email-verification/confirm') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Login PIC diperlukan.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const code = String(body.code || '').trim();
      const state = readState();
      const index = (state.picProfiles || []).findIndex(item => item.id === authSession.picId);
      const profile = index >= 0 ? state.picProfiles[index] : null;
      if (!profile) { sendJson(res, 404, { ok: false, message: 'Profil PIC tidak ditemukan.' }); return; }
      const verification = profile.emailVerification || {};
      if (!/^\d{6}$/.test(code) || !verification.codeHash || new Date(verification.expiresAt).getTime() < Date.now()) {
        sendJson(res, 400, { ok: false, message: 'Kode verifikasi tidak valid atau sudah kedaluwarsa.' }); return;
      }
      if (hashRecoveryCode(code) !== verification.codeHash) {
        sendJson(res, 401, { ok: false, message: 'Kode verifikasi salah.' }); return;
      }
      const now = new Date().toISOString();
      state.picProfiles[index] = normalizePicProfile({ ...profile, email: verification.email || profile.email, emailVerified: true, emailVerifiedAt: now, emailVerification: {}, updatedAt: now }, index);
      const next = writeState(state);
      broadcastState(next, 'pic-email-verified');
      sendJson(res, 200, { ok: true, message: 'Email PIC berhasil diverifikasi.', state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Verifikasi email tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/profile/update') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Login PIC diperlukan.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 80);
      const username = String(body.username || '').trim().slice(0, 120);
      const emailInput = String(body.email || '').trim();
      const profilePhoto = String(body.profilePhoto || '');
      const newPassword = String(body.newPassword || body.password || '');
      if (name.length < 2) { sendJson(res, 400, { ok: false, message: 'Nama PIC minimal 2 karakter.' }); return; }
      if (username.length < 3) { sendJson(res, 400, { ok: false, message: 'Username PIC minimal 3 karakter.' }); return; }
      if (emailInput && !normalizeEmail(emailInput)) { sendJson(res, 400, { ok: false, message: 'Format email PIC tidak valid.' }); return; }
      if (newPassword && newPassword.length < 6) { sendJson(res, 400, { ok: false, message: 'Password baru minimal 6 karakter.' }); return; }
      if (authSession.mustChangePassword === true && !newPassword) { sendJson(res, 400, { ok: false, code: 'NEW_PASSWORD_REQUIRED', message: 'Password baru wajib dibuat sebelum dashboard dapat dibuka.' }); return; }
      if (authSession.mustChangePassword === true && newPassword.length < 8) { sendJson(res, 400, { ok: false, code: 'NEW_PASSWORD_TOO_SHORT', message: 'Password baru minimal 8 karakter.' }); return; }
      if (!validateHostProfilePhoto(profilePhoto)) { sendJson(res, 400, { ok: false, message: 'Foto PIC harus JPG/PNG/WEBP maksimal 2 MB.' }); return; }
      const state = readState();
      const index = (state.picProfiles || []).findIndex(item => item.id === authSession.picId);
      if (index < 0) { sendJson(res, 404, { ok: false, message: 'Profil PIC tidak ditemukan.' }); return; }
      const current = state.picProfiles[index];
      const email = emailInput ? normalizeEmail(emailInput) : current.email;
      const duplicateUsername = state.picProfiles.find(item => item.id !== current.id && String(item.username || '').toLowerCase() === username.toLowerCase());
      if (duplicateUsername) { sendJson(res, 409, { ok: false, message: 'Username PIC sudah digunakan.' }); return; }
      const duplicateEmail = email && state.picProfiles.find(item => item.id !== current.id && String(item.email || '').toLowerCase() === email);
      if (duplicateEmail) { sendJson(res, 409, { ok: false, message: 'Email PIC sudah digunakan.' }); return; }
      const emailChanged = email !== String(current.email || '').toLowerCase();
      const updatedAt = new Date().toISOString();
      const profile = normalizePicProfile({
        ...current,
        name,
        username,
        email,
        emailVerified: emailChanged ? false : current.emailVerified === true,
        emailVerifiedAt: emailChanged ? '' : current.emailVerifiedAt,
        emailVerification: emailChanged ? {} : current.emailVerification,
        passwordHash: newPassword ? hashPicPassword(newPassword) : current.passwordHash,
        passwordUpdatedAt: newPassword ? updatedAt : current.passwordUpdatedAt,
        passwordChangeRequired: false,
        temporaryPasswordExpiresAt: '',
        temporaryPasswordUsedAt: '',
        profilePhoto,
        profileUpdatedAt: updatedAt,
        updatedAt
      }, index);
      state.picProfiles[index] = profile;
      state.picAttendance = (state.picAttendance || []).map(item => item.picId === authSession.picId ? { ...item, picName: name } : item);
      state.picKpiSubmissions = (state.picKpiSubmissions || []).map(item => item.picId === authSession.picId ? { ...item, picName: name } : item);
      state.kpiAssignments = (state.kpiAssignments || []).map(item => item.targetType === 'PIC' && item.targetId === authSession.picId ? { ...item, targetName: name } : item);
      state.picQrAttendanceSettings = (state.picQrAttendanceSettings || []).map(item => item.picId === authSession.picId ? { ...item, picName: name, updatedAt } : item);
      authSession.name = name;
      authSession.username = username;
      const sessionRecord = authSession.token ? sessions.get(authSession.token) : null;
      if (sessionRecord) { sessionRecord.name = name; sessionRecord.username = username; sessionRecord.mustChangePassword = false; }
      authSession.mustChangePassword = false;
      const next = writeState(state);
      broadcastState(next, 'pic-profile-updated');
      sendJson(res, 200, { ok: true, name, username, profile: sanitizePicProfile(profile, true), oldName: current.name, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: error.message || 'Profil PIC tidak dapat diperbarui.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/host/profile-photo') {
    if(!authSession||authSession.role!=='PIC'){sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat mengubah foto Host.'});return;}
    try{const body=await parseJsonBody(req);const hostId=String(body.hostId||'');const photo=String(body.profilePhoto||'');if(!validateHostProfilePhoto(photo)){sendJson(res,400,{ok:false,message:'Foto harus JPG/PNG/WEBP maksimal 2 MB.'});return;}const state=readState();const index=state.hosts.findIndex(item=>item.id===hostId);if(index<0){sendJson(res,404,{ok:false,message:'Host tidak ditemukan.'});return;}state.hosts[index]={...state.hosts[index],profilePhoto:photo,profileUpdatedAt:new Date().toISOString()};const next=writeState(state);broadcastState(next,'host-photo-updated-by-pic');sendJson(res,200,{ok:true,state:filterStateForSession(next,authSession)});}catch(error){sendJson(res,400,{ok:false,message:'Foto Host tidak dapat disimpan.'});}
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-report/recover-legacy-cache') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Pemulihan riwayat report hanya dapat dijalankan oleh PIC.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      state.liveReportLegacyRecovery ||= { completedAt: '', restoredCount: 0, skippedCount: 0 };
      if (state.liveReportLegacyRecovery.completedAt) {
        sendJson(res, 200, { ok: true, restoredCount: 0, skippedCount: 0, recoveryCompleted: true, state: filterStateForSession(state, authSession), version: state.version });
        return;
      }
      const sourceReports = Array.isArray(body.reports) ? body.reports : [];
      if (!sourceReports.length || sourceReports.length > 25) { sendJson(res, 400, { ok: false, message: 'Pemulihan report harus berisi 1–25 data per kiriman.' }); return; }
      const reportKey = report => String(report?.reportRequestId || report?.clientSubmissionId || report?.id || '').trim();
      const existingKeys = new Set((state.liveReports || []).map(reportKey).filter(Boolean));
      const batchKeys = new Set();
      const attendanceIds = new Set();
      let restoredCount = 0;
      let skippedCount = 0;
      for (const source of sourceReports) {
        if (!source || typeof source !== 'object' || Array.isArray(source)) { skippedCount += 1; continue; }
        const report = JSON.parse(JSON.stringify(source));
        const key = reportKey(report);
        if (!key || !String(report.id || '').trim() || (!String(report.hostId || '').trim() && !String(report.hostName || report.specialTalentName || '').trim())) { skippedCount += 1; continue; }
        if (existingKeys.has(key) || batchKeys.has(key)) continue;
        batchKeys.add(key);
        report.id = String(report.id).slice(0, 180);
        report.hostId = String(report.hostId || '').slice(0, 180);
        report.hostName = String(report.hostName || report.specialTalentName || 'Host').slice(0, 180);
        report.date = String(report.date || '').slice(0, 10);
        report.values = report.values && typeof report.values === 'object' && !Array.isArray(report.values) ? report.values : {};
        state.liveReports.push(report);
        if (report.attendanceId) attendanceIds.add(String(report.attendanceId));
        restoredCount += 1;
      }
      state.liveReportLegacyRecovery.restoredCount += restoredCount;
      state.liveReportLegacyRecovery.skippedCount += skippedCount;
      for (const attendanceId of attendanceIds) recalculateAttendanceReportTotals(state, attendanceId, new Date().toISOString());
      if (body.finalChunk === true && state.liveReportLegacyRecovery.skippedCount === 0) state.liveReportLegacyRecovery.completedAt = new Date().toISOString();
      const recoveryCompleted = Boolean(state.liveReportLegacyRecovery.completedAt);
      if (!restoredCount && !body.finalChunk) {
        sendJson(res, 200, { ok: true, restoredCount, skippedCount, recoveryCompleted, state: filterStateForSession(state, authSession), version: state.version });
        return;
      }
      const next = writeState(state);
      broadcastState(next, 'legacy-live-reports-recovered-by-pic');
      sendJson(res, 200, { ok: true, restoredCount, skippedCount, recoveryCompleted, state: filterStateForSession(next, authSession), version: next.version });
    } catch (error) {
      sendJson(res, 400, { ok: false, message: error.message || 'Cache report lama belum dapat dipulihkan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-report/create') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menambahkan report manual.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const specialTalent = body.reportType === 'special-talent' || body.hostCategory === 'special-talent';
      const specialTalentName = specialTalent ? normalizeSpecialTalentName(body.specialTalentName || body.hostName) : '';
      if (specialTalent && specialTalentName.length < 2) { sendJson(res, 400, { ok: false, message: 'Nama Host Special Talent wajib diisi minimal 2 karakter.' }); return; }
      const hostId = specialTalent ? specialTalentHostId(specialTalentName) : String(body.hostId || '').trim();
      const host = specialTalent ? { id: hostId, name: specialTalentName, profilePhoto: '' } : state.hosts.find(item => item.id === hostId && item.accountStatus !== 'Nonaktif');
      if (!host) { sendJson(res, 404, { ok: false, message: 'Host tidak ditemukan atau sudah nonaktif.' }); return; }
      const specialTalentPlatform = specialTalent ? String(body.specialTalentPlatform || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
      const reportRequestId = String(body.reportRequestId || '').trim().slice(0, 160);
      const existingReports = reportRequestId
        ? state.liveReports.filter(item => item.hostId === hostId && (item.manualGroupId === reportRequestId || item.reportRequestId === reportRequestId || String(item.reportRequestId || '').startsWith(`${reportRequestId}:studio:`))).sort((a, b) => Number(a.manualStudioIndex || 0) - Number(b.manualStudioIndex || 0))
        : [];
      if (existingReports.length) {
        sendJson(res, 200, { ok: true, report: existingReports[0], reports: existingReports, totalGmv: existingReports.reduce((sum, item) => sum + reportContributionGmv(item), 0), totalOrders: existingReports.reduce((sum, item) => sum + reportContributionOrders(item), 0), idempotent: true, state: filterStateForSession(state, authSession) });
        return;
      }

      const date = normalizeScheduleDateValue(body.date);
      if (!date) { sendJson(res, 400, { ok: false, message: 'Tanggal report wajib valid.' }); return; }
      const availableStudios = [...new Set([...studioNames(state, true), ...studioNames(state), ...(specialTalent ? ['Studio Eksternal'] : [])])];
      const resolveStudio = value => {
        const candidate = String(value || '').trim();
        return availableStudios.includes(candidate) ? candidate : '';
      };
      const baseValues = body.values && typeof body.values === 'object' ? { ...body.values } : {};
      const photoSource = baseValues['manual-report-photo'];
      const manualPhoto = Array.isArray(photoSource)
        ? photoSource.filter(value => isEvidenceImageData(value)).slice(0, 8)
        : isEvidenceImageData(photoSource) ? [String(photoSource)] : [];
      if (!manualPhoto.length) { sendJson(res, 400, { ok: false, code: 'MANUAL_REPORT_PHOTO_REQUIRED', message: 'Foto bukti report PIC wajib diunggah.' }); return; }
      const attendancePhotoId = 'manual-report-attendance-selfie';
      const attendancePhotoSource = baseValues[attendancePhotoId];
      const rawAttendancePhotos = Array.isArray(attendancePhotoSource) ? attendancePhotoSource : [attendancePhotoSource];
      let attendancePhotos = rawAttendancePhotos.filter(value => isEvidenceImageData(value) || /^(?:https?:\/\/|\/api\/media\/)/i.test(String(value || ''))).slice(0, 1);
      if (!attendancePhotos.length && isEvidenceImageData(host.profilePhoto)) attendancePhotos = [String(host.profilePhoto)];
      baseValues[attendancePhotoId] = attendancePhotos;

      const fieldSnapshot = normalizeReportSettings([
        ...(Array.isArray(body.fieldSnapshot) && body.fieldSnapshot.length ? body.fieldSnapshot : state.reportSettings)
          .filter(field => !['manual-report-photo', attendancePhotoId].includes(String(field?.id || '')) && (field?.type !== 'image' || field?.source === 'accountMetric'))
          .map(field => field?.type === 'image' && field?.source !== 'accountMetric' ? { ...field, required: false } : field),
        { id: 'manual-report-photo', label: 'Foto Omset / Bukti Report PIC', type: 'image', required: true, source: 'pic' },
        { id: attendancePhotoId, label: 'Foto Absensi Host ketika Live', type: 'image', required: false, source: 'pic' }
      ], state.reportSettings).map(field => field.id === 'manual-report-photo' ? { ...field, required: true } : field.source === 'accountMetric' ? field : { ...field, required: false });

      const requestedStudioReports = Array.isArray(body.studioReports) ? body.studioReports.slice(0, 2) : [];
      const requestedScope = Array.isArray(body.studioScope) ? body.studioScope.map(resolveStudio).filter(Boolean) : [];
      const duplicateStudios = new Set();
      let entries;
      let reportMode = String(body.reportMode || 'single') === 'dual' ? 'dual' : String(body.reportMode || 'single') === 'manual-total' ? 'manual-total' : 'single';
      if (requestedStudioReports.length) {
        entries = requestedStudioReports.map((item, index) => {
          const studio = resolveStudio(item?.studio) || requestedScope[index] || '';
          if (!studio || duplicateStudios.has(studio)) throw new Error('Studio pada rincian report harus valid dan tidak boleh sama.');
          duplicateStudios.add(studio);
          const start = normalizeScheduleTimeValue(item?.start);
          const end = normalizeScheduleTimeValue(item?.end);
          if (!start || !end) throw new Error(`Waktu Studio ${index + 1} wajib memakai format 24 jam WIB.`);
          if (!Object.prototype.hasOwnProperty.call(item || {}, 'gmv')) throw new Error(`GMV ${studio} wajib diisi.`);
          return { ...item, studio, start, end, values: item?.values && typeof item.values === 'object' ? { ...item.values } : {} };
        });
        if (entries.length !== 2) throw new Error('Rincian dua studio harus berisi Studio 1 dan Studio 2.');
        reportMode = 'dual';
      } else {
        if (reportMode === 'dual') throw new Error('Rincian untuk kedua studio wajib diisi.');
        const studio = resolveStudio(body.fromStudio) || requestedScope[0] || availableStudios[0] || 'Studio 1';
        const start = normalizeScheduleTimeValue(body.start || '09:00');
        const end = normalizeScheduleTimeValue(body.end || '13:00');
        if (!start || !end) { sendJson(res, 400, { ok: false, message: 'Waktu mulai dan selesai wajib memakai format 24 jam WIB.' }); return; }
        entries = [{ ...body, studio, start, end, values: baseValues }];
      }

      if (specialTalent && entries.length > 1) {
        const selectedAcrossStudios = entries.flatMap(entry => Array.isArray(entry.accountIds) ? entry.accountIds.map(value => String(value || '').trim()).filter(Boolean) : []);
        if (new Set(selectedAcrossStudios).size !== selectedAcrossStudios.length) throw new Error('Akun yang sama hanya dapat dipilih satu kali di antara dua rincian studio.');
      }

      const studioScope = [...new Set((requestedScope.length ? requestedScope : entries.map(item => item.studio)).filter(Boolean))];
      const createdAt = new Date().toISOString();
      const groupReportId = reportRequestId || `manual-report-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      const requestedBreakIntervals = Array.isArray(body.breakIntervals) ? body.breakIntervals : [];
      if (requestedBreakIntervals.length > 100) throw new Error('Maksimal 100 interval istirahat per report.');
      if (requestedBreakIntervals.length && reportMode === 'manual-total') throw new Error('Waktu live per studio wajib diisi sebelum menambahkan waktu istirahat.');
      const reportWindows = entries.map(entry => {
        const startAt = new Date(`${date}T${entry.start}+07:00`).getTime();
        let endAt = new Date(`${date}T${entry.end}+07:00`).getTime();
        if (endAt <= startAt) endAt += 86400000;
        return { startAt, endAt };
      });
      const breakIntervalsForEntry = entries.map(() => []);
      const normalizedBreakIntervals = requestedBreakIntervals.map((item, index) => {
        const start = normalizeScheduleTimeValue(item?.start);
        const end = normalizeScheduleTimeValue(item?.end);
        if (!start || !end || parseClockSeconds(start) === null || parseClockSeconds(end) === null) throw new Error(`Jam istirahat ke-${index + 1} harus memakai format digital 24 jam yang valid.`);
        const startBase = new Date(`${date}T${start}+07:00`).getTime();
        let endBase = new Date(`${date}T${end}+07:00`).getTime();
        if (endBase <= startBase) endBase += 86400000;
        const candidates = [startBase, startBase + 86400000].map(startAt => ({ startAt, endAt: endBase + (startAt - startBase) }));
        const candidate = candidates.find(value => reportWindows.some(window => value.startAt >= window.startAt && value.endAt <= window.endAt));
        if (!candidate || candidate.endAt <= candidate.startAt) throw new Error(`Istirahat ke-${index + 1} harus berada sepenuhnya di dalam waktu live yang dilaporkan.`);
        return { ...candidate, start, end, durationMinutes: Math.max(0, Math.round((candidate.endAt - candidate.startAt) / 60000)) };
      }).sort((a, b) => a.startAt - b.startAt);
      for (let index = 1; index < normalizedBreakIntervals.length; index += 1) {
        if (normalizedBreakIntervals[index].startAt < normalizedBreakIntervals[index - 1].endAt) throw new Error('Waktu istirahat tidak boleh saling tumpang tindih.');
      }
      normalizedBreakIntervals.forEach(interval => {
        reportWindows.forEach((window, index) => {
          if (interval.startAt >= window.startAt && interval.endAt <= window.endAt) breakIntervalsForEntry[index].push(interval);
        });
      });
      const reports = entries.map((entry, index) => {
        const values = { ...baseValues, ...(entry.values || {}), 'manual-report-photo': manualPhoto, [attendancePhotoId]: attendancePhotos, revenueScreenshot: manualPhoto };
        const startAt = new Date(`${date}T${entry.start}+07:00`).toISOString();
        const startMinutes = Math.floor((parseClockSeconds(entry.start) ?? 0) / 60);
        const endMinutes = Math.floor((parseClockSeconds(entry.end) ?? 0) / 60);
        const endDate = endMinutes <= startMinutes ? new Date(new Date(`${date}T12:00:00+07:00`).getTime() + 86400000).toISOString().slice(0, 10) : date;
        const endAt = new Date(`${endDate}T${entry.end}+07:00`).toISOString();
        const gmv = parseMoneyValue(entry.gmv);
        const orders = Math.max(0, Math.trunc(Number(entry.orders) || 0));
        const hasAccountIds = Array.isArray(entry.accountIds);
        const requestedAccountIds = hasAccountIds ? [...new Set(entry.accountIds.map(value => String(value || '').trim()).filter(Boolean))].slice(0, 40) : [];
        const selectedAccounts = requestedAccountIds.map(accountId => state.liveAccounts.find(account => String(account.id) === accountId && (specialTalent || account.status !== 'Nonaktif') && (specialTalent || account.studio === entry.studio)));
        if (hasAccountIds && selectedAccounts.some(account => !account)) throw new Error(specialTalent ? 'Akun live yang dipilih tidak lagi aktif atau tidak tersedia.' : `Akun live ${entry.studio} tidak lagi aktif atau tidak terdaftar pada studio tersebut.`);
        const legacyAccountNames = hasAccountIds ? [] : (Array.isArray(entry.accountNames) ? entry.accountNames : String(entry.accountNames || '').split(',')).map(value => String(value || '').trim()).filter(Boolean).slice(0, 40);
        if (specialTalent && !selectedAccounts.length && !specialTalentPlatform) throw new Error('Pilih akun live atau tentukan Platform report untuk Host Special Talent.');
        let explicitAccountGmv = null;
        if (entry.accountGmv !== undefined) {
          if (!entry.accountGmv || typeof entry.accountGmv !== 'object' || Array.isArray(entry.accountGmv) || !selectedAccounts.length) throw new Error(`GMV per akun ${entry.studio} tidak valid.`);
          const expectedIds = selectedAccounts.map(account => String(account.id));
          const suppliedIds = Object.keys(entry.accountGmv);
          if (suppliedIds.length !== expectedIds.length || suppliedIds.some(id => !expectedIds.includes(id))) throw new Error(`GMV per akun ${entry.studio} harus sesuai dengan akun yang dipilih.`);
          explicitAccountGmv = new Map(expectedIds.map(id => {
            const raw = entry.accountGmv[id];
            if (String(raw ?? '').trim() === '') throw new Error(`GMV untuk setiap akun ${entry.studio} wajib diisi.`);
            return [id, parseMoneyValue(raw)];
          }));
          const accountTotal = [...explicitAccountGmv.values()].reduce((sum, value) => sum + value, 0);
          if (accountTotal !== gmv) throw new Error(`Total GMV ${entry.studio} harus sama dengan jumlah GMV seluruh akun.`);
        }
        const accountCount = selectedAccounts.length || legacyAccountNames.length;
        const perAccount = accountIndex => explicitAccountGmv?.get(String(selectedAccounts[accountIndex]?.id)) ?? (accountCount ? splitIntegerGmv(gmv, accountIndex, accountCount) : gmv);
        const accountReports = selectedAccounts.length
          ? selectedAccounts.map((account, accountIndex) => ({ accountId: String(account.id), accountName: String(account.name || account.accountName || 'Akun Live'), platform: String(account.platform || 'Lainnya'), baselineGmv: 0, previousCumulativeGmv: 0, cumulativeGmv: perAccount(accountIndex), contributionGmv: perAccount(accountIndex), baselineOrders: 0, previousCumulativeOrders: 0, cumulativeOrders: accountIndex === 0 ? orders : 0, contributionOrders: accountIndex === 0 ? orders : 0, liveTurnedOff: true }))
          : (specialTalent ? [{ accountId: `manual-special-${hostId}-${index + 1}`, accountName: specialTalentName, platform: specialTalentPlatform, baselineGmv: 0, previousCumulativeGmv: 0, cumulativeGmv: gmv, contributionGmv: gmv, baselineOrders: 0, previousCumulativeOrders: 0, cumulativeOrders: orders, contributionOrders: orders, liveTurnedOff: true, source: 'manual-special-talent' }] : legacyAccountNames.map((name, accountIndex) => ({ accountId: `manual-${index}-${accountIndex}`, accountName: name, platform: 'Manual PIC', baselineGmv: 0, previousCumulativeGmv: 0, cumulativeGmv: perAccount(accountIndex), contributionGmv: perAccount(accountIndex), baselineOrders: 0, previousCumulativeOrders: 0, cumulativeOrders: accountIndex === 0 ? orders : 0, contributionOrders: accountIndex === 0 ? orders : 0, liveTurnedOff: true })));
        const attendance = specialTalent ? null : state.attendance.find(item => item.hostId === host.id && normalizeScheduleDateValue(item.date) === date && item.studio === entry.studio && (!entry.attendanceId || item.id === String(entry.attendanceId)))
          || state.attendance.find(item => item.id === String(entry.attendanceId || '') && item.hostId === host.id)
          || null;
        const schedule = specialTalent ? null : state.schedules.find(item => normalizeScheduleDateValue(item.date) === date && item.studio === entry.studio && scheduleIncludesHost(item, host.id)) || null;
        const isGrouped = reportMode === 'dual' || reportMode === 'manual-total' || entries.length > 1;
        const persistedRequestId = isGrouped ? `${groupReportId}:studio:${index + 1}` : groupReportId;
        const grossDurationMinutes = Math.max(0, Math.round((new Date(endAt).getTime() - new Date(startAt).getTime()) / 60000));
        const breakRecords = breakIntervalsForEntry[index].map(interval => ({
          start: interval.start,
          end: interval.end,
          startAt: new Date(interval.startAt).toISOString(),
          endAt: new Date(interval.endAt).toISOString(),
          durationMinutes: interval.durationMinutes
        }));
        const breakDurationMinutes = breakRecords.reduce((sum, item) => sum + item.durationMinutes, 0);
        return {
          id: `lr-pic-${Date.now()}-${index}-${crypto.randomBytes(3).toString('hex')}`,
          reportRequestId: persistedRequestId,
          manualGroupId: groupReportId,
          manualStudioIndex: index,
          manualStudioCount: entries.length,
          manualReportMode: reportMode,
          manualStudioDetail: entries.length > 1 || reportMode === 'dual',
          studioScope,
          date,
          hostId: host.id,
          hostName: host.name,
          reportType: specialTalent ? 'special-talent' : 'host',
          ...(specialTalent ? { hostCategory: 'special-talent', specialTalentName, specialTalentPlatform: selectedAccounts.length ? '' : specialTalentPlatform } : {}),
          hostIds: [host.id],
          sharedHostIds: [],
          scheduleType: 'individual',
          assignmentType: 'individual',
          isTeamSchedule: false,
          reportDelegateHostId: '',
          attendanceId: String(entry.attendanceId || attendance?.id || ''),
          scheduleId: String(entry.scheduleId || schedule?.id || attendance?.scheduleId || ''),
          action: 'manual-pic',
          fromStudio: entry.studio,
          toStudio: '',
          segmentId: `manual-${groupReportId}-${index + 1}`,
          segmentStartedAt: startAt,
          segmentEndedAt: endAt,
          grossDurationMinutes,
          breakIntervals: breakRecords,
          breakDurationMinutes,
          actualDurationMinutes: Math.max(0, grossDurationMinutes - breakDurationMinutes),
          values,
          fieldSnapshot,
          metricSnapshot: reportMetricSnapshotFromValues(values, fieldSnapshot),
          accountReports,
          hostContributionGmv: gmv,
          totalCumulativeGmv: gmv,
          hostContributionOrders: orders,
          totalCumulativeOrders: orders,
          shortfallNote: String(entry.shortfallNote ?? body.shortfallNote ?? ''),
          bottleneck: String(entry.bottleneck ?? body.bottleneck ?? ''),
          continuousImprovement: String(entry.continuousImprovement ?? body.continuousImprovement ?? ''),
          supportActivities: normalizeSupportActivities(entry.supportActivities || body.supportActivities),
          correctedByPic: true,
          correctedAt: createdAt,
          correctedBy: authSession.name || 'PIC',
          correctionNote: entries.length > 1 ? 'Report manual dua studio ditambahkan PIC' : 'Report manual ditambahkan PIC',
          shareStatus: 'Belum dibagikan',
          shareType: 'report-image',
          evidenceVersion: '1.0',
          createdAt,
          auditHistory: [{ at: createdAt, action: 'created', actorRole: 'PIC', actorId: String(authSession.picId || ''), actorName: authSession.name || 'PIC', requestId: reportRequestId, note: 'Report manual disimpan melalui endpoint canonical PIC.' }]
        };
      });
      state.liveReports.push(...reports);
      [...new Set(reports.map(report => report.attendanceId).filter(Boolean))].forEach(attendanceId => recalculateAttendanceReportTotals(state, attendanceId, createdAt));
      const next = writeState(state);
      const canonicalReports = reports.map(report => next.liveReports.find(item => item.id === report.id) || report);
      broadcastState(next, 'live-report-created-by-pic');
      sendJson(res, 200, { ok: true, report: canonicalReports[0], reports: canonicalReports, totalGmv: canonicalReports.reduce((sum, item) => sum + reportContributionGmv(item), 0), totalOrders: canonicalReports.reduce((sum, item) => sum + reportContributionOrders(item), 0), state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = error.message === 'INVALID_JSON' ? 400 : /wajib|valid|studio|gmv|akun|platform|rincian|waktu|tanggal|istirahat|tumpang|sepenuhnya|host special talent|nama host/i.test(error.message || '') ? 400 : 500;
      sendJson(res, status, { ok: false, message: error.message || 'Report manual tidak dapat ditambahkan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/live-report/delete') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menghapus report Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const id = String(body.id || '').trim();
      const state = readState();
      const report = state.liveReports.find(item => String(item.id) === id);
      if (!report) {
        sendJson(res, 404, { ok: false, message: 'Report tidak ditemukan.' });
        return;
      }

      /* Report dapat menjadi titik awal hitung untuk sesi yang masih berjalan.
         Menghapus report tidak boleh membatalkan sesi: angka baseline yang sudah
         tersimpan tetap menjadi snapshot, sedangkan referensi report dibersihkan. */
      Object.values(state.liveSessions || {}).forEach(live => {
        if (live?.baselineSourceReportId === id) live.baselineSourceReportId = '';
      });
      state.liveReports = state.liveReports.filter(item => String(item.id) !== id);
      const attendanceIds = [...new Set([report.attendanceId, ...(Array.isArray(report.attendanceIds) ? report.attendanceIds : [])]
        .map(value => String(value || '').trim()).filter(Boolean))];
      const recalculatedAt = new Date().toISOString();
      attendanceIds.forEach(attendanceId => recalculateAttendanceReportTotals(state, attendanceId, recalculatedAt));
      const next = writeState(state);
      broadcastState(next, 'live-report-deleted-by-pic');
      sendJson(res, 200, { ok: true, deletedReportId: id, recalculatedAttendanceIds: attendanceIds, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Report tidak dapat dihapus.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/ujroh/settings') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Pengaturan Ujroh hanya dapat dikelola PIC.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const settings = normalizeUjrohSettings(body.settings || body, state.ujrohSettings || DEFAULT_UJROH_SETTINGS);
      settings.updatedAt = new Date().toISOString();
      settings.updatedBy = String(authSession.name || 'PIC');
      state.ujrohSettings = settings;
      const next = writeState(state);
      broadcastState(next, 'pic-ujroh-settings-updated');
      sendJson(res, 200, { ok: true, settings: next.ujrohSettings, history: next.ujrohHistory, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Setting Ujroh tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/ujroh/rule/save') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menyimpan aturan ujroh.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const input = body.rule && typeof body.rule === 'object' ? body.rule : {};
      const scopeType = ['all', 'category', 'host'].includes(String(input.scopeType || '')) ? String(input.scopeType) : '';
      const categoryValue = String(input.categoryValue || '').trim();
      const hostId = String(input.hostId || '').trim();
      const effectiveFrom = String(input.effectiveFrom || '').trim();
      if (!scopeType || !validUjrohDate(effectiveFrom)) { sendJson(res, 400, { ok: false, message: 'Cakupan dan tanggal mulai aturan wajib valid.' }); return; }
      const state = readState();
      const categoryKey = value => ['karyawan', 'host inti'].includes(String(value || '').trim().toLowerCase()) ? 'Karyawan' : String(value || '').trim();
      if (scopeType === 'category' && !state.hosts.some(host => host.accountStatus !== 'Nonaktif' && categoryKey(host.employment || 'Karyawan') === categoryKey(categoryValue))) { sendJson(res, 400, { ok: false, message: 'Kategori host tidak ditemukan atau tidak aktif.' }); return; }
      if (scopeType === 'host' && !state.hosts.some(host => host.accountStatus !== 'Nonaktif' && String(host.id) === hostId)) { sendJson(res, 400, { ok: false, message: 'Host tidak ditemukan atau tidak aktif.' }); return; }
      const validationError = validateAttendanceUjrohConfig(input.config);
      if (validationError) { sendJson(res, 400, { ok: false, message: validationError }); return; }
      const config = normalizeAttendanceUjrohConfig(input.config);
      const rules = normalizeAttendanceUjrohRules(state.attendanceUjrohRules);
      const existingIndex = rules.findIndex(rule => rule.scopeType === scopeType && rule.categoryValue === (scopeType === 'category' ? categoryValue : '') && rule.hostId === (scopeType === 'host' ? hostId : '') && rule.effectiveFrom === effectiveFrom);
      const updatedAt = new Date().toISOString();
      const updatedBy = String(authSession.name || 'PIC');
      const existing = existingIndex >= 0 ? rules[existingIndex] : null;
      const sameConfig = existing && JSON.stringify(existing.config) === JSON.stringify(config);
      const revisions = existing ? [...(existing.revisions || []), ...(sameConfig ? [] : [{ effectiveFrom, config: existing.config, updatedAt: existing.updatedAt, updatedBy: existing.updatedBy }])].slice(-100) : [];
      const savedRule = { id: existing?.id || `ujroh-rule-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, scopeType, categoryValue: scopeType === 'category' ? categoryKey(categoryValue) : '', hostId: scopeType === 'host' ? hostId : '', effectiveFrom, config, updatedAt, updatedBy, revisions };
      if (existingIndex >= 0) rules[existingIndex] = savedRule; else rules.push(savedRule);
      state.attendanceUjrohRules = rules;
      const next = writeState(state);
      broadcastState(next, 'pic-ujroh-rule-saved');
      sendJson(res, 200, { ok: true, rule: savedRule, rules: next.attendanceUjrohRules, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Aturan ujroh tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/ujroh/attendance-adjustment/save') {
    if (!authSession || authSession.role !== 'PIC') { sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat mengoreksi kehadiran Host.' }); return; }
    try {
      const body = await parseJsonBody(req);
      const hostId = String(body.hostId || '').trim();
      const date = String(body.date || '').trim();
      const status = body.status === 'absent' ? 'absent' : 'active';
      if (!hostId || !validUjrohDate(date)) { sendJson(res, 400, { ok: false, message: 'Host dan tanggal kehadiran wajib valid.' }); return; }
      const state = readState();
      const host = state.hosts.find(item => String(item.id) === hostId);
      if (!host) { sendJson(res, 404, { ok: false, message: 'Data Host tidak ditemukan.' }); return; }
      if (status === 'absent' && Object.values(state.liveSessions || {}).some(live => live?.active && liveAssignedHostIds(live).includes(hostId))) { sendJson(res, 409, { ok: false, message: 'Host masih live. Selesaikan sesi sebelum menandai Tidak Hadir.' }); return; }
      const oldRows = normalizeUjrohAttendanceAdjustments(state.ujrohAttendanceAdjustments);
      const existingIndex = oldRows.findIndex(item => item.hostId === hostId && item.date === date);
      const previous = existingIndex >= 0 ? oldRows[existingIndex] : null;
      let fields;
      if (body.restore === true) fields = { status: 'active', isHoliday: false, startTime: '', endTime: '', breakStartTime: '', breakEndTime: '', actualLiveMinutes: null, note: '' };
      else {
        const startTime = String(body.startTime || '').trim();
        const endTime = String(body.endTime || '').trim();
        const breakStartTime = String(body.breakStartTime || '').trim();
        const breakEndTime = String(body.breakEndTime || '').trim();
        const actual = body.actualLiveMinutes == null || body.actualLiveMinutes === '' ? null : Number(body.actualLiveMinutes);
        if (Boolean(startTime) !== Boolean(endTime) || Boolean(breakStartTime) !== Boolean(breakEndTime)) { sendJson(res, 400, { ok: false, message: 'Jam mulai dan selesai harus diisi berpasangan.' }); return; }
        if ((startTime && !validUjrohClock(startTime)) || (endTime && !validUjrohClock(endTime)) || (breakStartTime && !validUjrohClock(breakStartTime)) || (breakEndTime && !validUjrohClock(breakEndTime))) { sendJson(res, 400, { ok: false, message: 'Jam kehadiran tidak valid.' }); return; }
        if (breakStartTime && !startTime) { sendJson(res, 400, { ok: false, message: 'Jam istirahat memerlukan jam mulai dan selesai live.' }); return; }
        if (startTime) {
          const mins = value => { const [hour, minute] = value.split(':').map(Number); return hour * 60 + minute; };
          const liveStart = mins(startTime);
          const liveEnd = mins(endTime) + (mins(endTime) < liveStart ? 1440 : 0);
          const gross = liveEnd - liveStart;
          if (gross <= 0 || gross > 1440) { sendJson(res, 400, { ok: false, message: 'Durasi rentang live harus lebih dari 0 dan paling lama 24 jam.' }); return; }
          if (breakStartTime) {
            const breakStartClock = mins(breakStartTime);
            const breakEndClock = mins(breakEndTime);
            const breakDayOffset = breakStartClock < liveStart ? 1440 : 0;
            const breakStart = breakStartClock + breakDayOffset;
            const breakEnd = breakEndClock + breakDayOffset + (breakEndClock < breakStartClock ? 1440 : 0);
            if (breakStart < liveStart || breakEnd > liveEnd || breakEnd <= breakStart) { sendJson(res, 400, { ok: false, message: 'Jam istirahat harus berada di dalam rentang live.' }); return; }
          }
        }
        if (actual != null && (!Number.isInteger(actual) || actual < 0 || actual > 1440)) { sendJson(res, 400, { ok: false, message: 'Durasi bersih harus berupa bilangan bulat 0 sampai 1.440 menit.' }); return; }
        fields = { status, isHoliday: body.isHoliday === true, startTime, endTime, breakStartTime, breakEndTime, actualLiveMinutes: actual, note: String(body.note || '').trim().slice(0, 500) };
      }
      const updatedAt = new Date().toISOString();
      const updatedBy = String(authSession.name || 'PIC');
      const previousSnapshot = previous ? { status: previous.status, isHoliday: previous.isHoliday, startTime: previous.startTime, endTime: previous.endTime, breakStartTime: previous.breakStartTime, breakEndTime: previous.breakEndTime, actualLiveMinutes: previous.actualLiveMinutes, note: previous.note, updatedAt: previous.updatedAt, updatedBy: previous.updatedBy } : null;
      const saved = { id: previous?.id || `ujroh-attendance-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, hostId, date, ...fields, updatedAt, updatedBy, auditHistory: [...(previous?.auditHistory || []), { action: body.restore === true ? 'restored' : status === 'absent' ? 'marked-absent' : previous ? 'edited' : 'created', at: updatedAt, by: updatedBy, previous: previousSnapshot }].slice(-200) };
      if (existingIndex >= 0) oldRows[existingIndex] = saved; else oldRows.push(saved);
      state.ujrohAttendanceAdjustments = oldRows;
      const next = writeState(state);
      broadcastState(next, 'pic-ujroh-attendance-corrected');
      sendJson(res, 200, { ok: true, adjustment: saved, adjustments: next.ujrohAttendanceAdjustments, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Koreksi kehadiran tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/kpi/template') {
    if (!authSession || authSession.role !== 'Manager') {
      sendJson(res, 403, { ok: false, message: 'Hanya SPV/Manager yang dapat mengatur template KPI.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const targetType = body.targetType === 'PIC' ? 'PIC' : 'Host';
      const targetId = String(body.targetId || '').trim();
      const month = String(body.month || '').trim();
      if (!targetId || !/^\d{4}-\d{2}$/.test(month)) {
        sendJson(res, 400, { ok:false, message:'Target dan bulan KPI wajib valid.' });
        return;
      }
      const state = readState();
      const target = targetType === 'PIC' ? (state.picProfiles || []).find(item=>item.id===targetId) : state.hosts.find(item=>item.id===targetId);
      if (!target) { sendJson(res,404,{ok:false,message:`${targetType} tujuan tidak ditemukan.`}); return; }
      const fallback = targetType === 'PIC' ? DEFAULT_PIC_KPI_SETTINGS : state.kpiSettings;
      const settings = normalizeKpiSettings(body.settings || {}, fallback);
      if (!settings.activities.length) { sendJson(res,400,{ok:false,message:'Minimal satu aktivitas KPI wajib tersedia.'}); return; }
      const totalWeight=settings.activities.reduce((sum,item)=>sum+Math.max(0,Number(item.weight)||0),0);
      if(Math.abs(totalWeight-100)>0.01){sendJson(res,400,{ok:false,message:`Total bobot KPI harus 100%. Saat ini ${totalWeight.toFixed(2)}%.`});return;}
      const now = new Date().toISOString();
      const index = (state.kpiAssignments || []).findIndex(item=>item.targetType===targetType&&item.targetId===targetId&&item.month===month);
      const assignment = normalizeKpiAssignment({
        ...(index>=0?state.kpiAssignments[index]:{}), targetType, targetId, targetName:target.name, month, settings, updatedAt:now, updatedBy:authSession.codeLabel||authSession.name||'SPV / Manager'
      }, index>=0?index:state.kpiAssignments.length);
      if (index>=0) state.kpiAssignments[index]=assignment; else state.kpiAssignments.push(assignment);
      const submissions = targetType === 'PIC' ? state.picKpiSubmissions : state.kpiSubmissions;
      const submissionIndex = submissions.findIndex(item => (targetType==='PIC'?item.picId:item.hostId)===targetId && item.month===month);
      if (submissionIndex>=0 && !submissions[submissionIndex].review) {
        const source=submissions[submissionIndex];
        const sourceActivities=Array.isArray(source.activities)?source.activities:[];
        const migratedActivities=settings.activities.map(template=>{
          const old=sourceActivities.find(item=>item.activityId===template.id)||{};
          return { ...template, activityId:template.id, workNote:String(template.workNote||old.workNote||''), weeks:settings.weeks.map(week=>{const row=(old.weeks||[]).find(item=>Number(item.week)===week)||{}; return {week,status:settings.statusOptions.includes(row.status)?row.status:'',progress:String(row.progress||''),challengeSolution:String(row.challengeSolution||''),supportNeeded:String(row.supportNeeded||'')};}) };
        });
        const migrated={...source,templateName:settings.templateName,division:settings.division,supervisor:settings.supervisor,jobSummary:settings.jobSummary,activities:migratedActivities,updatedAt:now};
        submissions[submissionIndex]=targetType==='PIC'?normalizePicKpiSubmission(migrated,settings,submissionIndex):normalizeKpiSubmission(migrated,settings,submissionIndex);
      }
      const next=writeState(state);
      broadcastState(next,'manager-kpi-template-updated');
      sendJson(res,200,{ok:true,assignment:next.kpiAssignments.find(item=>item.id===assignment.id),state:filterStateForSession(next,authSession)});
    } catch(error) {
      sendJson(res,error.message==='INVALID_JSON'?400:500,{ok:false,message:'Template KPI tidak dapat disimpan.'});
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/kpi/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res,403,{ok:false,message:'Hanya PIC yang dapat mengisi KPI PIC.'}); return;
    }
    try {
      const body=await parseJsonBody(req);
      const month=String(body.month||'').trim();
      const action=body.action==='submit'?'submit':'draft';
      if(!/^\d{4}-\d{2}$/.test(month)){sendJson(res,400,{ok:false,message:'Bulan KPI tidak valid.'});return;}
      const state=readState();
      const profile=(state.picProfiles||[]).find(item=>item.id===authSession.picId);
      if(!profile){sendJson(res,404,{ok:false,message:'Profil PIC tidak ditemukan.'});return;}
      const settings=kpiSettingsForTarget(state,'PIC',profile.id,month);
      const existingIndex=(state.picKpiSubmissions||[]).findIndex(item=>item.picId===profile.id&&item.month===month);
      const existing=existingIndex>=0?state.picKpiSubmissions[existingIndex]:null;
      if(existing?.review){sendJson(res,409,{ok:false,message:'KPI PIC bulan ini sudah dinilai dan dikunci.'});return;}
      const incomingActivities=Array.isArray(body.activities)?body.activities:[];
      const activities=settings.activities.map(template=>{
        const incoming=incomingActivities.find(item=>String(item?.activityId||'')===template.id)||{};
        const incomingWeeks=Array.isArray(incoming.weeks)?incoming.weeks:[];
        return {...template,activityId:template.id,workNote:String(template.workNote||'').trim().slice(0,1600),weeks:settings.weeks.map(week=>{const row=incomingWeeks.find(item=>Number(item?.week)===week)||{};return {week,status:settings.statusOptions.includes(row.status)?row.status:'',progress:String(row.progress||'').trim().slice(0,2000),challengeSolution:String(row.challengeSolution||'').trim().slice(0,2000),supportNeeded:String(row.supportNeeded||'').trim().slice(0,1600)};})};
      });
      if(action==='submit'){
        for(const activity of activities){
          for(const week of activity.weeks){
            const missing=[];
            if(!week.status)missing.push('Status vs Target');
            if(!week.progress)missing.push('Gambaran Progress yang Dilakukan');
            if(!week.challengeSolution)missing.push('Tantangan yang Dihadapi dan Solusi yang Diajukan');
            if(!week.supportNeeded)missing.push('Support yang Dibutuhkan');
            if(missing.length){sendJson(res,400,{ok:false,code:'KPI_INCOMPLETE',message:`${activity.keyActivity} Week ${week.week}: ${missing.join(', ')} wajib diisi.`});return;}
          }
        }
      }
      const now=new Date().toISOString();
      const submission=normalizePicKpiSubmission({...(existing||{}),id:existing?.id||`pic-kpi-${profile.id}-${month}`,picId:profile.id,picName:profile.name,month,templateName:settings.templateName,division:settings.division,supervisor:settings.supervisor,jobSummary:settings.jobSummary,status:action==='submit'?'Diajukan':'Draft',activities,createdAt:existing?.createdAt||now,updatedAt:now,submittedAt:action==='submit'?now:'',review:null},settings,existingIndex>=0?existingIndex:state.picKpiSubmissions.length);
      if(existingIndex>=0)state.picKpiSubmissions[existingIndex]=submission;else state.picKpiSubmissions.push(submission);
      const next=writeState(state);broadcastState(next,action==='submit'?'pic-kpi-submitted':'pic-kpi-draft-saved');
      sendJson(res,200,{ok:true,submission:next.picKpiSubmissions.find(item=>item.id===submission.id),state:filterStateForSession(next,authSession)});
    }catch(error){sendJson(res,error.message==='INVALID_JSON'?400:500,{ok:false,message:'KPI PIC tidak dapat disimpan.'});}
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/attendance/clock-in') {
    if(!authSession||authSession.role!=='PIC'){sendJson(res,403,{ok:false,message:'Login PIC diperlukan.'});return;}
    try {
      const body=await parseJsonBody(req);
      const state=readState();
      const clock=jakartaClockParts();
      const existing=(state.picAttendance||[]).find(item=>item.picId===authSession.picId&&item.date===clock.date);
      if(existing){sendJson(res,409,{ok:false,message:'Clock in hari ini sudah tercatat.',record:existing,state:filterStateForSession(state,authSession)});return;}
      const dateObj=new Date(`${clock.date}T12:00:00+07:00`);
      const holiday=Boolean(body.forceHoliday)||[0,6].includes(dateObj.getDay());
      const lateMinutes=holiday?0:Math.max(0,clock.minutes-(7*60+30));
      const now=new Date().toISOString();
      const record=normalizePicAttendanceRecord({id:`pic-att-${authSession.picId}-${clock.date}`,picId:authSession.picId,picName:authSession.name||'PIC',date:clock.date,workDayType:holiday?'Hari Libur':'Hari Kerja',clockInAt:now,lateMinutes,status:'Clock In',createdAt:now,updatedAt:now});
      state.picAttendance.push(record);const next=writeState(state);broadcastState(next,'pic-clock-in');
      sendJson(res,200,{ok:true,record:next.picAttendance.find(item=>item.id===record.id),state:filterStateForSession(next,authSession)});
    } catch(error) { sendJson(res,error.message==='INVALID_JSON'?400:500,{ok:false,message:'Clock In PIC tidak dapat diproses.'}); }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/attendance/clock-out') {
    if(!authSession||authSession.role!=='PIC'){sendJson(res,403,{ok:false,message:'Login PIC diperlukan.'});return;}
    const state=readState();const clock=jakartaClockParts();
    const index=(state.picAttendance||[]).findIndex(item=>item.picId===authSession.picId&&item.date===clock.date);
    if(index<0){sendJson(res,409,{ok:false,message:'Clock in hari ini belum dilakukan.'});return;}
    const current=state.picAttendance[index];if(current.clockOutAt){sendJson(res,409,{ok:false,message:'Clock out hari ini sudah tercatat.',record:current,state:filterStateForSession(state,authSession)});return;}
    const now=new Date().toISOString();const inMs=new Date(current.clockInAt).getTime();const outMs=new Date(now).getTime();
    const actualWorked=Math.max(0,Math.floor((outMs-inMs)/60000));
    const isHoliday=current.workDayType==='Hari Libur';
    const overtimeMinutes=isHoliday?actualWorked:(clock.minutes>17*60+20?Math.max(0,clock.minutes-17*60):0);
    const effectiveClockOutAt=(!isHoliday&&clock.minutes<=17*60+20)?`${clock.date}T10:00:00.000Z`:now;
    state.picAttendance[index]=normalizePicAttendanceRecord({...current,clockOutAt:now,effectiveClockOutAt,overtimeMinutes,workedMinutes:isHoliday?actualWorked:Math.max(0,(17*60)-(7*60+30)),status:'Selesai',updatedAt:now},index);
    const next=writeState(state);broadcastState(next,'pic-clock-out');sendJson(res,200,{ok:true,record:next.picAttendance[index],state:filterStateForSession(next,authSession)});return;
  }


  if (req.method === 'POST' && requestUrl.pathname === '/api/host/kpi/save') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 403, { ok: false, message: 'Hanya Host yang dapat mengisi KPI miliknya.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const month = String(body.month || '').trim();
      const action = body.action === 'submit' ? 'submit' : 'draft';
      if (!/^\d{4}-\d{2}$/.test(month)) {
        sendJson(res, 400, { ok: false, code: 'KPI_MONTH_INVALID', message: 'Bulan KPI tidak valid.' });
        return;
      }
      const state = readState();
      const host = state.hosts.find(item => item.id === authSession.hostId);
      if (!host || host.accountStatus !== 'Aktif') {
        sendJson(res, 404, { ok: false, message: 'Akun Host tidak ditemukan atau tidak aktif.' });
        return;
      }
      const settings = kpiSettingsForTarget(state, 'Host', host.id, month);
      const existingIndex = state.kpiSubmissions.findIndex(item => item.hostId === host.id && item.month === month);
      const existing = existingIndex >= 0 ? state.kpiSubmissions[existingIndex] : null;
      if (existing?.review) {
        sendJson(res, 409, { ok: false, code: 'KPI_ALREADY_REVIEWED', message: 'KPI bulan ini sudah dinilai SPV/Manager dan tidak dapat diubah oleh Host.' });
        return;
      }
      const incomingActivities = Array.isArray(body.activities) ? body.activities : [];
      const activities = settings.activities.map(template => {
        const incoming = incomingActivities.find(item => String(item?.activityId || item?.id || '') === template.id) || {};
        const incomingWeeks = Array.isArray(incoming.weeks) ? incoming.weeks : [];
        return {
          activityId: template.id,
          keyActivity: template.keyActivity,
          jobDesk: template.jobDesk,
          kpi: template.kpi,
          weight: template.weight,
          workNote: String(incoming.workNote || '').trim().slice(0, 1600),
          weeks: settings.weeks.map(week => {
            const row = incomingWeeks.find(item => Number(item?.week) === week) || {};
            return {
              week,
              status: settings.statusOptions.includes(row.status) ? row.status : '',
              progress: String(row.progress || '').trim().slice(0, 2000),
              challengeSolution: String(row.challengeSolution || '').trim().slice(0, 2000),
              supportNeeded: String(row.supportNeeded || '').trim().slice(0, 1600)
            };
          })
        };
      });
      if (action === 'submit') {
        for (const activity of activities) {
          for (const week of activity.weeks) {
            const missing = [];
            if (!week.status) missing.push('Status vs Target');
            if (!week.progress) missing.push('Gambaran Progress yang Dilakukan');
            if (!week.challengeSolution) missing.push('Tantangan yang Dihadapi dan Solusi yang Diajukan');
            if (!week.supportNeeded) missing.push('Support yang Dibutuhkan');
            if (missing.length) {
              sendJson(res, 400, {
                ok: false,
                code: 'KPI_INCOMPLETE',
                message: `${activity.keyActivity} Week ${week.week} belum lengkap: ${missing.join(', ')}.`
              });
              return;
            }
          }
        }
      }
      const now = new Date().toISOString();
      const submission = normalizeKpiSubmission({
        ...(existing || {}),
        id: existing?.id || `kpi-${host.id}-${month}`,
        hostId: host.id,
        hostName: host.name,
        month,
        templateName: settings.templateName,
        division: settings.division,
        supervisor: settings.supervisor,
        jobSummary: settings.jobSummary,
        status: action === 'submit' ? 'Diajukan' : 'Draft',
        activities,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        submittedAt: action === 'submit' ? now : '',
        review: null
      }, settings, existingIndex >= 0 ? existingIndex : state.kpiSubmissions.length);
      if (existingIndex >= 0) state.kpiSubmissions[existingIndex] = submission;
      else state.kpiSubmissions.push(submission);
      const next = writeState(state);
      broadcastState(next, action === 'submit' ? 'host-kpi-submitted' : 'host-kpi-draft-saved');
      sendJson(res, 200, { ok: true, submission: next.kpiSubmissions.find(item => item.id === submission.id), state: filterStateForSession(next, authSession) });
    } catch (error) {
      if (error.message === 'PAYLOAD_TOO_LARGE') sendJson(res, 413, { ok: false, message: 'Data KPI terlalu besar.' });
      else if (error.message === 'INVALID_JSON') sendJson(res, 400, { ok: false, message: 'JSON tidak valid.' });
      else {
        console.error('Gagal menyimpan KPI Host:', error.message);
        sendJson(res, 500, { ok: false, message: 'KPI Host tidak dapat disimpan.' });
      }
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/manager/kpi/review') {
    if (!authSession || authSession.role !== 'Manager') {
      sendJson(res, 403, { ok: false, message: 'Hanya SPV/Manager yang dapat memberikan nilai KPI Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const submissionId = String(body.submissionId || '').trim();
      const targetType = body.targetType === 'PIC' ? 'PIC' : 'Host';
      const state = readState();
      const collection = targetType === 'PIC' ? state.picKpiSubmissions : state.kpiSubmissions;
      const index = collection.findIndex(item => item.id === submissionId);
      if (index < 0) {
        sendJson(res, 404, { ok: false, message: `Pengajuan KPI ${targetType} tidak ditemukan.` });
        return;
      }
      const submission = collection[index];
      const targetId = targetType === 'PIC' ? submission.picId : submission.hostId;
      const settings = kpiSettingsForTarget(state, targetType, targetId, submission.month);
      if (!['Diajukan', 'Dinilai'].includes(submission.status)) {
        sendJson(res, 409, { ok: false, code: 'KPI_NOT_SUBMITTED', message: 'KPI masih berstatus Draft dan belum dapat dinilai.' });
        return;
      }
      const incomingScores = Array.isArray(body.scores) ? body.scores : [];
      const scores = settings.activities.map(template => {
        const row = incomingScores.find(item => String(item?.activityId || '') === template.id) || {};
        const score = Number(row.score);
        if (!Number.isFinite(score) || score < settings.scoreScale.min || score > settings.scoreScale.max) {
          const error = new Error(`Nilai ${template.keyActivity} harus berada pada skala ${settings.scoreScale.min}-${settings.scoreScale.max}.`);
          error.code = 'KPI_SCORE_INVALID';
          throw error;
        }
        return {
          activityId: template.id,
          keyActivity: template.keyActivity,
          score: Math.round(score * 100) / 100,
          weight: template.weight,
          note: String(row.note || '').trim().slice(0, 1600)
        };
      });
      const totalWeight = scores.reduce((sum, row) => sum + Math.max(0, Number(row.weight) || 0), 0);
      const weightedScore = scores.reduce((sum, row) => sum + row.score, 0) / (settings.scoreScale.max * Math.max(1, scores.length)) * 100;
      const now = new Date().toISOString();
      const review = {
        scores,
        totalWeight,
        averageScore: scores.reduce((sum, row) => sum + row.score, 0) / Math.max(1, scores.length),
        weightedScore: Math.max(0, Math.min(100, weightedScore)),
        overallNote: String(body.overallNote || '').trim().slice(0, 2400),
        mapping: String(body.mapping || '').trim().slice(0, 800),
        trainingNeeded: String(body.trainingNeeded || '').trim().slice(0, 1600),
        reviewer: authSession.codeLabel || authSession.name || 'SPV / Manager',
        reviewedAt: submission.review?.reviewedAt || now,
        updatedAt: now
      };
      collection[index] = targetType === 'PIC'
        ? normalizePicKpiSubmission({ ...submission, status: 'Dinilai', review, updatedAt: now }, settings, index)
        : normalizeKpiSubmission({ ...submission, status: 'Dinilai', review, updatedAt: now }, settings, index);
      const next = writeState(state);
      broadcastState(next, submission.review ? `manager-${targetType.toLowerCase()}-kpi-review-updated` : `manager-${targetType.toLowerCase()}-kpi-reviewed`);
      const nextCollection = targetType === 'PIC' ? next.picKpiSubmissions : next.kpiSubmissions;
      sendJson(res, 200, { ok: true, submission: nextCollection[index], state: filterStateForSession(next, authSession) });
    } catch (error) {
      if (error.code === 'KPI_SCORE_INVALID') sendJson(res, 400, { ok: false, code: error.code, message: error.message });
      else if (error.message === 'INVALID_JSON') sendJson(res, 400, { ok: false, message: 'JSON tidak valid.' });
      else {
        console.error('Gagal menilai KPI Host:', error.message);
        sendJson(res, 500, { ok: false, message: 'Nilai KPI Host tidak dapat disimpan.' });
      }
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/host/profile') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const index = state.hosts.findIndex(item => item.id === authSession.hostId && item.accountStatus === 'Aktif');
      if (index < 0) {
        sendJson(res, 403, { ok: false, message: 'Akun host tidak aktif.' });
        return;
      }
      const name = String(body.name || '').trim().slice(0, 80);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
      const phone = normalizeHostPhone(body.phone);
      const whatsappNumber = normalizeWhatsAppNumber(body.whatsappNumber || phone);
      const profilePhoto = String(body.profilePhoto || '');
      if (name.length < 3) {
        sendJson(res, 400, { ok: false, message: 'Nama lengkap minimal 3 karakter.' });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        sendJson(res, 400, { ok: false, message: 'Format email tidak valid.' });
        return;
      }
      if (phone.replace(/\D/g, '').length < 8) {
        sendJson(res, 400, { ok: false, message: 'Nomor telepon minimal 8 digit.' });
        return;
      }
      if (!whatsappNumber) {
        sendJson(res, 400, { ok: false, message: 'Nomor WhatsApp minimal 8 digit dan harus valid.' });
        return;
      }
      if (!validateHostProfilePhoto(profilePhoto)) {
        sendJson(res, 400, { ok: false, message: 'Foto profil, jika diunggah, harus berupa JPG, PNG, atau WEBP maksimal 2 MB.' });
        return;
      }
      const duplicateEmail = state.hosts.find(item => item.id !== authSession.hostId && String(item.email || '').trim().toLowerCase() === email);
      if (duplicateEmail) {
        sendJson(res, 409, { ok: false, message: 'Email sudah digunakan oleh host lain.' });
        return;
      }
      const updatedAt = new Date().toISOString();
      const previous = state.hosts[index];
      state.hosts[index] = { ...previous, name, email, phone, whatsappNumber, profilePhoto, profileUpdatedAt: updatedAt };
      for (const studio of studioNames(state)) {
        const live = state.liveSessions?.[studio];
        if (live?.hostId === authSession.hostId) live.hostName = name;
      }
      state.attendance = state.attendance.map(item => item.hostId === authSession.hostId ? { ...item, hostName: name } : item);
      state.presenceRecords = state.presenceRecords.map(item => item.hostId === authSession.hostId ? { ...item, hostName: name } : item);
      state.liveReports = state.liveReports.map(item => item.hostId === authSession.hostId ? { ...item, hostName: name } : item);
      for (const studio of studioNames(state)) {
        state.handoverQueues[studio] = (state.handoverQueues?.[studio] || []).map(item => item.hostId === authSession.hostId ? { ...item, hostName: name } : item);
      }
      const next = writeState(state);
      broadcastState(next, 'host-profile-updated');
      sendJson(res, 200, { ok: true, host: sanitizeHost(next.hosts.find(item => item.id === authSession.hostId), true), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 500, { ok: false, message: error.message === 'PAYLOAD_TOO_LARGE' ? 'Ukuran foto terlalu besar.' : 'Profil host tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/host/cleaning-duty/report') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const host = state.hosts.find(item => item.id === authSession.hostId && item.accountStatus !== 'Nonaktif');
      const dutyId = String(body.dutyId || '').trim();
      const photo = String(body.photo || '').trim();
      const duty = (state.cleaningDutySchedules || []).find(item => item.id === dutyId && item.hostIds.includes(authSession.hostId));
      if (!host) {
        sendJson(res, 403, { ok: false, message: 'Akun Host tidak aktif.' });
        return;
      }
      if (!duty) {
        sendJson(res, 404, { ok: false, message: 'Jadwal piket tidak ditemukan atau bukan jadwal Anda.' });
        return;
      }
      if (duty.date !== localDateInJakarta()) {
        sendJson(res, 409, { ok: false, code: 'CLEANING_DUTY_NOT_TODAY', message: 'Foto laporan hanya dapat dibuat pada hari piket.' });
        return;
      }
      if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(photo) || !validateEvidenceImage(photo, CLEANING_DUTY_PHOTO_MAX_BYTES)) {
        sendJson(res, 400, { ok: false, code: 'CLEANING_DUTY_PHOTO_REQUIRED', message: 'Laporan piket wajib memakai foto hasil piket dari kamera.' });
        return;
      }
      const now = new Date().toISOString();
      const existingIndex = (state.cleaningDutyReports || []).findIndex(item => item.dutyId === duty.id && item.hostId === host.id);
      const existing = existingIndex >= 0 ? state.cleaningDutyReports[existingIndex] : null;
      const report = normalizeCleaningDutyReport({
        ...(existing || {}),
        id: existing?.id || `cleaning-duty-report-${duty.id}-${host.id}`,
        dutyId: duty.id,
        date: duty.date,
        startTime: duty.startTime,
        endTime: duty.endTime,
        hostId: host.id,
        hostName: host.name,
        photo,
        status: 'Selesai',
        capturedAt: now,
        createdAt: existing?.createdAt || now,
        updatedAt: now
      }, existingIndex >= 0 ? existingIndex : state.cleaningDutyReports.length);
      if (!report.photo) {
        sendJson(res, 400, { ok: false, message: 'Foto hasil piket tidak valid atau terlalu besar.' });
        return;
      }
      if (existingIndex >= 0) state.cleaningDutyReports[existingIndex] = report;
      else state.cleaningDutyReports.unshift(report);
      const next = writeState(state);
      broadcastState(next, existingIndex >= 0 ? 'cleaning-duty-report-updated-by-host' : 'cleaning-duty-report-created-by-host');
      sendJson(res, 200, { ok: true, report, state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = error.message === 'PAYLOAD_TOO_LARGE' ? 413 : error.message === 'INVALID_JSON' ? 400 : 500;
      sendJson(res, status, { ok: false, message: status === 413 ? 'Foto hasil piket terlalu besar.' : 'Laporan piket tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/host/presence') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const host = state.hosts.find(item => item.id === authSession.hostId && item.accountStatus === 'Aktif');
      if (!host) {
        sendJson(res, 403, { ok: false, message: 'Akun host tidak aktif.' });
        return;
      }
      const date = localDateInJakarta();
      const existing = state.presenceRecords.find(item => item.hostId === host.id && item.date === date && item.status !== 'Dibatalkan');
      if (existing) {
        sendJson(res, 409, { ok: false, code: 'PRESENCE_EXISTS', message: 'Absensi kehadiran hari ini sudah tercatat.', presence: existing, state: filterStateForSession(state, authSession) });
        return;
      }
      const location = body.location && typeof body.location === 'object' ? body.location : null;
      const latitude = Number(location?.latitude);
      const longitude = Number(location?.longitude);
      const accuracy = Number(location?.accuracy);
      const selfie = String(body.selfie || '');
      if (!body.confirmed || !Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy) || accuracy <= 0) {
        sendJson(res, 400, { ok: false, message: 'Lokasi GPS dan konfirmasi absensi wajib lengkap.' });
        return;
      }
      if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(selfie)) {
        sendJson(res, 400, { ok: false, message: 'Foto selfie wajib diambil atau diunggah.' });
        return;
      }
      const createdAt = new Date().toISOString();
      const presence = {
        id: `pr-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        date,
        hostId: host.id,
        hostName: host.name,
        selfie,
        location: { latitude, longitude, accuracy, verifiedAt: String(location.verifiedAt || createdAt) },
        attendanceConfirmed: true,
        verificationStatus: 'Terverifikasi',
        verifiedAt: createdAt,
        confirmedAt: createdAt,
        workDayType: body.workDayType === 'Hari Weekend' ? 'Hari Weekend' : 'Hari Kerja',
        status: 'Hadir',
        shareStatus: 'Belum dibagikan',
        shareType: 'presence-image',
        evidenceVersion: '1.0',
        sharedAt: '',
        sharedBy: '',
        evidenceGeneratedAt: '',
        createdAt
      };
      state.presenceRecords.push(presence);
      state.presenceRecords = dedupePresenceRecords(state.presenceRecords);
      const next = writeState(state);
      broadcastState(next, 'presence-attendance-created');
      sendJson(res, 200, { ok: true, presence, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Absensi kehadiran tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/host/absence') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const host = state.hosts.find(item => item.id === authSession.hostId && item.accountStatus === 'Aktif');
      if (!host) {
        sendJson(res, 403, { ok: false, message: 'Akun host tidak aktif.' });
        return;
      }
      const date = String(body.date || '').trim();
      const reason = String(body.reason || '').trim();
      const reasonDetail = String(body.reasonDetail || '').trim();
      const from = String(body.from || '').trim();
      const until = String(body.until || '').trim();
      const documentData = String(body.documentData || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !reason || (reason === 'Lainnya' && !reasonDetail)) {
        sendJson(res, 400, { ok: false, message: 'Tanggal dan alasan tidak hadir wajib lengkap.' });
        return;
      }
      const fromMs = new Date(from).getTime();
      const untilMs = new Date(until).getTime();
      if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || untilMs <= fromMs) {
        sendJson(res, 400, { ok: false, message: 'Rentang waktu tidak hadir tidak valid.' });
        return;
      }
      if (!body.confirmed || !validateAbsenceDocument(documentData)) {
        sendJson(res, 400, { ok: false, message: 'Konfirmasi dan surat izin/bukti pendukung JPG, PNG, WEBP, atau PDF maksimal 4 MB wajib lengkap.' });
        return;
      }
      const schedules = state.schedules.filter(item => item.date === date && scheduleIncludesHost(item, host.id));
      if (!schedules.length) {
        sendJson(res, 400, { ok: false, message: 'Jadwal Host pada tanggal tersebut tidak ditemukan.' });
        return;
      }
      const existing = (state.absenceRequests || []).find(item => item.hostId === host.id && item.date === date && item.status !== 'Dibatalkan');
      if (existing) {
        sendJson(res, 409, { ok: false, code: 'ABSENCE_EXISTS', message: 'Pengajuan tidak hadir untuk tanggal tersebut sudah tersimpan.', request: existing, state: filterStateForSession(state, authSession) });
        return;
      }
      const hasActivity = (state.presenceRecords || []).some(item => item.hostId === host.id && item.date === date && item.status !== 'Dibatalkan')
        || (state.attendance || []).some(item => item.hostId === host.id && item.date === date && item.status !== 'Dibatalkan')
        || (state.liveReports || []).some(item => reportAssignedHostIds(item).includes(String(host.id)) && item.date === date);
      if (hasActivity) {
        sendJson(res, 409, { ok: false, code: 'ABSENCE_ACTIVITY_EXISTS', message: 'Absensi atau aktivitas live pada tanggal tersebut sudah tercatat sehingga pengajuan tidak hadir tidak dapat dibuat.' });
        return;
      }
      const createdAt = new Date().toISOString();
      const request = {
        id: `absence-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        date,
        hostId: host.id,
        hostName: host.name,
        workDayType: body.workDayType === 'Hari Weekend' ? 'Hari Weekend' : 'Hari Kerja',
        reason,
        reasonDetail,
        from,
        until,
        documentData,
        documentFileName: String(body.documentFileName || '').slice(0, 240),
        documentMimeType: String(body.documentMimeType || '').slice(0, 80),
        status: 'Diajukan',
        submittedAt: createdAt,
        createdAt,
        updatedAt: createdAt
      };
      state.absenceRequests = [request, ...(state.absenceRequests || [])];
      const next = writeState(state);
      broadcastState(next, 'host-absence-created');
      sendJson(res, 200, { ok: true, request, state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = error.message === 'PAYLOAD_TOO_LARGE' ? 413 : error.message === 'INVALID_JSON' ? 400 : 500;
      sendJson(res, status, { ok: false, message: status === 413 ? 'Dokumen izin terlalu besar.' : 'Pengajuan tidak hadir tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/presence/share-status') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Pengiriman bukti absensi kehadiran hanya dapat dilakukan oleh Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const presenceId = String(body.presenceId || '');
      const state = readState();
      const presence = state.presenceRecords.find(item => item.id === presenceId);
      if (!presence) {
        sendJson(res, 404, { ok: false, message: 'Data absensi kehadiran tidak ditemukan.' });
        return;
      }
      if (presence.hostId !== authSession.hostId) {
        sendJson(res, 403, { ok: false, message: 'Absensi kehadiran ini bukan milik akun Host Anda.' });
        return;
      }
      if (!isSystemVerifiedPresenceRecord(presence)) {
        sendJson(res, 409, { ok: false, code: 'ATTENDANCE_NOT_VERIFIED', message: 'Bukti absensi belum terverifikasi sistem. Lengkapi GPS, selfie, dan konfirmasi terlebih dahulu.' });
        return;
      }
      if (!confirmedLiveAttendanceForPresence(state, presence)) {
        sendJson(res, 409, {
          ok: false,
          code: 'LIVE_ATTENDANCE_NOT_CONFIRMED',
          message: 'Selfie kehadiran tersimpan. Pengiriman ke WhatsApp tersedia setelah konfirmasi absen live tersimpan.'
        });
        return;
      }
      const sharedAt = new Date().toISOString();
      state.presenceRecords = dedupePresenceRecords(state.presenceRecords.map(item => item.id === presenceId ? {
        ...item,
        shareStatus: 'Dibagikan',
        shareType: 'presence-image',
        sharedAt,
        sharedBy: presence.hostName || authSession.name || 'Host',
        evidenceVersion: String(body.evidenceVersion || presence.evidenceVersion || '1.0'),
        evidenceGeneratedAt: String(body.evidenceGeneratedAt || sharedAt)
      } : item));
      const next = writeState(state);
      broadcastState(next, 'presence-shared');
      sendJson(res, 200, { ok: true, sharedAt, presence: next.presenceRecords.find(item => item.id === presenceId), state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Status berbagi absensi kehadiran tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/attendance/share-status') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Pengiriman bukti WhatsApp hanya dapat dilakukan oleh Host.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const attendanceId = String(body.attendanceId || '');
      const state = readState();
      const attendance = state.attendance.find(item => item.id === attendanceId);
      if (!attendance) {
        sendJson(res, 404, { ok: false, message: 'Data absensi tidak ditemukan.' });
        return;
      }
      if (authSession.role === 'Host' && attendance.hostId !== authSession.hostId) {
        sendJson(res, 403, { ok: false, message: 'Absensi ini bukan milik akun host Anda.' });
        return;
      }
      if (!isSystemVerifiedAttendance(state, attendance)) {
        sendJson(res, 409, { ok: false, code: 'ATTENDANCE_NOT_VERIFIED', message: 'Bukti absensi belum terverifikasi sistem. Pengiriman ke WhatsApp dikunci.' });
        return;
      }
      const sharedAt = new Date().toISOString();
      state.attendance = state.attendance.map(item => item.id === attendanceId ? {
        ...item,
        shareStatus: 'Dibagikan',
        sharedAt,
        sharedBy: attendance.hostName || authSession.name || 'Host',
        shareType: body.shareType === 'attendance-image' ? 'attendance-image' : (attendance.shareType || 'attendance-image'),
        evidenceVersion: String(body.evidenceVersion || attendance.evidenceVersion || '2.0'),
        evidenceGeneratedAt: String(body.evidenceGeneratedAt || sharedAt)
      } : item);
      const next = writeState(state);
      broadcastState(next, 'attendance-shared');
      sendJson(res, 200, { ok: true, sharedAt, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Status berbagi absensi tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/live-report/share-status') {
    if (!authSession || !['Host', 'PIC'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Pengiriman report hanya dapat dilakukan oleh Host pemilik atau PIC untuk report manual.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const reportId = String(body.reportId || '');
      const state = readState();
      const report = state.liveReports.find(item => item.id === reportId);
      if (!report) {
        sendJson(res, 404, { ok: false, message: 'Data report tidak ditemukan.' });
        return;
      }
      const manualPicCanShare = authSession?.role === 'PIC' && report.action === 'manual-pic';
      const hostCanShare = authSession?.role === 'Host' && report.hostId === authSession.hostId;
      if (!manualPicCanShare && !hostCanShare) {
        sendJson(res, authSession ? 403 : 401, { ok: false, message: 'PIC hanya dapat membagikan report manual tersimpan; Host hanya dapat membagikan report miliknya.' });
        return;
      }
      if (!manualPicCanShare && !verifiedEvidenceForReport(state, report)) {
        sendJson(res, 409, { ok: false, code: 'ATTENDANCE_NOT_VERIFIED', message: 'Report belum dapat dibagikan karena absensi Host belum terverifikasi sistem.' });
        return;
      }
      const sharedAt = new Date().toISOString();
      state.liveReports = state.liveReports.map(item => item.id === reportId ? {
        ...item,
        shareStatus: 'Dibagikan',
        sharedAt,
        sharedBy: authSession.name || (manualPicCanShare ? 'PIC' : report.hostName || 'Host'),
        shareType: body.shareType === 'report-image' ? 'report-image' : (item.shareType || 'report-image'),
        evidenceVersion: String(body.evidenceVersion || item.evidenceVersion || '1.0'),
        evidenceGeneratedAt: String(body.evidenceGeneratedAt || sharedAt)
      } : item);
      const next = writeState(state);
      broadcastState(next, 'live-report-shared');
      sendJson(res, 200, { ok: true, sharedAt, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Status berbagi report tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/host/live-checkin/cancel') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const attendanceId = String(body.attendanceId || '');
      const state = readState();
      const attendance = state.attendance.find(item => item.id === attendanceId && item.hostId === authSession.hostId);
      if (!attendance) {
        sendJson(res, 404, { ok: false, message: 'Absen live tidak ditemukan.' });
        return;
      }
      if (!['Hadir', 'Menunggu'].includes(attendance.status)) {
        sendJson(res, 409, { ok: false, message: 'Absen live yang sudah dimulai atau selesai tidak dapat dibatalkan.' });
        return;
      }
      const activeStudio = Object.entries(state.liveSessions || {}).find(([, live]) => live?.attendanceId === attendanceId && isStudioOccupied(live));
      if (activeStudio) {
        sendJson(res, 409, { ok: false, message: `${activeStudio[0]} sudah aktif. Gunakan menu report untuk mengakhiri sesi.` });
        return;
      }
      const cancelledAt = new Date().toISOString();
      state.attendance = state.attendance.map(item => item.id === attendanceId ? {
        ...item,
        status: 'Dibatalkan',
        waitingCancelledAt: item.status === 'Menunggu' ? cancelledAt : item.waitingCancelledAt || '',
        cancelledAt,
        cancellationReason: String(body.reason || 'Dibatalkan oleh host sebelum live dimulai.').slice(0, 500)
      } : item);
      for (const studio of studioNames(state)) {
        state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => item.attendanceId !== attendanceId);
      }
      const next = writeState(state);
      broadcastState(next, 'live-attendance-cancelled');
      sendJson(res, 200, { ok: true, cancelledAt, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Absen live tidak dapat dibatalkan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/host/live-checkin') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const date = localDateInJakarta();
      const host = state.hosts.find(item => item.id === authSession.hostId && item.accountStatus === 'Aktif');
      const presence = state.presenceRecords.find(item => item.hostId === authSession.hostId && item.date === date && item.status !== 'Dibatalkan');
      if (!host || !presence) {
        sendJson(res, 409, { ok: false, message: 'Absensi kehadiran hari ini harus diselesaikan terlebih dahulu.' });
        return;
      }
      if (!isSystemVerifiedPresenceRecord(presence)) {
        sendJson(res, 409, { ok: false, code: 'ATTENDANCE_NOT_VERIFIED', message: 'Absensi kehadiran belum terverifikasi sistem. Lengkapi GPS, selfie, dan konfirmasi terlebih dahulu.' });
        return;
      }
      const activeAttendance = state.attendance.find(item => item.hostId === host.id && item.date === date && !completedAttendanceStatus(item.status));
      if (activeAttendance) {
        sendJson(res, 409, { ok: false, code: 'ACTIVE_ATTENDANCE_EXISTS', message: 'Masih ada absen live yang aktif atau menunggu.', attendance: activeAttendance, state: filterStateForSession(state, authSession) });
        return;
      }
      const schedule = state.schedules.find(item => item.id === String(body.scheduleId || '') && scheduleIncludesHost(item, host.id) && item.date === date);
      if (!schedule) {
        sendJson(res, 400, { ok: false, message: 'Jadwal live hari ini tidak ditemukan atau bukan milik host.' });
        return;
      }
      if (!body.confirmed) {
        sendJson(res, 400, { ok: false, message: 'Centang konfirmasi absen live terlebih dahulu.' });
        return;
      }
      const studio = schedule.studio;
      const teamSchedule = isTeamSchedule(schedule);
      // Jadwal individu selalu milik Host yang sedang check-in. Data lama yang
      // pernah menyimpan hostIds lebih dari satu tidak boleh mengubah report
      // individu menjadi report yang diwakilkan.
      const assignedHostIds = teamSchedule ? scheduleAssignedHostIds(schedule) : [host.id];
      if (!validStudio(state, studio, true)) {
        sendJson(res, 409, { ok: false, message: `${studio} tidak tersedia atau sedang dinonaktifkan oleh PIC.` });
        return;
      }
      const live = state.liveSessions[studio] || {};
      const liveHosts = liveAssignedHostIds(live);
      const coHostMode = Boolean(teamSchedule && live.active && live.scheduleId === schedule.id && assignedHostIds.length > 1 && assignedHostIds.includes(host.id) && liveHosts.some(id => assignedHostIds.includes(id)));
      const occupiedByOther = isStudioOccupied(live) && !liveHosts.includes(host.id);
      const waitingMode = occupiedByOther && live.active && !coHostMode;
      if (occupiedByOther && !waitingMode) {
        sendJson(res, 409, { ok: false, message: `${studio} sedang terkunci dan belum dapat digunakan.` });
        return;
      }
      let selectedAccountIds = Array.isArray(body.selectedAccountIds) ? body.selectedAccountIds.map(String) : [];
      let accountName = '';
      let platform = '';
      let inheritedAccounts = [];
      if (waitingMode) {
        inheritedAccounts = normalizedSessionAccounts(live).filter(account => account.active !== false);
        selectedAccountIds = inheritedAccounts.map(account => account.accountId);
        accountName = inheritedAccounts.map(account => account.accountName).join(', ');
        platform = [...new Set(inheritedAccounts.map(account => account.platform))].join(', ');
      } else {
        const selected = state.liveAccounts.filter(account => selectedAccountIds.includes(String(account.id)) && account.studio === studio && account.status === 'Aktif');
        if (!selected.length || selected.length !== new Set(selectedAccountIds).size) {
          sendJson(res, 400, { ok: false, message: 'Pilih minimal satu akun aktif yang sesuai dengan studio.' });
          return;
        }
        accountName = selected.map(account => account.name).join(', ');
        platform = [...new Set(selected.map(account => account.platform))].join(', ');
      }
      if (!selectedAccountIds.length) {
        sendJson(res, 400, { ok: false, message: 'Akun live tidak tersedia.' });
        return;
      }
      const createdAt = new Date().toISOString();
      const checkInTiming = liveCheckInTiming(schedule, new Date(createdAt));
      /* Tidak ada timer handover. Host yang check-in ketika studio terisi
         tetap berada di antrean sampai studio kosong atau sampai host aktif
         mengonfirmasi aksi handover eksplisit. */
      const handoverEligibleAt = '';
      const waitingEligibleAt = '';
      const attendance = {
        id: `at-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        presenceId: presence.id,
        date,
        hostId: host.id,
        hostName: host.name,
        hostIds: assignedHostIds,
        sharedHostIds: teamSchedule && assignedHostIds.length > 1 ? assignedHostIds : [],
        coHostMode,
        scheduleType: teamSchedule ? 'team' : 'individual',
        assignmentType: teamSchedule ? 'team' : 'individual',
        isTeamSchedule: teamSchedule,
        teamId: teamSchedule ? String(schedule.teamId || schedule.id || '') : '',
        reportDelegateHostId: teamSchedule ? (schedule.reportDelegateHostId || assignedHostIds[0] || host.id) : '',
        scheduleId: schedule.id,
        studio,
        selectedAccountIds,
        accountId: selectedAccountIds[0] || '',
        accountName,
        platform,
        selfie: presence.selfie,
        location: presence.location ? { ...presence.location } : null,
        attendanceConfirmed: true,
        verificationStatus: 'Terverifikasi',
        verifiedAt: String(presence.verifiedAt || presence.location?.verifiedAt || createdAt),
        confirmedAt: createdAt,
        workDayType: presence.workDayType || 'Hari Kerja',
        shiftType: (() => {
          const startMinutes = Number(String(schedule.start || '00:00').split(':')[0]) * 60 + Number(String(schedule.start || '00:00').split(':')[1]);
          const endMinutes = Number(String(schedule.end || '00:00').split(':')[0]) * 60 + Number(String(schedule.end || '00:00').split(':')[1]);
          return startMinutes >= 17 * 60 || endMinutes <= 4 * 60 || endMinutes < startMinutes ? 'Shift Malam' : 'Shift Siang';
        })(),
        scheduledStart: schedule.start,
        scheduledEnd: schedule.end,
        scheduleStart: schedule.start,
        scheduleEnd: schedule.end,
        scheduledMinutes: scheduleEffectiveMinutes(schedule),
        assignedDurationMinutes: scheduleEffectiveMinutes(schedule),
        createdAt,
        liveCheckInAt: createdAt,
        liveStartedAt: coHostMode ? (live.startAt || live.segmentStartedAt || createdAt) : '',
        scheduledStartAt: checkInTiming.scheduledStartAt,
        checkInEarlyMinutes: checkInTiming.earlyMinutes,
        checkInLateMinutes: checkInTiming.lateMinutes,
        checkInIsEarly: checkInTiming.isEarly,
        checkInIsLate: checkInTiming.isLate,
        checkInPunctualityStatus: checkInTiming.punctualityStatus,
        status: waitingMode ? 'Menunggu' : coHostMode ? 'Live' : 'Hadir',
        waitingStudio: waitingMode ? studio : '',
        waitingSince: waitingMode ? createdAt : '',
        waitingEligibleAt,
        handoverEligibleAt,
        waitingMode: waitingMode ? 'studio-until-empty' : '',
        queueMode: waitingMode ? 'studio-until-empty' : '',
        waitUntilStudioEmpty: waitingMode,
        waitingQueueId: waitingMode ? `hq-${Date.now()}-${crypto.randomBytes(2).toString('hex')}` : '',
        waitingForHostId: waitingMode ? live.hostId : '',
        waitingForHostName: waitingMode ? live.hostName : '',
        inheritedAccounts,
        shareStatus: 'Belum dibagikan',
        actualGmv: 0,
        actualOrders: 0
      };
      state.attendance.push(attendance);
      if (coHostMode) {
        const participatingHostIds = uniqueStringIds([...liveParticipatingHostIds(live), host.id]);
        const activeHostIds = uniqueStringIds([...liveActiveHostIds(live), host.id]);
        state.liveSessions[studio] = {
          ...live,
          hostIds: assignedHostIds,
          sharedHostIds: teamSchedule && assignedHostIds.length > 1 ? assignedHostIds : [],
          participatingHostIds,
          activeHostIds,
          restingHostIds: liveRestingHostIds(live).filter(hostId => hostId !== host.id),
          scheduleType: teamSchedule ? 'team' : 'individual',
          assignmentType: teamSchedule ? 'team' : 'individual',
          isTeamSchedule: teamSchedule,
          primaryHostId: live.primaryHostId || schedule.primaryHostId || assignedHostIds[0] || host.id,
          reportDelegateHostId: teamSchedule ? (schedule.reportDelegateHostId || live.reportDelegateHostId || assignedHostIds[0] || host.id) : ''
        };
      }
      rebuildHandoverQueuesForHost(state, host.id);
      const next = writeState(state);
      const latestAttendance = next.attendance.find(item => item.id === attendance.id) || enrichAttendanceRecord(attendance, next.schedules);
      broadcastState(next, waitingMode ? 'backup-waiting-joined' : coHostMode ? 'shared-live-attendance-created' : 'live-attendance-created');
      sendJson(res, 200, { ok: true, waitingMode, coHostMode, assignedHostIds, attendance: latestAttendance, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Absen live tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/host/live-start') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const host = state.hosts.find(item => item.id === authSession.hostId && item.accountStatus === 'Aktif');
      const attendance = state.attendance.find(item => item.id === String(body.attendanceId || '') && item.hostId === authSession.hostId);
      if (!host || !attendance) {
        sendJson(res, 404, { ok: false, code: 'LIVE_ATTENDANCE_NOT_FOUND', message: 'Data absen live tidak ditemukan. Muat ulang halaman lalu coba kembali.' });
        return;
      }

      const studio = attendance.waitingStudio || attendance.studio;
      if (!validStudio(state, studio, true)) {
        sendJson(res, 409, { ok: false, message: `${studio} tidak tersedia atau sedang dinonaktifkan oleh PIC.` });
        return;
      }
      const existing = state.liveSessions[studio] || {};
      const sameSessionAlreadyLive = attendance.status === 'Live'
        && existing.active
        && liveAssignedHostIds(existing).includes(host.id)
        && (existing.attendanceId === attendance.id
          || (isTeamSchedule(attendanceScheduleSource(attendance, state.schedules)) && attendance.coHostMode));
      if (sameSessionAlreadyLive) {
        sendJson(res, 200, {
          ok: true,
          alreadyStarted: true,
          attendance,
          message: `${studio} sudah aktif atas nama ${host.name}.`,
          state: filterStateForSession(state, authSession)
        });
        return;
      }

      /* Host kedua/ketiga boleh sudah absen sebelum Host pertama menyalakan
         studio. Jangan membuat session baru yang mereset baseline akun; cukup
         tautkan attendance-nya ke session bersama yang sudah aktif. */
      const sharedSessionAlreadyLive = isTeamSchedule(attendanceScheduleSource(attendance, state.schedules))
        && existing.active
        && existing.scheduleId === attendance.scheduleId
        && liveAssignedHostIds(existing).length > 1
        && liveAssignedHostIds(existing).includes(host.id)
        && (Array.isArray(attendance.hostIds) ? attendance.hostIds : []).length > 1;
      if (sharedSessionAlreadyLive) {
        const startedAt = existing.startAt || existing.segmentStartedAt || new Date().toISOString();
        const participatingHostIds = uniqueStringIds([...liveParticipatingHostIds(existing), host.id]);
        const activeHostIds = uniqueStringIds([...liveActiveHostIds(existing), host.id]);
        const updatedAttendance = {
          ...attendance,
          status: 'Live',
          coHostMode: true,
          liveStartedAt: attendance.liveStartedAt || startedAt,
          hostIds: liveAssignedHostIds(existing),
          sharedHostIds: liveAssignedHostIds(existing),
          reportDelegateHostId: existing.reportDelegateHostId || attendance.reportDelegateHostId,
          studio,
          scheduledStartAt: existing.scheduledStartAt || attendance.scheduledStartAt || '',
          earlyMinutes: existing.earlyMinutes ?? attendance.earlyMinutes ?? 0,
          lateMinutes: existing.lateMinutes ?? attendance.lateMinutes ?? 0,
          isEarly: existing.isEarly ?? attendance.isEarly ?? false,
          isLate: existing.isLate ?? attendance.isLate ?? false,
          punctualityStatus: existing.punctualityStatus || attendance.punctualityStatus || 'Tepat waktu'
        };
        state.attendance = state.attendance.map(item => item.id === attendance.id ? updatedAttendance : item);
        state.liveSessions[studio] = {
          ...existing,
          participatingHostIds,
          activeHostIds,
          restingHostIds: liveRestingHostIds(existing).filter(hostId => hostId !== host.id)
        };
        const next = writeState(state);
        broadcastState(next, 'shared-live-attendance-linked');
        sendJson(res, 200, {
          ok: true,
          alreadyStarted: true,
          coHostMode: true,
          assignedHostIds: liveAssignedHostIds(existing),
          attendance: next.attendance.find(item => item.id === attendance.id),
          message: `${studio} sudah aktif. Anda terhubung sebagai Host sesi bersama.`,
          state: filterStateForSession(next, authSession)
        });
        return;
      }

      if (!['Hadir', 'Menunggu'].includes(attendance.status)) {
        sendJson(res, 409, {
          ok: false,
          code: 'LIVE_ATTENDANCE_NOT_READY',
          message: `Absen live berstatus ${attendance.status || 'tidak diketahui'} dan tidak dapat dimulai. Muat ulang halaman atau lakukan absen live kembali.`
        });
        return;
      }

      if (isStudioOccupied(existing) && !liveAssignedHostIds(existing).includes(host.id)) {
        const queueEntry = (state.handoverQueues?.[studio] || []).find(item => item.attendanceId === attendance.id);
        const waitMessage = `Studio ${studio} masih digunakan ${existing.hostName || 'host lain'}. Anda tetap berada di antrean sampai host tersebut menyelesaikan live dan studio benar-benar kosong; setelah itu sistem otomatis memasukkan ${host.name}.`;
        /* Return the canonical state even on the blocked action. PIC, SPV/
           Manager, and Host can immediately render the same active studio and
           queue without waiting for a separate reload/SSE tick. */
        sendJson(res, 409, {
          ok: false,
          code: 'STUDIO_OCCUPIED',
          message: waitMessage,
          queueEntry: queueEntry || null,
          state: filterStateForSession(state, authSession)
        });
        return;
      }

      const selectedIds = Array.isArray(attendance.selectedAccountIds) ? attendance.selectedAccountIds.map(String) : [];
      const selected = state.liveAccounts.filter(account => selectedIds.includes(String(account.id)) && account.studio === studio && account.status === 'Aktif');
      if (!selected.length) {
        sendJson(res, 400, { ok: false, message: 'Akun live tidak tersedia. Hubungi PIC.' });
        return;
      }

      const startAt = new Date().toISOString();
      const schedule = attendanceScheduleSource(attendance, state.schedules);
      const scheduleCoverage = contiguousScheduleCoverage(state, schedule, host.id);
      const timing = liveStartTiming(schedule, new Date(startAt));
      const attendanceType = String(attendance?.scheduleType || attendance?.assignmentType || schedule?.scheduleType || schedule?.assignmentType || '').trim().toLowerCase();
      const explicitIndividual = ['individual','personal','single','orang'].includes(attendanceType);
      const teamSchedule = !explicitIndividual && (isTeamSchedule(schedule) || (attendance.coHostMode === true && liveAssignedHostIds(attendance).length > 1));
      const assignedHostIds = teamSchedule
        ? uniqueStringIds([...(Array.isArray(attendance.hostIds) ? attendance.hostIds : []), ...(Array.isArray(schedule?.hostIds) ? schedule.hostIds : []), attendance.hostId])
        : [host.id];
      const accounts = selected.map(account => ({
        accountId: String(account.id), accountName: String(account.name), platform: String(account.platform), active: true,
        cumulativeGmv: 0, cumulativeOrders: 0, startedAt: startAt, lastUpdatedAt: startAt
      }));
      state.liveSessions[studio] = {
        active: true, reserved: false, status: 'Live', studio,
        hostId: host.id, hostName: host.name, scheduleId: attendance.scheduleId, attendanceId: attendance.id,
        hostIds: assignedHostIds,
        sharedHostIds: teamSchedule && assignedHostIds.length > 1 ? assignedHostIds : [],
        participatingHostIds: [host.id],
        activeHostIds: [host.id],
        restingHostIds: [],
        scheduleType: teamSchedule ? 'team' : 'individual',
        assignmentType: teamSchedule ? 'team' : 'individual',
        isTeamSchedule: teamSchedule,
        teamId: teamSchedule ? String(attendance.teamId || schedule?.teamId || schedule?.id || '') : '',
        primaryHostId: attendance.primaryHostId || schedule?.primaryHostId || assignedHostIds[0] || host.id,
        reportDelegateHostId: teamSchedule ? (attendance.reportDelegateHostId || schedule?.reportDelegateHostId || assignedHostIds[0] || host.id) : '',
        accountId: accounts[0].accountId, accountName: accounts.map(item => item.accountName).join(', '),
        platform: [...new Set(accounts.map(item => item.platform))].join(', '), accounts,
        segmentBaseline: Object.fromEntries(accounts.map(item => [item.accountId, 0])),
        segmentOrderBaseline: Object.fromEntries(accounts.map(item => [item.accountId, 0])),
        segmentBaselineLocked: true, segmentId: `seg-${Date.now()}`,
        selfie: attendance.selfie, startAt, segmentStartedAt: startAt, actualGmv: 0, actualOrders: 0,
        scheduledStartAt: timing.scheduledStartAt,
        continuousScheduleIds: scheduleCoverage.scheduleIds,
        earlyMinutes: timing.earlyMinutes,
        lateMinutes: timing.lateMinutes,
        isEarly: timing.isEarly,
        isLate: timing.isLate,
        punctualityStatus: timing.punctualityStatus,
        assignedDurationMinutes: scheduleCoverage.assignedDurationMinutes || attendance.assignedDurationMinutes || attendance.scheduledMinutes || scheduleEffectiveMinutes(schedule)
      };
      state.attendance = state.attendance.map(item => item.id === attendance.id ? {
        ...item,
        studio,
        continuousScheduleIds: scheduleCoverage.scheduleIds,
        assignedDurationMinutes: scheduleCoverage.assignedDurationMinutes || item.assignedDurationMinutes || item.scheduledMinutes || scheduleEffectiveMinutes(schedule),
        waitingEndedAt: item.status === 'Menunggu' ? startAt : item.waitingEndedAt || '',
        liveStartedAt: item.liveStartedAt || startAt,
        status: 'Live',
        scheduledStartAt: timing.scheduledStartAt || item.scheduledStartAt || '',
        earlyMinutes: timing.earlyMinutes,
        lateMinutes: timing.lateMinutes,
        isEarly: timing.isEarly,
        isLate: timing.isLate,
        punctualityStatus: timing.punctualityStatus,
        actualGmv: 0,
        actualOrders: 0
      } : item);
      state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => item.attendanceId !== attendance.id);
      const next = writeState(state);
      broadcastState(next, attendance.status === 'Menunggu' ? 'waiting-host-started-empty-studio' : 'live-started');
      const latestAttendance = next.attendance.find(item => item.id === attendance.id);
      sendJson(res, 200, {
        ok: true,
        attendance: latestAttendance,
        earlyMinutes: timing.earlyMinutes,
        lateMinutes: timing.lateMinutes,
        isEarly: timing.isEarly,
        isLate: timing.isLate,
        punctualityStatus: timing.punctualityStatus,
        message: timing.isLate
          ? `${studio} aktif. Host terlambat ${timing.lateMinutes} menit dari jadwal (toleransi ${LIVE_START_GRACE_MINUTES} menit).`
          : timing.isEarly ? `${studio} aktif ${timing.earlyMinutes} menit lebih awal.` : `${studio} aktif tepat waktu.`,
        state: filterStateForSession(next, authSession)
      });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Live tidak dapat dimulai.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/events/ticket') {
    if (!authSession || !['PIC', 'Host', 'Manager'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Login diperlukan untuk membuka realtime events.' });
      return;
    }
    const ticket = crypto.randomBytes(32).toString('hex');
    sseTickets.set(ticket, {
      tokenHash: hashSessionToken(authSession.token),
      session: { ...authSession, token: undefined },
      expiresAt: Date.now() + SSE_TICKET_TTL_MS
    });
    res.setHeader('Set-Cookie', `${eventTicketCookie(requestUrl)}=${encodeURIComponent(ticket)}; Max-Age=60; HttpOnly; SameSite=Strict; Path=/api/events${isSecureRequest(req) ? '; Secure' : ''}`);
    sendJson(res, 200, { ok: true, expiresAt: new Date(Date.now() + SSE_TICKET_TTL_MS).toISOString() });
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/events') {
    const tokenHash = eventTokenHash || (authSession?.token ? hashSessionToken(authSession.token) : '');
    const client = { res, session: authSession, tokenHash };
    sseClients.add(client);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(': connected\n\n');
    const since = requestUrl.searchParams.get('since');
    // Validate the one-time ticket before comparing revisions. A write between
    // the login request and subscription must still send the latest data.
    if (authSession && since && since === currentSyncRevision()) {
      const { role, picId, hostId, accessLogId } = authSession;
      res.write(`data: ${JSON.stringify({ source: 'server', unchanged: true, syncRevision: since, access: { role, picId, hostId, accessLogId } })}\n\n`);
    } else {
      const currentState = readState();
      res.write(`data: ${JSON.stringify({ state: filterStateForRealtime(currentState, authSession), source: 'server', updatedAt: new Date().toISOString() })}\n\n`);
    }
    const heartbeat = setInterval(() => { try { res.write(': heartbeat\n\n'); } catch { clearInterval(heartbeat); } }, 20000);
    /* The GET request completes as soon as its headers arrive, while the SSE
       response remains open. Track the response socket so clients stay
       subscribed until their stream actually closes. */
    res.on('close', () => { clearInterval(heartbeat); sseClients.delete(client); });
    return;
  }


  if (req.method === 'POST' && requestUrl.pathname === '/api/live/return-request') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const studio = String(body.studio || '');
      const state = readState();
      if (!validStudio(state, studio, true)) {
        sendJson(res, 400, { ok: false, message: 'Studio tidak valid atau sedang nonaktif.' });
        return;
      }
      const live = state.liveSessions[studio];
      const primaryAttendance = [...state.attendance]
        .filter(item => item.hostId === authSession.hostId && item.status === 'Istirahat' && item.activeBreak?.studio === studio && item.activeBreak?.handoverMode)
        .sort((a, b) => String(b.breakStartedAt || '').localeCompare(String(a.breakStartedAt || '')))[0];
      if (!primaryAttendance || !live?.active || live.primaryHostId !== authSession.hostId) {
        sendJson(res, 409, { ok: false, message: 'Live backup sudah tidak aktif. Lakukan absen live baru untuk memulai kembali.' });
        return;
      }
      const locationCheck = officeResumeLocationCheck(state, primaryAttendance, body.location);
      if (!locationCheck.ok) {
        sendJson(res, 403, { ok: false, code: locationCheck.code, message: locationCheck.message, distanceMeters: locationCheck.distanceMeters || null, allowedRadiusMeters: locationCheck.allowedRadiusMeters || null });
        return;
      }
      const requestedAt = new Date().toISOString();
      const existing = state.returnRequests?.[studio];
      const request = existing && existing.status === 'Menunggu Konfirmasi' && existing.primaryHostId === authSession.hostId
        ? { ...existing, requestedAt, requestLocation: locationCheck.location, requestDistanceMeters: locationCheck.distanceMeters }
        : {
            id: `rr-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
            studio,
            primaryHostId: authSession.hostId,
            primaryHostName: state.hosts.find(item => item.id === authSession.hostId)?.name || 'Host Utama',
            primaryAttendanceId: primaryAttendance.id,
            backupHostId: live.hostId,
            backupHostName: live.hostName || 'Host Backup',
            backupAttendanceId: live.attendanceId,
            requestedAt,
            requestLocation: locationCheck.location,
            requestDistanceMeters: locationCheck.distanceMeters,
            eligibleAt: '',
            status: 'Menunggu Konfirmasi'
          };
      state.returnRequests[studio] = request;
      const next = writeState(state);
      broadcastState(next, 'live-return-requested');
      sendJson(res, 200, { ok: true, request, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Permintaan ambil alih tidak dapat dibuat.' });
    }
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/live/report/media') {
    if (!authSession || !['Host', 'PIC', 'Manager'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Login diperlukan untuk membaca media report.' });
      return;
    }
    const reportId = String(requestUrl.searchParams.get('reportId') || '').trim();
    const state = readState();
    const report = state.liveReports.find(item => item.id === reportId);
    const allowed = report && (authSession.role !== 'Host' || reportAssignedHostIds(report).includes(authSession.hostId));
    if (!allowed) {
      sendJson(res, 404, { ok: false, message: 'Media report tidak ditemukan.' });
      return;
    }
    sendJson(res, 200, { ok: true, report, serverTime: new Date().toISOString() });
    return;
  }

  if (req.method === 'GET' && requestUrl.pathname === '/api/live/report/draft') {
    if (!authSession || !['Host', 'PIC', 'Manager'].includes(authSession.role)) {
      sendJson(res, 401, { ok: false, message: 'Login diperlukan untuk membaca draft report.' });
      return;
    }
    const state = readState();
    const requestedId = String(requestUrl.searchParams.get('draftId') || '').trim();
    const attendanceId = String(requestUrl.searchParams.get('attendanceId') || '').trim();
    const segmentId = String(requestUrl.searchParams.get('segmentId') || '').trim();
    const drafts = (state.liveReportDrafts || []).filter(item => {
      if (authSession.role === 'Host' && item.hostId !== authSession.hostId) return false;
      if (requestedId && item.id !== requestedId) return false;
      if (attendanceId && item.attendanceId !== attendanceId) return false;
      if (segmentId && item.segmentId !== segmentId) return false;
      return item.status === 'Draft';
    }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    sendJson(res, 200, { ok: true, draft: drafts[0] || null, serverTime: new Date().toISOString() });
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/live/report/draft') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan untuk menyimpan draft report.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      const studio = String(body.studio || '').trim();
      const live = state.liveSessions?.[studio];
      if (!validStudio(state, studio, true) || !live?.active) {
        sendJson(res, 409, { ok: false, code: 'LIVE_SESSION_NOT_ACTIVE', message: 'Draft tidak dapat disimpan karena sesi live sudah tidak aktif.' });
        return;
      }
      const assignedHostIds = liveAssignedHostIds(live);
      if (!assignedHostIds.includes(authSession.hostId)) {
        sendJson(res, 403, { ok: false, code: 'LIVE_SESSION_NOT_OWNED', message: 'Draft bukan milik Host pada sesi ini.' });
        return;
      }
      const attendanceId = String(body.attendanceId || live.attendanceId || '').trim();
      const attendance = state.attendance.find(item => item.id === attendanceId);
      if (!attendance || !assignedHostIds.includes(String(attendance.hostId)) || attendance.status === 'Dibatalkan') {
        sendJson(res, 409, { ok: false, code: 'ATTENDANCE_CONTEXT_INVALID', message: 'Konteks absensi/live draft tidak valid.' });
        return;
      }
      if (body.segmentId && String(body.segmentId) !== String(live.segmentId || '')) {
        sendJson(res, 409, { ok: false, code: 'SEGMENT_CONTEXT_INVALID', message: 'Segmen live sudah berubah. Muat ulang draft terbaru.' });
        return;
      }
      const idempotencyKey = String(body.idempotencyKey || body.reportRequestId || '').trim().slice(0, 180);
      const requestedDraftId = String(body.draftId || '').trim().slice(0, 180);
      const existingIndex = (state.liveReportDrafts || []).findIndex(item =>
        (requestedDraftId && item.id === requestedDraftId)
        || (idempotencyKey && item.idempotencyKey === idempotencyKey)
      );
      const existing = existingIndex >= 0 ? state.liveReportDrafts[existingIndex] : null;
      if (existing?.status === 'Finalized') {
        sendJson(res, 200, { ok: true, serverConfirmed: true, idempotent: true, draft: existing, state: filterStateForSession(state, authSession) });
        return;
      }
      if (existing && existing.hostId !== authSession.hostId) {
        sendJson(res, 403, { ok: false, code: 'DRAFT_NOT_OWNED', message: 'Draft report dimiliki Host lain.' });
        return;
      }
      const incomingRevision = Math.max(0, Math.trunc(Number(body.revision) || 0));
      if (existing && incomingRevision && incomingRevision < Number(existing.revision || 0)) {
        sendJson(res, 409, { ok: false, code: 'DRAFT_STALE_REVISION', message: 'Draft lebih lama dari data server. Ambil draft terbaru sebelum menyimpan lagi.', draft: existing });
        return;
      }
      const liveAccounts = new Map(normalizedSessionAccounts(live).map(account => [String(account.accountId || account.id), account]));
      const incomingSnapshots = Array.isArray(body.accountSnapshots) ? body.accountSnapshots : [];
      const accountSnapshots = incomingSnapshots.map(item => {
        const accountId = String(item?.accountId || '').trim();
        const account = liveAccounts.get(accountId);
        if (!account) {
          const error = new Error('Ada akun report yang tidak terikat pada studio live ini.');
          error.code = 'ACCOUNT_NOT_IN_SESSION';
          throw error;
        }
        const cumulativeGmv = parseMoneyValue(item?.cumulativeGmv);
        const cumulativeOrders = Math.max(0, Math.trunc(Number(item?.cumulativeOrders) || 0));
        const baselineGmv = Math.max(0, Number(live.segmentBaseline?.[accountId]) || 0);
        const baselineOrders = Math.max(0, Math.trunc(Number(live.segmentOrderBaseline?.[accountId]) || 0));
        if (cumulativeGmv < baselineGmv || cumulativeOrders < baselineOrders) {
          const error = new Error(`${account.accountName || accountId}: draft tidak boleh lebih kecil dari baseline segmen.`);
          error.code = 'REPORT_BASELINE_VIOLATION';
          throw error;
        }
        return { accountId, accountName: account.accountName, platform: account.platform, cumulativeGmv, cumulativeOrders, liveTurnedOff: item?.liveTurnedOff === true, capturedAt: new Date().toISOString() };
      });
      const now = new Date().toISOString();
      const host = state.hosts.find(item => item.id === authSession.hostId);
      const draft = normalizeLiveReportDraft({
        ...(existing || {}),
        id: existing?.id || requestedDraftId || idempotencyKey || `live-report-draft-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        idempotencyKey: idempotencyKey || existing?.idempotencyKey || requestedDraftId,
        status: 'Draft',
        hostId: authSession.hostId,
        hostName: host?.name || authSession.name || 'Host',
        hostIds: assignedHostIds,
        attendanceId,
        scheduleId: String(live.scheduleId || attendance.scheduleId || ''),
        sessionId: String(live.sessionId || attendance.id || ''),
        studio,
        segmentId: String(live.segmentId || ''),
        action: String(body.action || existing?.action || 'finish'),
        targetStudio: String(body.targetStudio || existing?.targetStudio || ''),
        durationMinutes: body.durationMinutes,
        keepLive: body.keepLive === true,
        values: draftValueWithoutMedia(body.values && typeof body.values === 'object' ? body.values : {}),
        fieldSnapshot: Array.isArray(body.fieldSnapshot) && body.fieldSnapshot.length ? body.fieldSnapshot : state.reportSettings,
        accountSnapshots,
        mediaSummary: body.mediaSummary,
        shortfallNote: body.shortfallNote,
        bottleneck: body.bottleneck,
        continuousImprovement: body.continuousImprovement,
        supportActivities: body.supportActivities,
        revision: Math.max(Number(existing?.revision || 0) + 1, incomingRevision || 0),
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        lastSyncedAt: now,
        updatedBy: authSession.name || 'Host',
        serverVersion: Number(state.version) || STATE_VERSION
      }, existingIndex >= 0 ? existingIndex : state.liveReportDrafts.length);
      if (existingIndex >= 0) state.liveReportDrafts[existingIndex] = draft;
      else state.liveReportDrafts.unshift(draft);
      state.liveReportDrafts = state.liveReportDrafts.slice(0, 2000);
      const next = writeState(state);
      broadcastState(next, 'live-report-draft-saved');
      sendJson(res, 200, { ok: true, serverConfirmed: true, draft: next.liveReportDrafts.find(item => item.id === draft.id), serverSavedAt: now, state: filterStateForSession(next, authSession) });
    } catch (error) {
      const status = ['ACCOUNT_NOT_IN_SESSION', 'REPORT_BASELINE_VIOLATION'].includes(error.code) ? 400 : error.message === 'INVALID_JSON' ? 400 : 500;
      sendJson(res, status, { ok: false, code: error.code || '', message: error.message || 'Draft report tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/live/report') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const studio = String(body.studio || '');
      const action = String(body.action || '');
      const targetStudio = String(body.targetStudio || '');
      const state = readState();
      const reportRequestId = String(body.reportRequestId || '').trim().slice(0, 160);
      /* Idempotensi: browser boleh mengulang request setelah timeout tanpa
         membuat report/GMV kedua. Kembalikan hasil report yang sudah tersimpan. */
      if (reportRequestId) {
        const existingReport = state.liveReports.find(item => item.reportRequestId === reportRequestId && reportAssignedHostIds(item).includes(authSession.hostId));
        if (existingReport) {
          const handover = (state.handoverHistory || []).find(item => item.reportId === existingReport.id);
          sendJson(res, 200, {
            ok: true,
            state: filterStateForSession(state, authSession),
            action: existingReport.action,
            reportId: existingReport.id,
            nextHostName: handover?.toHostName || '',
            targetStudio: existingReport.toStudio || '',
            hostContributionGmv: reportContributionGmv(existingReport),
            hostContributionOrders: reportContributionOrders(existingReport),
            idempotent: true
          });
          return;
        }
      }
      if (!validStudio(state, studio, true) || !['finish', 'move', 'return', 'team-exit'].includes(action)) {
        sendJson(res, 400, { ok: false, message: 'Data tindakan live tidak valid.' });
        return;
      }
      const validatedFieldSnapshot = validateReportValues(state, body.values, body.fieldSnapshot);
      const live = state.liveSessions[studio];
      const schedule = state.schedules.find(item => item.id === String(live?.scheduleId || ''));
      const scheduleType = String(schedule?.scheduleType || schedule?.assignmentType || '').trim().toLowerCase();
      const liveType = String(live?.scheduleType || live?.assignmentType || '').trim().toLowerCase();
      /* Jadwal PIC yang tertaut adalah sumber kebenaran. Metadata sesi lama
         boleh masih menyimpan hostIds/team, tetapi tidak boleh membuat jadwal
         individu berubah menjadi report yang diwakilkan. */
      const linkedScheduleType = schedule ? scheduleAssignmentType(schedule, scheduleAssignedHostIds(schedule)) : '';
      const explicitIndividual = schedule
        ? linkedScheduleType === 'individual'
        : ['individual','personal','single','orang'].includes(liveType);
      const teamSchedule = schedule
        ? isTeamSchedule(schedule)
        : !explicitIndividual && isTeamSchedule(live);
      const assignedHostIds = teamSchedule
        ? uniqueStringIds([...(Array.isArray(schedule?.hostIds) ? schedule.hostIds : []), ...(Array.isArray(live?.hostIds) ? live.hostIds : []), ...(Array.isArray(live?.sharedHostIds) ? live.sharedHostIds : []), live?.hostId])
        : [String(schedule?.hostId || schedule?.primaryHostId || live?.hostId || authSession.hostId || '').trim()].filter(Boolean);
      const participatingHostIds = teamSchedule
        ? liveParticipatingHostIds(live).filter(hostId => assignedHostIds.includes(hostId))
        : assignedHostIds;
      const activeHostIds = teamSchedule ? liveActiveHostIds(live) : assignedHostIds;
      const teamReportAction = teamSchedule && ['finish', 'team-exit'].includes(action);
      const reportHostIds = teamReportAction ? participatingHostIds : assignedHostIds;
      const reportDelegateHostId = teamSchedule ? String(schedule?.reportDelegateHostId || live?.reportDelegateHostId || schedule?.hostId || live?.hostId || '').trim() : '';
      if (!live?.active || !assignedHostIds.includes(authSession.hostId)) {
        sendJson(res, 409, { ok: false, message: 'Sesi live sudah berubah atau bukan milik host ini.' });
        return;
      }
      if (assignedHostIds.length > 1 && ['move', 'return'].includes(action) && authSession.hostId !== reportDelegateHostId) {
        sendJson(res, 403, { ok: false, code: 'REPORT_DELEGATED', message: `Report sesi bersama diwakilkan kepada ${state.hosts.find(item => item.id === reportDelegateHostId)?.name || 'Host yang dipilih pada jadwal'}.` });
        return;
      }
      if (teamReportAction && (!participatingHostIds.includes(authSession.hostId) || !activeHostIds.includes(authSession.hostId))) {
        sendJson(res, 409, { ok: false, code: 'TEAM_HOST_NOT_ACTIVE', message: 'Hanya Host yang sedang live dapat mengirim report untuk sesi tim ini.' });
        return;
      }
      const attendance = (teamReportAction
        ? state.attendance.find(item => item.hostId === authSession.hostId && item.scheduleId === live.scheduleId && item.status === 'Live' && !item.liveEndedAt)
        : null)
        || state.attendance.find(item => item.id === live.attendanceId)
        || state.attendance.find(item => item.hostId === authSession.hostId && item.scheduleId === live.scheduleId && !completedAttendanceStatus(item.status));
      if (!attendance) {
        sendJson(res, 409, { ok: false, message: 'Data absen live tidak ditemukan.' });
        return;
      }
      const groupAttendance = state.attendance.filter(item => item.scheduleId === live.scheduleId && assignedHostIds.includes(String(item.hostId)) && item.status !== 'Dibatalkan');
      const missingAttendanceHostIds = assignedHostIds.filter(hostId => !groupAttendance.some(item => String(item.hostId) === hostId));
      if (missingAttendanceHostIds.length) {
        const missingNames = missingAttendanceHostIds.map(hostId => state.hosts.find(item => item.id === hostId)?.name || hostId).join(', ');
        sendJson(res, 409, { ok: false, code: 'SHARED_ATTENDANCE_REQUIRED', message: `Semua Host dalam studio harus absen live terlebih dahulu. Belum tercatat: ${missingNames}.` });
        return;
      }
      if (teamSchedule && action === 'finish') {
        const exitedHostIds = new Set((Array.isArray(live.teamMemberExitHistory) ? live.teamMemberExitHistory : []).map(item => String(item?.hostId || '')));
        const missingLiveHostIds = assignedHostIds.filter(hostId => !participatingHostIds.includes(hostId) && !exitedHostIds.has(hostId));
        if (missingLiveHostIds.length) {
          const missingNames = missingLiveHostIds.map(hostId => state.hosts.find(item => item.id === hostId)?.name || hostId).join(', ');
          sendJson(res, 409, { ok: false, code: 'SHARED_LIVE_REQUIRED', message: `Setiap Host terjadwal harus mulai live sendiri sebelum report final. Belum live: ${missingNames}.` });
          return;
        }
      }
      if (teamSchedule && action === 'team-exit') {
        if (participatingHostIds.length < 2) {
          sendJson(res, 409, { ok: false, code: 'TEAM_EXIT_LAST_PARTICIPANT', message: 'Tidak ada Host lain yang masih tergabung dalam sesi ini.' });
          return;
        }
        if (activeHostIds.filter(hostId => hostId !== authSession.hostId).length < 1) {
          sendJson(res, 409, { ok: false, code: 'TEAM_EXIT_LAST_ACTIVE_HOST', message: 'Minimal satu Host lain harus tetap live di studio.' });
          return;
        }
      }
      const groupBaseGmv = new Map(groupAttendance.map(item => [String(item.hostId), Math.max(0, Number(item.actualGmv) || 0)]));
      const groupBaseOrders = new Map(groupAttendance.map(item => [String(item.hostId), Math.max(0, Math.trunc(Number(item.actualOrders) || 0))]));

      const bottleneck = String(body.bottleneck || '').trim().slice(0, 1200);
      const continuousImprovement = String(body.continuousImprovement || '').trim().slice(0, 1200);
      const now = new Date().toISOString();
      const accountResult = applyAccountSnapshots(live, body.accountSnapshots, now);
      const host = state.hosts.find(item => item.id === authSession.hostId);
      const reportHost = state.hosts.find(item => item.id === reportDelegateHostId) || host;
      if (teamSchedule && action === 'team-exit'
        && accountResult.activeAccounts.length !== normalizedSessionAccounts(live).filter(account => account.active !== false).length) {
        const error = new Error('Saat keluar dari sesi tim, semua akun yang sedang live harus tetap berstatus LIVE.');
        error.code = 'TEAM_EXIT_ACCOUNTS_MUST_STAY_LIVE';
        throw error;
      }
      if (teamSchedule && action === 'finish' && accountResult.activeAccounts.length) {
        const error = new Error('Report final sesi tim harus mematikan semua akun sebelum studio ditutup.');
        error.code = 'TEAM_FINISH_ACCOUNTS_MUST_OFF';
        throw error;
      }
      let reportAction = action;
      let backup = null;
      let backupAttendance = null;
      let backupHost = null;
      let backupCoverage = null;
      let targetAccounts = [];
      let moveTargetSchedule = null;
      let returnRequest = null;
      let primaryAttendance = null;
      let primaryHost = null;

      if (action === 'return') {
        returnRequest = state.returnRequests?.[studio];
        if (!returnRequest || returnRequest.status !== 'Menunggu Konfirmasi') {
          sendJson(res, 409, { ok: false, message: 'Permintaan ambil alih kembali tidak ditemukan.' });
          return;
        }
        if (returnRequest.backupHostId !== authSession.hostId || live.primaryHostId !== returnRequest.primaryHostId) {
          sendJson(res, 403, { ok: false, message: 'Permintaan pengembalian studio bukan untuk akun host ini.' });
          return;
        }
        if (returnRequest.eligibleAt && new Date(returnRequest.eligibleAt).getTime() > Date.now()) {
          sendJson(res, 409, { ok: false, code: 'RETURN_WAIT_NOT_FINISHED', message: `Konfirmasi pengembalian baru dapat dilakukan pukul ${new Date(returnRequest.eligibleAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })} WIB.` });
          return;
        }
        if (accountResult.activeAccounts.length !== normalizedSessionAccounts(live).filter(account => account.active !== false).length) {
          sendJson(res, 400, { ok: false, message: 'Saat mengembalikan studio, seluruh akun harus tetap LIVE.' });
          return;
        }
        primaryAttendance = state.attendance.find(item => item.id === returnRequest.primaryAttendanceId && item.hostId === returnRequest.primaryHostId && item.status === 'Istirahat');
        primaryHost = state.hosts.find(item => item.id === returnRequest.primaryHostId);
        if (!primaryAttendance || !primaryHost) {
          sendJson(res, 409, { ok: false, message: 'Data host utama yang akan kembali tidak lengkap.' });
          return;
        }
        reportAction = 'return-handover';
      }

      if (action === 'move') {
        if (!validStudio(state, targetStudio, true) || targetStudio === studio) {
          sendJson(res, 400, { ok: false, message: 'Pilih studio tujuan yang valid.' });
          return;
        }
        if (isStudioOccupied(state.liveSessions[targetStudio])) {
          sendJson(res, 409, { ok: false, message: `${targetStudio} sedang digunakan atau dikunci host lain.` });
          return;
        }
        const nowMs = new Date(now).getTime();
        moveTargetSchedule = state.schedules.find(item =>
          item.studio === targetStudio &&
          scheduleIncludesHost(item, authSession.hostId) &&
          nowMs >= scheduledStartTimestamp(item) &&
          nowMs < scheduledEndTimestamp(item)
        ) || null;
        if (!moveTargetSchedule) {
          sendJson(res, 409, { ok: false, code: 'MOVE_NOT_SCHEDULED', message: `Pindah ke ${targetStudio} hanya dapat dilakukan jika studio tersebut tercantum pada jadwal Host Anda saat ini.` });
          return;
        }
        if (!accountResult.activeAccounts.length) {
          sendJson(res, 409, { ok: false, message: 'Minimal satu akun studio lama harus tetap LIVE untuk diserahkan kepada host backup.' });
          return;
        }

        backup = eligibleBackupForStudio(state, studio);
        if (!backup) {
          const waiting = (state.handoverQueues[studio] || []).find(item => item.status === 'Menunggu');
          const message = waiting
            ? `${waiting.hostName} sedang menunggu data antrean disegarkan. Handover akan langsung diproses saat status Host valid.`
            : `Pindah studio memerlukan host backup yang sudah absen live di ${studio}. Tidak ada batas waktu menit.`;
          sendJson(res, 409, { ok: false, code: 'NO_ELIGIBLE_BACKUP', message });
          return;
        }

        backupAttendance = state.attendance.find(item => item.id === backup.attendanceId && item.hostId === backup.hostId && item.status === 'Menunggu');
        backupHost = state.hosts.find(item => item.id === backup.hostId);
        if (!backupAttendance || !backupHost) {
          sendJson(res, 409, { ok: false, message: 'Data host backup tidak lengkap.' });
          return;
        }

        const requestedTargetIds = [...new Set((Array.isArray(body.targetAccountIds) ? body.targetAccountIds : []).map(String))];
        const availableTargetAccounts = state.liveAccounts.filter(account =>
          account.status === 'Aktif' &&
          account.studio === targetStudio &&
          requestedTargetIds.includes(String(account.id))
        );
        if (!availableTargetAccounts.length) {
          sendJson(res, 400, { ok: false, message: `Pilih minimal satu akun aktif untuk memulai live baru di ${targetStudio}.` });
          return;
        }
        if (availableTargetAccounts.length !== requestedTargetIds.length) {
          sendJson(res, 400, { ok: false, message: 'Ada akun studio tujuan yang tidak valid atau sudah nonaktif.' });
          return;
        }
        targetAccounts = availableTargetAccounts.map(account => ({
          accountId: String(account.id),
          accountName: String(account.name),
          platform: String(account.platform || 'Lainnya'),
          active: true,
          cumulativeGmv: 0,
          cumulativeOrders: 0,
          startedAt: now,
          lastUpdatedAt: now
        }));
        reportAction = 'move-handover';
      }

      if (action === 'finish' && accountResult.activeAccounts.length && !teamSchedule) {
        backup = eligibleBackupForStudio(state, studio);
        if (!backup) {
          const waiting = (state.handoverQueues[studio] || []).find(item => item.status === 'Menunggu');
          const message = waiting
            ? `${waiting.hostName} belum dapat dialihkan karena data antreannya belum valid. Tunggu sinkronisasi atau matikan seluruh akun live.`
            : 'Tidak ada host backup yang sedang menunggu. Matikan seluruh akun live atau minta Host berikutnya melakukan absen live.';
          sendJson(res, 409, { ok: false, code: 'NO_ELIGIBLE_BACKUP', recommendLiveOff: true, message });
          return;
        }
        backupAttendance = state.attendance.find(item => item.id === backup.attendanceId && item.hostId === backup.hostId && item.status === 'Menunggu');
        backupHost = state.hosts.find(item => item.id === backup.hostId);
        if (!backupAttendance || !backupHost) {
          sendJson(res, 409, { ok: false, message: 'Data host backup tidak lengkap. Matikan seluruh akun live.' });
          return;
        }
        reportAction = 'finish-handover';
      }

      const report = createLiveReport({
        live,
        hostId: teamReportAction ? authSession.hostId : reportDelegateHostId || authSession.hostId,
        hostName: teamReportAction ? (host?.name || 'Host') : reportHost?.name || live.hostName || 'Host',
        hostIds: reportHostIds,
        reportDelegateHostId,
        attendanceId: attendance.id,
        action: reportAction,
        fromStudio: studio,
        toStudio: action === 'move' ? targetStudio : '',
        values: body.values,
        fieldSnapshot: validatedFieldSnapshot,
        accountResult,
        createdAt: now,
        shortfallNote: String(body.shortfallNote || ''),
        bottleneck,
        continuousImprovement,
        supportActivities: body.supportActivities,
        reportRequestId
      });
      report.scheduleType = teamSchedule ? 'team' : 'individual';
      report.assignmentType = teamSchedule ? 'team' : 'individual';
      report.isTeamSchedule = teamSchedule;
      report.teamId = teamSchedule ? String(live?.teamId || schedule?.teamId || schedule?.id || '') : '';
      report.reportHostIds = reportHostIds;
      report.baselineLocked = true;
      report.baselineLockedAt = now;
      state.liveReports.push(report);
      finalizeLiveReportDraft(state, {
        draftId: body.draftId,
        reportRequestId,
        report,
        actorRole: 'Host',
        actorId: authSession.hostId,
        actorName: authSession.name || report.hostName
      });

      const hostActualGmv = Math.max(0, Number(attendance.actualGmv) || 0) + accountResult.hostContributionGmv;
      const hostActualOrders = Math.max(0, Math.trunc(Number(attendance.actualOrders) || 0)) + accountResult.hostContributionOrders;

      if (action === 'return') {
        state.attendance = state.attendance.map(item => {
          if (item.id === attendance.id) return {
            ...item,
            status: 'Selesai Backup',
            liveEndedAt: now,
            backupEndedAt: now,
            actualGmv: hostActualGmv,
            actualOrders: hostActualOrders,
            finalReportId: report.id
          };
          if (item.id === primaryAttendance.id) return {
            ...item,
            status: 'Live',
            resumedAt: now,
            activeBreak: null,
            breakStartedAt: '',
            breakUntil: '',
            breakHistory: updateLastBreakHistory(item, { resumedAt: now, returnRequestId: returnRequest.id, returnReportId: report.id })
          };
          return item;
        });
        state.liveSessions[studio] = {
          ...live,
          active: true,
          reserved: false,
          status: 'Live',
          hostId: primaryHost.id,
          hostName: primaryHost.name,
          attendanceId: primaryAttendance.id,
          scheduleId: primaryAttendance.scheduleId,
          continuousScheduleIds: Array.isArray(primaryAttendance.continuousScheduleIds) && primaryAttendance.continuousScheduleIds.length ? primaryAttendance.continuousScheduleIds : [primaryAttendance.scheduleId].filter(Boolean),
          assignedDurationMinutes: primaryAttendance.assignedDurationMinutes || primaryAttendance.scheduledMinutes || 0,
          selfie: primaryAttendance.selfie || live.selfie,
          accounts: accountResult.activeAccounts,
          segmentBaseline: accountResult.nextBaseline,
          segmentOrderBaseline: accountResult.nextOrderBaseline,
          segmentBaselineLocked: true,
          baselineSourceReportId: report.id,
          segmentId: `seg-${Date.now()}-return`,
          actualGmv: accountResult.totalCumulativeGmv,
          actualOrders: accountResult.totalCumulativeOrders,
          segmentStartedAt: now,
          resumedAt: now,
          returnedFromBackupHostId: authSession.hostId,
          returnedFromBackupHostName: live.hostName,
          handoverFromHostId: '',
          handoverFromHostName: '',
          primaryHostId: '',
          primaryHostName: '',
          primaryAttendanceId: '',
          plannedReturnAt: '',
          gmvUpdatedAt: now
        };
        state.returnRequests[studio] = null;
        state.handoverHistory.push({
          id: `hh-${Date.now()}`,
          studio,
          action: 'primary-returned-confirmed',
          fromHostId: authSession.hostId,
          fromHostName: live.hostName,
          toHostId: primaryHost.id,
          toHostName: primaryHost.name,
          at: now,
          reportId: report.id,
          returnRequestId: returnRequest.id
        });
      } else if (action === 'move') {
        const existingScheduleIds = uniqueStringIds([...(attendance.continuousScheduleIds || live.continuousScheduleIds || []), attendance.scheduleId]);
        const movedScheduleIds = uniqueStringIds([...existingScheduleIds, moveTargetSchedule.id]);
        const movedAssignedMinutes = Math.max(0, Number(attendance.assignedDurationMinutes || live.assignedDurationMinutes || 0))
          + (existingScheduleIds.includes(String(moveTargetSchedule.id)) ? 0 : scheduleEffectiveMinutes(moveTargetSchedule));
        const backupSchedule = state.schedules.find(item => String(item.id) === String(backupAttendance.scheduleId || '')) || backupAttendance;
        const backupCoverage = contiguousScheduleCoverage(state, backupSchedule, backupHost.id);
        state.attendance = state.attendance.map(item => {
          if (item.id === attendance.id) {
            return {
              ...item,
              studio: targetStudio,
              continuousScheduleIds: movedScheduleIds,
              assignedDurationMinutes: movedAssignedMinutes,
              status: 'Live',
              actualGmv: hostActualGmv,
              actualOrders: hostActualOrders,
              selectedAccountIds: targetAccounts.map(account => account.accountId),
              accountName: targetAccounts.map(account => account.accountName).join(', '),
              platform: [...new Set(targetAccounts.map(account => account.platform))].join(', '),
              studioHistory: [...(item.studioHistory || []), {
                from: studio,
                to: targetStudio,
                at: now,
                reportId: report.id,
                handoverToHostId: backupHost.id,
                handoverToHostName: backupHost.name
              }]
            };
          }
          if (item.id === backupAttendance.id) {
            return {
              ...item,
              continuousScheduleIds: backupCoverage.scheduleIds,
              assignedDurationMinutes: backupCoverage.assignedDurationMinutes || item.assignedDurationMinutes || item.scheduledMinutes || 0,
              status: 'Live',
              waitingEndedAt: now,
              liveStartedAt: item.liveStartedAt || now,
              studio,
              selectedAccountIds: accountResult.activeAccounts.map(account => account.accountId),
              accountName: accountResult.activeAccounts.map(account => account.accountName).join(', '),
              platform: [...new Set(accountResult.activeAccounts.map(account => account.platform))].join(', '),
              backupForHostId: authSession.hostId,
              backupForHostName: live.hostName,
              actualGmv: Math.max(0, Number(item.actualGmv) || 0)
            };
          }
          return item;
        });

        state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => item.id !== backup.id);
        // Jika host backup berganti sebelum permintaan kembali dikonfirmasi, host utama wajib mengajukan ulang kepada host yang sekarang aktif.
        state.returnRequests[studio] = null;

        state.liveSessions[studio] = {
          ...live,
          active: true,
          reserved: false,
          status: 'Live',
          hostId: backupHost.id,
          hostName: backupHost.name,
          attendanceId: backupAttendance.id,
          scheduleId: backupAttendance.scheduleId,
          continuousScheduleIds: backupCoverage.scheduleIds,
          assignedDurationMinutes: backupCoverage.assignedDurationMinutes || backupAttendance.assignedDurationMinutes || backupAttendance.scheduledMinutes || 0,
          selfie: backupAttendance.selfie || live.selfie,
          accounts: accountResult.activeAccounts,
          segmentBaseline: accountResult.nextBaseline,
          segmentOrderBaseline: accountResult.nextOrderBaseline,
          segmentBaselineLocked: true,
          baselineSourceReportId: report.id,
          segmentId: `seg-${Date.now()}-backup`,
          actualGmv: accountResult.activeAccounts.reduce((sum, account) => sum + Number(account.cumulativeGmv || 0), 0),
          actualOrders: accountResult.activeAccounts.reduce((sum, account) => sum + Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0)), 0),
          segmentStartedAt: now,
          handoverAt: now,
          handoverFromHostId: authSession.hostId,
          handoverFromHostName: live.hostName,
          gmvUpdatedAt: now
        };

        state.liveSessions[targetStudio] = {
          active: true,
          reserved: false,
          status: 'Live',
          studio: targetStudio,
          hostId: authSession.hostId,
          hostName: host?.name || live.hostName || 'Host',
          attendanceId: attendance.id,
          scheduleId: attendance.scheduleId,
          continuousScheduleIds: movedScheduleIds,
          assignedDurationMinutes: movedAssignedMinutes,
          selfie: attendance.selfie || live.selfie,
          accounts: targetAccounts,
          segmentBaseline: Object.fromEntries(targetAccounts.map(account => [account.accountId, 0])),
          segmentOrderBaseline: Object.fromEntries(targetAccounts.map(account => [account.accountId, 0])),
          segmentBaselineLocked: true,
          baselineSourceReportId: report.id,
          segmentId: `seg-${Date.now()}-target`,
          accountId: targetAccounts[0]?.accountId || '',
          accountName: targetAccounts.map(account => account.accountName).join(', '),
          platform: [...new Set(targetAccounts.map(account => account.platform))].join(', '),
          actualGmv: 0,
          actualOrders: 0,
          startAt: now,
          segmentStartedAt: now,
          movedAt: now,
          movedFrom: studio,
          gmvUpdatedAt: now
        };

        state.handoverHistory.push({
          id: `hh-${Date.now()}`,
          studio,
          targetStudio,
          action: 'move-studio-handover',
          fromHostId: authSession.hostId,
          fromHostName: live.hostName,
          toHostId: backupHost.id,
          toHostName: backupHost.name,
          at: now,
          reportId: report.id
        });
      } else if (teamSchedule && action === 'team-exit') {
        const allocations = allocateSharedGmvOrders(accountResult.hostContributionGmv, accountResult.hostContributionOrders, reportHostIds);
        const remainingParticipants = participatingHostIds.filter(hostId => hostId !== authSession.hostId);
        const remainingActive = activeHostIds.filter(hostId => hostId !== authSession.hostId);
        const remainingResting = liveRestingHostIds(live).filter(hostId => hostId !== authSession.hostId);
        const nextLeadHostId = remainingActive[0] || remainingParticipants[0] || '';
        const nextLeadHost = state.hosts.find(item => item.id === nextLeadHostId);
        const nextLeadAttendance = groupAttendance.find(item => String(item.hostId) === nextLeadHostId);
        state.attendance = state.attendance.map(item => {
          const hostId = String(item.hostId || '');
          if (item.scheduleId !== live.scheduleId || !reportHostIds.includes(hostId) || item.status === 'Dibatalkan') return item;
          const allocation = allocations.get(hostId) || { gmv: 0, orders: 0 };
          const baseGmv = Math.max(0, Number(groupBaseGmv.get(hostId) || 0));
          const baseOrders = Math.max(0, Math.trunc(Number(groupBaseOrders.get(hostId) || 0)));
          if (hostId === authSession.hostId) return {
            ...item,
            status: 'Selesai',
            liveEndedAt: now,
            teamSessionExitedAt: now,
            actualGmv: baseGmv + allocation.gmv,
            actualOrders: baseOrders + allocation.orders,
            finalReportId: report.id,
            shortfallNote: 'Host keluar dari sesi tim setelah report segmen tersimpan.'
          };
          return { ...item, actualGmv: baseGmv + allocation.gmv, actualOrders: baseOrders + allocation.orders };
        });
        state.liveSessions[studio] = {
          ...live,
          active: true,
          reserved: false,
          status: 'Live',
          hostId: nextLeadHostId,
          hostName: nextLeadHost?.name || live.hostName,
          attendanceId: nextLeadAttendance?.id || live.attendanceId,
          participatingHostIds: remainingParticipants,
          activeHostIds: remainingActive,
          restingHostIds: remainingResting,
          accounts: accountResult.accounts,
          segmentBaseline: accountResult.nextBaseline,
          segmentOrderBaseline: accountResult.nextOrderBaseline,
          segmentBaselineLocked: true,
          baselineSourceReportId: report.id,
          segmentId: `seg-${Date.now()}-team-continue`,
          segmentStartedAt: now,
          actualGmv: accountResult.totalCumulativeGmv,
          actualOrders: accountResult.totalCumulativeOrders,
          teamMemberExitHistory: [...(Array.isArray(live.teamMemberExitHistory) ? live.teamMemberExitHistory : []), {
            hostId: authSession.hostId,
            hostName: host?.name || attendance.hostName || 'Host',
            at: now,
            reportId: report.id,
            sharedWithHostIds: reportHostIds
          }]
        };
      } else if (!accountResult.activeAccounts.length) {
        const coveredScheduleIds = completedContinuousScheduleIds(state, live, now);
        state.attendance = state.attendance.map(item => {
          if (item.id === attendance.id) return {
            ...item,
            coveredScheduleIds: uniqueStringIds([...(item.coveredScheduleIds || []), ...coveredScheduleIds]),
            liveEndedAt: now,
            status: 'Selesai',
            actualGmv: hostActualGmv,
            actualOrders: hostActualOrders,
            finalReportId: report.id,
            shortfallNote: String(body.shortfallNote || '')
          };
          if (live.primaryAttendanceId && item.id === live.primaryAttendanceId && item.status === 'Istirahat') return {
            ...item,
            status: 'Selesai',
            liveEndedAt: now,
            activeBreak: null,
            breakStartedAt: '',
            breakUntil: '',
            shortfallNote: 'Live dan seluruh akun dimatikan oleh host backup. Host wajib melakukan absen live kembali untuk memulai sesi baru.',
            breakHistory: updateLastBreakHistory(item, { endedAt: now, terminatedByBackup: true, reportId: report.id })
          };
          return item;
        });
        state.returnRequests[studio] = null;
        state.liveSessions[studio] = {
          active: false,
          reserved: false,
          status: 'Tidak Aktif',
          studio,
          accounts: [],
          segmentBaseline: {},
          segmentOrderBaseline: {},
          actualGmv: 0,
          actualOrders: 0,
          lastSession: {
            ...live,
            active: false,
            accounts: accountResult.accounts,
            actualGmv: accountResult.totalCumulativeGmv,
            actualOrders: accountResult.totalCumulativeOrders,
            endAt: now,
            reportId: report.id
          }
        };
        const autoPromotion = autoPromoteWaitingHostForEmptyStudio(state, studio, now, live, {
          reportId: report.id,
          reason: 'Host sebelumnya mematikan seluruh akun live; studio kosong dan antrean diproses otomatis.'
        });
        if (autoPromotion) report.autoPromotedHostId = autoPromotion.host.id;
      } else {
        const coveredScheduleIds = completedContinuousScheduleIds(state, live, now);
        const backupSchedule = state.schedules.find(item => String(item.id) === String(backupAttendance?.scheduleId || '')) || backupAttendance;
        backupCoverage = contiguousScheduleCoverage(state, backupSchedule, backupHost?.id);
        state.attendance = state.attendance.map(item => {
          if (item.id === attendance.id) {
            return {
              ...item,
              coveredScheduleIds: uniqueStringIds([...(item.coveredScheduleIds || []), ...coveredScheduleIds]),
              liveEndedAt: now,
              status: 'Selesai',
              actualGmv: hostActualGmv,
              actualOrders: hostActualOrders,
              finalReportId: report.id,
              shortfallNote: String(body.shortfallNote || '')
            };
          }
          if (item.id === backupAttendance.id) {
            return {
              ...item,
              continuousScheduleIds: backupCoverage.scheduleIds,
              assignedDurationMinutes: backupCoverage.assignedDurationMinutes || item.assignedDurationMinutes || item.scheduledMinutes || 0,
              status: 'Live',
              waitingEndedAt: now,
              liveStartedAt: item.liveStartedAt || now,
              studio,
              selectedAccountIds: accountResult.activeAccounts.map(account => account.accountId),
              accountName: accountResult.activeAccounts.map(account => account.accountName).join(', '),
              platform: [...new Set(accountResult.activeAccounts.map(account => account.platform))].join(', '),
              backupForHostId: authSession.hostId,
              backupForHostName: live.hostName,
              actualGmv: Math.max(0, Number(item.actualGmv) || 0)
            };
          }
          return item;
        });
        state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => item.id !== backup.id);
        state.returnRequests[studio] = null;
        state.liveSessions[studio] = {
          ...live,
          active: true,
          reserved: false,
          status: 'Live',
          hostId: backupHost.id,
          hostName: backupHost.name,
          attendanceId: backupAttendance.id,
          scheduleId: backupAttendance.scheduleId,
          continuousScheduleIds: backupCoverage.scheduleIds,
          assignedDurationMinutes: backupCoverage.assignedDurationMinutes || backupAttendance.assignedDurationMinutes || backupAttendance.scheduledMinutes || 0,
          selfie: backupAttendance.selfie || live.selfie,
          accounts: accountResult.activeAccounts,
          segmentBaseline: accountResult.nextBaseline,
          segmentOrderBaseline: accountResult.nextOrderBaseline,
          segmentBaselineLocked: true,
          baselineSourceReportId: report.id,
          segmentId: `seg-${Date.now()}`,
          actualGmv: accountResult.activeAccounts.reduce((sum, account) => sum + Number(account.cumulativeGmv || 0), 0),
          actualOrders: accountResult.activeAccounts.reduce((sum, account) => sum + Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0)), 0),
          segmentStartedAt: now,
          handoverAt: now,
          handoverFromHostId: authSession.hostId,
          handoverFromHostName: live.hostName,
          gmvUpdatedAt: now
        };
        state.handoverHistory.push({
          id: `hh-${Date.now()}`,
          studio,
          action: 'finished-host-handover',
          fromHostId: authSession.hostId,
          fromHostName: live.hostName,
          toHostId: backupHost.id,
          toHostName: backupHost.name,
          at: now,
          reportId: report.id
        });
      }

      /* Satu report sesi bersama tetap disimpan sebagai satu sumber resmi.
         Nilai GMV dan pesanan dialokasikan ke setiap Host setelah report
         selesai; metrik engagement tetap berada pada report kanonik dan tidak
         dibagi. Ini mencegah rekap PIC/SPV menggandakan angka. */
      if (teamSchedule && action === 'finish') {
        const coveredScheduleIds = completedContinuousScheduleIds(state, live, now);
        const allocations = allocateSharedGmvOrders(accountResult.hostContributionGmv, accountResult.hostContributionOrders, reportHostIds);
        state.attendance = state.attendance.map(item => {
          const hostId = String(item.hostId || '');
          if (item.scheduleId !== live.scheduleId || !reportHostIds.includes(hostId) || item.status === 'Dibatalkan') return item;
          const allocation = allocations.get(hostId) || { gmv: 0, orders: 0 };
          return {
            ...item,
            coveredScheduleIds: uniqueStringIds([...(item.coveredScheduleIds || []), ...coveredScheduleIds]),
            hostIds: assignedHostIds,
            sharedHostIds: assignedHostIds,
            coHostMode: true,
            reportDelegateHostId,
            status: 'Selesai',
            liveEndedAt: item.liveEndedAt || now,
            activeBreak: null,
            breakStartedAt: '',
            breakUntil: '',
            breakHistory: item.activeBreak?.teamMemberMode
              ? updateLastBreakHistory(item, { endedAt: now, terminatedBySessionFinish: true, reportId: report.id })
              : (Array.isArray(item.breakHistory) ? item.breakHistory : []),
            actualGmv: Math.max(0, Number(groupBaseGmv.get(hostId) || 0) + allocation.gmv),
            actualOrders: Math.max(0, Math.trunc(Number(groupBaseOrders.get(hostId) || 0)) + allocation.orders),
            finalReportId: report.id,
            shortfallNote: String(body.shortfallNote || '')
          };
        });
      }

      const next = writeState(state);
      const autoPromotedHost = report.autoPromotedHostId ? state.hosts.find(item => item.id === report.autoPromotedHostId) : null;
      const reportEventSource = action === 'team-exit'
        ? 'team-member-exited-with-report'
        : action === 'return'
        ? 'live-return-confirmed'
        : action === 'move'
          ? 'live-reported-moved-and-handed-over'
          : autoPromotedHost
            ? 'live-reported-and-auto-handover'
            : reportAction === 'finish-handover'
              ? 'live-reported-and-handed-over'
              : 'live-reported-and-finished';
      broadcastState(next, reportEventSource);
      /* Keep the historical report-finished event as an alias when a normal
         finish also promotes a waiting Host. Existing integrations listening
         for the older source stay live, while new clients can use the more
         precise auto-handover source above. Both payloads contain the same
         canonical state and therefore cannot create a second report. */
      if (autoPromotedHost) broadcastState(next, 'live-reported-and-finished');
      sendJson(res, 200, {
        ok: true,
        state: filterStateForSession(next, authSession),
        action: reportAction,
        reportId: report.id,
        nextHostName: autoPromotedHost?.name || backupHost?.name || '',
        autoPromoted: Boolean(autoPromotedHost),
        targetStudio: action === 'move' ? targetStudio : ''
      });
    } catch (error) {
      const status = ['ACCOUNT_REPORT_REQUIRED', 'INVALID_CUMULATIVE_GMV', 'INVALID_CUMULATIVE_ORDERS', 'REPORT_FIELD_REQUIRED', 'SHARED_ATTENDANCE_REQUIRED', 'SHARED_LIVE_REQUIRED', 'TEAM_EXIT_ACCOUNTS_MUST_STAY_LIVE', 'TEAM_FINISH_ACCOUNTS_MUST_OFF'].includes(error.code) ? 400 : ['REPORT_DELEGATED'].includes(error.code) ? 403 : ['TEAM_HOST_NOT_ACTIVE', 'TEAM_EXIT_LAST_PARTICIPANT', 'TEAM_EXIT_LAST_ACTIVE_HOST'].includes(error.code) ? 409 : error.message === 'INVALID_JSON' ? 400 : 500;
      sendJson(res, status, { ok: false, code: error.code || '', message: error.message || 'Report live tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/live/team-member-break') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const studio = String(body.studio || '');
      const requestedMinutes = Math.trunc(Number(body.durationMinutes) || 0);
      const state = readState();
      const live = state.liveSessions[studio];
      const schedule = state.schedules.find(item => item.id === String(live?.scheduleId || ''));
      const teamSchedule = Boolean(schedule ? isTeamSchedule(schedule) : isTeamSchedule(live));
      const participatingHostIds = liveParticipatingHostIds(live);
      const activeHostIds = liveActiveHostIds(live);
      const attendance = state.attendance.find(item => item.hostId === authSession.hostId
        && item.scheduleId === String(live?.scheduleId || '')
        && item.status === 'Live'
        && !item.liveEndedAt);
      if (!validStudio(state, studio, true) || !live?.active || !teamSchedule
        || !participatingHostIds.includes(authSession.hostId) || !activeHostIds.includes(authSession.hostId) || !attendance) {
        sendJson(res, 409, { ok: false, message: 'Sesi tim aktif dan absensi live Host ini tidak ditemukan.' });
        return;
      }
      if (requestedMinutes < 1 || requestedMinutes > 720) {
        sendJson(res, 400, { ok: false, code: 'INVALID_TEAM_BREAK_DURATION', message: 'Durasi istirahat harus 1 menit sampai 12 jam.' });
        return;
      }
      const remainingActiveHostIds = activeHostIds.filter(hostId => hostId !== authSession.hostId);
      if (!remainingActiveHostIds.length) {
        sendJson(res, 409, { ok: false, code: 'TEAM_BREAK_LAST_ACTIVE_HOST', message: 'Minimal satu Host harus tetap live di studio. Minta Host lain melanjutkan atau akhiri sesi dengan report final.' });
        return;
      }
      const now = new Date().toISOString();
      const breakUntil = new Date(Date.now() + requestedMinutes * 60000).toISOString();
      const breakRecord = {
        startedAt: now,
        breakUntil,
        durationMinutes: requestedMinutes,
        studio,
        teamMemberMode: true,
        rejoinAfterBreak: true,
        liveContinues: true,
        reportRequired: false
      };
      state.attendance = state.attendance.map(item => item.id === attendance.id ? {
        ...item,
        status: 'Istirahat',
        breakStartedAt: now,
        breakUntil,
        activeBreak: breakRecord,
        breakHistory: [...(Array.isArray(item.breakHistory) ? item.breakHistory : []), breakRecord]
      } : item);
      state.liveSessions[studio] = {
        ...live,
        active: true,
        reserved: false,
        status: 'Live',
        participatingHostIds,
        activeHostIds: remainingActiveHostIds,
        restingHostIds: uniqueStringIds([...liveRestingHostIds(live), authSession.hostId]),
        lastTeamMemberBreak: { hostId: authSession.hostId, startedAt: now, breakUntil }
      };
      const next = writeState(state);
      broadcastState(next, 'team-member-break-started');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession), breakUntil });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: error.message || 'Istirahat Host tidak dapat dimulai.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/live/break') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const studio = String(body.studio || '');
      const durationMinutes = Math.max(1, Math.min(720, Number(body.durationMinutes) || 0));
      const keepLive = Boolean(body.keepLive);
      const state = readState();
      const reportRequestId = String(body.reportRequestId || '').trim().slice(0, 160);
      /* Submit istirahat juga idempotent. Jika respons pertama hilang di
         jaringan, retry hanya mengembalikan report yang sama. */
      if (reportRequestId) {
        const existingReport = state.liveReports.find(item => item.reportRequestId === reportRequestId && item.hostId === authSession.hostId);
        if (existingReport) {
          const handover = (state.handoverHistory || []).find(item => item.reportId === existingReport.id);
          sendJson(res, 200, {
            ok: true,
            state: filterStateForSession(state, authSession),
            mode: existingReport.action === 'break-handover' ? 'handover' : 'off',
            backupHostName: handover?.toHostName || '',
            reportId: existingReport.id,
            hostContributionGmv: reportContributionGmv(existingReport),
            hostContributionOrders: reportContributionOrders(existingReport),
            idempotent: true
          });
          return;
        }
      }
      if (!validStudio(state, studio, true) || !durationMinutes) {
        sendJson(res, 400, { ok: false, message: 'Data istirahat tidak valid.' });
        return;
      }
      const validatedFieldSnapshot = validateReportValues(state, body.values, body.fieldSnapshot);
      const live = state.liveSessions[studio];
      if (!live?.active || live.hostId !== authSession.hostId) {
        sendJson(res, 409, { ok: false, message: 'Sesi live aktif tidak ditemukan atau sudah berubah.' });
        return;
      }

      const startedAt = new Date().toISOString();
      const breakUntil = new Date(Date.now() + durationMinutes * 60000).toISOString();
      const primaryAttendance = state.attendance.find(item => item.id === live.attendanceId && item.hostId === authSession.hostId);
      if (!primaryAttendance) {
        sendJson(res, 409, { ok: false, message: 'Data absen live host utama tidak ditemukan.' });
        return;
      }

      // Report omset selalu wajib, baik live dimatikan maupun diteruskan.
      const accountResult = applyAccountSnapshots(live, body.accountSnapshots, startedAt);
      const primaryHost = state.hosts.find(item => item.id === authSession.hostId);
      let backupHostName = '';
      let backup = null;
      let backupAttendance = null;
      let backupHost = null;
      let backupCoverage = null;

      backup = eligibleBackupForStudio(state, studio);
      if (!backup) {
        sendJson(res, 409, { ok: false, code: 'NO_ELIGIBLE_BACKUP', recommendLiveOff: true, message: `Host tidak dapat beristirahat sebelum ada Host backup yang sudah absen live dan berstatus menunggu di ${studio}.` });
        return;
      }
      backupAttendance = state.attendance.find(item => item.id === backup.attendanceId && item.hostId === backup.hostId && item.status === 'Menunggu');
      backupHost = state.hosts.find(item => item.id === backup.hostId);
      backupCoverage = contiguousScheduleCoverage(state, state.schedules.find(item => String(item.id) === String(backupAttendance?.scheduleId || '')) || backupAttendance, backup.hostId);
      if (!backupAttendance || !backupHost) {
        sendJson(res, 409, { ok: false, code: 'BACKUP_DATA_MISSING', recommendLiveOff: true, message: 'Data host backup tidak lengkap. Istirahat belum dapat dimulai.' });
        return;
      }

      if (keepLive) {
        if (!accountResult.activeAccounts.length) {
          sendJson(res, 409, { ok: false, message: 'Minimal satu akun harus tetap LIVE untuk dialihkan ke host backup.' });
          return;
        }
      } else if (accountResult.activeAccounts.length) {
        sendJson(res, 400, {
          ok: false,
          code: 'BREAK_OFF_REQUIRES_ALL_ACCOUNTS_OFF',
          message: 'Jika live dimatikan selama istirahat, seluruh akun harus berstatus Matikan akun.'
        });
        return;
      }

      const report = createLiveReport({
        live,
        hostId: authSession.hostId,
        hostName: primaryHost?.name || live.hostName || 'Host',
        attendanceId: primaryAttendance.id,
        action: keepLive ? 'break-handover' : 'break-off',
        fromStudio: studio,
        toStudio: studio,
        values: body.values,
        fieldSnapshot: validatedFieldSnapshot,
        accountResult,
        createdAt: startedAt,
        supportActivities: body.supportActivities,
        reportRequestId
      });
      report.baselineLocked = true;
      report.baselineLockedAt = startedAt;
      state.liveReports.push(report);
      finalizeLiveReportDraft(state, {
        draftId: body.draftId,
        reportRequestId,
        report,
        actorRole: 'Host',
        actorId: authSession.hostId,
        actorName: authSession.name || report.hostName
      });

      const primaryActualGmv = Math.max(0, Number(primaryAttendance.actualGmv) || 0) + accountResult.hostContributionGmv;
      const primaryActualOrders = Math.max(0, Math.trunc(Number(primaryAttendance.actualOrders) || 0)) + accountResult.hostContributionOrders;

      if (keepLive) {
        const breakRecord = {
          startedAt,
          breakUntil,
          durationMinutes,
          studio,
          liveTurnedOff: false,
          handoverMode: true,
          backupHostId: backup.hostId,
          backupHostName: backupHost.name,
          backupAttendanceId: backupAttendance.id,
          reportId: report.id,
          lockedBaseline: accountResult.nextBaseline,
          lockedOrderBaseline: accountResult.nextOrderBaseline
        };

        state.attendance = state.attendance.map(item => {
          if (item.id === primaryAttendance.id) {
            return {
              ...item,
              status: 'Istirahat',
              actualGmv: primaryActualGmv,
              actualOrders: primaryActualOrders,
              breakStartedAt: startedAt,
              breakUntil,
              activeBreak: breakRecord,
              breakHistory: [...(item.breakHistory || []), breakRecord]
            };
          }
          if (item.id === backupAttendance.id) {
            return {
              ...item,
              continuousScheduleIds: backupCoverage.scheduleIds,
              assignedDurationMinutes: backupCoverage.assignedDurationMinutes || item.assignedDurationMinutes || item.scheduledMinutes || 0,
              status: 'Live',
              waitingEndedAt: startedAt,
              liveStartedAt: item.liveStartedAt || startedAt,
              studio,
              selectedAccountIds: accountResult.activeAccounts.map(account => account.accountId),
              accountName: accountResult.activeAccounts.map(account => account.accountName).join(', '),
              platform: [...new Set(accountResult.activeAccounts.map(account => account.platform))].join(', '),
              backupForHostId: authSession.hostId,
              backupForHostName: live.hostName,
              actualGmv: Math.max(0, Number(item.actualGmv) || 0)
            };
          }
          return item;
        });

        state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => item.id !== backup.id);
        state.returnRequests[studio] = null;
        state.liveSessions[studio] = {
          ...live,
          active: true,
          reserved: false,
          status: 'Live',
          hostId: backupHost.id,
          hostName: backupHost.name,
          attendanceId: backupAttendance.id,
          scheduleId: backupAttendance.scheduleId,
          continuousScheduleIds: backupCoverage.scheduleIds,
          assignedDurationMinutes: backupCoverage.assignedDurationMinutes || backupAttendance.assignedDurationMinutes || backupAttendance.scheduledMinutes || 0,
          selfie: backupAttendance.selfie || live.selfie,
          accounts: accountResult.activeAccounts,
          segmentBaseline: accountResult.nextBaseline,
          segmentOrderBaseline: accountResult.nextOrderBaseline,
          segmentBaselineLocked: true,
          baselineSourceReportId: report.id,
          segmentId: `seg-${Date.now()}`,
          actualGmv: accountResult.activeAccounts.reduce((sum, account) => sum + Number(account.cumulativeGmv || 0), 0),
          actualOrders: accountResult.activeAccounts.reduce((sum, account) => sum + Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0)), 0),
          segmentStartedAt: startedAt,
          handoverAt: startedAt,
          handoverQueueId: backup.id,
          handoverFromHostId: authSession.hostId,
          handoverFromHostName: live.hostName,
          primaryHostId: authSession.hostId,
          primaryHostName: live.hostName,
          primaryAttendanceId: primaryAttendance.id,
          plannedReturnAt: breakUntil,
          gmvUpdatedAt: startedAt
        };
        state.handoverHistory.push({
          id: `hh-${Date.now()}`,
          studio,
          action: 'backup-started',
          fromHostId: authSession.hostId,
          fromHostName: live.hostName,
          toHostId: backupHost.id,
          toHostName: backupHost.name,
          at: startedAt,
          plannedReturnAt: breakUntil,
          reportId: report.id
        });
        backupHostName = backupHost.name;
      } else {
        const restartAccounts = normalizedSessionAccounts(live)
          .filter(account => account.active !== false)
          .map(account => ({
            ...account,
            active: true,
            cumulativeGmv: 0,
            cumulativeOrders: 0,
            startedAt: '',
            lastUpdatedAt: startedAt
          }));
        const resetBaseline = Object.fromEntries(restartAccounts.map(account => [account.accountId, 0]));
        const resetOrderBaseline = Object.fromEntries(restartAccounts.map(account => [account.accountId, 0]));
        const breakRecord = {
          startedAt,
          breakUntil,
          durationMinutes,
          studio,
          liveTurnedOff: true,
          handoverMode: false,
          reportId: report.id,
          resetToZero: true
        };

        state.liveSessions[studio] = {
          ...live,
          active: false,
          reserved: true,
          status: 'Istirahat',
          accounts: restartAccounts.map(account => ({ ...account, active: false })),
          restartAccounts,
          segmentBaseline: resetBaseline,
          segmentOrderBaseline: resetOrderBaseline,
          segmentBaselineLocked: true,
          baselineSourceReportId: report.id,
          actualGmv: 0,
          actualOrders: 0,
          breakStartedAt: startedAt,
          breakUntil,
          breakDurationMinutes: durationMinutes,
          liveTurnedOff: true,
          gmvResetPending: true,
          preBreakReportId: report.id,
          gmvUpdatedAt: startedAt
        };
        state.attendance = state.attendance.map(item => item.id === primaryAttendance.id ? {
          ...item,
          status: 'Istirahat',
          actualGmv: primaryActualGmv,
          actualOrders: primaryActualOrders,
          breakStartedAt: startedAt,
          breakUntil,
          activeBreak: breakRecord,
          breakHistory: [...(item.breakHistory || []), breakRecord]
        } : item);
      }

      const next = writeState(state);
      broadcastState(next, keepLive ? 'live-break-handover-started' : 'live-break-off-reported-and-reset');
      sendJson(res, 200, {
        ok: true,
        state: filterStateForSession(next, authSession),
        mode: keepLive ? 'handover' : 'off',
        backupHostName,
        reportId: report.id,
        hostContributionGmv: accountResult.hostContributionGmv,
        hostContributionOrders: accountResult.hostContributionOrders
      });
    } catch (error) {
      const status = ['ACCOUNT_REPORT_REQUIRED', 'INVALID_CUMULATIVE_GMV', 'INVALID_CUMULATIVE_ORDERS', 'REPORT_FIELD_REQUIRED'].includes(error.code) ? 400 : error.message === 'INVALID_JSON' ? 400 : 500;
      sendJson(res, status, { ok: false, code: error.code || '', message: error.message || 'Istirahat tidak dapat diproses.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/live/resume') {
    if (!authSession || authSession.role !== 'Host') {
      sendJson(res, 401, { ok: false, message: 'Login Host diperlukan.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const studio = String(body.studio || '');
      const state = readState();
      if (!validStudio(state, studio, true)) {
        sendJson(res, 400, { ok: false, message: 'Studio tidak valid atau sedang nonaktif.' });
        return;
      }
      const host = state.hosts.find(item => item.id === authSession.hostId);
      const primaryAttendance = [...state.attendance]
        .filter(item => item.hostId === authSession.hostId && item.status === 'Istirahat' && item.activeBreak?.studio === studio)
        .sort((a, b) => String(b.breakStartedAt || '').localeCompare(String(a.breakStartedAt || '')))[0];
      if (!primaryAttendance) {
        sendJson(res, 409, { ok: false, message: 'Data istirahat aktif tidak ditemukan.' });
        return;
      }
      const resumedAt = new Date().toISOString();
      const breakInfo = primaryAttendance.activeBreak || {};
      const live = state.liveSessions[studio];

      if (breakInfo.teamMemberMode) {
        const participatingHostIds = liveParticipatingHostIds(live);
        if (!live?.active || String(live.scheduleId || '') !== String(primaryAttendance.scheduleId || '')
          || !participatingHostIds.includes(authSession.hostId)
          || !liveRestingHostIds(live).includes(authSession.hostId)) {
          sendJson(res, 409, { ok: false, message: 'Sesi bersama sudah berakhir atau Host tidak lagi tergabung.' });
          return;
        }
        const activeHostIds = uniqueStringIds([...liveActiveHostIds(live), authSession.hostId]);
        state.attendance = state.attendance.map(item => item.id === primaryAttendance.id ? {
          ...item,
          status: 'Live',
          resumedAt,
          activeBreak: null,
          breakStartedAt: '',
          breakUntil: '',
          breakHistory: updateLastBreakHistory(item, { resumedAt, rejoinAfterBreak: true, liveContinued: true })
        } : item);
        state.liveSessions[studio] = {
          ...live,
          active: true,
          reserved: false,
          status: 'Live',
          participatingHostIds,
          activeHostIds,
          restingHostIds: liveRestingHostIds(live).filter(hostId => hostId !== authSession.hostId),
          lastTeamMemberReturn: { hostId: authSession.hostId, resumedAt }
        };
      } else if (breakInfo.handoverMode) {
        if (!live?.active || live.primaryHostId !== authSession.hostId) {
          sendJson(res, 409, { ok: false, message: 'Live backup sudah tidak aktif. Lakukan absen live baru untuk memulai kembali.' });
          return;
        }
        const locationCheck = officeResumeLocationCheck(state, primaryAttendance, body.location);
        if (!locationCheck.ok) {
          sendJson(res, 403, { ok: false, code: locationCheck.code, message: locationCheck.message, distanceMeters: locationCheck.distanceMeters || null, allowedRadiusMeters: locationCheck.allowedRadiusMeters || null });
          return;
        }
        const existing = state.returnRequests?.[studio];
        const request = existing && existing.status === 'Menunggu Konfirmasi' && existing.primaryHostId === authSession.hostId
          ? { ...existing, requestedAt: resumedAt, requestLocation: locationCheck.location, requestDistanceMeters: locationCheck.distanceMeters }
          : {
              id: `rr-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
              studio,
              primaryHostId: authSession.hostId,
              primaryHostName: host?.name || 'Host Utama',
              primaryAttendanceId: primaryAttendance.id,
              backupHostId: live.hostId,
              backupHostName: live.hostName || 'Host Backup',
              backupAttendanceId: live.attendanceId,
              requestedAt: resumedAt,
              requestLocation: locationCheck.location,
              requestDistanceMeters: locationCheck.distanceMeters,
              eligibleAt: '',
              status: 'Menunggu Konfirmasi'
            };
        state.returnRequests[studio] = request;
        if (existing && existing.status === 'Menunggu Konfirmasi') state.returnRequests[studio] = { ...existing, requestedAt: resumedAt, requestLocation: locationCheck.location, requestDistanceMeters: locationCheck.distanceMeters };
        const next = writeState(state);
        broadcastState(next, 'live-return-requested');
        sendJson(res, 200, { ok: true, request, state: filterStateForSession(next, authSession) });
        return;
      } else {
        if (!live || live.hostId !== authSession.hostId || live.status !== 'Istirahat') {
          sendJson(res, 409, { ok: false, message: 'Studio tidak lagi berada pada status istirahat.' });
          return;
        }
        const locationCheck = officeResumeLocationCheck(state, primaryAttendance, body.location);
        if (!locationCheck.ok) {
          sendJson(res, 403, { ok: false, code: locationCheck.code, message: locationCheck.message, distanceMeters: locationCheck.distanceMeters || null, allowedRadiusMeters: locationCheck.allowedRadiusMeters || null });
          return;
        }
        const restartAccounts = (Array.isArray(live.restartAccounts) && live.restartAccounts.length
          ? live.restartAccounts
          : normalizedSessionAccounts(live)
        ).map(account => ({
          ...account,
          active: true,
          cumulativeGmv: 0,
          cumulativeOrders: 0,
          startedAt: resumedAt,
          lastUpdatedAt: resumedAt
        }));
        const resetBaseline = Object.fromEntries(restartAccounts.map(account => [account.accountId, 0]));
        const resetOrderBaseline = Object.fromEntries(restartAccounts.map(account => [account.accountId, 0]));
        state.liveSessions[studio] = {
          ...live,
          active: true,
          reserved: false,
          status: 'Live',
          accounts: restartAccounts,
          restartAccounts: [],
          segmentBaseline: resetBaseline,
          segmentOrderBaseline: resetOrderBaseline,
          segmentBaselineLocked: true,
          actualGmv: 0,
          actualOrders: 0,
          resumedAt,
          lastResumeLocation: locationCheck.location,
          lastResumeDistanceMeters: locationCheck.distanceMeters,
          segmentStartedAt: resumedAt,
          segmentId: `seg-${Date.now()}-restart`,
          breakStartedAt: '',
          breakUntil: '',
          liveTurnedOff: false,
          gmvResetPending: false,
          gmvUpdatedAt: resumedAt
        };
        state.attendance = state.attendance.map(item => item.id === primaryAttendance.id ? {
          ...item,
          status: 'Live',
          resumedAt,
          lastResumeLocation: locationCheck.location,
          lastResumeDistanceMeters: locationCheck.distanceMeters,
          activeBreak: null,
          breakStartedAt: '',
          breakUntil: '',
          breakHistory: updateLastBreakHistory(item, { resumedAt, restartedFromZero: true })
        } : item);
      }
      const next = writeState(state);
      broadcastState(next, 'live-break-resumed');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      sendJson(res, error.message === 'INVALID_JSON' ? 400 : 500, { ok: false, message: 'Live tidak dapat dilanjutkan.' });
    }
    return;
  }

  if (req.method === 'POST' && requestUrl.pathname === '/api/pic/free-allocation/settings/save') {
    if (!authSession || authSession.role !== 'PIC') {
      sendJson(res, 403, { ok: false, message: 'Hanya PIC yang dapat menyimpan pengaturan alokasi Free.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const requested = body?.settings;
      if (!requested || typeof requested !== 'object' || Array.isArray(requested) || !Array.isArray(requested.items) || !Array.isArray(requested.allocations)) {
        sendJson(res, 400, { ok: false, message: 'Format pengaturan alokasi Free tidak valid.' });
        return;
      }
      if (requested.items.length > 500 || requested.allocations.length > 1000) {
        sendJson(res, 400, { ok: false, message: 'Batas konfigurasi Free terlampaui.' });
        return;
      }
      const itemIds = new Set();
      const itemNames = new Set();
      for (const item of requested.items) {
        const date = String(item?.date || '');
        const name = String(item?.name || '').trim();
        const condition = String(item?.purchaseCondition || '').trim();
        const key = `${date}|${name.toLocaleLowerCase('id-ID')}`;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name || !condition || itemIds.has(String(item?.id || '')) || itemNames.has(key)) {
          sendJson(res, 400, { ok: false, message: 'Nama Free, syarat pembelian, tanggal, dan identitas item harus valid serta unik.' });
          return;
        }
        itemIds.add(String(item.id)); itemNames.add(key);
      }
      const state = readState();
      const allocationKeys = new Set();
      for (const allocation of requested.allocations) {
        const date = String(allocation?.date || '');
        const warehouseName = String(allocation?.warehouseName || '').trim();
        const accountId = String(allocation?.accountId || '').trim();
        const key = `${date}|${warehouseName.toLocaleLowerCase('id-ID')}|${accountId}`;
        const lines = Array.isArray(allocation?.items) ? allocation.items : [];
        const lineIds = new Set();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !warehouseName || !accountId || !state.liveAccounts.some(account => String(account.id) === accountId) || allocationKeys.has(key) || !lines.length) {
          sendJson(res, 400, { ok: false, message: 'Gudang, tanggal, akun channel, dan alokasi wajib valid serta unik.' });
          return;
        }
        for (const line of lines) {
          const itemId = String(line?.freeItemId || '');
          const quantity = Number(line?.quantity);
          if (!itemIds.has(itemId) || !requested.items.some(item => String(item.id) === itemId && String(item.date) === date) || lineIds.has(itemId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000000) {
            sendJson(res, 400, { ok: false, message: 'Jenis Free dan jumlah pcs pada alokasi tidak valid.' });
            return;
          }
          lineIds.add(itemId);
        }
        allocationKeys.add(key);
      }
      state.freeAllocationSettings = {
        ...normalizeFreeAllocationSettings(requested),
        updatedAt: new Date().toISOString(), updatedBy: authSession.name || 'PIC'
      };
      const next = writeState(state);
      broadcastState(next, 'pic-free-allocation-settings-saved');
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      const badRequest = error.message === 'INVALID_JSON' || error.message === 'PAYLOAD_TOO_LARGE';
      sendJson(res, badRequest ? (error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400) : 500, { ok: false, message: error.message === 'PAYLOAD_TOO_LARGE' ? 'Ukuran data gambar terlalu besar.' : 'Pengaturan alokasi Free tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'POST' && ['/api/pic/free-stock/absorption/save', '/api/public/free-stock/absorption/save'].includes(requestUrl.pathname)) {
    const publicFreeStockEntry = requestUrl.pathname === '/api/public/free-stock/absorption/save';
    const publicFreeStockSession = publicFreeStockEntry ? freeStockAccessSession(req) : null;
    if (publicFreeStockEntry ? !publicFreeStockSession : (!authSession || authSession.role !== 'PIC')) {
      sendJson(res, 403, { ok: false, message: publicFreeStockEntry ? 'Masukkan kembali kode akses untuk menyimpan penyerapan.' : 'Hanya PIC yang dapat menyimpan penyerapan stok Free.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const state = readState();
      if (publicFreeStockEntry && (!String(body?.accountId || '').trim() || !state.liveAccounts.some(account => String(account.id) === String(body.accountId)))) {
        sendJson(res, 400, { ok: false, message: 'Pilih gudang dan platform yang tercatat pada alokasi Free.' });
        return;
      }
      const entrySession = publicFreeStockEntry
        ? { principalId: 'shared-free-stock-code', name: String(body?.picName || 'Petugas Gudang').trim() }
        : authSession;
      const result = createFreeStockAbsorption(state, body, entrySession);
      if (result.error) {
        sendJson(res, result.status || 400, { ok: false, message: result.error });
        return;
      }
      const record = result.duplicate || result.record;
      if (!result.duplicate) {
        state.freeStockAbsorptions = [...normalizeFreeStockAbsorptions(state.freeStockAbsorptions), record];
        const next = writeState(state);
        broadcastState(next, 'pic-free-stock-absorption-saved');
        sendJson(res, 200, { ok: true, record, idempotent: false, ...(publicFreeStockEntry ? {} : { state: filterStateForSession(next, authSession) }) });
      } else {
        sendJson(res, 200, { ok: true, record, idempotent: true, ...(publicFreeStockEntry ? {} : { state: filterStateForSession(state, authSession) }) });
      }
    } catch (error) {
      const badRequest = error.message === 'INVALID_JSON' || error.message === 'PAYLOAD_TOO_LARGE';
      sendJson(res, badRequest ? (error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400) : 500, { ok: false, message: error.message === 'PAYLOAD_TOO_LARGE' ? 'Ukuran permintaan penyerapan terlalu besar.' : 'Penyerapan Free tidak dapat disimpan.' });
    }
    return;
  }

  if (req.method === 'PUT' && requestUrl.pathname === '/api/state') {
    if (!authSession) {
      sendJson(res, 401, { ok: false, message: 'Sesi login tidak valid. Silakan login ulang.' });
      return;
    }
    try {
      const body = await parseJsonBody(req);
      const incoming = body?.state;
      const source = String(body?.source || 'unknown');
      if (!incoming || typeof incoming !== 'object') {
        sendJson(res, 400, { ok: false, message: 'Format state tidak valid.' });
        return;
      }
      const current = readState();
      let next;
      if (authSession.role === 'PIC') {
        if (!Array.isArray(incoming.hosts) || !Array.isArray(incoming.schedules) || !Array.isArray(incoming.attendance) || !Array.isArray(incoming.presenceRecords) || !Array.isArray(incoming.absenceRequests) || !Array.isArray(incoming.reportSettings) || !Array.isArray(incoming.liveReports) || !Array.isArray(incoming.platformImports)) {
          sendJson(res, 400, { ok: false, message: 'Data PIC tidak lengkap.' });
          return;
        }
        const { access, ...cleanIncoming } = incoming;
        if(!keepPicAccounts(current,cleanIncoming,body.studioAccountChanges))
          return sendJson(res,409,{
            ok:false,
            message:'Akun berubah atau sedang live. Buka kembali studio.'
          });

        cleanIncoming.security = { ...(cleanIncoming.security || {}), ...(current.security || {}) };
        const incomingCodes = Array.isArray(cleanIncoming.managerAccess?.codes) ? cleanIncoming.managerAccess.codes : [];
        cleanIncoming.managerAccess = {
          codes: current.managerAccess.codes.map(existingCode => {
            const patch = incomingCodes.find(item => String(item?.id || '') === String(existingCode.id));
            if (!patch) return existingCode;
            const requestedCode = String(patch.code || '').trim();
            return normalizeManagerAccess({ codes: [{
              ...existingCode,
              ...patch,
              codeHash: isScryptHash(patch.codeHash) ? patch.codeHash : requestedCode ? hashPicPassword(requestedCode) : existingCode.codeHash,
              codeVault: requestedCode ? encryptHostPassword(requestedCode) : existingCode.codeVault || '',
              ...(TEST_MODE && requestedCode ? { code: requestedCode } : {})
            }], accessLogs: [] }, { codes: [] }).codes[0] || existingCode;
          }).concat(incomingCodes.filter(item => !current.managerAccess.codes.some(existingCode => String(existingCode.id) === String(item?.id || '')) && (item?.code || item?.codeHash)).map(item => normalizeManagerAccess({ codes: [item], accessLogs: [] }, { codes: [] }).codes[0]).filter(Boolean)),
          accessLogs: current.managerAccess.accessLogs
        };
        cleanIncoming.hosts = (Array.isArray(incoming.hosts) ? incoming.hosts : []).map((incomingHost, index) => {
          const existingHost = current.hosts.find(item => item.id === String(incomingHost?.id || ''));
          const requestedPassword = String(incomingHost?.password || '').trim();
          const merged = {
            ...(existingHost || {}),
            ...incomingHost,
            ...(existingHost ? Object.fromEntries(['dailyTarget', 'monthlyTarget', 'dailyHoursTarget', 'monthlyDurationMinutes', 'weekdayTargets', 'dailyTargetPlan', 'targetUpdatedAt', 'targetUpdatedBy']
              .filter(field => existingHost[field] !== undefined)
              .map(field => [field, existingHost[field]])) : {}),
            passwordHash: requestedPassword ? hashPicPassword(requestedPassword) : existingHost?.passwordHash || incomingHost?.passwordHash || '',
            passwordConfigured: Boolean(requestedPassword || existingHost?.passwordHash || incomingHost?.passwordHash)
          };
          delete merged.password;
          return normalizeHostRecord(merged, index);
        });
        // KPI Host hanya dapat diisi Host dan dinilai SPV/Manager melalui endpoint khusus.
        cleanIncoming.kpiSettings = current.kpiSettings;
        cleanIncoming.kpiAssignments = current.kpiAssignments;
        cleanIncoming.kpiSubmissions = current.kpiSubmissions;
        cleanIncoming.picProfiles = current.picProfiles;
        cleanIncoming.picKpiSubmissions = current.picKpiSubmissions;
        cleanIncoming.picAttendance = current.picAttendance;
        cleanIncoming.operationalSettings = current.operationalSettings;
        cleanIncoming.ujrohSettings = current.ujrohSettings;
        cleanIncoming.ujrohHistory = current.ujrohHistory;
        cleanIncoming.accountHealthRecords = current.accountHealthRecords;
        cleanIncoming.storeProductRecords = current.storeProductRecords;
        cleanIncoming.storeRatingRecords = current.storeRatingRecords;
        cleanIncoming.picQrAttendanceSettings = current.picQrAttendanceSettings;
        cleanIncoming.operationalRequests = current.operationalRequests;
        cleanIncoming.campaignEvents = current.campaignEvents;
        cleanIncoming.freeAllocationSettings = current.freeAllocationSettings;
        cleanIncoming.freeStockAbsorptions = current.freeStockAbsorptions;
        cleanIncoming.strategyCalendarAccess = current.strategyCalendarAccess;
        // Kontrol studio hanya boleh berubah melalui endpoint audit PIC agar
        // snapshot browser lama tidak menghapus histori handover/koreksi.
        cleanIncoming.studioControlHistory = current.studioControlHistory;
        /* Pengaturan periode/skor dan catatan pelanggaran memiliki endpoint
           khusus agar snapshot browser lama tidak dapat menghapus perubahan
           PIC terbaru. */
        cleanIncoming.analysisSettings = current.analysisSettings;
        cleanIncoming.analysisViewSettings = current.analysisViewSettings;
        cleanIncoming.performanceSettings = current.performanceSettings;
        cleanIncoming.performanceAssessments = current.performanceAssessments;
        cleanIncoming.hostViolations = current.hostViolations;
        cleanIncoming.liveReportDrafts = current.liveReportDrafts;
        cleanIncoming.hostViolationCategories = current.hostViolationCategories;
        cleanIncoming.notificationSettings = current.notificationSettings;
        cleanIncoming.notificationDismissals = current.notificationDismissals;
        /* PUT PIC dapat memakai snapshot lama ketika Host baru saja mengirim
           report. Sumber report harus tetap gabungan server yang sudah ada,
           lalu dinormalisasi satu kali berdasarkan id/request id. */
        cleanIncoming.liveReports = dedupeReports(current.liveReports);
        cleanIncoming.liveReportLegacyRecovery = current.liveReportLegacyRecovery;
        /* Data operasional Host juga tidak boleh kembali ke snapshot lama PIC.
           Koreksi PIC untuk attendance/report memakai endpoint khusus. */
        cleanIncoming.attendance = current.attendance;
        cleanIncoming.presenceRecords = current.presenceRecords;
        cleanIncoming.absenceRequests = current.absenceRequests;
        next = normalizeState(cleanIncoming);
      } else if (authSession.role === 'Host') {
        next = mergeHostUpdate(current, incoming, authSession.hostId);
      } else {
        sendJson(res, 403, { ok: false, message: 'Akses SPV / Manager bersifat hanya-baca.' });
        return;
      }
      next = writeState(next);
      broadcastState(next, source);
      sendJson(res, 200, { ok: true, state: filterStateForSession(next, authSession) });
    } catch (error) {
      if (error.code === 'STUDIO_OCCUPIED' || error.code === 'MULTIPLE_STUDIOS') sendJson(res, 409, { ok: false, message: error.message });
      else if (error.message === 'PAYLOAD_TOO_LARGE') sendJson(res, 413, { ok: false, message: 'Data terlalu besar.' });
      else if (error.message === 'INVALID_JSON') sendJson(res, 400, { ok: false, message: 'JSON tidak valid.' });
      else {
        console.error('Gagal menyimpan state:', error.message);
        sendJson(res, 500, { ok: false, message: 'Data tidak dapat disimpan.' });
      }
    }
    return;
  }

  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Metode tidak diizinkan.');
    return;
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(requestUrl.pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('URL tidak valid.');
    return;
  }
  const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  const normalizedWebPath = path.posix
    .normalize(`/${relativePath.replace(/\\/g, '/')}`)
    .replace(/^\/+/, '');
  const allowedRootFiles = new Set(['index.html', 'app.js', 'styles.css', 'performance-engine.js', 'analytics-engine.js', 'carryover-engine.js', 'host-target-plan.js', 'freelance-target-engine.js', 'manifest.webmanifest', 'pic-clock.html', 'pic-clock.js', 'pic-clock.css', 'qrcode.min.js', 'modules/kpi-draft-store.js']);
  const allowedAssetExtensions = new Set(['.png', '.jpg', '.jpeg', '.svg', '.ico', '.webp']);
  const isAllowedAsset = normalizedWebPath.startsWith('assets/')
    && allowedAssetExtensions.has(path.posix.extname(normalizedWebPath).toLowerCase());
  const isAllowedCertificate = !ONLINE_ONLY && normalizedWebPath === 'certs/CIOMY-LOCAL-ROOT-CA.cer';
  if (!allowedRootFiles.has(normalizedWebPath) && !isAllowedAsset && !isAllowedCertificate) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Akses file ditolak.');
    return;
  }
  const safePath = path.normalize(normalizedWebPath);
  const filePath = path.join(ROOT, safePath);

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Akses ditolak.');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('File tidak ditemukan.');
    return;
  }
  serveFile(res, filePath);
};

let server;
if (HTTPS_ENABLED) {
  let httpsOptions;
  if (HTTPS_PFX_PATH) {
    if (!fs.existsSync(HTTPS_PFX_PATH)) throw new Error(`File HTTPS PFX tidak ditemukan: ${HTTPS_PFX_PATH}`);
    httpsOptions = { pfx: fs.readFileSync(HTTPS_PFX_PATH), passphrase: HTTPS_PASSPHRASE, minVersion: 'TLSv1.2' };
  } else {
    if (!fs.existsSync(HTTPS_CERT_PATH)) throw new Error(`File HTTPS cert tidak ditemukan: ${HTTPS_CERT_PATH}`);
    if (!fs.existsSync(HTTPS_KEY_PATH)) throw new Error(`File HTTPS key tidak ditemukan: ${HTTPS_KEY_PATH}`);
    httpsOptions = { cert: fs.readFileSync(HTTPS_CERT_PATH), key: fs.readFileSync(HTTPS_KEY_PATH), minVersion: 'TLSv1.2' };
  }
  server = https.createServer(httpsOptions, requestHandler);
} else {
  server = http.createServer(requestHandler);
}

let scheduleReminderBusy = false;
const scheduleReminderIntervalMs = Math.max(500, Number(process.env.CIOMY_REMINDER_INTERVAL_MS) || 60000);
const scheduleReminderTimer = setInterval(async () => {
  if (scheduleReminderBusy) return;
  const state = readState();
  const settings = normalizeScheduleReminderSettings(state.scheduleReminderSettings);
  if (!settings.enabled && !settings.whatsappEnabled) return;
  const clock = jakartaClockParts();
  const emailThreshold = settings.enabled ? Number(settings.sendTime.split(':')[0]) * 60 + Number(settings.sendTime.split(':')[1]) : Infinity;
  const whatsappThreshold = settings.whatsappEnabled ? Number(settings.whatsappSendTime.split(':')[0]) * 60 + Number(settings.whatsappSendTime.split(':')[1]) : Infinity;
  if (clock.minutes < Math.min(emailThreshold, whatsappThreshold)) return;
  scheduleReminderBusy = true;
  try { await sendTomorrowScheduleReminders({ automatic:true, force:false }); }
  catch (error) { console.error('Pengingat jadwal otomatis gagal:', error.message || error); }
  finally { scheduleReminderBusy = false; }
}, scheduleReminderIntervalMs);
scheduleReminderTimer.unref?.();

/* Tidak ada timer takeover. Host berikutnya tetap Menunggu sampai sesi live
   benar-benar ditutup atau handover eksplisit berhasil divalidasi. Jalur
   report/break memanggil autoPromoteWaitingHostForEmptyStudio secara langsung
   ketika kondisi studio sudah kosong. */

const managerCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ticket, record] of sseTickets) {
    if (record.expiresAt <= now) sseTickets.delete(ticket);
  }
  let changed = false;
  let state;
  for (const [token, session] of sessions.entries()) {
    if (session.role !== 'Manager') continue;
    if (now - Number(session.lastSeenAt || session.createdAt || 0) <= 60000) continue;
    state ||= readState();
    const index = state.managerAccess.accessLogs.findIndex(item => item.id === session.accessLogId && item.status === 'Aktif');
    if (index >= 0) {
      const log = state.managerAccess.accessLogs[index];
      const endedAt = log.lastSeenAt || new Date(Number(session.lastSeenAt || now)).toISOString();
      state.managerAccess.accessLogs[index] = {
        ...log,
        logoutAt: endedAt,
        durationSeconds: Math.max(0, Math.floor((new Date(endedAt).getTime() - new Date(log.loginAt).getTime()) / 1000)),
        status: 'Terputus'
      };
      changed = true;
    }
    sessions.delete(token);
  }
  if (changed) {
    const next = writeState(state);
    broadcastState(next, 'manager-access-timeout');
  }
}, 30000);
managerCleanupTimer.unref?.();

let scheduledBackupTimer = null;
if (SCHEDULED_BACKUP_INTERVAL_MS > 0) {
  scheduledBackupTimer = setInterval(() => {
    try {
      backupStateSnapshot(readState(), 'scheduled');
    } catch (error) {
      console.error('Backup database terjadwal gagal:', error.message || error);
    }
  }, SCHEDULED_BACKUP_INTERVAL_MS);
  scheduledBackupTimer.unref?.();
}

server.on('error', (error) => {
  const message = error && error.code === 'EADDRINUSE'
    ? `Port ${PORT} sudah dipakai proses lain. Jalankan 99-STOP-CIOMY.bat lalu coba lagi.`
    : error && error.code === 'EACCES'
      ? `Izin akses ke port ${PORT} ditolak. Jalankan launcher sebagai Administrator.`
      : `Server gagal berjalan: ${error && error.message ? error.message : error}`;
  console.error(message);
  process.exitCode = 1;
});

let shutdownStarted = false;
function stopCiomyProcess(signal) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  try { scheduleReminderTimer && clearInterval(scheduleReminderTimer); } catch {}
  try { managerCleanupTimer && clearInterval(managerCleanupTimer); } catch {}
  try { if (scheduledBackupTimer) clearInterval(scheduledBackupTimer); } catch {}
  try { server.close(); } catch {}
  const finish = async () => {
    let forcedExitTimer;
    try {
      forcedExitTimer = setTimeout(() => process.exit(1), 10000);
      await Promise.race([
        mysqlStateStore.close(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('shutdown timeout')), 9000))
      ]);
    } catch (error) {
      console.error('Database belum selesai flush saat shutdown:', error.message || error);
    } finally {
      if (forcedExitTimer) clearTimeout(forcedExitTimer);
      cleanupTrialRuntime();
      if (signal) console.log(TRIAL_MODE
        ? `Ciomy dihentikan (${signal}). Data trial dibersihkan.`
        : `Ciomy dihentikan (${signal}). State persistent tetap tersimpan di ${DATA_DIR}.`);
      process.exit(0);
    }
  };
  void finish();
}
process.once('SIGINT', () => stopCiomyProcess('SIGINT'));
process.once('SIGTERM', () => stopCiomyProcess('SIGTERM'));
process.once('exit', cleanupTrialRuntime);

async function startCiomyServer() {
  const initialState = readState();
  const localPrivateConfigs = {
    email: readPrivateEmailConfig(),
    whatsapp: readPrivateWhatsAppConfig()
  };
  const persistence = await mysqlStateStore.initialize({
    initialState,
    stateFile: STATE_FILE,
    localStateExistsAtStart: STATE_FILE_EXISTED_AT_BOOT,
    localStateMtimeMs: STATE_FILE_MTIME_AT_BOOT,
    privateConfigs: localPrivateConfigs,
    privateConfigEncryptionKey: MYSQL_CONFIGURATION_REQUESTED ? privateConfigEncryptionKey() : null
  });
  if (persistence.enabled) {
    writePrivateConfigMirror(PRIVATE_EMAIL_CONFIG_FILE, persistence.privateConfigs?.email || {});
    writePrivateConfigMirror(PRIVATE_WHATSAPP_CONFIG_FILE, persistence.privateConfigs?.whatsapp || {});
    console.log('Penyimpanan utama aktif: state dan konfigurasi integrasi sensitif di MySQL. state.json serta kunci enkripsi tetap berada di folder data privat.');
  }
  else console.log('Penyimpanan aktif: state.json privat. Isi variabel DB_* di hPanel untuk mengaktifkan MySQL Hostinger.');

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`\nCiomy Live Dashboard ${APP_VERSION} aktif pada port ${PORT}`);
    if (!ONLINE_ONLY) {
      console.log(`Alamat lokal: ${SERVER_PROTOCOL}://localhost:${PORT}`);
      for (const address of localIPv4Addresses()) console.log(`Alamat jaringan: ${SERVER_PROTOCOL}://${address}:${PORT}`);
    }
    console.log('Jadwal seluruh host pada akun Host dibatasi hanya untuk hari ini dan besok.');
    if (TRIAL_MODE) console.log('Mode trial LAN aktif: data operasional hanya hidup selama server menyala dan di-reset pada start berikutnya.');
    if (SCHEDULED_BACKUP_INTERVAL_MS > 0) console.log(`Backup state terjadwal aktif setiap ${Math.round(SCHEDULED_BACKUP_INTERVAL_MS / 3600000 * 10) / 10} jam di folder backup luar aplikasi.`);
    if (!ONLINE_ONLY && HTTPS_ENABLED) console.log('HTTPS lokal aktif: kamera dan GPS HP dapat digunakan setelah sertifikat lokal dipercaya.\n');
    else if (!ONLINE_ONLY) console.log('Mode HTTP jaringan lokal aktif. Fitur kamera dan GPS memerlukan alamat HTTPS.\n');
  });
}

startCiomyServer().catch(error => {
  console.error(`Ciomy gagal memulai: ${error.message || error}`);
  process.exitCode = 1;
});

function picBusy(s,id){
  return Object.values(s.liveSessions||{}).some(l=>
    (l?.active||l?.reserved||(l?.status==='Istirahat' && Date.parse(l.breakUntil)>Date.now())) &&
    [l.accountId,...(l.selectedAccountIds||[]),
    ...(l.accounts||[]).map(x=>x.accountId||x.id)].some(v=>String(v)===String(id)));
}

function picAccountChange(s,op,b) {
  const fail=(msg,status=400)=>{
    throw Object.assign(Error(msg),{accountStatus:status})
  };

  const rows=s.liveAccounts;
  const id=String(b?.id||'');

  if(op==='create' && id)
    fail('ID baru dibuat server.');

  const old=id && rows.find(x=>String(x.id)===id);

  const fields=[
    'name','platform','studio','status',
    'dailyHoursTarget','monthlyHoursTarget',
    'dailyGmvTarget','monthlyGmvTarget'
  ];

  if(op!=='create'){
    if(!old)
      fail('Akun sudah tidak ada.',404);

    if(fields.some(k=>(old[k]??null)!==(b.expected?.[k]??null)))
      fail('Data berubah. Buka kembali akun ini.',409);

    if(picBusy(s,id) && (
      op==='delete'||
      fields.slice(0,4).some(k=>old[k]!==b.account?.[k])
    ))
      fail('Selesaikan sesi live akun ini dahulu.',409);

    if(op==='delete'){
      rows.splice(rows.indexOf(old),1);
      return id;
    }
  }

  const a=Object.fromEntries(
    fields.map(k=>[k,b?.account?.[k]])
  );

  a.name=typeof a.name==='string'?a.name.trim():'';

  if(!a.name)
    fail('Nama akun wajib diisi.');

  if(rows.some(x=>
    x!==old &&
    x.name.trim().toLowerCase()===a.name.toLowerCase()
  ))
    fail('Nama akun sudah tersedia.',409);

  if(
    !['TikTok','Shopee','Lazada','Lainnya'].includes(a.platform)
    || !['Aktif','Nonaktif'].includes(a.status)
    || typeof a.studio!=='string'
    || (a.studio && a.studio!==old?.studio &&
      !s.studios.some(x=>x.name===a.studio && x.status!=='Nonaktif'))
  )
    fail('Periksa platform, studio dan status.');

  for(const [v,max] of [
    [a.dailyHoursTarget,24],
    [a.monthlyHoursTarget,744]
  ])
    if(v!=null && (!Number.isFinite(v)||v<0||v>max))
      fail('Durasi tidak valid.');

  for(const v of [a.dailyGmvTarget,a.monthlyGmvTarget])
    if(!Number.isSafeInteger(v)||v<0)
      fail('GMV tidak valid.');

  if(op==='create'){
    const key='a-'+crypto.randomUUID();
    rows.push({...a,id:key});
    return key;
  }

  Object.assign(old,a);
  return id;
}

function keepPicAccounts(current,incoming,changes){
  incoming.platformImports=current.platformImports;
  incoming.migrations=current.migrations;

  const moves=new Map();

  if(!Array.isArray(changes??[]))
    return false;

  for(const m of changes||[]){
    const a=current.liveAccounts.find(x=>x.id===m?.id);

    if(!a||moves.has(a.id)||m.from!==(a.studio||'')||picBusy(current,a.id))
      return false;

    if(m.to!=='' && !incoming.studios?.some(x=>x.name===m.to))
      return false;

    moves.set(a.id,m.to);
  }

  incoming.liveAccounts=current.liveAccounts.map(a=>
    moves.has(a.id)?{...a,studio:moves.get(a.id)}:a
  );

  return true;
}
