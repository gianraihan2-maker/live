const APP_VERSION = '__APP_VERSION__';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_REFRESH_WINDOW_MS = 6 * 60 * 60 * 1000;
/* Cloudflare Web Crypto rejects PBKDF2 values above 100,000 iterations.
   Keep Host password writes/login compatible with the online Worker. */
const HOST_PASSWORD_PBKDF2_ITERATIONS = 100000;
const SCREEN_MONITOR_CODE_PBKDF2_ITERATIONS = 100000;
const STATIC_ASSETS = __STATIC_ASSETS__;
const BOOTSTRAP_STATE = __BOOTSTRAP_STATE__;

const UJROH_STATUSES = ['Karyawan', 'Freelance', 'Training'];
const DEFAULT_UJROH_SETTINGS = {
  Karyawan: { basis: 'per_hour', rate: 0 },
  Freelance: { basis: 'per_hour', rate: 15000 },
  Training: { basis: 'per_hour', rate: 0 },
  updatedAt: '',
  updatedBy: 'SPV / Manager'
};

const COLLECTION_ALIASES = {
  '/api/pic/campaign/save': 'campaignEvents',
  '/api/pic/campaign/day-style/save': 'campaignCalendarDays',
  '/api/pic/campaign/conditional/save': 'campaignConditionalItems',
  '/api/pic/strategy-calendar-access/save': 'strategyCalendarAccess',
  '/api/pic/support/catalog/save': 'supportCatalog',
  '/api/support/report/save': 'supportReports',
  '/api/pic/account-health/save': 'accountHealthRecords',
  '/api/pic/store-product/save': 'storeProductRecords',
  '/api/pic/store-rating/save': 'storeRatingRecords',
  '/api/pic/operational-request/save': 'operationalRequests',
  '/api/pic/performance/assessment/save': 'performanceAssessments',
  '/api/pic/host-violation/save': 'hostViolations',
  '/api/pic/host-violation-category/save': 'hostViolationCategories',
  '/api/pic/assets/save': 'assets',
  '/api/pic/cleaning-duty/save': 'cleaningDutySchedules',
  '/api/host/cleaning-duty/report': 'cleaningDutyReports',
  '/api/pic/attendance/upsert': 'picAttendance',
  '/api/pic/live-sop/document/save': 'liveSopDocuments',
  '/api/pic/live-sop/tutorial/save': 'liveTutorialVideos',
  '/api/pic/live-report/create': 'liveReports',
  '/api/pic/live-report/update': 'liveReports',
  '/api/live/report/draft': 'liveReportDrafts',
  '/api/manager/kpi/template/review': 'managerKpiReviews',
  '/api/manager/kpi/template': 'managerKpiTemplates',
  '/api/manager/kpi/review': 'managerKpiReviews',
  '/api/pic/kpi/save': 'picKpis',
  '/api/host/kpi/save': 'hostKpis',
  '/api/pic/asset-loan/submit': 'assetLoans'
};

const DELETE_COLLECTIONS = {
  '/api/pic/campaign/delete': 'campaignEvents',
  '/api/pic/campaign/day-style/delete': 'campaignCalendarDays',
  '/api/pic/campaign/conditional/delete': 'campaignConditionalItems',
  '/api/pic/strategy-calendar-access/delete': 'strategyCalendarAccess',
  '/api/pic/support/catalog/delete': 'supportCatalog',
  '/api/support/report/delete': 'supportReports',
  '/api/pic/account-health/delete': 'accountHealthRecords',
  '/api/pic/store-product/delete': 'storeProductRecords',
  '/api/pic/store-rating/delete': 'storeRatingRecords',
  '/api/pic/operational-request/delete': 'operationalRequests',
  '/api/pic/performance/assessment/delete': 'performanceAssessments',
  '/api/pic/host-violation/delete': 'hostViolations',
  '/api/pic/host-violation-category/delete': 'hostViolationCategories',
  '/api/pic/assets/delete': 'assets',
  '/api/platform-data/delete': 'platformImports',
  '/api/pic/cleaning-duty/delete': 'cleaningDutySchedules',
  '/api/pic/attendance/delete': 'picAttendance',
  '/api/pic/live-sop/document/delete': 'liveSopDocuments',
  '/api/pic/live-sop/tutorial/delete': 'liveTutorialVideos',
  '/api/pic/live-report/delete': 'liveReports',
  '/api/pic/asset-loan/delete': 'assetLoans'
};

const REQUIRED_ARRAYS = [
  'hosts', 'schedules', 'alerts', 'liveAccounts', 'attendance',
  'liveReports', 'queues', 'absences', 'presence', 'absenceRequests', 'campaigns',
  'campaignEvents', 'campaignCalendarDays', 'campaignConditionalItems', 'freeStockAbsorptions', 'supportCatalog', 'supportReports', 'accountHealthRecords',
  'storeProductRecords', 'storeRatingRecords', 'operationalRequests',
  'performanceAssessments', 'hostViolations', 'hostViolationCategories',
  'assets', 'assetLoans', 'assetLoanCodes', 'cleaningDutySchedules',
  'cleaningDutyReports', 'picAttendance', 'liveSopDocuments', 'liveTutorialVideos',
  'liveReportDrafts', 'picKpis', 'hostKpis', 'managerKpiReviews', 'platformImports', 'picProfiles',
  'attendanceUjrohRules', 'ujrohAttendanceAdjustments'
];

const memory = {
  state: null,
  version: 0,
  sessions: new Map()
};

function splitIntegerGmv(value, index, count) {
  const total = Math.max(0, Math.round(Number(value) || 0));
  const slots = Math.max(1, Math.trunc(Number(count) || 1));
  const position = Math.max(0, Math.min(slots - 1, Math.trunc(Number(index) || 0)));
  const base = Math.floor(total / slots);
  return base + (position < total % slots ? 1 : 0);
}

function normalizeWorkerCampaignPromos(value) {
  return (Array.isArray(value) ? value : []).slice(0, 30).map(promo => ({
    name: String(promo?.name || '').trim().slice(0, 200),
    requirements: String(promo?.requirements || '').trim().slice(0, 2200)
  })).filter(promo => promo.name || promo.requirements);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function nowIso() {
  return new Date().toISOString();
}

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

function onlineDatePlusDays(dateString, days) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(dateString || '')) ? new Date(`${dateString}T12:00:00Z`) : new Date();
  date.setUTCDate(date.getUTCDate() + Math.trunc(Number(days) || 0));
  return date.toISOString().slice(0, 10);
}

function onlineDatePlusMonths(dateString, months) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString || ''));
  if (!match) return '';
  const totalMonth = Number(match[1]) * 12 + Number(match[2]) - 1 + Math.trunc(Number(months) || 0);
  const year = Math.floor(totalMonth / 12);
  const month = ((totalMonth % 12) + 12) % 12 + 1;
  const day = Math.min(Number(match[3]), new Date(Date.UTC(year, month, 0)).getUTCDate());
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function randomId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, no-cache, max-age=0, must-revalidate',
      'cdn-cache-control': 'no-store',
      'surrogate-control': 'no-store',
      'pragma': 'no-cache',
      'expires': '0',
      ...extraHeaders
    }
  });
}

function bad(message, status = 400, extra = {}) {
  return json({ ok: false, message, ...extra }, status);
}

const SCREEN_MONITOR_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
function screenMonitorOperationalDate(at = Date.now()) {
  const timestamp = at instanceof Date ? at.getTime() : Number(at);
  if (!Number.isFinite(timestamp)) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(timestamp - 5 * 60 * 60 * 1000)).reduce((result, item) => { if (item.type !== 'literal') result[item.type] = item.value; return result; }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function screenMonitorReportDate(report) {
  const explicitDate = String(report?.date || '').slice(0, 10);
  if ((report?.correctedByPic === true || String(report?.action || '') === 'manual-pic') && /^\d{4}-\d{2}-\d{2}$/.test(explicitDate)) return explicitDate;
  const timestamp = Date.parse(String(report?.createdAt || report?.segmentEndedAt || '').trim());
  if (Number.isFinite(timestamp)) return screenMonitorOperationalDate(timestamp);
  return /^\d{4}-\d{2}-\d{2}$/.test(explicitDate) ? explicitDate : '';
}
function screenBase64UrlBytes(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
async function screenMonitorSignature(payload, secret) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return screenBase64UrlBytes(new Uint8Array(signature));
}
function screenMonitorCredential(state, env) {
  const security = state?.security && typeof state.security === 'object' ? state.security : {};
  if (Object.prototype.hasOwnProperty.call(security, 'screenMonitorAccess')) {
    const managed = security.screenMonitorAccess;
    if (!managed || managed.enabled !== true || !managed.salt || !managed.digest || !managed.revision) return null;
    return { kind: 'managed', salt: String(managed.salt), digest: String(managed.digest), revision: String(managed.revision), iterations: SCREEN_MONITOR_CODE_PBKDF2_ITERATIONS };
  }
  const legacySecret = String(env?.RINGKASAN_LAYAR_ACCESS_CODE || '');
  return legacySecret ? { kind: 'legacy', secret: legacySecret, revision: 'legacy-env' } : null;
}
function screenMonitorCredentialSecret(credential) {
  return credential?.kind === 'managed'
    ? `screen-monitor:${credential.revision}:${credential.salt}:${credential.digest}`
    : String(credential?.secret || '');
}
async function screenMonitorCodeMatches(code, credential) {
  const supplied = String(code || '');
  if (!credential || supplied.length > 256) return false;
  const digest = credential.kind === 'managed'
    ? await (async () => {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(supplied), 'PBKDF2', false, ['deriveBits']);
      const bytes = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(credential.salt), iterations: credential.iterations, hash: 'SHA-256' }, key, 256);
      return new Uint8Array(bytes);
    })()
    : new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(supplied)));
  const expected = credential.kind === 'managed'
    ? Uint8Array.from(credential.digest.match(/.{2}/g) || [], pair => Number.parseInt(pair, 16))
    : new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(credential.secret)));
  let difference = digest.length ^ expected.length;
  for (let index = 0; index < Math.max(digest.length, expected.length); index += 1) difference |= (digest[index] || 0) ^ (expected[index] || 0);
  return difference === 0;
}
async function createScreenMonitorAccessToken(credential) {
  const payload = screenBase64UrlBytes(new TextEncoder().encode(JSON.stringify({ credentialRevision: String(credential?.revision || ''), expiresAt: Date.now() + SCREEN_MONITOR_TOKEN_TTL_MS })));
  return `${payload}.${await screenMonitorSignature(payload, screenMonitorCredentialSecret(credential))}`;
}
async function verifyScreenMonitorAccessToken(token, credential) {
  if (!credential) return false;
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const expected = await screenMonitorSignature(parts[0], screenMonitorCredentialSecret(credential));
  let difference = expected.length ^ parts[1].length;
  const length = Math.max(expected.length, parts[1].length);
  for (let index = 0; index < length; index += 1) difference |= (expected.charCodeAt(index) || 0) ^ (parts[1].charCodeAt(index) || 0);
  if (difference !== 0) return false;
  try {
    const padded = parts[0].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - parts[0].length % 4) % 4);
    const payload = JSON.parse(atob(padded));
    return payload.credentialRevision === String(credential.revision || '')
      && Number(payload.expiresAt) > Date.now();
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
    id: String(report?.id || ''), date: String(report?.date || ''), createdAt: String(report?.createdAt || ''), segmentEndedAt: String(report?.segmentEndedAt || ''),
    correctedByPic: report?.correctedByPic === true, action: String(report?.action || ''), status: String(report?.status || ''),
    validationStatus: String(report?.validationStatus || ''), approvalStatus: String(report?.approvalStatus || ''), hostId: String(report?.hostId || ''),
    hostIds: Array.isArray(report?.hostIds) ? report.hostIds.map(String) : [], sharedHostIds: Array.isArray(report?.sharedHostIds) ? report.sharedHostIds.map(String) : [],
    hostName: String(report?.hostName || ''), specialTalentName: String(report?.specialTalentName || ''), reportType: String(report?.reportType || ''),
    hostCategory: String(report?.hostCategory || ''), fromStudio: String(report?.fromStudio || ''), toStudio: String(report?.toStudio || ''), studio: String(report?.studio || ''),
    hostContributionGmv: hostSummaryReportGmv(report)
  });
  const liveReports = (Array.isArray(state?.liveReports) ? state.liveReports : []).filter(report => {
    const date = screenMonitorReportDate(report);
    return date && date.startsWith(month) && date <= operationalDate;
  }).map(reportProjection);
  return {
    hosts: (Array.isArray(state?.hosts) ? state.hosts : []).map(host => ({ id: String(host?.id || ''), name: String(host?.name || ''), employment: String(host?.employment || ''), accountStatus: String(host?.accountStatus || 'Aktif'), profilePhoto: String(host?.profilePhoto || '') })),
    studios: (Array.isArray(state?.studios) ? state.studios : []).map(studio => ({ id: String(studio?.id || ''), name: String(studio?.name || ''), status: String(studio?.status || 'Aktif') })),
    schedules: (Array.isArray(state?.schedules) ? state.schedules : []).filter(row => String(row?.date || '').slice(0, 10) === operationalDate).map(row => ({ date: String(row?.date || ''), studio: String(row?.studio || ''), start: String(row?.start || ''), hostId: String(row?.hostId || ''), hostIds: Array.isArray(row?.hostIds) ? row.hostIds.map(String) : [] })),
    liveSessions: Object.fromEntries(Object.entries(state?.liveSessions || {}).map(([studio, live]) => [String(studio), { active: live?.active === true, reserved: live?.reserved === true, status: String(live?.status || ''), hostId: String(live?.hostId || ''), hostIds: liveAssignedHostIds(live).map(String) }])),
    liveReports,
    cleaningDutySchedules: (Array.isArray(state?.cleaningDutySchedules) ? state.cleaningDutySchedules : []).filter(row => String(row?.date || '').slice(0, 10) === operationalDate).map(row => ({ date: String(row?.date || ''), studio: String(row?.studio || ''), start: String(row?.start || ''), startTime: String(row?.startTime || ''), end: String(row?.end || ''), endTime: String(row?.endTime || ''), hostId: String(row?.hostId || ''), hostIds: Array.isArray(row?.hostIds) ? row.hostIds.map(String) : [] }))
  };
}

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
    return { id: String(rule?.id || `ujroh-rule-${index + 1}`), scopeType, categoryValue: String(rule?.categoryValue || ''), hostId: String(rule?.hostId || ''), effectiveFrom, config: normalizeAttendanceUjrohConfig(rule?.config), updatedAt: String(rule?.updatedAt || ''), updatedBy: String(rule?.updatedBy || 'PIC'), revisions: Array.isArray(rule?.revisions) ? rule.revisions : [] };
  }).filter(rule => rule && (rule.scopeType !== 'category' || rule.categoryValue) && (rule.scopeType !== 'host' || rule.hostId));
}
function normalizeUjrohAttendanceAdjustments(value) {
  return (Array.isArray(value) ? value : []).map((item, index) => {
    const date = validUjrohDate(item?.date) ? String(item.date) : '';
    if (!date || !String(item?.hostId || '')) return null;
    const clock = key => validUjrohClock(item?.[key]) ? String(item[key]) : '';
    const actualLiveMinutes = item?.actualLiveMinutes == null || item?.actualLiveMinutes === '' ? null : Math.min(1440, Math.max(0, Math.trunc(Number(item.actualLiveMinutes) || 0)));
    return { id: String(item?.id || `ujroh-attendance-${item.hostId}-${date}-${index + 1}`), hostId: String(item.hostId), date, status: item?.status === 'absent' ? 'absent' : 'active', isHoliday: item?.isHoliday === true, startTime: clock('startTime'), endTime: clock('endTime'), breakStartTime: clock('breakStartTime'), breakEndTime: clock('breakEndTime'), actualLiveMinutes, note: String(item?.note || '').slice(0, 500), updatedAt: String(item?.updatedAt || ''), updatedBy: String(item?.updatedBy || 'PIC'), auditHistory: Array.isArray(item?.auditHistory) ? item.auditHistory : [] };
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
  return (Array.isArray(value) ? value : []).map((entry, index) => {
    const month = /^\d{4}-\d{2}$/.test(String(entry?.month || '')) ? String(entry.month) : '';
    if (!month) return null;
    const rows = (Array.isArray(entry?.rows) ? entry.rows : []).map(row => ({
      hostId: String(row?.hostId || ''), hostName: String(row?.hostName || 'Host'),
      employment: UJROH_STATUSES.includes(row?.employment) ? row.employment : 'Karyawan',
      attendanceDays: Math.max(0, Math.trunc(Number(row?.attendanceDays) || 0)),
      sessions: Math.max(0, Math.trunc(Number(row?.sessions) || 0)),
      actualLiveMinutes: Math.max(0, Math.round(Number(row?.actualLiveMinutes) || 0)),
      actualLiveHours: Math.max(0, Number(row?.actualLiveHours) || 0),
      basis: row?.basis === 'per_day' ? 'per_day' : 'per_hour',
      rate: normalizeUjrohRate(row?.rate), amount: Math.max(0, Math.round(Number(row?.amount) || 0))
    })).filter(row => row.hostId);
    return {
      id: String(entry?.id || `ujroh-${month}-${index + 1}`), month,
      calculatedAt: String(entry?.calculatedAt || ''), settings: normalizeUjrohSettings(entry?.settings), rows,
      totalAmount: Math.max(0, Math.round(Number(entry?.totalAmount) || rows.reduce((sum, row) => sum + row.amount, 0))),
      totalMinutes: Math.max(0, Math.round(Number(entry?.totalMinutes) || rows.reduce((sum, row) => sum + row.actualLiveMinutes, 0))),
      totalHours: Math.max(0, Number(entry?.totalHours) || rows.reduce((sum, row) => sum + row.actualLiveMinutes, 0) / 60),
      totalAttendanceDays: Math.max(0, Math.trunc(Number(entry?.totalAttendanceDays) || rows.reduce((sum, row) => sum + row.attendanceDays, 0)))
    };
  }).filter(Boolean).sort((a, b) => String(b.month).localeCompare(String(a.month))).slice(0, 60);
}

function onlineJakartaDateFromIso(value) {
  const parsed = new Date(value || '');
  if (!Number.isFinite(parsed.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(parsed).reduce((acc, item) => { if (item.type !== 'literal') acc[item.type] = item.value; return acc; }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function onlineUjrohAttendanceDate(attendance) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(attendance?.date || ''))
    ? String(attendance.date) : onlineJakartaDateFromIso(attendance?.liveStartedAt || attendance?.createdAt || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
}

function onlineUjrohAttendanceMinutes(attendance, reference = Date.now()) {
  if (attendance?.actualLiveMinutesOverride !== '' && attendance?.actualLiveMinutesOverride != null && Number.isFinite(Number(attendance.actualLiveMinutesOverride))) {
    return Math.max(0, Math.round(Number(attendance.actualLiveMinutesOverride) || 0));
  }
  if (!attendance?.liveStartedAt) return 0;
  const start = new Date(attendance.liveStartedAt).getTime();
  const end = new Date(attendance.liveEndedAt || reference).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  const breaks = (Array.isArray(attendance.breakHistory) ? attendance.breakHistory : []).reduce((sum, item) => {
    const breakStart = new Date(item?.startedAt || 0).getTime();
    const breakEnd = new Date(item?.resumedAt || item?.endedAt || reference).getTime();
    return Number.isFinite(breakStart) && breakStart > 0 && Number.isFinite(breakEnd) && breakEnd >= breakStart
      ? sum + Math.floor((breakEnd - breakStart) / 60000) : sum;
  }, 0);
  return Math.max(0, Math.floor((end - start) / 60000) - breaks);
}

function calculateUjrohMonth(state, month, settings, reference = Date.now()) {
  const normalizedSettings = normalizeUjrohSettings(settings);
  const aggregates = new Map();
  for (const host of Array.isArray(state?.hosts) ? state.hosts : []) {
    if (host?.accountStatus === 'Nonaktif') continue;
    aggregates.set(String(host.id), { hostId: String(host.id), hostName: String(host.name || 'Host'), employment: UJROH_STATUSES.includes(host.employment) ? host.employment : 'Karyawan', dates: new Set(), sessions: 0, minutes: 0 });
  }
  for (const attendance of Array.isArray(state?.attendance) ? state.attendance : []) {
    const date = onlineUjrohAttendanceDate(attendance);
    if (!date || date.slice(0, 7) !== month || attendance?.attendanceConfirmed === false || ['Dibatalkan', 'Sakit', 'Ijin', 'Tidak Hadir', 'Tidak hadir'].includes(String(attendance?.status || ''))) continue;
    const minutes = onlineUjrohAttendanceMinutes(attendance, reference);
    if (minutes <= 0) continue;
    const ids = [...new Set([...(Array.isArray(attendance.hostIds) ? attendance.hostIds : []), attendance.hostId].map(value => String(value || '').trim()).filter(Boolean))];
    for (const hostId of ids) {
      const host = (state.hosts || []).find(item => String(item.id) === hostId && item.accountStatus !== 'Nonaktif');
      if (!host) continue;
      const row = aggregates.get(hostId) || { hostId, hostName: String(host.name || 'Host'), employment: UJROH_STATUSES.includes(host.employment) ? host.employment : 'Karyawan', dates: new Set(), sessions: 0, minutes: 0 };
      row.dates.add(date); row.sessions += 1; row.minutes += minutes; aggregates.set(hostId, row);
    }
  }
  const rows = [...aggregates.values()].map(row => {
    const setting = normalizedSettings[row.employment] || DEFAULT_UJROH_SETTINGS.Karyawan;
    const attendanceDays = row.dates.size;
    const hours = row.minutes / 60;
    return { hostId: row.hostId, hostName: row.hostName, employment: row.employment, attendanceDays, sessions: row.sessions, actualLiveMinutes: row.minutes, actualLiveHours: hours, basis: setting.basis, rate: setting.rate, amount: Math.max(0, Math.round((setting.basis === 'per_day' ? attendanceDays : hours) * setting.rate)) };
  }).sort((a, b) => a.hostName.localeCompare(b.hostName, 'id'));
  return { id: `ujroh-${month}`, month, calculatedAt: nowIso(), settings: normalizedSettings, rows, totalAmount: rows.reduce((sum, row) => sum + row.amount, 0), totalMinutes: rows.reduce((sum, row) => sum + row.actualLiveMinutes, 0), totalHours: rows.reduce((sum, row) => sum + row.actualLiveHours, 0), totalAttendanceDays: rows.reduce((sum, row) => sum + row.attendanceDays, 0) };
}

function refreshUjrohHistory(state) {
  const currentMonth = today().slice(0, 7);
  const previous = normalizeUjrohHistory(state?.ujrohHistory);
  const previousByMonth = new Map(previous.map(entry => [entry.month, entry]));
  const months = new Set([currentMonth]);
  if (/^\d{4}-\d{2}$/.test(String(state?.targets?.month || ''))) months.add(String(state.targets.month));
  previous.forEach(entry => months.add(entry.month));
  (state.attendance || []).forEach(attendance => { const date = onlineUjrohAttendanceDate(attendance); if (date) months.add(date.slice(0, 7)); });
  return [...months].sort((a, b) => b.localeCompare(a)).slice(0, 60).map(month => {
    const old = previousByMonth.get(month);
    const settings = month === currentMonth ? normalizeUjrohSettings(state.ujrohSettings) : normalizeUjrohSettings(old?.settings || state.ujrohSettings);
    const calculated = calculateUjrohMonth(state, month, settings);
    return { ...calculated, calculatedAt: month === currentMonth ? calculated.calculatedAt : (old?.calculatedAt || calculated.calculatedAt) };
  });
}

function canonicalPlatformName(value) {
  const aliases = { tiktok: 'TikTok', shopee: 'Shopee', shope: 'Shopee', shoppe: 'Shopee', shoppee: 'Shopee', shoope: 'Shopee', lazada: 'Lazada' };
  const text = String(value || '').trim();
  const exact = aliases[text.toLowerCase().replace(/[^a-z]/g, '')];
  if (exact) return exact;
  const match = /(?<![a-z])(?:tik[\s-]*tok|shopp?e{1,2}|shoope|lazada)(?![a-z])/i.exec(text);
  return match ? aliases[match[0].toLowerCase().replace(/[^a-z]/g, '')] || '' : '';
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
  return { ...source, accountId: String(canonical.id), accountName: String(canonical.name || source.accountName || source.name || 'Akun Live'), platform: String(canonical.platform || source.platform || 'Lainnya') };
}

function normalizeReportAccountReferences(report, index) {
  const source = report && typeof report === 'object' ? report : {};
  const normalizedIdentity = (source.accountId || source.accountName || source.liveAccountId || source.liveAccountName)
    ? canonicalLiveAccountReference({ accountId: source.accountId || source.liveAccountId, accountName: source.accountName || source.liveAccountName, platform: source.platform || source.platformName }, index, source.fromStudio)
    : {};
  const normalized = {
    ...source,
    ...(Array.isArray(source.accountReports) ? { accountReports: source.accountReports.map(item => canonicalLiveAccountReference(item, index, source.fromStudio)) } : {}),
    ...(normalizedIdentity.accountId ? { accountId: normalizedIdentity.accountId, accountName: normalizedIdentity.accountName, platform: normalizedIdentity.platform } : {})
  };
  if (!isSpecialTalentReportRecord(source)) return normalized;
  const specialName = normalizeSpecialTalentName(source.specialTalentName || source.hostName);
  const existingId = String(source.hostId || source.hostIds?.[0] || '').trim();
  const specialId = existingId.startsWith('special-talent:') ? existingId : specialTalentHostId(specialName);
  return { ...normalized, reportType: 'special-talent', hostCategory: 'special-talent', specialTalentName: specialName, hostId: specialId, hostName: specialName || source.hostName || 'Host Special Talent', hostIds: [specialId], sharedHostIds: [], scheduleType: 'individual', assignmentType: 'individual', isTeamSchedule: false, reportDelegateHostId: '' };
}

function normalizeLiveSessionAccountReferences(live, index, studioName = '') {
  const source = live && typeof live === 'object' ? live : {};
  const accounts = (Array.isArray(source.accounts) ? source.accounts : []).map(account => {
    const accountId = String(account?.accountId || account?.id || '');
    return { ...canonicalLiveAccountReference(account, index, studioName), accountId };
  });
  if (!accounts.length) return source;
  return { ...source, accounts, accountId: accounts[0].accountId, accountName: accounts.map(item => item.accountName).filter(Boolean).join(', '), platform: [...new Set(accounts.map(item => item.platform).filter(Boolean))].join(', ') };
}

function normalizeAttendanceAccountReferences(attendance, index) {
  const source = attendance && typeof attendance === 'object' ? attendance : {};
  const ids = Array.isArray(source.selectedAccountIds) ? source.selectedAccountIds.map(value => String(value || '').trim()).filter(Boolean) : [];
  if (!ids.length || ids.some(id=>!index.byId.has(id))) return source;
  const accounts = ids.map(id => canonicalLiveAccountReference({ accountId: id }, index)).filter(item => item.accountId);
  if (!accounts.length) return source;
  return { ...source, accountName: accounts.map(item => item.accountName).filter(Boolean).join(', '), platform: [...new Set(accounts.map(item => item.platform).filter(Boolean))].join(', ') };
}

const MAINTENANCE_SECTION_IDS = Object.freeze({
  Host: ['overview', 'schedule', 'strategy-calendar', 'attendance', 'my-attendance', 'cleaning-duty', 'support-host', 'live-sop', 'kpi', 'performance', 'profile'],
  Manager: ['overview', 'target-achievement', 'operations', 'payments', 'hosts', 'kpi-host', 'kpi-pic', 'operational-requests', 'support-host', 'campaign-calendar', 'targets', 'attendance-downloads', 'analysis', 'platform-data', 'activity']
});

function normalizeMaintenanceLocks(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.fromEntries(Object.entries(MAINTENANCE_SECTION_IDS).map(([role, ids]) => {
    const roleSource = source[role] && typeof source[role] === 'object' && !Array.isArray(source[role]) ? source[role] : {};
    const locks = {};
    ids.forEach(id => {
      const entry = roleSource[id];
      if (entry === true || entry?.locked === true) locks[id] = { locked: true, updatedAt: String(entry?.updatedAt || ''), updatedBy: String(entry?.updatedBy || 'PIC') };
    });
    return [role, locks];
  }));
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
    items: (Array.isArray(source.items) ? source.items : []).slice(0, 500).map((item, index) => ({ id: String(item?.id || `free-item-${index + 1}`).slice(0, 120), date: validDate(item?.date) ? String(item.date) : '', name: String(item?.name || '').trim().slice(0, 160), purchaseCondition: String(item?.purchaseCondition || '').trim().slice(0, 500), noMultiple: item?.noMultiple === true, active: item?.active !== false, image: imageValue(item?.image) })).filter(item => item.date && item.name),
    allocations: (Array.isArray(source.allocations) ? source.allocations : []).slice(0, 1000).map((allocation, index) => ({ id: String(allocation?.id || `free-allocation-${index + 1}`).slice(0, 120), date: validDate(allocation?.date) ? String(allocation.date) : '', warehouseName: String(allocation?.warehouseName || '').trim().slice(0, 160), accountId: String(allocation?.accountId || '').trim().slice(0, 160), channel: String(allocation?.channel || '').trim().slice(0, 180), platform: String(allocation?.platform || '').trim().slice(0, 80), items: (Array.isArray(allocation?.items) ? allocation.items : []).slice(0, 100).map(row => ({ freeItemId: String(row?.freeItemId || '').slice(0, 120), quantity: Math.max(1, Math.min(1000000, Math.trunc(Number(row?.quantity) || 1))) })).filter(row => row.freeItemId) })).filter(allocation => allocation.date && allocation.warehouseName && allocation.accountId),
    updatedAt: String(source.updatedAt || '').slice(0, 40), updatedBy: String(source.updatedBy || '').trim().slice(0, 160)
  };
}

function normalizeFreeStockAbsorption(value, index = 0) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const date = String(source.date || '');
  const timestamp = Date.parse(`${date}T00:00:00.000Z`);
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date;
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
    date: validDate ? date : '',
    campaignIds: [...new Set((Array.isArray(source.campaignIds) ? source.campaignIds : []).map(item => String(item || '').trim().slice(0, 120)).filter(Boolean))].slice(0, 50),
    campaignName: String(source.campaignName || '').trim().slice(0, 1000),
    campaignStatus: String(source.campaignStatus || '').trim().slice(0, 80),
    warehouseName: String(source.warehouseName || '').trim().slice(0, 160),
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
    if (!freeItemId || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000000 || seen.has(freeItemId)) return { error: 'Jumlah terserap harus bilangan bulat positif, maksimal 1.000.000 pcs, tanpa baris produk ganda.' };
    seen.add(freeItemId);
    items.push({ freeItemId, quantity });
  }
  items.sort((a, b) => a.freeItemId.localeCompare(b.freeItemId));
  return { date, warehouseName, picName, idempotencyKey, items, requestFingerprint: JSON.stringify({ date, warehouseName: warehouseName.toLocaleLowerCase('id-ID'), picName, items }) };
}

function createFreeStockAbsorption(state, body, session) {
  const request = freeStockRequestParts(body);
  if (request.error) return request;
  const previousRows = normalizeFreeStockAbsorptions(state.freeStockAbsorptions);
  const previousRequest = previousRows.find(row => row.idempotencyKey === request.idempotencyKey);
  if (previousRequest) return previousRequest.requestFingerprint === request.requestFingerprint
    ? { duplicate: previousRequest }
    : { error: 'Kunci permintaan ini sudah dipakai untuk penyerapan yang berbeda.', status: 409 };
  const campaigns = (Array.isArray(state.campaignEvents) ? state.campaignEvents : [])
    .filter(item => String(item?.date || '') === request.date && String(item?.title || '').trim())
    .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.title || '').localeCompare(String(b.title || '')));
  if (!campaigns.length) return { error: 'Campaign belum tersedia pada tanggal yang dipilih. Periksa kembali tanggal campaign di Pengaturan Alokasi Free.' };
  const campaignName = [...new Set(campaigns.map(item => String(item.title || '').trim()).filter(Boolean))].join(' · ');
  const campaignStatuses = [...new Set(campaigns.map(item => String(item.status || '').trim()).filter(Boolean))];
  const settings = normalizeFreeAllocationSettings(state.freeAllocationSettings);
  const itemById = new Map(settings.items.filter(item => item.date === request.date && item.active !== false).map(item => [item.id, item]));
  const matchingAllocations = settings.allocations.filter(item => item.date === request.date && item.warehouseName.toLocaleLowerCase('id-ID') === request.warehouseName.toLocaleLowerCase('id-ID'));
  if (!matchingAllocations.length) return { error: 'Belum ada alokasi Free untuk gudang dan tanggal ini.' };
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
    const alreadyAbsorbed = previousRows.filter(row => row.date === request.date && row.warehouseName.toLocaleLowerCase('id-ID') === request.warehouseName.toLocaleLowerCase('id-ID') && row.status !== 'Dibatalkan')
      .reduce((sum, row) => sum + row.items.filter(line => line.freeItemId === requestItem.freeItemId).reduce((lineSum, line) => lineSum + line.quantity, 0), 0);
    const remaining = allocation.quantity - alreadyAbsorbed;
    if (requestItem.quantity > remaining) return { error: `${allocation.item.name}: jumlah terserap melebihi sisa alokasi (${Math.max(0, remaining).toLocaleString('id-ID')} pcs).`, status: 409 };
    savedItems.push({ freeItemId: requestItem.freeItemId, freeName: allocation.item.name, quantity: requestItem.quantity, allocationIds: [...new Set(allocation.allocationIds)], channels: [...new Set(allocation.channels)] });
  }
  return { record: normalizeFreeStockAbsorption({
    id: randomId('free-stock-absorption'), idempotencyKey: request.idempotencyKey, requestFingerprint: request.requestFingerprint,
    date: request.date, campaignIds: campaigns.map(item => item.id).filter(Boolean), campaignName,
    campaignStatus: campaignStatuses.join(' · '),
    warehouseName: matchingAllocations[0].warehouseName, picName: request.picName, items: savedItems,
    status: 'Berhasil', createdAt: nowIso(), createdByPicId: String(session?.principalId || ''), createdByPicName: String(session?.name || 'PIC')
  }) };
}

function workerGmvAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  const digits = String(value ?? '').replace(/[^0-9-]/g, '');
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function calculateWorkerStudioGmvTargets(liveAccounts, studios) {
  const rows = (Array.isArray(studios) ? studios : []).map(studio => {
    const accounts = (Array.isArray(liveAccounts) ? liveAccounts : []).filter(account => String(account?.studio || '') === String(studio?.name || ''));
    return {
      name: String(studio?.name || 'Studio'),
      accountCount: accounts.length,
      daily: accounts.reduce((sum, account) => sum + workerGmvAmount(account?.dailyGmvTarget), 0),
      monthly: accounts.reduce((sum, account) => sum + workerGmvAmount(account?.monthlyGmvTarget), 0)
    };
  });
  return { studios: rows, daily: rows.reduce((sum, studio) => sum + studio.daily, 0), monthly: rows.reduce((sum, studio) => sum + studio.monthly, 0) };
}

function normalizeState(input) {
  const state = input && typeof input === 'object' ? clone(input) : {};
  if (!Array.isArray(state.liveTutorialVideos) && Array.isArray(state.liveSopTutorials)) state.liveTutorialVideos = state.liveSopTutorials;
  delete state.liveSopTutorials;
  for (const key of REQUIRED_ARRAYS) {
    if (!Array.isArray(state[key])) state[key] = [];
  }
  state.liveAccounts = state.liveAccounts.map(account => ({
    ...account,
    dailyGmvTarget: workerGmvAmount(account?.dailyGmvTarget),
    monthlyGmvTarget: workerGmvAmount(account?.monthlyGmvTarget)
  }));
  state.freeAllocationSettings = normalizeFreeAllocationSettings(state.freeAllocationSettings);
  state.freeStockAbsorptions = normalizeFreeStockAbsorptions(state.freeStockAbsorptions);
  const reportRecovery = state.liveReportLegacyRecovery && typeof state.liveReportLegacyRecovery === 'object' ? state.liveReportLegacyRecovery : {};
  state.liveReportLegacyRecovery = {
    completedAt: String(reportRecovery.completedAt || ''),
    restoredCount: Math.max(0, Math.trunc(Number(reportRecovery.restoredCount) || 0)),
    skippedCount: Math.max(0, Math.trunc(Number(reportRecovery.skippedCount) || 0))
  };
  const liveAccountIdentity = canonicalLiveAccountIndex(state.liveAccounts);
  state.maintenanceLocks = normalizeMaintenanceLocks(state.maintenanceLocks);
  if (!state.targets || typeof state.targets !== 'object' || Array.isArray(state.targets)) {
    state.targets = { month: today().slice(0, 7), globalMonthly: 0, companyMonthly: 0, teamMonthly: 0, globalDaily: 0 };
  }
  state.targets.hostTargetMode = state.targets.hostTargetMode === 'automatic' ? 'automatic' : 'manual';
  state.targets.freelanceAutoSettings = normalizeWorkerFreelanceTargetSettings(state.targets.freelanceAutoSettings);
  /* The online client stores sessions by studio name.  Older bootstrap
     snapshots used an array, so normalize both shapes before any endpoint
     reads/writes a session.  Losing this conversion turns a valid Host
     check-in into a UI-only action because `liveSessions[studio]` is never
     persisted. */
  if (!state.liveSessions || typeof state.liveSessions !== 'object') state.liveSessions = {};
  if (Array.isArray(state.liveSessions)) {
    state.liveSessions = Object.fromEntries(state.liveSessions
      .filter(row => row && typeof row === 'object')
      .map(row => [String(row.studio || row.name || ''), row])
      .filter(([name]) => name));
  }
  if (!Array.isArray(state.presenceRecords)) {
    state.presenceRecords = Array.isArray(state.presence) ? clone(state.presence) : [];
  }
  if (!Array.isArray(state.presence)) state.presence = clone(state.presenceRecords);
  if (!Array.isArray(state.absenceRequests)) {
    state.absenceRequests = Array.isArray(state.absences) ? clone(state.absences) : [];
  }
  if (!Array.isArray(state.absences)) state.absences = clone(state.absenceRequests);
  if (!Array.isArray(state.studios)) {
    const names = [...new Set(Object.keys(state.liveSessions || {}).filter(Boolean))];
    state.studios = (names.length ? names : ['Studio 1', 'Studio 2']).map((name, index) => ({
      id: `studio-${index + 1}`,
      name,
      status: 'Aktif',
      dailyHoursTarget: Number(state.operationalSettings?.dailyStudioHoursTarget) || 23
    }));
  }
  if (!state.handoverQueues || typeof state.handoverQueues !== 'object' || Array.isArray(state.handoverQueues)) state.handoverQueues = {};
  if (!state.returnRequests || typeof state.returnRequests !== 'object' || Array.isArray(state.returnRequests)) state.returnRequests = {};
  if (!Array.isArray(state.handoverHistory)) state.handoverHistory = [];
  for (const studio of state.studios) {
    const name = String(studio?.name || '').trim();
    if (name) {
      if (!Array.isArray(state.handoverQueues[name])) state.handoverQueues[name] = [];
      if (!Object.prototype.hasOwnProperty.call(state.returnRequests, name)) state.returnRequests[name] = null;
    }
  }
  if (!state.settings || typeof state.settings !== 'object') state.settings = {};
  const operationalSettings = state.operationalSettings && typeof state.operationalSettings === 'object' ? state.operationalSettings : {};
  state.operationalSettings = {
    ...operationalSettings,
    dailyStudioHoursTarget: Math.min(24, Math.max(1, Number(operationalSettings.dailyStudioHoursTarget) || 23)),
    officeRadiusMeters: Math.min(500, Math.max(50, Number(operationalSettings.officeRadiusMeters) || 150)),
    updatedAt: String(operationalSettings.updatedAt || ''),
    updatedBy: String(operationalSettings.updatedBy || 'PIC')
  };
  state.ujrohSettings = normalizeUjrohSettings(state.ujrohSettings);
  state.ujrohHistory = refreshUjrohHistory(state);
  state.attendanceUjrohRules = normalizeAttendanceUjrohRules(state.attendanceUjrohRules);
  state.ujrohAttendanceAdjustments = normalizeUjrohAttendanceAdjustments(state.ujrohAttendanceAdjustments);
  if (!state.managerAccess || typeof state.managerAccess !== 'object') state.managerAccess = { codes: [], accessLogs: [] };
  if (!Array.isArray(state.managerAccess.codes)) state.managerAccess.codes = [];
  if (!Array.isArray(state.managerAccess.accessLogs)) state.managerAccess.accessLogs = [];
  if (!state.managerAccess.codes.length) {
    state.managerAccess.codes.push({
      id: 'manager-online-default',
      managerId: 'manager-online',
      managerName: 'SPV / Manager',
      label: 'SPV / Manager',
      code: 'CIOMY-MANAGER-2026',
      secretHint: '••••26',
      hasSecret: true,
      status: 'Aktif',
      usageCount: 0,
      createdAt: nowIso(),
      updatedAt: nowIso()
    });
  }
  if (!state.strategyCalendarAccess || typeof state.strategyCalendarAccess !== 'object') {
    state.strategyCalendarAccess = { codes: [], ...state.strategyCalendarAccess };
  }
  if (!Array.isArray(state.strategyCalendarAccess.codes)) state.strategyCalendarAccess.codes = [];
  if (!state.version) state.version = 1;
  state.appVersion = APP_VERSION;
  if (!state.picProfiles.length) {
    state.picProfiles.push({
      id: 'pic-gian-zit',
      name: 'Gian Raihan Firdaus',
      username: 'gianzitpic27',
      email: '',
      status: 'Aktif',
      role: 'pic',
      passwordSecret: 'pic1234',
      passwordConfigured: true,
      createdAt: nowIso(),
      updatedAt: nowIso()
    });
  }
  const pic = state.picProfiles[0];
  if (!pic.username || pic.username === 'gian') pic.username = 'gianzitpic27';
  if (!pic.passwordSecret && !pic.passwordHash) pic.passwordSecret = 'pic1234';
  if (!pic.role) pic.role = 'pic';
  if (!pic.status) pic.status = 'Aktif';
  state.liveReports = state.liveReports.map(report => normalizeReportAccountReferences(report, liveAccountIdentity));
  state.attendance = state.attendance.map(item => normalizeAttendanceAccountReferences(item, liveAccountIdentity));
  state.liveSessions = Object.fromEntries(Object.entries(state.liveSessions || {}).map(([studio, live]) => [studio, normalizeLiveSessionAccountReferences(live, liveAccountIdentity, studio)]));
  const accountGmvTargets = calculateWorkerStudioGmvTargets(state.liveAccounts, state.studios);
  const currentTargets = state.targets || {};
  state.targets = {
    ...currentTargets,
    companyMonthly: accountGmvTargets.monthly,
    globalMonthly: accountGmvTargets.monthly,
    companyWeekly: accountGmvTargets.daily * 7,
    globalDaily: accountGmvTargets.daily,
    teamMonthly: Math.min(accountGmvTargets.monthly, workerGmvAmount(currentTargets.teamMonthly))
  };
  return state;
}

function publicState(input) {
  const state = normalizeState(input);
  const scrub = (value, parentKey = '') => {
    if (Array.isArray(value)) return value.map(scrub);
    if (!value || typeof value !== 'object') return value;
    const result = {};
    for (const [key, entry] of Object.entries(value)) {
      if (/passwordsecret|passwordhash|passwordvault|plainpassword|cloudpassword|temporarypassword|newpassword|passwordconfirm|^password$|smtp|resend_api_key|access_token/i.test(key)) continue;
      if (String(key).toLowerCase() === 'screenmonitoraccess') continue;
      if (String(parentKey).toLowerCase() === 'emailverification' && String(key).toLowerCase() === 'code') continue;
      result[key] = scrub(entry, key);
    }
    return result;
  };
  const result = scrub(state);
  delete result.liveReportLegacyRecovery;
  for (const profile of result.picProfiles || []) {
    const verification = profile.emailVerification;
    const expiresAt = verification?.expiresAt ? new Date(verification.expiresAt).getTime() : 0;
    profile.emailVerificationPending = Boolean(verification && verification.verified !== true && (!expiresAt || expiresAt > Date.now()));
    /* The verification record is an implementation detail.  The client only
       needs the pending flag; the code must never be present in state payloads. */
    delete profile.emailVerification;
  }
  for (const code of result.managerAccess?.codes || []) {
    delete code.code;
    delete code.codeHash;
    delete code.codeVault;
    delete code.passwordHash;
    delete code.passwordVault;
  }
  return result;
}

function workerHostProjection(host, includePrivate = false) {
  const safe = {
    id: String(host?.id || ''),
    name: String(host?.name || ''),
    employment: String(host?.employment || ''),
    accountStatus: String(host?.accountStatus || 'Aktif'),
    profilePhoto: String(host?.profilePhoto || ''),
    profileUpdatedAt: String(host?.profileUpdatedAt || ''),
    passwordConfigured: Boolean(host?.passwordHash || host?.passwordConfigured)
  };
  if (includePrivate) Object.assign(safe, {
    username: String(host?.username || ''),
    email: String(host?.email || ''),
    phone: String(host?.phone || ''),
    whatsappNumber: String(host?.whatsappNumber || host?.phone || ''),
    dailyTarget: Number(host?.dailyTarget) || 0,
    monthlyTarget: Number(host?.monthlyTarget) || 0,
    dailyHoursTarget: Number(host?.dailyHoursTarget) || 0,
    monthlyDurationMinutes: host?.monthlyDurationMinutes ?? null,
    monthlyHoursTarget: host?.monthlyDurationMinutes == null ? null : Number(host.monthlyDurationMinutes) / 60,
    weekdayTargets: host?.weekdayTargets || {},
    dailyTargetPlan: host?.dailyTargetPlan || {}
  });
  return safe;
}

function workerPublicOperational(value) {
  if (Array.isArray(value)) return value.map(workerPublicOperational);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/selfie|signature|location|latitude|longitude|email|phone|whatsapp|password|secret|token/i.test(key))
    .map(([key, entry]) => [key, workerPublicOperational(entry)]));
}

function workerTutorialProjection(tutorial) {
  if (!tutorial || typeof tutorial !== 'object') return null;
  const { videoData, fileData, r2Key, ...safe } = tutorial;
  return { ...safe, hasVideo: Boolean(videoData || fileData || r2Key) };
}

function workerSopProjection(document) {
  if (!document || typeof document !== 'object') return null;
  const { fileData, pdfData, r2Key, ...safe } = document;
  return { ...safe, hasFile: Boolean(fileData || pdfData || r2Key || document.hasFile) };
}

function workerXmlText(value) {
  return String(value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

async function workerInflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function workerReadZipEntries(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let offset = Math.max(0, bytes.length - 65557); offset <= bytes.length - 22; offset += 1) {
    if (view.getUint32(offset, true) === 0x06054b50) end = offset;
  }
  if (end < 0) throw new Error('File Office tidak valid atau tidak dapat dibaca.');
  const count = view.getUint16(end + 10, true);
  let cursor = view.getUint32(end + 16, true);
  const entries = new Map();
  const decoder = new TextDecoder();
  for (let index = 0; index < count && cursor + 46 <= bytes.length; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) break;
    const method = view.getUint16(cursor + 10, true);
    const size = view.getUint32(cursor + 20, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    if (localOffset + 30 <= bytes.length && view.getUint32(localOffset, true) === 0x04034b50) {
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = bytes.subarray(start, start + size);
      const content = method === 0 ? compressed : method === 8 ? await workerInflateRaw(compressed) : null;
      if (content) entries.set(name.replace(/^\//, ''), content);
    }
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function workerDocxText(input) {
  const entries = await workerReadZipEntries(input);
  const xml = entries.get('word/document.xml');
  if (!xml) throw new Error('File Word tidak valid. Gunakan .docx atau simpan ulang sebagai .docx.');
  const source = new TextDecoder().decode(xml);
  const text = source.replace(/<w:tab\b[^>]*\/?>(?:<\/w:tab>)?/gi, '\t')
    .replace(/<w:br\b[^>]*\/?>(?:<\/w:br>)?/gi, '\n').replace(/<\/w:tc\s*>/gi, '\t').replace(/<\/w:tr\s*>/gi, '\n')
    .replace(/<w:t\b[^>]*>([\s\S]*?)<\/w:t\s*>/gi, (_, value) => workerXmlText(value))
    .replace(/<[^>]+>/g, '').replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) throw new Error('Isi Word kosong atau tidak memiliki teks/tabel yang dapat dibaca.');
  return text;
}

async function workerXlsxRows(input) {
  const entries = await workerReadZipEntries(input);
  const decode = name => entries.has(name) ? new TextDecoder().decode(entries.get(name)) : '';
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const workbook = decode('xl/workbook.xml');
  const relationId = workbook.match(/<sheet\b[^>]*r:id=["']([^"']+)["']/i)?.[1];
  if (relationId) {
    const relations = decode('xl/_rels/workbook.xml.rels');
    const escapedId = relationId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const target = relations.match(new RegExp(`<Relationship\\b(?=[^>]*\\bId=["']${escapedId}["'])[^>]*\\bTarget=["']([^"']+)["']`, 'i'))?.[1];
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const sheetXml = decode(sheetPath);
  if (!sheetXml) throw new Error('Spreadsheet tidak memiliki sheet yang dapat dibaca.');
  const shared = [...decode('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)]
    .map(match => [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)].map(item => workerXmlText(item[1])).join(''));
  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
      const ref = cellMatch[1].match(/\br=["']([A-Z]+)\d+["']/i)?.[1] || '';
      let column = 0;
      for (const letter of ref.toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
      column = Math.max(0, column - 1);
      const type = cellMatch[1].match(/\bt=["']([^"']+)["']/i)?.[1] || '';
      const raw = cellMatch[1].includes('t="inlineStr"')
        ? [...cellMatch[2].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)].map(item => workerXmlText(item[1])).join('')
        : workerXmlText(cellMatch[2].match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)?.[1] || '');
      row[column] = type === 's' ? (shared[Number(raw)] || '') : raw;
    }
    rows.push(row.map(value => value ?? ''));
  }
  if (!rows.length) throw new Error('Spreadsheet kosong atau sheet tidak memiliki baris.');
  return rows;
}

function workerDelimitedRows(source, delimiter) {
  const rows = [];
  let row = [], value = '', quoted = false;
  const text = String(source || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"' && quoted && text[index + 1] === '"') { value += '"'; index += 1; }
    else if (character === '"') quoted = !quoted;
    else if (!quoted && character === delimiter) { row.push(value.trim()); value = ''; }
    else if (!quoted && character === '\n') { row.push(value.trim()); if (row.some(cell => cell)) rows.push(row); row = []; value = ''; }
    else value += character;
  }
  row.push(value.trim());
  if (row.some(cell => cell)) rows.push(row);
  return rows;
}

function workerNormalizeImportDate(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const serial = Number(raw);
    if (serial > 20000 && serial < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000).toISOString().slice(0, 10);
  }
  let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw);
  if (match) return `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
  match = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(raw);
  if (match) return `${match[3]}-${String(match[2]).padStart(2, '0')}-${String(match[1]).padStart(2, '0')}`;
  return '';
}

function workerNormalizeImportClock(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const serial = Number(raw);
    if (serial >= 0 && serial < 1) {
      const total = Math.round(serial * 86400) % 86400;
      return `${String(Math.floor(total / 3600)).padStart(2, '0')}:${String(Math.floor(total % 3600 / 60)).padStart(2, '0')}:00`;
    }
  }
  const match = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(raw);
  if (!match || Number(match[1]) > 23) return '';
  return `${String(Number(match[1])).padStart(2, '0')}:${match[2]}:${match[3] || '00'}`;
}

function workerClockMinutes(value) {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) + Number(match[3] || 0) / 60 : -1;
}

function workerShiftClock(value, shift) {
  const minutes = workerClockMinutes(value);
  if (minutes < 0) return '';
  const normalized = (Math.round(minutes) + Math.trunc(Number(shift) || 0) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}:00`;
}

function workerImportPeriod(period, startValue) {
  const start = workerNormalizeImportDate(startValue);
  if (!start || !['day', 'week', 'month'].includes(String(period || ''))) return null;
  if (period === 'day') return { period, start, end: start };
  if (period === 'week') {
    const endDate = new Date(`${start}T00:00:00Z`);
    endDate.setUTCDate(endDate.getUTCDate() + 6);
    return { period, start, end: endDate.toISOString().slice(0, 10) };
  }
  const monthStart = `${start.slice(0, 7)}-01`;
  const last = new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)), 0)).getUTCDate();
  return { period, start: monthStart, end: `${start.slice(0, 7)}-${String(last).padStart(2, '0')}` };
}

function workerHostLookup(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\([^)]*\)/g, ' ').replace(/\b(?:teh|a|aa|akang|kak|host)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function workerImportHost(state, rawName, created) {
  const name = String(rawName || '').replace(/\s+/g, ' ').trim();
  const key = workerHostLookup(name);
  if (!key) return null;
  let found = state.hosts.find(row => [row.name, row.username, row.email].some(value => workerHostLookup(value) === key));
  if (found) return found;
  const slug = key.replace(/\s+/g, '-').slice(0, 48) || 'host';
  const id = `host-import-${slug}`;
  found = state.hosts.find(row => row.id === id);
  if (found) return found;
  let username = `${slug}.import`, suffix = 2;
  while (state.hosts.some(row => String(row.username || '').toLowerCase() === username.toLowerCase())) username = `${slug}${suffix++}.import`;
  found = { id, name, username, email: `${slug.replace(/-/g, '.')}@import.ciomy.local`, phone: '', employment: 'Freelance', accountStatus: 'Nonaktif', profilePhoto: '', passwordConfigured: false, dailyTarget: 0, monthlyTarget: 0, dailyHoursTarget: 0, monthlyDurationMinutes: null, weekdayTargets: {}, dailyTargetPlan: {}, importedPlaceholder: true };
  state.hosts.push(found);
  created.push({ id, name, username, status: found.accountStatus });
  return found;
}

function workerImportStudio(state, value, created) {
  const input = String(value || '').replace(/\s+/g, ' ').trim();
  if (!input) return '';
  const canonical = input.match(/\bstudio\s*(\d+)\b/i);
  const name = canonical ? `Studio ${Number(canonical[1])}` : input;
  const existing = state.studios.find(row => String(row.name || '').toLowerCase() === name.toLowerCase());
  if (existing) return existing.name;
  const record = { id: `studio-import-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name, status: 'Aktif', dailyHoursTarget: Number(state.operationalSettings?.dailyStudioHoursTarget) || 23, importedPlaceholder: true };
  state.studios.push(record);
  if (!state.liveSessions[name]) state.liveSessions[name] = { active: false, reserved: false, status: 'Tidak Aktif', accounts: [], segmentBaseline: {}, segmentOrderBaseline: {} };
  if (!state.handoverQueues[name]) state.handoverQueues[name] = [];
  if (!(name in state.returnRequests)) state.returnRequests[name] = null;
  created.push(record);
  return name;
}

function workerScheduleConflict(state, candidate, ignoredId = '') {
  const start = workerClockMinutes(candidate.start);
  const candidateEndRaw = workerClockMinutes(candidate.end);
  if (start < 0 || candidateEndRaw < 0) return null;
  const end = candidateEndRaw <= start ? candidateEndRaw + 1440 : candidateEndRaw;
  const hostIds = new Set(onlineScheduleHostIds(candidate));
  return state.schedules.find(row => {
    if (!row || String(row.id || '') === String(ignoredId || '') || String(row.date || '') !== String(candidate.date || '')) return false;
    const otherStart = workerClockMinutes(row.start), otherEndRaw = workerClockMinutes(row.end);
    if (otherStart < 0 || otherEndRaw < 0) return false;
    const otherEnd = otherEndRaw <= otherStart ? otherEndRaw + 1440 : otherEndRaw;
    const overlaps = start < otherEnd && otherStart < end;
    const sharesHost = onlineScheduleHostIds(row).some(id => hostIds.has(String(id)));
    return overlaps && (String(row.studio || '') === String(candidate.studio || '') || sharesHost);
  }) || null;
}

function workerScheduleHasActiveUse(state, scheduleId) {
  const id = String(scheduleId || '');
  if (!id) return false;
  const liveUse = Object.values(state.liveSessions || {}).some(live => String(live?.scheduleId || '') === id && (onlineStudioOccupied(live) || live?.reserved === true));
  const attendanceUse = state.attendance.some(row => String(row.scheduleId || '') === id && !onlineCompletedAttendance(row.status));
  return liveUse || attendanceUse;
}

function workerBuildScheduleRecord(state, source, existing = null, actor = 'PIC') {
  const typeInput = String(source?.scheduleType || source?.assignmentType || existing?.scheduleType || 'individual').trim().toLowerCase();
  const type = ['team', 'team-live', 'shared', 'bersama', 'kelompok'].includes(typeInput) ? 'team' : 'individual';
  const hostIds = onlineUniqueIds([...(Array.isArray(source?.hostIds) ? source.hostIds : []), source?.hostId, source?.primaryHostId]);
  if (!hostIds.length) return { error: 'Pilih minimal satu Host untuk jadwal live.' };
  if (type === 'individual' && hostIds.length !== 1) return { error: 'Jadwal individu hanya boleh memilih satu Host.' };
  if (type === 'team' && hostIds.length < 2) return { error: 'Jadwal team wajib memilih minimal dua Host.' };
  const activeIds = new Set(state.hosts.filter(row => String(row.accountStatus || 'Aktif') !== 'Nonaktif').map(row => String(row.id)));
  if (hostIds.some(id => !activeIds.has(id))) return { error: 'Ada Host yang tidak aktif atau tidak ditemukan.' };
  const date = workerNormalizeImportDate(source?.date || existing?.date);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return { error: 'Tanggal jadwal wajib valid.' };
  const start = workerNormalizeImportClock(source?.start || existing?.start);
  const end = workerNormalizeImportClock(source?.end || existing?.end);
  const startMinutes = workerClockMinutes(start), endMinutes = workerClockMinutes(end);
  const duration = endMinutes <= startMinutes ? endMinutes + 1440 - startMinutes : endMinutes - startMinutes;
  if (!start || !end || duration <= 0 || duration > 1440) return { error: 'Jam mulai dan selesai wajib valid, dengan durasi lebih dari 0 menit.' };
  const breakMode = String(source?.breakMode ?? existing?.breakMode ?? 'Tanpa istirahat').trim() || 'Tanpa istirahat';
  const breakStart = breakMode === 'Tanpa istirahat' ? '' : workerNormalizeImportClock(source?.breakStart || existing?.breakStart);
  const breakEnd = breakMode === 'Tanpa istirahat' ? '' : workerNormalizeImportClock(source?.breakEnd || existing?.breakEnd);
  if (breakMode !== 'Tanpa istirahat' && (!breakStart || !breakEnd || workerClockMinutes(breakEnd) === workerClockMinutes(breakStart))) return { error: 'Jam istirahat wajib valid dan lebih dari 0 menit.' };
  const studio = String(source?.studio || existing?.studio || '').trim();
  if (!onlineValidStudio(state, studio, true)) return { error: 'Studio tidak ditemukan atau sedang nonaktif.' };
  const at = nowIso();
  const team = type === 'team' && hostIds.length > 1;
  const delegate = team ? (hostIds.includes(String(source?.reportDelegateHostId || existing?.reportDelegateHostId || '')) ? String(source?.reportDelegateHostId || existing?.reportDelegateHostId) : hostIds[0]) : '';
  const id = String(existing?.id || source?.id || randomId('schedule-pic')).trim();
  const record = {
    ...(existing || {}), ...source, id, date, studio, start, end, breakMode, breakStart, breakEnd,
    hostIds, hostNames: hostIds.map(hostId => state.hosts.find(host => String(host.id) === hostId)?.name || '').filter(Boolean),
    hostId: hostIds[0], primaryHostId: hostIds[0], scheduleType: team ? 'team' : 'individual',
    assignmentType: team ? 'team' : 'individual', isTeamSchedule: team, teamId: team ? String(existing?.teamId || source?.teamId || `team-${id}`) : '',
    reportDelegateHostId: delegate, reportDelegateHostName: state.hosts.find(host => String(host.id) === delegate)?.name || '',
    note: String(source?.note ?? existing?.note ?? '').trim().slice(0, 1200),
    source: String(source?.source || existing?.source || 'Input PIC').trim() || 'Input PIC',
    createdAt: existing?.createdAt || source?.createdAt || at, createdBy: existing?.createdBy || source?.createdBy || actor,
    updatedAt: at, updatedBy: actor
  };
  return { record };
}

async function workerScheduleGoogleSheetsCsv(sourceUrl) {
  let input;
  try { input = new URL(String(sourceUrl || '')); } catch { throw new Error('Tautan Google Sheets tidak valid.'); }
  if (input.protocol !== 'https:' || input.hostname !== 'docs.google.com') throw new Error('Tautan harus berasal dari https://docs.google.com/spreadsheets.');
  const match = input.pathname.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  if (!match) throw new Error('Format tautan Google Sheets belum dikenali. Salin tautan spreadsheet standar.');
  const gid = input.searchParams.get('gid') || (input.hash.match(/gid=(\d+)/)?.[1] || '0');
  let current = new URL(`/spreadsheets/d/${match[1]}/export?format=csv&gid=${encodeURIComponent(gid)}`, 'https://docs.google.com');
  let response = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    response = await fetch(current, { redirect: 'manual', headers: { accept: 'text/csv,application/octet-stream;q=0.9,*/*;q=0.5' } });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Google Sheets tidak mengembalikan CSV. Pastikan akses berbagi dapat dibaca.');
      const next = new URL(location, current);
      if (next.protocol !== 'https:' || !(next.hostname === 'docs.google.com' || next.hostname.endsWith('.googleusercontent.com'))) throw new Error('Tautan unduhan Google Sheets tidak diizinkan.');
      current = next;
      continue;
    }
    break;
  }
  if (!response || !response.ok) throw new Error('Google Sheets tidak dapat dibaca. Aktifkan akses berbagi baca atau unggah CSV/XLSX.');
  if (response.url) {
    let finalUrl;
    try { finalUrl = new URL(response.url); } catch { throw new Error('Alamat unduhan Google Sheets tidak valid.'); }
    if (finalUrl.protocol !== 'https:' || !(finalUrl.hostname === 'docs.google.com' || finalUrl.hostname.endsWith('.googleusercontent.com'))) throw new Error('Tautan unduhan Google Sheets tidak diizinkan.');
  }
  const length = Number(response.headers.get('content-length') || 0);
  if (length > 20 * 1024 * 1024) throw new Error('Data Google Sheets melebihi batas 20 MB.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('Data Google Sheets kosong atau melebihi batas 20 MB.');
  const text = new TextDecoder('utf-8').decode(bytes);
  if (/<html|accounts\.google\.com|sign in/i.test(text.slice(0, 1000))) throw new Error('Google Sheets belum dapat dibaca. Pastikan spreadsheet bisa dibuka melalui tautan berbagi.');
  return bytes;
}

async function workerScheduleImport(state, body) {
  const googleSheetsUrl = String(body.googleSheetsUrl || '').trim();
  const fileName = googleSheetsUrl ? 'google-sheets.csv' : String(body.fileName || '').trim();
  const extension = googleSheetsUrl ? 'csv' : fileName.toLowerCase().split('.').pop();
  const encoded = String(body.dataBase64 || '');
  const previewOnly = body.action === 'preview';
  const supportedExtensions = ['csv', 'tsv', 'xlsx', 'docx'];
  if ((!googleSheetsUrl && !encoded) || !supportedExtensions.includes(extension)) {
    throw new Error('Mode cloud dapat membaca CSV, TSV, XLSX, DOCX, atau Google Sheets yang dapat dibuka melalui tautan. JPG/PNG, PDF, XLS, dan DOC memerlukan parser lokal; simpan sebagai CSV/XLSX untuk diproses di cloud.');
  }
  let bytes;
  if (googleSheetsUrl) bytes = await workerScheduleGoogleSheetsCsv(googleSheetsUrl);
  else { try { bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0)); } catch { throw new Error('Data file jadwal tidak valid.'); } }
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('File jadwal kosong atau lebih dari 20 MB.');
  /* Placeholder Host/Studio diperlukan oleh parser lama untuk tetap membaca
     baris yang belum dikenali. Pratinjau memprosesnya pada salinan sementara
     agar upload tidak mengubah data aplikasi sebelum konfirmasi PIC. */
  const workingState = previewOnly ? {
    ...state,
    hosts: [...(state.hosts || [])],
    studios: [...(state.studios || [])],
    schedules: [...(state.schedules || [])],
    liveSessions: { ...(state.liveSessions || {}) },
    handoverQueues: { ...(state.handoverQueues || {}) },
    returnRequests: { ...(state.returnRequests || {}) }
  } : state;
  const options = body.options && typeof body.options === 'object' ? body.options : {};
  const bounds = workerImportPeriod(options.period, options.periodStart || options.anchorDate);
  if (options.period && !bounds) throw new Error('Tanggal awal periode wajib valid.');
  let rows;
  if (extension === 'csv' || extension === 'tsv') {
    const text = new TextDecoder('utf-8').decode(bytes);
    let delimiter = extension === 'tsv' ? '\t' : ',';
    if (extension === 'csv') {
      const first = text.split(/\r?\n/, 1)[0] || '';
      if ((first.match(/;/g) || []).length > (first.match(/,/g) || []).length) delimiter = ';';
    }
    rows = workerDelimitedRows(text, delimiter);
  } else if (extension === 'docx') rows = workerDelimitedRows(await workerDocxText(bytes), '\t');
  else rows = await workerXlsxRows(bytes);
  const aliases = {
    date: ['tanggal', 'date', 'hari/tanggal'], host: ['host', 'nama host', 'nama'], studio: ['studio', 'ruangan'],
    start: ['mulai', 'jam mulai', 'start', 'start time'], end: ['selesai', 'jam selesai', 'end', 'end time'],
    breakStart: ['istirahat mulai', 'break mulai', 'break start'], breakEnd: ['istirahat selesai', 'break selesai', 'break end'], note: ['keterangan', 'catatan', 'note']
  };
  const headerIndex = rows.findIndex(row => {
    const normalized = row.map(value => String(value || '').trim().toLowerCase());
    return ['date', 'host', 'studio', 'start', 'end'].every(key => normalized.some(value => aliases[key].includes(value)));
  });
  if (headerIndex < 0) throw new Error('Kolom jadwal belum dikenali. Gunakan template dengan kolom Tanggal, Host, Studio, Mulai, Selesai.');
  const header = rows[headerIndex].map(value => String(value || '').trim().toLowerCase());
  const column = key => header.findIndex(value => aliases[key].includes(value));
  const createdHosts = [], createdStudios = [], skippedRows = [], imported = [];
  const dateColumn = column('date'), hostColumn = column('host'), studioColumn = column('studio');
  const startColumn = column('start'), endColumn = column('end'), breakStartColumn = column('breakStart'), breakEndColumn = column('breakEnd'), noteColumn = column('note');
  for (let rowIndex = headerIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex] || [];
    if (!row.some(value => String(value || '').trim())) continue;
    const date = workerNormalizeImportDate(row[dateColumn]);
    const names = String(row[hostColumn] || '').split(/\s*(?:&|\/|;|,|\bdan\b)\s*/i).map(value => value.trim()).filter(Boolean);
    const startInput = workerNormalizeImportClock(row[startColumn]);
    const endInput = workerNormalizeImportClock(row[endColumn]);
    const dateTimestamp = date ? Date.parse(`${date}T00:00:00Z`) : NaN;
    if (!date || !Number.isFinite(dateTimestamp) || new Date(dateTimestamp).toISOString().slice(0, 10) !== date || !names.length || !startInput || !endInput) { skippedRows.push(`Baris ${rowIndex + 1}: tanggal, host, atau jam tidak valid.`); continue; }
    const type = String(options.scheduleType || 'auto').toLowerCase();
    const start = options.overrideStart ? workerNormalizeImportClock(options.overrideStart) : workerShiftClock(startInput, Math.max(-720, Math.min(720, Math.trunc(Number(options.shiftMinutes) || 0))));
    const end = options.overrideEnd ? workerNormalizeImportClock(options.overrideEnd) : workerShiftClock(endInput, Math.max(-720, Math.min(720, Math.trunc(Number(options.shiftMinutes) || 0))));
    if (!start || !end || workerClockMinutes(start) === workerClockMinutes(end)) { skippedRows.push(`Baris ${rowIndex + 1}: jam mulai/selesai tidak valid.`); continue; }
    const rawBreakStart = String(row[breakStartColumn] || '').trim();
    const rawBreakEnd = String(row[breakEndColumn] || '').trim();
    const breakStartValue = workerNormalizeImportClock(rawBreakStart);
    const breakEndValue = workerNormalizeImportClock(rawBreakEnd);
    if ((rawBreakStart && !breakStartValue) || (rawBreakEnd && !breakEndValue) || Boolean(breakStartValue) !== Boolean(breakEndValue)) { skippedRows.push(`Baris ${rowIndex + 1}: jam istirahat tidak lengkap atau tidak valid.`); continue; }
    const breakStart = breakStartValue ? workerShiftClock(breakStartValue, Number(options.shiftMinutes) || 0) : '';
    const breakEnd = breakEndValue ? workerShiftClock(breakEndValue, Number(options.shiftMinutes) || 0) : '';
    if (bounds && (date < bounds.start || date > bounds.end)) { skippedRows.push(`Baris ${rowIndex + 1}: di luar periode ${bounds.start}–${bounds.end}.`); continue; }
    if (type === 'team' && new Set(names.map(workerHostLookup)).size < 2) { skippedRows.push(`Baris ${rowIndex + 1}: jenis team memerlukan minimal 2 Host.`); continue; }
    const hostRows = [...new Map(names.map(name => workerImportHost(workingState, name, createdHosts)).filter(Boolean).map(host => [String(host.id), host])).values()];
    if (type === 'team' && hostRows.length < 2) { skippedRows.push(`Baris ${rowIndex + 1}: jenis team memerlukan minimal 2 Host.`); continue; }
    const studio = workerImportStudio(workingState, row[studioColumn], createdStudios);
    if (!studio) { skippedRows.push(`Baris ${rowIndex + 1}: studio belum diisi.`); continue; }
    const assignments = type === 'individual' && hostRows.length > 1 ? hostRows.map(host => [host]) : [hostRows];
    for (const assignment of assignments) {
      const hostIds = assignment.map(host => String(host.id));
      const team = type === 'team' || type === 'auto' && hostIds.length > 1;
      imported.push({ date, studio, start, end, breakStart, breakEnd, breakMode: breakStart && breakEnd ? '1 kali istirahat' : 'Tanpa istirahat', note: String(row[noteColumn] || '').trim().slice(0, 1200), hostIds, hostNames: assignment.map(host => host.name), team });
    }
  }
  if (!imported.length && previewOnly) {
    return { preview: { rows: [], summary: { fileName: googleSheetsUrl ? 'Google Sheets' : fileName, sourceType: googleSheetsUrl ? 'google-sheets' : extension, skippedRows: skippedRows.slice(0, 30), unmatchedHosts: [], unknownStudios: [], period: bounds?.period || '', periodStart: bounds?.start || '', periodEnd: bounds?.end || '', note: 'Tidak ada baris yang terbaca. Periksa kolom Tanggal, Host, Studio, Mulai, dan Selesai.' } } };
  }
  if (!imported.length) throw new Error(skippedRows[0] || 'Tidak ada baris jadwal valid yang dapat diimpor.');
  if (previewOnly) {
    const activeHosts = (state.hosts || []).filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif');
    const activeStudios = (state.studios || []).filter(studio => String(studio.status || 'Aktif') !== 'Nonaktif');
    const unmatchedHosts = new Set();
    const unknownStudios = new Set();
    const previewRows = imported.map(row => {
      const hostNames = Array.isArray(row.hostNames) ? row.hostNames : [];
      const matches = hostNames.map(name => {
        const key = workerHostLookup(name);
        const host = activeHosts.find(candidate => [candidate.name, candidate.username, candidate.email].some(value => workerHostLookup(value) === key));
        if (!host && name) unmatchedHosts.add(String(name));
        return host;
      }).filter(Boolean);
      const hostIds = [...new Set(matches.map(host => String(host.id)))];
      const studio = activeStudios.find(candidate => String(candidate.name || '').toLowerCase() === String(row.studio || '').toLowerCase());
      if (!studio && row.studio) unknownStudios.add(String(row.studio));
      return { ...row, hostIds, hostNames: hostNames.map(String), hostId: hostIds[0] || '', primaryHostId: hostIds[0] || '', team: hostIds.length > 1, scheduleType: hostIds.length > 1 ? 'team' : 'individual', assignmentType: hostIds.length > 1 ? 'team' : 'individual', isTeamSchedule: hostIds.length > 1 };
    });
    return { preview: { rows: previewRows, summary: { fileName: googleSheetsUrl ? 'Google Sheets' : fileName, sourceType: googleSheetsUrl ? 'google-sheets' : extension, skippedRows: skippedRows.slice(0, 30), unmatchedHosts: [...unmatchedHosts], unknownStudios: [...unknownStudios], period: bounds?.period || '', periodStart: bounds?.start || '', periodEnd: bounds?.end || '', note: 'Periksa Host dan Studio yang ditandai sebelum mengonfirmasi penyimpanan.' } } };
  }
  const conflictMode = options.conflictMode === 'replace' ? 'replace' : 'skip';
  let created = 0, replaced = 0, skipped = 0;
  for (const row of imported) {
    const start = workerClockMinutes(row.start), endRaw = workerClockMinutes(row.end), end = endRaw <= start ? endRaw + 1440 : endRaw;
    const hostSet = new Set(row.hostIds);
    const conflicts = state.schedules.filter(existing => {
      if (String(existing.date) !== row.date) return false;
      const existingStart = workerClockMinutes(existing.start), existingEndRaw = workerClockMinutes(existing.end);
      if (existingStart < 0 || existingEndRaw < 0) return false;
      const existingEnd = existingEndRaw <= existingStart ? existingEndRaw + 1440 : existingEndRaw;
      const overlaps = start < existingEnd && existingStart < end;
      const sameHost = onlineScheduleHostIds(existing).some(id => hostSet.has(String(id)));
      return overlaps && (String(existing.studio) === row.studio || sameHost);
    });
    if (conflicts.length && conflictMode === 'skip') { skipped += 1; skippedRows.push(`${row.date} ${row.studio}: bentrok dengan jadwal yang sudah ada.`); continue; }
    if (conflicts.length) { const conflictIds = new Set(conflicts.map(item => item.id)); state.schedules = state.schedules.filter(item => !conflictIds.has(item.id)); replaced += conflicts.length; }
    const id = randomId('schedule-import');
    const teamId = row.team ? `team-import-${row.date}-${row.studio}-${start}` : '';
    state.schedules.push({ id, date: row.date, studio: row.studio, start: row.start, end: row.end, breakStart: row.breakStart, breakEnd: row.breakEnd, breakMode: row.breakMode, note: row.note, hostIds: row.hostIds, hostNames: row.hostNames, hostId: row.hostIds[0], primaryHostId: row.hostIds[0], reportDelegateHostId: row.team ? row.hostIds[0] : '', scheduleType: row.team ? 'team' : 'individual', assignmentType: row.team ? 'team' : 'individual', isTeamSchedule: row.team, teamId, source: `Upload Jadwal ${fileName}`, sourceFormat: extension, importPeriod: bounds?.period || '', importPeriodStart: bounds?.start || '', importPeriodEnd: bounds?.end || '', importedAt: nowIso(), importedBy: 'PIC', createdAt: nowIso(), updatedAt: nowIso() });
    created += 1;
  }
  if (created) state.scheduleSettings = { ...(state.scheduleSettings || {}), activeMonth: imported[0]?.date.slice(0, 7) || state.scheduleSettings?.activeMonth, templateName: `Upload ${fileName}`, lastImportAt: nowIso(), lastImportBy: 'PIC', lastImportPeriod: bounds?.period || '', lastImportPeriodStart: bounds?.start || '', lastImportPeriodEnd: bounds?.end || '', lastImportSourceType: extension };
  return { summary: { created, replaced, skipped: skippedRows.length, hostsCreated: createdHosts, studiosCreated: createdStudios, sourceType: extension, period: bounds?.period || '', periodStart: bounds?.start || '', periodEnd: bounds?.end || '', unmatchedHosts: createdHosts.map(host => host.name), skippedRows } };
}

function projectedState(input, session = null) {
  const state = publicState(input);
  const role = String(session?.role || '').toLowerCase();
  state.liveSopDocuments = (state.liveSopDocuments || []).map(workerSopProjection).filter(Boolean);
  if (role !== 'pic') delete state.freeAllocationSettings;
  if (role !== 'pic') delete state.freeStockAbsorptions;
  if (role === 'host') {
    const hostId = String(session.principalId || '');
    const hostUjroh = hostUjrohProjection(state, hostId);
    const operationalToday = today();
    const operationalTomorrow = onlineDatePlusDays(operationalToday, 1);
    const hostScheduleWindowEnd = onlineDatePlusMonths(operationalToday, 1);
    const allScheduleDates = (state.schedules || []).map(row => String(row?.date || '').slice(0, 10)).filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
    const lastPicScheduleDate = allScheduleDates.at(-1) || operationalToday;
    const hostScheduleVisibleUntil = lastPicScheduleDate < operationalToday
      ? operationalToday
      : (lastPicScheduleDate < hostScheduleWindowEnd ? lastPicScheduleDate : hostScheduleWindowEnd);
    const hostSharedScheduleWindow = (state.schedules || [])
      .filter(row => [operationalToday, operationalTomorrow].includes(String(row?.date || '').slice(0, 10)))
      .map(row => {
        const hostIds = onlineScheduleHostIds(row);
        const storedNames = Array.isArray(row?.hostNames) ? row.hostNames : [];
        const hostNames = hostIds.map((id, index) => String(state.hosts.find(host => String(host.id) === id)?.name || storedNames[index] || 'Host'));
        return {
          id: String(row.id || ''), date: String(row.date || '').slice(0, 10), studio: String(row.studio || ''),
          start: String(row.start || ''), end: String(row.end || ''), hostId: hostIds[0] || '', hostIds, hostNames,
          primaryHostId: String(row.primaryHostId || hostIds[0] || ''),
          scheduleType: String(row.scheduleType || row.assignmentType || (hostIds.length > 1 ? 'team' : 'individual')),
          assignmentType: String(row.assignmentType || row.scheduleType || (hostIds.length > 1 ? 'team' : 'individual')),
          isTeamSchedule: row.isTeamSchedule === true || hostIds.length > 1,
          teamId: String(row.teamId || '')
        };
      });
    const freelanceAutoTargetProjection = {};
    const freelanceAutoMonthlyTargetProjection = {};
    if (state.targets?.hostTargetMode === 'automatic') {
      const projectionDates = new Set([operationalToday, operationalTomorrow]);
      (state.schedules || []).filter(row => onlineScheduleIncludesHost(row, hostId)).forEach(row => {
        const date = String(row?.date || '').slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) projectionDates.add(date);
      });
      const currentHost = (state.hosts || []).find(host => String(host.id) === hostId);
      if (String(currentHost?.employment || '').toLocaleLowerCase('id-ID').includes('freelance')) {
        (state.attendance || []).filter(row => String(row?.hostId || '') === hostId).forEach(row => {
          const date = String(row?.date || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date)) projectionDates.add(date);
        });
        (state.liveReports || []).filter(row => onlineLiveHostIds(row).includes(hostId)).forEach(row => {
          const date = String(row?.date || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date)) projectionDates.add(date);
        });
        for (const date of projectionDates) {
          const summary = workerFreelanceTargetsForDate(state, date, state.targets.freelanceAutoSettings);
          const target = summary.rows.find(row => String(row.hostId) === hostId);
          freelanceAutoTargetProjection[date] = {
            hostId, gmv: target?.targetGmv || 0, durationMinutes: target?.durationMinutes || 0,
            baseGmv: target?.plannedTargetGmv || target?.baseGmv || 0,
            carryInGmv: target?.carryInGmv || 0,
            performanceAdjustmentGmv: target?.performanceAdjustmentGmv || 0,
            actualGmv: target?.actualGmv || 0,
            remainingTargetGmv: target?.remainingTargetGmv || 0,
            scheduled: Boolean(target?.scheduled)
          };
        }
        const targetMonths = new Set([operationalToday.slice(0, 7), String(state.targets?.month || '')]);
        const addMonthFromDate = value => {
          const date = String(value || '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(date)) targetMonths.add(date.slice(0, 7));
        };
        (state.schedules || []).forEach(row => addMonthFromDate(row?.date));
        (state.attendance || []).filter(row => String(row?.hostId || '') === hostId).forEach(row => addMonthFromDate(row?.date));
        (state.liveReports || []).filter(row => onlineLiveHostIds(row).includes(hostId)).forEach(row => addMonthFromDate(row?.date || row?.createdAt));
        for (const month of targetMonths) {
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) continue;
          const summary = workerFreelanceTargetsForMonth(state, month, state.targets.freelanceAutoSettings);
          const target = summary.rows.find(row => String(row.hostId) === hostId);
          freelanceAutoMonthlyTargetProjection[month] = {
            hostId,
            gmv: Math.max(0, Math.round(Number(target?.targetGmv) || 0)),
            durationMinutes: Math.max(0, Math.round(Number(target?.durationMinutes) || 0)),
            scheduledDays: Math.max(0, Math.round(Number(target?.scheduledDays) || 0)),
            actualGmv: Math.max(0, Math.round(Number(target?.actualGmv) || 0)),
            remainingGmv: Math.max(0, Math.round(Number(target?.remainingGmv) || 0)),
            nextTargetDate: String(target?.nextTargetDate || ''),
            nextTargetGmv: Math.max(0, Math.round(Number(target?.nextTargetGmv) || 0)),
            carriedDebtGmv: Math.max(0, Math.round(Number(target?.carriedDebtGmv) || 0))
          };
        }
      }
    }
    state.hosts = (state.hosts || []).map(host => workerHostProjection(host, String(host.id) === hostId));
    state.schedules = (state.schedules || []).filter(row => onlineScheduleIncludesHost(row, hostId));
    state.hostSharedScheduleWindow = hostSharedScheduleWindow;
    state.hostScheduleVisibleUntil = hostScheduleVisibleUntil;
    state.freelanceAutoTargetProjection = freelanceAutoTargetProjection;
    state.freelanceAutoMonthlyTargetProjection = freelanceAutoMonthlyTargetProjection;
    state.attendance = (state.attendance || []).filter(row => String(row.hostId || '') === hostId);
    state.presenceRecords = (state.presenceRecords || []).filter(row => String(row.hostId || '') === hostId);
    state.absenceRequests = (state.absenceRequests || []).filter(row => String(row.hostId || '') === hostId);
    state.absences = (state.absences || []).filter(row => String(row.hostId || '') === hostId);
    state.supportReports = (state.supportReports || []).filter(row => String(row.hostId || '') === hostId);
    state.assetLoans = (state.assetLoans || []).filter(row => String(row.hostId || row.requesterId || '') === hostId);
    state.liveReports = (state.liveReports || []).filter(row => {
      return onlineLiveHostIds(row).includes(hostId);
    });
    state.liveReportDrafts = (state.liveReportDrafts || []).filter(row => String(row.hostId || '') === hostId);
    state.hostViolations = (state.hostViolations || []).filter(row => String(row.hostId || '') === hostId);
    state.performanceAssessments = (state.performanceAssessments || []).filter(row => String(row.hostId || '') === hostId);
    state.kpiAssignments = (state.kpiAssignments || []).filter(row => row.targetType === 'Host' && String(row.targetId) === hostId);
    state.kpiSubmissions = (state.kpiSubmissions || []).filter(row => String(row.hostId || '') === hostId);
    state.accountHealthRecords = (state.accountHealthRecords || []).filter(row => String(row.hostId || '') === hostId);
    state.cleaningDutySchedules = (state.cleaningDutySchedules || []).filter(row => onlineScheduleHostIds(row).includes(hostId) || (Array.isArray(row.hostIds) && row.hostIds.map(String).includes(hostId)));
    state.cleaningDutyReports = (state.cleaningDutyReports || []).filter(row => String(row.hostId || '') === hostId);
    state.scheduleReminderLogs = (state.scheduleReminderLogs || []).filter(row => String(row.hostId || '') === hostId).slice(0, 30);
    state.notificationDismissals = { [`Host:${hostId}`]: state.notificationDismissals?.[`Host:${hostId}`] || [] };
    state.hosts = (state.hosts || []).map(row => workerHostProjection(row, String(row.id) === hostId));
    state.picProfiles = [];
    state.picKpiSubmissions = [];
    state.picAttendance = [];
    state.managerAccess = { codes: [], accessLogs: [] };
    state.storeProductRecords = [];
    state.storeRatingRecords = [];
    state.picQrAttendanceSettings = [];
    state.operationalRequests = [];
    state.hostViolationCategories = (state.hostViolationCategories || []).map(row => ({ ...row }));
    state.notificationSettings = state.notificationSettings || {};
    state.performanceSettings = state.performanceSettings || {};
    state.reportSettings = state.reportSettings || [];
    state.kpiSettings = state.kpiSettings || {};
    state.operationalSettings = state.operationalSettings || {};
    state.scheduleReminderSettings = state.scheduleReminderSettings || {};
    state.strategyCalendarAccess = { codes: [], accessLogs: [] };
    state.alerts = {};
    state.assets = (state.assets || []).filter(row => row.status !== 'Nonaktif');
    state.supportCatalog = (state.supportCatalog || []).filter(row => row.active !== false);
    state.platformImports = [];
    state.assetLoanCodes = [];
    state.ujrohSettings = hostUjroh.settings;
    state.ujrohHistory = undefined;
    state.attendanceUjrohRules = hostUjroh.rules;
    state.ujrohAttendanceAdjustments = hostUjroh.adjustments;
    state.liveTutorialVideos = (state.liveTutorialVideos || []).map(workerTutorialProjection).filter(Boolean);
    state.hostViolations = (state.hostViolations || []).map(row => ({ ...row }));
    state.handoverHistory = (state.handoverHistory || []).filter(row => [row.hostId, row.fromHostId, row.toHostId, row.previousHostId, row.nextHostId].map(String).includes(hostId));
    state.studioControlHistory = (state.studioControlHistory || []).filter(row => [row.previousHostId, row.nextHostId, row.autoPromotedHostId].map(String).includes(hostId));
    state.returnRequests = Object.fromEntries(Object.entries(state.returnRequests || {}).filter(([, row]) => row && [row.primaryHostId, row.backupHostId].map(String).includes(hostId)));
    state.handoverQueues = Object.fromEntries(Object.entries(state.handoverQueues || {}).map(([studio, rows]) => [studio, (rows || []).filter(row => String(row.hostId || '') === hostId)]));
    delete state.ujrohHistory;
  } else if (role === 'pic') {
    state.liveTutorialVideos = (state.liveTutorialVideos || []).map(workerTutorialProjection).filter(Boolean);
  } else if (role === 'manager') {
    state.picProfiles = (state.picProfiles || []).map(profile => ({
      id: profile.id, name: profile.name, username: profile.username, email: profile.email || '',
      emailVerified: profile.emailVerified === true, profilePhoto: profile.profilePhoto || '',
      profileUpdatedAt: profile.profileUpdatedAt || '', status: profile.status || 'Aktif'
    }));
    state.hosts = (state.hosts || []).map(host => workerHostProjection(host, true));
    state.managerAccess = { currentSessionId: session.accessLogId || '', currentCodeLabel: session.codeLabel || 'Akses SPV / Manager' };
    state.strategyCalendarAccess = { codes: [], accessLogs: [] };
    state.assetLoanCodes = [];
    state.liveTutorialVideos = (state.liveTutorialVideos || []).map(workerTutorialProjection).filter(Boolean);
    /* Managers receive only the read-only calculation inputs required by
       Bayarnya. Tariff writes, rule audit history, and correction notes stay
       PIC-only. */
    state.ujrohSettings = Object.fromEntries(Object.entries(normalizeUjrohSettings(state.ujrohSettings)).filter(([key]) => UJROH_STATUSES.includes(key)));
    delete state.ujrohHistory;
    state.attendanceUjrohRules = normalizeAttendanceUjrohRules(state.attendanceUjrohRules).map(rule => ({ id: rule.id, scopeType: rule.scopeType, categoryValue: rule.categoryValue, hostId: rule.hostId, effectiveFrom: rule.effectiveFrom, config: rule.config, updatedAt: rule.updatedAt }));
    state.ujrohAttendanceAdjustments = normalizeUjrohAttendanceAdjustments(state.ujrohAttendanceAdjustments).map(item => ({ hostId: item.hostId, date: item.date, status: item.status, isHoliday: item.isHoliday, startTime: item.startTime, endTime: item.endTime, breakStartTime: item.breakStartTime, breakEndTime: item.breakEndTime, actualLiveMinutes: item.actualLiveMinutes }));
  } else {
    const start = today();
    const end = new Date(`${start}T12:00:00+07:00`);
    end.setUTCDate(end.getUTCDate() + 1);
    const endDate = end.toISOString().slice(0, 10);
    const publicHost = host => workerHostProjection(host, false);
    const publicStudio = studio => ({ id: studio.id, name: studio.name, status: studio.status, dailyHoursTarget: studio.dailyHoursTarget });
    const publicAsset = asset => ({
      id: asset.id, scope: asset.scope, studioId: asset.studioId, studioName: asset.studioName,
      image: asset.image || '', name: asset.name, quantity: asset.quantity, unitPrice: asset.unitPrice,
      ageMonths: asset.ageMonths, feasibilityStatus: asset.feasibilityStatus, maintenanceStatus: asset.maintenanceStatus,
      maintenanceCount: asset.maintenanceCount, status: asset.status, notes: asset.notes || ''
    });
    return {
      version: state.version,
      hosts: (state.hosts || []).map(publicHost),
      schedules: (state.schedules || []).filter(row => String(row.date || '') >= start && String(row.date || '') <= endDate),
      cleaningDutySchedules: (state.cleaningDutySchedules || []).filter(row => String(row.date || '') >= start && String(row.date || '') <= endDate),
      cleaningDutyReports: [], targets: {}, alerts: {},
      studios: (state.studios || []).map(publicStudio), liveAccounts: [], attendance: [], presenceRecords: [],
      absenceRequests: [], absences: [], liveReports: [], reportSettings: [], kpiSettings: null,
      kpiAssignments: [], kpiSubmissions: [], picProfiles: [], picKpiSubmissions: [], picAttendance: [],
      operationalSettings: state.operationalSettings || {}, accountHealthRecords: [], storeProductRecords: [],
      storeRatingRecords: [], picQrAttendanceSettings: [], operationalRequests: [], campaignEvents: [],
      assets: (state.assets || []).filter(row => row.name && Number(row.quantity) > 0 && row.status !== 'Nonaktif').map(publicAsset),
      supportCatalog: [], supportReports: [], assetLoanCodes: [], assetLoans: [], scheduleReminderSettings: {},
      scheduleReminderLogs: [], platformImports: [], performanceAssessments: [], handoverQueues: workerPublicOperational(state.handoverQueues || {}),
      handoverHistory: [], studioControlHistory: [], liveSessions: workerPublicOperational(state.liveSessions || {}),
      scheduleSettings: { teamVisibilityDays: 1 }, access: { role: 'Public', teamScheduleUntil: endDate, teamVisibilityDays: 1 }
    };
  }
  return state;
}

function preservePrivateFields(previous, next) {
  const oldState = normalizeState(previous);
  const nextState = normalizeState(next);
  const copySecrets = (oldRows, nextRows, key = 'id') => {
    const oldMap = new Map(oldRows.map(row => [String(row?.[key] ?? ''), row]));
    for (const row of nextRows) {
      const old = oldMap.get(String(row?.[key] ?? ''));
      if (!old) continue;
      for (const field of ['passwordVault', 'passwordSecret', 'passwordHash']) {
        if (old[field] && !row[field]) row[field] = old[field];
      }
    }
  };
  copySecrets(oldState.picProfiles, nextState.picProfiles);
  copySecrets(oldState.hosts, nextState.hosts);
  const oldManagerCodes = new Map((oldState.managerAccess?.codes || []).map(row => [String(row.id), row]));
  nextState.managerAccess = nextState.managerAccess || { codes: [], accessLogs: [] };
  nextState.managerAccess.codes = (nextState.managerAccess.codes || []).map(row => {
    const old = oldManagerCodes.get(String(row.id));
    return old?.code && !row.code ? { ...old, ...row, code: old.code } : row;
  });
  for (const old of oldState.managerAccess?.codes || []) {
    if (!nextState.managerAccess.codes.some(row => String(row.id) === String(old.id))) nextState.managerAccess.codes.push(old);
  }
  return nextState;
}

function mergeWorkerPicUpdate(current, incoming) {
  if (!incoming || typeof incoming !== 'object'
    || !Array.isArray(incoming.hosts) || !Array.isArray(incoming.schedules)
    || !Array.isArray(incoming.reportSettings) || !Array.isArray(incoming.liveReports)
    || !Array.isArray(incoming.platformImports)) return null;
  const oldState = normalizeState(current);
  const next = preservePrivateFields(oldState, incoming);
  /* Host allocations are committed only through /api/pic/targets. A broad PIC
     state save from an older tab must not split the company total from the
     individual monthly/daily plans. */
  next.targets = oldState.targets;
  const oldHosts = new Map(oldState.hosts.map(row => [String(row.id), row]));
  const protectedTargetFields = ['dailyTarget', 'monthlyTarget', 'dailyHoursTarget', 'monthlyDurationMinutes', 'weekdayTargets', 'dailyTargetPlan', 'targetUpdatedAt', 'targetUpdatedBy'];
  next.hosts = next.hosts.map(row => {
    const old = oldHosts.get(String(row.id));
    if (!old) return row;
    return { ...row, ...Object.fromEntries(protectedTargetFields.filter(key => old[key] !== undefined).map(key => [key, old[key]])) };
  });
  /* These collections have canonical command endpoints. A stale browser
     snapshot must not erase a report, attendance, review, or media upload
     committed by another user after the snapshot was loaded. */
  for (const key of [
    'kpiSettings', 'kpiAssignments', 'kpiSubmissions', 'picProfiles', 'picKpiSubmissions',
    'picAttendance', 'operationalSettings', 'ujrohSettings', 'ujrohHistory', 'attendanceUjrohRules', 'ujrohAttendanceAdjustments',
    'accountHealthRecords', 'storeProductRecords', 'storeRatingRecords', 'picQrAttendanceSettings',
    'operationalRequests', 'campaignEvents', 'freeAllocationSettings', 'freeStockAbsorptions', 'strategyCalendarAccess', 'studioControlHistory',
    'liveReportLegacyRecovery',
    'analysisSettings', 'analysisViewSettings', 'performanceSettings', 'performanceAssessments',
    'hostViolations', 'liveReportDrafts', 'hostViolationCategories', 'notificationSettings',
    'notificationDismissals', 'liveSopDocuments', 'liveTutorialVideos', 'cleaningDutyReports',
    'liveReports', 'attendance', 'presenceRecords', 'absenceRequests'
  ]) next[key] = oldState[key];
  next.security = { ...(next.security || {}) };
  if (Object.prototype.hasOwnProperty.call(oldState.security || {}, 'screenMonitorAccess')) next.security.screenMonitorAccess = oldState.security.screenMonitorAccess;
  else delete next.security.screenMonitorAccess;
  return normalizeState(next);
}

function mergeWorkerHostUpdate(current, incoming, session) {
  if (!incoming || typeof incoming !== 'object') return null;
  const hostId = String(session?.principalId || '');
  if (!hostId) return null;
  const oldState = normalizeState(current);
  const proposed = normalizeState(incoming);
  const next = clone(oldState);
  const oldHost = oldState.hosts.find(row => String(row.id) === hostId);
  const proposedHost = proposed.hosts.find(row => String(row.id) === hostId);
  if (oldHost && proposedHost) {
    const allowed = ['name', 'email', 'phone', 'whatsappNumber', 'profilePhoto', 'profileUpdatedAt'];
    next.hosts = next.hosts.map(row => String(row.id) !== hostId ? row : {
      ...row,
      ...Object.fromEntries(allowed.filter(key => proposedHost[key] !== undefined).map(key => [key, proposedHost[key]]))
    });
  }
  const ownKey = `Host:${hostId}`;
  if (proposed.notificationDismissals && typeof proposed.notificationDismissals === 'object') {
    next.notificationDismissals = { ...(oldState.notificationDismissals || {}), [ownKey]: proposed.notificationDismissals[ownKey] || oldState.notificationDismissals?.[ownKey] || [] };
  }
  /* A Host's broad state snapshot is never authoritative for company targets,
     reports, other users' attendance, or schedules. Those records are written
     by validated Host commands and PIC-only endpoints. */
  return normalizeState(next);
}

async function ensureSchema(env) {
  if (!env?.DB) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ciomy_state (
    id INTEGER PRIMARY KEY,
    state_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ciomy_sessions (
    token TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    principal_id TEXT,
    principal_name TEXT,
    username TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    must_change_password INTEGER NOT NULL DEFAULT 0
  )`).run();
  /* Existing Sites databases were created before recovery sessions carried a
     forced-password-change flag.  SQLite ignores the duplicate-column error
     when the column is already present, so the migration is safe on both. */
  await env.DB.prepare('ALTER TABLE ciomy_sessions ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0').run().catch(() => undefined);
}

async function readState(env) {
  await ensureSchema(env);
  if (env?.DB) {
    const row = await env.DB.prepare('SELECT state_json, version FROM ciomy_state WHERE id = 1').first();
    if (row?.state_json) {
      memory.state = normalizeState(JSON.parse(row.state_json));
      memory.version = Number(row.version || memory.version || 1);
      return { state: clone(memory.state), version: memory.version };
    }
    memory.state = normalizeState(BOOTSTRAP_STATE);
    memory.version = 1;
    await writeState(env, memory.state, memory.version);
    return { state: clone(memory.state), version: memory.version };
  }
  if (!memory.state) memory.state = normalizeState(BOOTSTRAP_STATE);
  if (!memory.version) memory.version = 1;
  return { state: clone(memory.state), version: memory.version };
}

async function writeState(env, state, version) {
  const normalized = normalizeState(state);
  normalized.version = Number(version || normalized.version || 1);
  memory.state = clone(normalized);
  memory.version = Number(version || memory.version || 1);
  if (!env?.DB) return;
  await env.DB.prepare(`INSERT INTO ciomy_state (id, state_json, version, updated_at)
    VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json,
      version = excluded.version, updated_at = excluded.updated_at`)
    .bind(JSON.stringify(normalized), memory.version, nowIso()).run();
}

async function writeStateIfVersion(env, state, expectedVersion) {
  const currentVersion = Number(expectedVersion || 0);
  if (!Number.isFinite(currentVersion) || currentVersion <= 0) return null;
  const nextVersion = currentVersion + 1;
  const normalized = normalizeState(state);
  normalized.version = nextVersion;
  const updatedAt = nowIso();
  if (env?.DB) {
    const result = await env.DB.prepare('UPDATE ciomy_state SET state_json = ?, version = ?, updated_at = ? WHERE id = 1 AND version = ?')
      .bind(JSON.stringify(normalized), nextVersion, updatedAt, currentVersion).run();
    if (Number(result?.meta?.changes || 0) !== 1) return null;
  } else if (Number(memory.version || 1) !== currentVersion) return null;
  memory.state = clone(normalized);
  memory.version = nextVersion;
  return nextVersion;
}

async function writeSession(env, session) {
  memory.sessions.set(session.token, session);
  if (!env?.DB) return;
  await env.DB.prepare(`INSERT OR REPLACE INTO ciomy_sessions
    (token, role, principal_id, principal_name, username, created_at, expires_at, must_change_password)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(session.token, session.role, session.principalId || '', session.name || '',
      session.username || '', session.createdAt, session.expiresAt, session.mustChangePassword === true ? 1 : 0).run();
}

async function deleteSession(env, token) {
  memory.sessions.delete(token);
  if (env?.DB) await env.DB.prepare('DELETE FROM ciomy_sessions WHERE token = ?').bind(token).run();
}

async function readSession(env, token) {
  if (!token) return null;
  const cached = memory.sessions.get(token);
  if (cached) return new Date(cached.expiresAt).getTime() > Date.now() ? cached : null;
  if (!env?.DB) return null;
  const row = await env.DB.prepare('SELECT token, role, principal_id, principal_name, username, created_at, expires_at, must_change_password FROM ciomy_sessions WHERE token = ?').bind(token).first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await deleteSession(env, token);
    return null;
  }
  const session = {
    token: row.token,
    role: row.role,
    principalId: row.principal_id,
    name: row.principal_name,
    username: row.username,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    mustChangePassword: Number(row.must_change_password || 0) === 1
  };
  memory.sessions.set(token, session);
  return session;
}

function tokenFrom(request) {
  const header = request.headers.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.headers.get('x-session-token') || '';
}

async function currentSession(request, env) {
  return readSession(env, tokenFrom(request));
}

function profileForLogin(state, username, role) {
  const rows = role === 'pic' ? state.picProfiles : state.hosts;
  const normalized = String(username || '').trim().toLowerCase();
  return rows.find(row => String(row.username || '').trim().toLowerCase() === normalized || String(row.email || '').trim().toLowerCase() === normalized) || null;
}

function sessionView(session) {
  if (!session) return null;
  const view = {
    token: session.token,
    role: session.role,
    principalId: session.principalId,
    name: session.name,
    username: session.username,
    codeLabel: session.codeLabel || '',
    expiresAt: session.expiresAt,
    mustChangePassword: session.mustChangePassword === true
  };
  if (String(session.role).toLowerCase() === 'pic') view.picId = session.principalId;
  if (String(session.role).toLowerCase() === 'host') view.hostId = session.principalId;
  if (session.mustChangePassword === true) view.mustChangePassword = true;
  return view;
}

async function sendEmail(env, to, subject, text, html = '') {
  const apiKey = env?.RESEND_API_KEY;
  const from = env?.EMAIL_FROM;
  if (!apiKey || !from || !to) return { sent: false, reason: 'EMAIL_PROVIDER_NOT_CONFIGURED' };
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text, ...(html ? { html } : {}) })
    });
    const payload = await response.json().catch(() => ({}));
    return { sent: response.ok, reason: response.ok ? 'sent' : 'PROVIDER_REJECTED', providerStatus: response.status, providerMessage: payload?.message || '' };
  } catch (error) {
    return { sent: false, reason: 'PROVIDER_UNREACHABLE', providerMessage: error?.message || '' };
  }
}

function emailProviderStatus(env) {
  const from = String(env?.EMAIL_FROM || '').trim();
  const configured = Boolean(String(env?.RESEND_API_KEY || '').trim() && from);
  return { provider: 'Resend', configured, from: from ? from.replace(/^(.{2}).*(@.*)$/, '$1••••$2') : '', reason: configured ? 'ready' : 'EMAIL_PROVIDER_NOT_CONFIGURED' };
}

function emailDeliveryMessage(delivery) {
  if (delivery?.reason === 'EMAIL_PROVIDER_NOT_CONFIGURED') return 'Provider email Site belum dikonfigurasi. Tambahkan RESEND_API_KEY dan EMAIL_FROM pada environment Site, lalu coba lagi.';
  if (delivery?.reason === 'PROVIDER_REJECTED') return 'Provider email menolak pengiriman. Periksa EMAIL_FROM/domain yang sudah diverifikasi dan status API key Resend.';
  return 'Provider email tidak dapat dijangkau sekarang. Coba lagi beberapa saat kemudian.';
}

function validEmail(value) {
  return /^\S+@\S+\.\S+$/.test(String(value || '').trim());
}

function verificationCode() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(100000 + (bytes[0] % 900000));
}

function temporaryPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => alphabet[byte % alphabet.length]).join('');
}

function bytesToHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(value) {
  const text = String(value || '').trim();
  if (!text || text.length % 2 || !/^[a-f0-9]+$/i.test(text)) return null;
  const bytes = new Uint8Array(text.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(text.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function secureTextEquals(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value) {
  const text = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  if (!text || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  try {
    const binary = atob(text);
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch { return null; }
}

function isHostPasswordVault(value) {
  return /^aes-gcm-v1\$[^$]+\$[^$]+$/.test(String(value || ''));
}

async function hostPasswordVaultKey(env) {
  const configured = String(env?.HOST_PASSWORD_VAULT_KEY || '').trim();
  if (!configured) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(configured));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptHostPassword(env, password) {
  const key = await hostPasswordVaultKey(env);
  if (!key) throw new Error('HOST_PASSWORD_VAULT_NOT_CONFIGURED');
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(password || '')));
  return `aes-gcm-v1$${bytesToBase64Url(iv)}$${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

async function decryptHostPassword(env, value) {
  if (!isHostPasswordVault(value)) return '';
  const parts = String(value).split('$');
  const iv = base64UrlToBytes(parts[1]);
  const ciphertext = base64UrlToBytes(parts[2]);
  if (!iv || iv.length !== 12 || !ciphertext) return '';
  try {
    const key = await hostPasswordVaultKey(env);
    if (!key) return '';
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return new TextDecoder().decode(plain);
  } catch { return ''; }
}

async function hashHostPassword(password, salt = (() => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
})(), iterations = HOST_PASSWORD_PBKDF2_ITERATIONS) {
  const safeIterations = Math.min(HOST_PASSWORD_PBKDF2_ITERATIONS, Math.max(100000, Math.trunc(Number(iterations) || HOST_PASSWORD_PBKDF2_ITERATIONS)));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(password || '')), { name: 'PBKDF2' }, false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: hexToBytes(salt), iterations: safeIterations, hash: 'SHA-256' }, key, 256);
  return `pbkdf2$${safeIterations}$${salt}$${bytesToHex(new Uint8Array(derived))}`;
}

async function verifyHostPassword(password, encoded) {
  const parts = String(encoded || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  const salt = parts[2];
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > HOST_PASSWORD_PBKDF2_ITERATIONS || !hexToBytes(salt)) return false;
  try {
    const actual = await hashHostPassword(password, salt, iterations);
    return secureTextEquals(actual, encoded);
  } catch {
    return false;
  }
}

async function credentialMatches(profile, password) {
  if (!profile || !password) return { valid: false, temporary: false };
  const candidate = String(password);
  const temporaryValid = profile.temporaryPassword
    && profile.temporaryPasswordExpiresAt
    && new Date(profile.temporaryPasswordExpiresAt).getTime() > Date.now()
    && profile.temporaryPassword === candidate;
  if (temporaryValid) return { valid: true, temporary: true };
  if (profile.temporaryPassword && profile.temporaryPasswordExpiresAt && new Date(profile.temporaryPasswordExpiresAt).getTime() <= Date.now()) return { valid: false, temporary: false };
  if (profile.passwordSecret && profile.passwordSecret === candidate) return { valid: true, temporary: false };
  if (typeof profile.passwordHash === 'string' && profile.passwordHash.startsWith('pbkdf2$') && await verifyHostPassword(candidate, profile.passwordHash)) return { valid: true, temporary: false };
  if (typeof profile.passwordHash === 'string' && profile.passwordHash.startsWith('plain$') && profile.passwordHash.slice(6) === candidate) return { valid: true, temporary: false };
  return { valid: false, temporary: false };
}

const emailProviderError = () => 'Pengiriman email belum aktif. Administrator perlu mengisi RESEND_API_KEY dan EMAIL_FROM pada environment Site terlebih dahulu.';

async function login(request, env, body) {
  const current = await readState(env);
  const { state } = current;
  const roleKey = String(body.role || '').toLowerCase() === 'host' ? 'host' : 'pic';
  const role = roleKey === 'host' ? 'Host' : 'PIC';
  const profile = profileForLogin(state, body.username, roleKey);
  if (!profile || profile.status && String(profile.status).toLowerCase() === 'nonaktif') {
    return bad('Username atau akun tidak ditemukan.', 401);
  }
  const credential = await credentialMatches(profile, body.password);
  if (!credential.valid) {
    return bad('Password tidak valid. Periksa username/email dan password Anda.', 401);
  }
  /* Backfill the encrypted active-password vault after a successful Host
     login.  Legacy accounts may contain only a one-way hash; the plaintext is
     available here only during authentication and is never projected to the
     client state or realtime events. */
  if (roleKey === 'host' && !profile.passwordVault && body.password) {
    try {
      profile.passwordVault = await encryptHostPassword(env, String(body.password));
      profile.passwordSecret = '';
      await writeState(env, state, Number(current.version || 1) + 1);
    } catch {
      /* Login must remain available even if an older deployment has not yet
         received the vault secret. Password reveal will explain the setup. */
    }
  }
  const mustChangePassword = Boolean(profile.mustChangePassword || profile.passwordChangeRequired || credential.temporary);
  if (credential.temporary) {
    profile.temporaryPassword = '';
    profile.temporaryPasswordExpiresAt = '';
    profile.temporaryPasswordUsedAt = nowIso();
    profile.mustChangePassword = true;
    profile.passwordChangeRequired = true;
    await writeState(env, state, Number(current.version || 1) + 1);
  }
  const createdAt = nowIso();
  const session = {
    token: crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', ''),
    role,
    principalId: profile.id,
    name: profile.name || profile.username,
    username: profile.username,
    createdAt,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    mustChangePassword
  };
  if (session.mustChangePassword) {
    profile.mustChangePassword = true;
    profile.passwordChangeRequired = true;
    profile.temporaryPasswordUsedAt = createdAt;
    await writeState(env, state, Number(current.version || 1) + 1);
  }
  await writeSession(env, session);
  return json({ ok: true, session: sessionView(session), ...(session.mustChangePassword ? {} : { state: projectedState(state, session) }), cloudClientEngine: true });
}

async function managerLogin(request, env, body) {
  const current = await readState(env);
  const codeValue = String(body.code || '').trim();
  const now = Date.now();
  const code = (current.state.managerAccess?.codes || []).find(item => {
    const startsAt = item.startsAt ? new Date(item.startsAt).getTime() : 0;
    const expiresAt = item.expiresAt ? new Date(item.expiresAt).getTime() : 0;
    return item.status === 'Aktif'
      && String(item.code || '') === codeValue
      && (!item.startsAt || (Number.isFinite(startsAt) && startsAt <= now))
      && (!item.expiresAt || (Number.isFinite(expiresAt) && expiresAt > now))
      && (!item.maxUses || Number(item.usageCount || 0) < Number(item.maxUses));
  })
    || (codeValue === 'CIOMY-MANAGER-2026' ? { id: 'manager-online-default', managerId: 'manager-online', managerName: 'SPV / Manager', label: 'SPV / Manager', code: codeValue, status: 'Aktif', usageCount: 0 } : null);
  if (!code) return bad('Kode akses SPV / Manager tidak valid atau sudah dicabut.', 401);
  const createdAt = nowIso();
  const session = {
    token: crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', ''),
    role: 'Manager',
    principalId: code.managerId || 'manager-online',
    name: code.managerName || code.label || 'SPV / Manager',
    username: code.label || 'manager',
    codeLabel: code.label || 'SPV / Manager',
    createdAt,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString()
  };
  await writeSession(env, session);
  const managerCode = current.state.managerAccess.codes.find(item => String(item.id) === String(code.id));
  if (managerCode) {
    managerCode.usageCount = Number(managerCode.usageCount || 0) + 1;
    managerCode.lastUsedAt = createdAt;
  }
  current.state.managerAccess.accessLogs.unshift({ id: randomId('manager-access'), codeId: code.id, codeLabel: code.label || 'SPV / Manager', loginAt: createdAt, lastSeenAt: createdAt, status: 'Aktif', durationSeconds: 0 });
  await writeState(env, current.state, Number(current.version || 1) + 1);
  return json({ ok: true, session: sessionView(session), state: projectedState(current.state, session), cloudClientEngine: true });
}

async function requestPicRecovery(env, body) {
  const current = await readState(env);
  const identifier = String(body.identifier || body.username || body.email || '').trim();
  const profile = profileForLogin(current.state, identifier, 'pic');
  if (!profile || !profile.email || profile.emailVerified !== true) {
    return bad('Akun PIC tidak memiliki email terverifikasi. Verifikasi email dari profil PIC terlebih dahulu.', 400);
  }
  const oneTimePassword = temporaryPassword();
  const delivery = await sendEmail(
    env,
    profile.email,
    'Pemulihan akun PIC Ciomy',
    `Pemulihan akun PIC Ciomy\n\nUsername: ${profile.username}\nPassword sementara: ${oneTimePassword}\n\nPassword sementara berlaku 15 menit dan hanya dapat dipakai satu kali. Setelah login, segera buat password baru dari halaman profil PIC.`
  );
  if (!delivery.sent) return bad(emailDeliveryMessage(delivery), 503, { code: 'EMAIL_DELIVERY_FAILED', reason: delivery.reason });
  profile.temporaryPassword = oneTimePassword;
  profile.temporaryPasswordExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  profile.temporaryPasswordUsedAt = '';
  profile.mustChangePassword = true;
  profile.passwordChangeRequired = true;
  profile.recoveryRequestedAt = nowIso();
  await writeState(env, current.state, Number(current.version || 1) + 1);
  return json({ ok: true, message: 'Username dan password sementara sudah dikirim ke email terverifikasi.' });
}

function getCollection(state, key) {
  if (key === 'strategyCalendarAccess') {
    if (!state.strategyCalendarAccess || typeof state.strategyCalendarAccess !== 'object') state.strategyCalendarAccess = { codes: [] };
    if (!Array.isArray(state.strategyCalendarAccess.codes)) state.strategyCalendarAccess.codes = [];
    return state.strategyCalendarAccess.codes;
  }
  if (!Array.isArray(state[key])) state[key] = [];
  return state[key];
}

function saveCollection(state, key, body, session) {
  const rows = getCollection(state, key);
  const id = String(body.id || randomId(key));
  const existing = rows.find(row => String(row.id) === id);
  const record = {
    ...(existing || {}),
    ...body,
    id,
    updatedAt: nowIso(),
    ...(existing?.createdAt ? { createdAt: existing.createdAt } : { createdAt: nowIso() })
  };
  delete record.password;
  delete record.passwordConfirm;
  if (String(session?.role || '').toLowerCase() === 'host' && key === 'cleaningDutyReports') {
    record.hostId = record.hostId || session.principalId;
    record.hostName = record.hostName || session.name;
  }
  const index = rows.findIndex(row => String(row.id) === id);
  if (index >= 0) rows[index] = record;
  else rows.unshift(record);
  return record;
}

function deleteCollection(state, key, body) {
  const rows = getCollection(state, key);
  const id = String(body.id || body.recordId || body.itemId || '');
  if (!id) return null;
  const index = rows.findIndex(row => String(row.id) === id);
  if (index < 0) return null;
  return rows.splice(index, 1)[0];
}

function workerValidTargetDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function validateWorkerDailyTargetPlan(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Format rincian target harian tidak valid.';
  for (const [date, row] of Object.entries(value)) {
    if (!workerValidTargetDate(date) || !row || typeof row !== 'object' || Array.isArray(row)) return 'Tanggal target harian tidak valid.';
    if (!Number.isSafeInteger(Number(row.gmv)) || Number(row.gmv) < 0) return 'Target GMV harian harus berupa bilangan bulat rupiah Rp0 atau lebih.';
    if (!Number.isInteger(Number(row.durationMinutes)) || Number(row.durationMinutes) < 0 || Number(row.durationMinutes) > 1440) return 'Target jam harian harus 0–24 jam.';
    if (row.gmvMode !== undefined && !['automatic', 'manual'].includes(row.gmvMode)) return 'Status target harian tidak valid.';
    const start = row.periodStart === undefined ? '' : String(row.periodStart);
    const end = row.periodEnd === undefined ? '' : String(row.periodEnd);
    if (Boolean(start) !== Boolean(end)) return 'Rentang periode target harian tidak lengkap.';
    if (start || end) {
      if (!workerValidTargetDate(start) || !workerValidTargetDate(end) || end < start) return 'Rentang tanggal target tidak valid.';
      const first = new Date(`${start}T00:00:00Z`).getTime();
      const last = new Date(`${end}T00:00:00Z`).getTime();
      const days = Math.floor((last - first) / 86400000) + 1;
      const timestamp = new Date(`${date}T00:00:00Z`).getTime();
      if (days < 1 || days > 7 || timestamp < first || timestamp > last) return 'Tanggal target harus berada dalam rentang maksimal 7 hari.';
    }
  }
  return '';
}

function normalizeWorkerDailyTargetPlan(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const plan = {};
  for (const [date, row] of Object.entries(source)) {
    if (!workerValidTargetDate(date) || !row || typeof row !== 'object' || Array.isArray(row)) continue;
    plan[date] = {
      gmv: Math.max(0, Math.round(Number(row.gmv) || 0)),
      durationMinutes: Math.min(1440, Math.max(0, Math.round(Number(row.durationMinutes) || 0))),
      gmvMode: row.gmvMode === 'manual' ? 'manual' : 'automatic',
      periodStart: workerValidTargetDate(row.periodStart) ? String(row.periodStart) : '',
      periodEnd: workerValidTargetDate(row.periodEnd) ? String(row.periodEnd) : ''
    };
  }
  return plan;
}

function normalizeSupportItem(body, existing = {}) {
  const inventoryMode = body.inventoryMode === 'sharing' || body.isSharing ? 'sharing' : (existing.inventoryMode || 'stock');
  const stock = Math.max(0, Number(body.stockQuantity ?? existing.stockQuantity ?? body.quantity ?? 0));
  const available = Math.max(0, Number(body.availableQuantity ?? existing.availableQuantity ?? stock));
  return {
    ...existing,
    ...body,
    inventoryMode,
    stockQuantity: inventoryMode === 'sharing' ? stock : stock,
    availableQuantity: inventoryMode === 'sharing' ? stock : available,
    committedQuantity: Math.max(0, Number(body.committedQuantity ?? existing.committedQuantity ?? 0)),
    sharingStatus: inventoryMode === 'sharing' ? (body.sharingStatus || existing.sharingStatus || 'Tersedia') : undefined,
    isAvailable: inventoryMode === 'sharing' ? (body.sharingStatus || existing.sharingStatus || 'Tersedia') !== 'Habis' : available > 0,
    updatedAt: nowIso()
  };
}

function selectedSupportLines(body) {
  const values = body.items || body.lines || body.selections || body.selectedItems || [];
  if (Array.isArray(values)) return values;
  if (values && typeof values === 'object') return Object.entries(values).map(([itemId, quantity]) => ({ itemId, quantity }));
  return [];
}

function confirmSupportPickup(state, body, session) {
  const catalog = getCollection(state, 'supportCatalog');
  const reports = getCollection(state, 'supportReports');
  const lines = selectedSupportLines(body);
  if (!lines.length) throw new Error('Pilih minimal satu Support Host.');
  if (!body.selfie && !body.selfieDataUrl && !body.photo) throw new Error('Selfie wajib diunggah untuk konfirmasi pengambilan Support Host.');
  const pickupId = String(body.pickupId || randomId('support-pickup'));
  const created = [];
  for (const line of lines) {
    const itemId = String(line.itemId || line.supportId || line.catalogId || line.id || '');
    const item = catalog.find(row => String(row.id) === itemId || String(row.name) === itemId);
    if (!item) throw new Error(`Support Host ${itemId || 'yang dipilih'} tidak ditemukan.`);
    const quantity = Math.max(1, Number(line.quantity || line.qty || 1));
    const sharing = item.inventoryMode === 'sharing' || item.isSharing;
    if (!sharing && Number(item.availableQuantity ?? item.stockQuantity ?? 0) < quantity) {
      throw new Error(`Stok ${item.name || itemId} tidak cukup.`);
    }
    if (sharing) {
      if (String(item.sharingStatus || 'Tersedia').toLowerCase() === 'habis') {
        throw new Error(`${item.name || itemId} sedang berstatus habis.`);
      }
      item.sharingStatus = 'Dipakai';
      item.lastUsedBy = session?.principalId || body.hostId || '';
      item.lastUsedAt = nowIso();
    } else {
      item.availableQuantity = Math.max(0, Number(item.availableQuantity ?? item.stockQuantity ?? 0) - quantity);
      item.committedQuantity = Number(item.committedQuantity || 0) + quantity;
      item.isAvailable = item.availableQuantity > 0;
    }
    item.updatedAt = nowIso();
    const record = {
      id: randomId('support-report'),
      pickupId,
      itemId: item.id,
      itemName: item.name || item.title || '',
      category: item.category || item.type || '',
      inventoryMode: sharing ? 'sharing' : 'stock',
      unit: item.unit || line.unit || '',
      quantity,
      status: 'Terpakai',
      hostId: String(session?.role || '').toLowerCase() === 'host' ? session.principalId : (body.hostId || ''),
      hostName: String(session?.role || '').toLowerCase() === 'host' ? session.name : (body.hostName || ''),
      selfie: body.selfie || body.selfieDataUrl || body.photo || line.selfie || '',
      studio: body.studio || line.studio || '',
      purpose: body.purpose || line.purpose || 'Support Host',
      note: body.note || line.note || '',
      pickedAt: nowIso(),
      confirmedAt: nowIso(),
      date: body.date || today(),
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    reports.unshift(record);
    created.push(record);
  }
  return { pickupId, records: created };
}

function upsertTargets(state, body) {
  const money = value => {
    const parsed = typeof value === 'number' ? value : Number(String(value ?? '').replace(/[^0-9-]/g, ''));
    return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
  };
  if (Array.isArray(body.hosts)) {
    for (const incoming of body.hosts) {
      const index = state.hosts.findIndex(host => String(host.id) === String(incoming.id));
      if (index >= 0) {
        const existing = state.hosts[index];
        state.hosts[index] = { ...existing, ...incoming,
          ...(incoming.monthlyTarget === undefined ? { monthlyTarget: existing.monthlyTarget } : {}),
          ...(incoming.dailyTargetPlan === undefined ? {} : { dailyTargetPlan: normalizeWorkerDailyTargetPlan(incoming.dailyTargetPlan) }),
          updatedAt: nowIso() };
      }
    }
  }
  if (body.month || body.globalMonthly !== undefined || body.companyMonthly !== undefined || body.companyMonthlyAllocations !== undefined || body.companyWeekly !== undefined || body.teamMonthly !== undefined || body.globalDaily !== undefined || body.hostTargetMode !== undefined || body.freelanceAutoSettings !== undefined) {
    const currentTargets = state.targets || {};
    const companyMonthly = money(body.companyMonthly ?? body.globalMonthly ?? currentTargets.companyMonthly ?? currentTargets.globalMonthly);
    const teamMonthly = Math.min(companyMonthly, money(body.teamMonthly ?? currentTargets.teamMonthly));
    const companyWeekly = body.companyWeekly !== undefined
      ? money(body.companyWeekly)
      : body.globalDaily !== undefined
        ? money(body.globalDaily) * 7
        : money(currentTargets.companyWeekly ?? money(currentTargets.globalDaily) * 7);
    state.targets = {
      ...currentTargets,
      ...body,
      month: /^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.month || '')) ? String(body.month) : currentTargets.month || today().slice(0, 7),
      companyMonthly,
      teamMonthly,
      globalMonthly: companyMonthly,
      companyWeekly,
      globalDaily: Math.floor(companyWeekly / 7),
      updatedAt: nowIso()
    };
    delete state.targets.hosts;
  }
}

async function maybeStoreBlob(env, body, record) {
  const data = body?.fileData || body?.selfieDataUrl;
  if (!env?.BUCKET || typeof data !== 'string' || data.length < 10000) return record;
  const match = data.match(/^data:([^;]+);base64,(.*)$/s);
  if (!match) return record;
  const key = `uploads/${today()}/${randomId('file')}`;
  const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
  await env.BUCKET.put(key, bytes, { httpMetadata: { contentType: match[1] } });
  record.r2Key = key;
  record.hasFile = true;
  if (record.fileData) delete record.fileData;
  if (record.selfieDataUrl) delete record.selfieDataUrl;
  return record;
}

function parseDataUrl(data) {
  if (typeof data !== 'string') return null;
  const match = data.match(/^data:([^;]+);base64,(.*)$/s);
  if (!match) return null;
  return { contentType: match[1], encoded: match[2] };
}

function workerTutorialMime(value) {
  const mime = String(value || '').trim().toLowerCase().split(';')[0];
  return ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'].includes(mime) ? mime : '';
}

function mediaUrlForKey(key) {
  return `/api/media/${encodeURIComponent(key)}`;
}

async function storeImageDataUrl(env, data, prefix = 'images') {
  const parsed = parseDataUrl(data);
  if (!parsed || !env?.BUCKET) return null;
  const bytes = Uint8Array.from(atob(parsed.encoded), char => char.charCodeAt(0));
  if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw new Error('Ukuran foto maksimal 4 MB setelah diproses.');
  const extension = parsed.contentType.split('/')[1]?.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
  const key = `${prefix}/${today()}/${randomId('media')}.${extension}`;
  await env.BUCKET.put(key, bytes, { httpMetadata: { contentType: parsed.contentType, cacheControl: 'public, max-age=31536000, immutable' } });
  return { key, url: mediaUrlForKey(key) };
}

function validateAbsenceDocument(data, maxBytes = 4 * 1024 * 1024) {
  const parsed = parseDataUrl(String(data || '').trim());
  if (!parsed || !/^(?:image\/(?:jpeg|jpg|png|webp)|application\/pdf)$/i.test(parsed.contentType)) return false;
  try {
    const bytes = Uint8Array.from(atob(parsed.encoded), char => char.charCodeAt(0));
    return bytes.length > 0 && bytes.length <= maxBytes;
  } catch {
    return false;
  }
}

async function maybeStoreImageFields(env, body, record, fields = [], prefix = 'images') {
  if (!record || !env?.BUCKET) return record;
  for (const [inputField, outputField] of fields) {
    const value = body?.[inputField] || record?.[outputField];
    if (!parseDataUrl(value)) continue;
    const stored = await storeImageDataUrl(env, value, prefix);
    if (stored) record[outputField] = stored.url;
  }
  return record;
}

async function maybeStoreReportImageList(env, images, prefix = 'reports') {
  const source = Array.isArray(images) ? images : [];
  const output = [];
  for (const value of source.slice(0, 8)) {
    const raw = String(value || '');
    if (!raw) continue;
    if (!parseDataUrl(raw) || !env?.BUCKET) {
      output.push(raw);
      continue;
    }
    const stored = await storeImageDataUrl(env, raw, prefix);
    output.push(stored?.url || raw);
  }
  return output;
}

function assetRowsForPublic(state, range = {}) {
  const start = new Date(range.borrowStart || 0).getTime();
  const end = new Date(range.borrowEnd || 0).getTime();
  return (state.assets || []).filter(asset => asset.status !== 'Nonaktif').map(asset => {
    const reserved = (state.assetLoans || []).filter(loan => ['Menunggu', 'Disetujui'].includes(loan.status)
      && (!start || !end || new Date(loan.borrowStart || 0).getTime() < end) && (!start || !end || new Date(loan.borrowEnd || 0).getTime() > start))
      .reduce((sum, loan) => sum + (loan.items || []).filter(item => String(item.assetId) === String(asset.id)).reduce((rowSum, item) => rowSum + Number(item.quantity || 0), 0), 0);
    const quantity = Math.max(0, Number(asset.quantity || 0));
    return { ...asset, availabilityStatus: reserved >= quantity && quantity > 0 ? 'Sedang Dipinjam' : `Tersedia ${Math.max(0, quantity - reserved)} unit`, availableQuantity: Math.max(0, quantity - reserved) };
  });
}

function receiptTemplate(state) {
  return state.assetLoanReceiptTemplate || {
    companyName: 'CIOMY', title: 'Bukti Peminjaman Aset', subtitle: 'Live Operations', intro: 'Dokumen serah terima aset.',
    assetHeading: 'Detail Aset', responsibilityText: 'Peminjam bertanggung jawab atas aset selama periode peminjaman.',
    requesterLabel: 'Peminjam', picLabel: 'PIC', codeLabel: 'Kode', periodLabel: 'Periode', purposeLabel: 'Tujuan', decisionLabel: 'Keputusan', footer: 'Ciomy Live Operations',
    showSelfie: true, showItemValue: true, showSignatures: true
  };
}

function publicAssetPayload(state, range = {}) {
  return { assets: publicState(assetRowsForPublic(state, range)), receiptTemplate: publicState(receiptTemplate(state)) };
}

function findAssetCode(state, codeValue) {
  return (state.assetLoanCodes || []).find(item => String(item.code || '').toUpperCase() === String(codeValue || '').trim().toUpperCase() && item.status !== 'Nonaktif') || null;
}

async function publicAssetEndpoint(request, env, path) {
  const body = await request.json().catch(() => ({}));
  const current = await readState(env);
  const state = current.state;
  if (path === '/api/public/asset-loans/code') {
    const code = `AST-${today().replaceAll('-', '')}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    const record = { id: randomId('asset-code'), code, status: 'Aktif', createdAt: nowIso(), updatedAt: nowIso() };
    state.assetLoanCodes.unshift(record);
    await writeState(env, state, Number(current.version || 1) + 1);
    return json({ ok: true, code, ...publicAssetPayload(state) });
  }
  const code = findAssetCode(state, body.code);
  if (!code) return bad('Kode peminjaman aset tidak ditemukan atau sudah tidak aktif.', 404);
  if (path === '/api/public/asset-loans/access' || path === '/api/public/asset-loans/status') {
    const loan = (state.assetLoans || []).find(item => String(item.code).toUpperCase() === String(code.code).toUpperCase()) || null;
    return json({ ok: true, loan: loan ? publicState(loan) : null, ...publicAssetPayload(state, body) });
  }
  if (path === '/api/public/asset-loans/submit') {
    if (!body.requesterName || !body.division || !body.purpose || !Array.isArray(body.items) || !body.items.length) return bad('Data peminjaman belum lengkap.', 400);
    const catalog = new Map(assetRowsForPublic(state, body).map(item => [String(item.id), item]));
    const items = body.items.map(item => {
      const asset = catalog.get(String(item.assetId));
      if (!asset || Number(asset.availableQuantity || 0) < Number(item.quantity || 0)) throw new Error(`${asset?.name || 'Aset'} tidak tersedia pada rentang tersebut.`);
      return { ...item, assetName: asset.name, studioName: asset.studioName || '', unitPrice: Number(asset.unitPrice || 0) };
    });
    const loan = { id: randomId('asset-loan'), code: code.code, requesterName: body.requesterName, division: body.division, purpose: body.purpose, borrowStart: body.borrowStart, borrowEnd: body.borrowEnd, selfie: body.selfie || '', requesterSignature: body.requesterSignature || '', items, status: 'Menunggu', requestedAt: nowIso(), picViewedAt: '', createdAt: nowIso(), updatedAt: nowIso() };
    state.assetLoans.unshift(loan);
    code.loanId = loan.id;
    code.updatedAt = nowIso();
    await writeState(env, state, Number(current.version || 1) + 1);
    return json({ ok: true, loan: publicState(loan), ...publicAssetPayload(state, body) });
  }
  return bad('Permintaan peminjaman aset tidak dikenali.', 404);
}

async function publicStrategyCalendarEndpoint(request, env) {
  const body = await request.json().catch(() => ({}));
  const current = await readState(env);
  const code = (current.state.strategyCalendarAccess?.codes || []).find(item => item.status === 'Aktif' && String(item.code || '').toLowerCase() === String(body.code || '').trim().toLowerCase());
  if (!code) return bad('Kode kalender strategi tidak valid.', 401);
  code.usageCount = Number(code.usageCount || 0) + 1;
  code.lastUsedAt = nowIso();
  current.state.strategyCalendarAccess.accessLogs = current.state.strategyCalendarAccess.accessLogs || [];
  current.state.strategyCalendarAccess.accessLogs.unshift({ id: randomId('calendar-access'), codeId: code.id, codeLabel: code.label, loginAt: nowIso(), status: 'Berhasil' });
  await writeState(env, current.state, Number(current.version || 1) + 1);
  const month = String(body.month || today().slice(0, 7));
  const calendar = [...(current.state.campaignEvents || []), ...(current.state.campaigns || [])].filter(item => String(item.date || item.startDate || '').startsWith(month));
  const dayStyles = current.state.campaignCalendarDays || [];
  return json({ ok: true, codeLabel: code.label || 'Kalender Strategi', calendar: calendar.map(item => ({ ...item })), dayStyles: dayStyles.map(item => ({ ...item })) });
}

/* -------------------------------------------------------------------------
   Canonical online Host/live helpers

   The local Node server had these rules, but the first Sites Worker only
   exposed the generic collection mutator.  The UI therefore called valid
   endpoints that silently fell through to a 404.  Keep the online contract
   explicit here so attendance, live start, report, and handover all commit
   one canonical D1 state that every role reads.
-------------------------------------------------------------------------- */
function onlineRole(session) {
  return String(session?.role || '').trim().toLowerCase();
}

function onlineUniqueIds(values) {
  return [...new Set((Array.isArray(values) ? values : [values])
    .map(value => String(value || '').trim()).filter(Boolean))];
}

function onlineScheduleHostIds(schedule) {
  return onlineUniqueIds([...(Array.isArray(schedule?.hostIds) ? schedule.hostIds : []), schedule?.hostId, schedule?.primaryHostId]);
}

function onlineScheduleIncludesHost(schedule, hostId) {
  return onlineScheduleHostIds(schedule).includes(String(hostId || '').trim());
}

/* Target Freelance is computed from the complete PIC schedule before Host
   state is filtered to the signed-in account. Only that Host's resulting
   target is returned, so the automatic distribution stays private while
   matching the browser and local-server calculation. */
function normalizeWorkerFreelanceTargetSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const integer = (raw, fallback, min, max) => {
    const number = Number(raw);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
  };
  const multiplier = (raw, fallback) => {
    const number = Number(raw);
    return Number.isFinite(number) && number >= 1 && number <= 10 ? Math.round(number * 100) / 100 : fallback;
  };
  return {
    referenceMinutes: integer(source.referenceMinutes, 60, 1, 1440),
    gmvPerReference: integer(source.gmvPerReference, 475000, 0, 1000000000000),
    defaultShiftMinutes: integer(source.defaultShiftMinutes, 240, 0, 1440),
    twinDateMultiplier: multiplier(source.twinDateMultiplier, 2),
    day25Multiplier: multiplier(source.day25Multiplier, 1.5)
  };
}

function workerFreelanceTargetClockMinutes(value) {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hours = Number(match[1]), minutes = Number(match[2]);
  return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
}

function workerFreelanceScheduleDurationMinutes(schedule) {
  const start = workerFreelanceTargetClockMinutes(schedule?.start || schedule?.startTime);
  const end = workerFreelanceTargetClockMinutes(schedule?.end || schedule?.endTime);
  if (start === null || end === null) return 0;
  let duration = end - start;
  if (duration < 0) duration += 1440;
  if (schedule?.breakMode !== 'Tanpa istirahat' && schedule?.breakStart && schedule?.breakEnd) {
    const breakStart = workerFreelanceTargetClockMinutes(schedule.breakStart);
    const breakEnd = workerFreelanceTargetClockMinutes(schedule.breakEnd);
    if (breakStart !== null && breakEnd !== null) {
      let breakDuration = breakEnd - breakStart;
      if (breakDuration < 0) breakDuration += 1440;
      duration -= breakDuration;
    }
  }
  return Math.min(1440, Math.max(0, Math.round(duration)));
}

function workerFreelanceAssignedHostIds(schedule) {
  const ids = onlineScheduleHostIds(schedule);
  const kind = String(schedule?.scheduleType || schedule?.assignmentType || '').trim().toLowerCase();
  if (['individual', 'personal', 'single', 'orang'].includes(kind)) {
    const owner = String(schedule?.hostId || schedule?.primaryHostId || ids[0] || '').trim();
    return owner ? [owner] : [];
  }
  return ids;
}

function workerFreelanceDateMultiplier(date, settings) {
  const match = String(date || '').match(/^\d{4}-(\d{2})-(\d{2})$/);
  if (!match) return 1;
  const month = Number(match[1]), day = Number(match[2]);
  if (day === month || day === month - 1) return settings.twinDateMultiplier;
  if (day === 25) return settings.day25Multiplier;
  return 1;
}

function workerFreelanceComputeDateTargets(state, date, settingsValue) {
  const settings = normalizeWorkerFreelanceTargetSettings(settingsValue || state?.targets?.freelanceAutoSettings);
  const day = String(date || '').slice(0, 10);
  const activeHosts = (Array.isArray(state?.hosts) ? state.hosts : [])
    .filter(host => String(host?.employment || '').trim().toLocaleLowerCase('id-ID').includes('freelance')
      && String(host?.accountStatus || 'Aktif').trim().toLocaleLowerCase('id-ID') !== 'nonaktif')
    .map(host => ({ ...host, id: String(host.id || '') })).filter(host => host.id);
  const hostById = new Map(activeHosts.map(host => [host.id, host]));
  const scheduledMinutes = new Map(activeHosts.map(host => [host.id, 0]));
  const scheduledIds = new Set();
  for (const schedule of Array.isArray(state?.schedules) ? state.schedules : []) {
    if (String(schedule?.date || '').slice(0, 10) !== day) continue;
    const duration = workerFreelanceScheduleDurationMinutes(schedule);
    if (duration <= 0) continue;
    for (const hostId of workerFreelanceAssignedHostIds(schedule)) {
      if (!hostById.has(hostId)) continue;
      scheduledIds.add(hostId);
      scheduledMinutes.set(hostId, Math.min(1440, (scheduledMinutes.get(hostId) || 0) + duration));
    }
  }
  const multiplier = workerFreelanceDateMultiplier(day, settings);
  const amountForDuration = minutes => Math.max(0, Math.round(settings.gmvPerReference * minutes / settings.referenceMinutes * multiplier));
  const scheduledOrder = [...scheduledIds].sort((a, b) => a.localeCompare(b, 'id'));
  const rows = activeHosts.map(host => {
    const scheduled = scheduledIds.has(host.id);
    const durationMinutes = scheduled ? scheduledMinutes.get(host.id) || 0 : 0;
    const baselineMinutes = scheduled ? durationMinutes : settings.defaultShiftMinutes;
    return { hostId: host.id, hostName: String(host.name || 'Host'), scheduled, durationMinutes, baselineMinutes, baseGmv: amountForDuration(baselineMinutes), redistributedGmv: 0, targetGmv: 0, transferredOutGmv: 0 };
  });
  const rowById = new Map(rows.map(row => [row.hostId, row]));
  const scheduledRows = scheduledOrder.map(id => rowById.get(id)).filter(Boolean);
  const absentRows = rows.filter(row => !row.scheduled);
  const absentPoolGmv = absentRows.reduce((sum, row) => sum + row.baseGmv, 0);
  absentRows.forEach(row => { row.transferredOutGmv = row.baseGmv; });
  const baseShare = scheduledRows.length ? Math.floor(absentPoolGmv / scheduledRows.length) : 0;
  const remainder = scheduledRows.length ? absentPoolGmv % scheduledRows.length : 0;
  scheduledRows.forEach((row, index) => { row.redistributedGmv = baseShare + (index < remainder ? 1 : 0); row.targetGmv = row.baseGmv + row.redistributedGmv; });
  const unallocatedGmv = scheduledRows.length ? 0 : absentPoolGmv;
  return {
    date: day, multiplier, activeCount: activeHosts.length, scheduledCount: scheduledRows.length,
    absentCount: absentRows.length, scheduledBaseGmv: scheduledRows.reduce((sum, row) => sum + row.baseGmv, 0),
    redistributedGmv: scheduledRows.reduce((sum, row) => sum + row.redistributedGmv, 0),
    baselineTotalGmv: rows.reduce((sum, row) => sum + row.baseGmv, 0),
    assignedGmv: rows.reduce((sum, row) => sum + row.targetGmv, 0), unallocatedGmv, rows
  };
}

function workerFreelanceAllocateProportionally(totalValue, weightsValue) {
  const total = Math.max(0, Math.round(Number(totalValue) || 0));
  const weights = Array.isArray(weightsValue) ? weightsValue.map(value => Math.max(0, Number(value) || 0)) : [];
  const weightTotal = weights.reduce((sum, value) => sum + value, 0);
  if (!weights.length || !weightTotal || !total) return weights.map(() => 0);
  const rows = weights.map((weight, index) => { const exact = total * weight / weightTotal; return { index, amount: Math.floor(exact), remainder: exact - Math.floor(exact) }; });
  let remainder = total - rows.reduce((sum, row) => sum + row.amount, 0);
  rows.slice().sort((a, b) => b.remainder - a.remainder || a.index - b.index).slice(0, remainder).forEach(row => { rows[row.index].amount += 1; });
  return rows.map(row => row.amount);
}

function workerFreelanceReduceFutureTargets(targets, fromIndex, amountValue) {
  const indexes = [];
  for (let index = Math.max(0, Number(fromIndex) || 0); index < targets.length; index += 1) if (targets[index] > 0) indexes.push(index);
  const weights = indexes.map(index => targets[index]);
  const available = weights.reduce((sum, value) => sum + value, 0);
  const reduction = Math.min(available, Math.max(0, Math.round(Number(amountValue) || 0)));
  if (!indexes.length || !reduction) return 0;
  const next = workerFreelanceAllocateProportionally(available - reduction, weights);
  indexes.forEach((index, offset) => { targets[index] = next[offset]; });
  return reduction;
}

function workerFreelanceComputeMonthTargets(state, month, settingsValue) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return { month: '', dayCount: 0, assignedGmv: 0, baselineAssignedGmv: 0, actualGmv: 0, remainingGmv: 0, unallocatedGmv: 0, rows: [], dates: [] };
  const dayCount = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  const settings = normalizeWorkerFreelanceTargetSettings(settingsValue || state?.targets?.freelanceAutoSettings);
  const dates = [], summaryByHost = new Map();
  let baselineAssignedGmv = 0, unallocatedGmv = 0;
  for (let day = 1; day <= dayCount; day += 1) {
    const date = `${match[1]}-${match[2]}-${String(day).padStart(2, '0')}`;
    const summary = workerFreelanceComputeDateTargets(state, date, settings);
    baselineAssignedGmv += summary.assignedGmv;
    unallocatedGmv += summary.unallocatedGmv;
    summary.rows.forEach(row => {
      const current = summaryByHost.get(row.hostId) || { hostId: row.hostId, hostName: row.hostName, scheduledDays: 0, durationMinutes: 0, targetGmv: 0, redistributedGmv: 0, transferredOutGmv: 0, actualGmv: 0 };
      if (row.scheduled) current.scheduledDays += 1;
      current.durationMinutes += row.durationMinutes;
      current.targetGmv += row.targetGmv;
      current.redistributedGmv += row.redistributedGmv;
      current.transferredOutGmv += row.transferredOutGmv;
      summaryByHost.set(row.hostId, current);
    });
    dates.push({ ...summary, baselineAssignedGmv: summary.assignedGmv, rows: summary.rows.map(row => ({
      ...row, plannedTargetGmv: row.targetGmv, carryInGmv: 0, performanceAdjustmentGmv: 0,
      actualGmv: Math.max(0, Math.round(Number(state?.freelanceActualGmvByHostDate?.[date]?.[row.hostId]) || 0))
    })) });
  }
  const asOfDate = /^\d{4}-\d{2}-\d{2}$/.test(String(state?.freelanceTargetAsOfDate || '')) ? String(state.freelanceTargetAsOfDate) : today();
  const dailyByHost = new Map();
  for (const host of summaryByHost.values()) {
    const planned = dates.map(item => Number(item.rows.find(row => row.hostId === host.hostId)?.targetGmv) || 0);
    let debt = 0;
    const hostDays = [];
    dates.forEach((summary, index) => {
      const source = summary.rows.find(row => row.hostId === host.hostId);
      if (!source) { hostDays.push(null); return; }
      const carryInGmv = source.scheduled ? debt : 0;
      const targetGmv = source.scheduled ? Math.max(0, Math.round(planned[index] + debt)) : 0;
      const actualGmv = Math.max(0, Math.round(Number(state?.freelanceActualGmvByHostDate?.[summary.date]?.[host.hostId]) || 0));
      const row = { ...source, targetGmv, carryInGmv, performanceAdjustmentGmv: targetGmv - source.plannedTargetGmv - carryInGmv, actualGmv, currentShortfallGmv: Math.max(0, targetGmv - actualGmv), remainingTargetGmv: Math.max(0, targetGmv - actualGmv), overTargetGmv: Math.max(0, actualGmv - targetGmv) };
      hostDays.push(row);
      if (summary.date > asOfDate) { if (source.scheduled) debt = 0; row.carryOutGmv = debt; return; }
      if (!source.scheduled) {
        if (debt > 0) { const paid = Math.min(debt, actualGmv); debt -= paid; workerFreelanceReduceFutureTargets(planned, index + 1, Math.max(0, actualGmv - paid)); }
        else if (actualGmv > 0) workerFreelanceReduceFutureTargets(planned, index + 1, actualGmv);
      } else {
        const difference = targetGmv - actualGmv;
        if (difference > 0) debt = difference;
        else { debt = 0; if (difference < 0) workerFreelanceReduceFutureTargets(planned, index + 1, -difference); }
      }
      row.carryOutGmv = debt;
    });
    dailyByHost.set(String(host.hostId), hostDays);
  }
  let actualGmv = 0;
  dates.forEach((summary, index) => {
    summary.rows = summary.rows.map(row => dailyByHost.get(String(row.hostId))?.[index] || row);
    summary.assignedGmv = summary.rows.reduce((sum, row) => sum + (row.scheduled ? row.targetGmv : 0), 0);
    summary.actualGmv = summary.rows.reduce((sum, row) => sum + row.actualGmv, 0);
    summary.remainingGmv = Math.max(0, summary.baselineAssignedGmv - summary.actualGmv);
    actualGmv += summary.actualGmv;
  });
  summaryByHost.forEach((row, hostId) => {
    row.actualGmv = dates.reduce((sum, summary) => sum + Math.max(0, Math.round(Number(state?.freelanceActualGmvByHostDate?.[summary.date]?.[hostId]) || 0)), 0);
    row.remainingGmv = Math.max(0, row.targetGmv - row.actualGmv);
    row.overTargetGmv = Math.max(0, row.actualGmv - row.targetGmv);
    const future = dates.find(summary => summary.date > asOfDate && summary.rows.some(item => item.hostId === hostId && item.scheduled && item.targetGmv > 0));
    const futureRow = future?.rows.find(item => item.hostId === hostId && item.scheduled && item.targetGmv > 0);
    row.nextTargetDate = future?.date || '';
    row.nextTargetGmv = Math.max(0, Number(futureRow?.targetGmv) || 0);
    row.carriedDebtGmv = Math.max(0, Number(dailyByHost.get(String(hostId))?.at(-1)?.carryOutGmv) || 0);
  });
  return { month: `${match[1]}-${match[2]}`, dayCount, assignedGmv: [...summaryByHost.values()].reduce((sum, row) => sum + row.targetGmv, 0), baselineAssignedGmv, actualGmv, remainingGmv: Math.max(0, baselineAssignedGmv - actualGmv), unallocatedGmv, asOfDate, rows: [...summaryByHost.values()].sort((a, b) => a.hostName.localeCompare(b.hostName, 'id')), dates };
}

const workerFreelanceProjectionCache = new WeakMap();

function workerFreelanceActualGmvByHostDate(state, month) {
  const actuals = {};
  const add = (date, hostId, amount) => {
    const day = String(date || '').slice(0, 10), id = String(hostId || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !day.startsWith(month) || !id) return;
    if (!actuals[day]) actuals[day] = {};
    actuals[day][id] = Math.max(0, Math.round(Number(amount) || 0));
  };
  const reports = hostSummaryDedupeReports(state?.liveReports || []).filter(row => String(row?.date || '').slice(0, 10).startsWith(month));
  const reportsByHostDate = new Map();
  reports.forEach(report => {
    const date = String(report?.date || '').slice(0, 10);
    const ids = onlineLiveHostIds(report);
    const total = hostSummaryReportGmv(report);
    ids.forEach((hostId, index) => {
      const isTeam = onlineIsTeamSchedule(report) && ids.length > 1;
      const amount = isTeam ? splitIntegerGmv(total, index, ids.length) : total;
      const key = `${date}|${hostId}`;
      reportsByHostDate.set(key, (reportsByHostDate.get(key) || 0) + amount);
    });
  });
  const attendanceByHostDate = new Map();
  (Array.isArray(state?.attendance) ? state.attendance : []).forEach(row => {
    const date = String(row?.date || '').slice(0, 10), hostId = String(row?.hostId || '').trim();
    if (!date.startsWith(month) || !hostId || row?.status === 'Dibatalkan') return;
    const key = `${date}|${hostId}`;
    attendanceByHostDate.set(key, (attendanceByHostDate.get(key) || 0) + Math.max(0, Number(row?.actualGmv) || 0));
  });
  const liveByHostDate = new Map();
  Object.values(state?.liveSessions || {}).forEach(live => {
    if (live?.active !== true) return;
    const ids = onlineLiveHostIds(live);
    if (!ids.length) return;
    const attendance = (state?.attendance || []).find(row => String(row?.id || '') === String(live?.attendanceId || ''));
    const schedule = (state?.schedules || []).find(row => String(row?.id || '') === String(live?.scheduleId || ''));
    const date = String(live?.date || attendance?.date || schedule?.date || today()).slice(0, 10);
    const baseline = live?.segmentBaseline && typeof live.segmentBaseline === 'object' ? live.segmentBaseline : {};
    const total = (Array.isArray(live?.accounts) ? live.accounts : []).filter(account => account?.active !== false)
      .reduce((sum, account) => {
        const id = String(account?.accountId || account?.id || '');
        return sum + Math.max(0, Number(account?.cumulativeGmv || 0) - Number(baseline[id] || 0));
      }, 0);
    ids.forEach((hostId, index) => {
      const share = ids.length > 1 ? splitIntegerGmv(total, index, ids.length) : Math.round(total);
      const key = `${date}|${hostId}`;
      liveByHostDate.set(key, (liveByHostDate.get(key) || 0) + share);
    });
  });
  const keys = new Set([...reportsByHostDate.keys(), ...attendanceByHostDate.keys(), ...liveByHostDate.keys()]);
  keys.forEach(key => {
    const [date, hostId] = key.split('|');
    const reportGmv = reportsByHostDate.get(key) || 0;
    const attendanceGmv = attendanceByHostDate.get(key) || 0;
    const liveGmv = liveByHostDate.get(key) || 0;
    add(date, hostId, reportGmv > 0 ? reportGmv + liveGmv : liveGmv > 0 ? Math.max(attendanceGmv, liveGmv) : attendanceGmv);
  });
  return actuals;
}

function workerFreelanceMonthProjection(state, month, settingsValue) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) return { month: '', rows: [], dates: [] };
  const settings = normalizeWorkerFreelanceTargetSettings(settingsValue || state?.targets?.freelanceAutoSettings);
  let monthCache = workerFreelanceProjectionCache.get(state);
  if (!monthCache) { monthCache = new Map(); workerFreelanceProjectionCache.set(state, monthCache); }
  const key = `${month}|${JSON.stringify(settings)}|${today()}`;
  if (!monthCache.has(key)) {
    const projectedState = {
      ...state,
      freelanceActualGmvByHostDate: workerFreelanceActualGmvByHostDate(state, month),
      freelanceTargetAsOfDate: today()
    };
    monthCache.set(key, workerFreelanceComputeMonthTargets(projectedState, month, settings));
  }
  return monthCache.get(key);
}

function workerFreelanceTargetsForDate(state, date, settingsValue) {
  const day = String(date || '').slice(0, 10);
  const month = workerFreelanceMonthProjection(state, day.slice(0, 7), settingsValue);
  return month.dates.find(row => row.date === day) || { date: day, rows: [] };
}

function workerFreelanceTargetsForMonth(state, month, settingsValue) {
  return workerFreelanceMonthProjection(state, month, settingsValue);
}

function onlineIsTeamSchedule(schedule) {
  const type = String(schedule?.scheduleType || schedule?.assignmentType || schedule?.liveType || '').trim().toLowerCase();
  if (['individual', 'personal', 'single', 'orang'].includes(type)) return false;
  return ['team', 'team-live', 'shared', 'bersama', 'kelompok'].includes(type) || onlineScheduleHostIds(schedule).length > 1;
}

function onlineLiveHostIds(live) {
  return onlineUniqueIds([...(Array.isArray(live?.hostIds) ? live.hostIds : []), ...(Array.isArray(live?.sharedHostIds) ? live.sharedHostIds : []), live?.hostId]);
}

function onlineStudioNames(state, activeOnly = false) {
  const configured = Array.isArray(state?.studios) ? state.studios
    .map(item => ({ ...item, name: String(item?.name || '').trim() }))
    .filter(item => item.name && (!activeOnly || item.status !== 'Nonaktif')) : [];
  const names = configured.map(item => item.name);
  Object.keys(state?.liveSessions || {}).forEach(name => { if (name && (!activeOnly || !configured.length || configured.some(item => item.name === name))) names.push(name); });
  const result = [...new Set(names)];
  return result.length ? result : ['Studio 1', 'Studio 2'];
}

function onlineValidStudio(state, studio, activeOnly = false) {
  const name = String(studio || '').trim();
  if (!name) return false;
  const item = (state.studios || []).find(row => String(row.name || '').trim() === name);
  if (item) return !activeOnly || item.status !== 'Nonaktif';
  return !activeOnly && onlineStudioNames(state).includes(name);
}

function onlineStudioOccupied(live) {
  if (!live || typeof live !== 'object') return false;
  if (live.active || live.reserved) return true;
  return live.status === 'Istirahat' && live.breakUntil && new Date(live.breakUntil).getTime() > Date.now();
}

function onlineCompletedAttendance(status) {
  return ['Selesai', 'Selesai Backup', 'Dibatalkan'].includes(String(status || ''));
}

function onlineDateTime(date, time) {
  const cleanDate = String(date || today()).slice(0, 10);
  const cleanTime = /^\d{2}:\d{2}/.test(String(time || '')) ? String(time).slice(0, 5) : '00:00';
  return new Date(`${cleanDate}T${cleanTime}:00+07:00`);
}

function onlineScheduleMinutes(schedule) {
  if (!schedule) return 0;
  const parts = value => {
    const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    return match ? Number(match[1]) * 60 + Number(match[2]) : 0;
  };
  const start = parts(schedule.start);
  let end = parts(schedule.end);
  if (end <= start) end += 1440;
  let minutes = Math.max(0, end - start);
  const breakStart = parts(schedule.breakStart);
  let breakEnd = parts(schedule.breakEnd);
  if (schedule.breakStart && schedule.breakEnd) {
    if (breakEnd <= breakStart) breakEnd += 1440;
    minutes = Math.max(0, minutes - Math.max(0, breakEnd - breakStart));
  }
  return minutes;
}

function onlineTiming(schedule, at, labelEarly = 'Lebih Awal') {
  const scheduledStart = onlineDateTime(schedule?.date || today(), schedule?.start);
  const offset = Math.floor((at.getTime() - scheduledStart.getTime()) / 60000);
  const early = offset < 0 ? Math.max(1, Math.ceil(Math.abs(offset))) : 0;
  const late = offset > 3 ? offset : 0;
  return {
    scheduledStartAt: scheduledStart.toISOString(),
    earlyMinutes: early,
    lateMinutes: late,
    isEarly: early > 0,
    isLate: late > 0,
    punctualityStatus: early ? labelEarly : late ? 'Terlambat' : 'Tepat Waktu'
  };
}

function onlinePresenceVerified(record) {
  const location = record?.location || {};
  return Boolean(record && record.status !== 'Dibatalkan' && record.attendanceConfirmed !== false
    && /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(String(record.selfie || ''))
    && Number.isFinite(Number(location.latitude)) && Number.isFinite(Number(location.longitude))
    && Number(location.accuracy) > 0);
}

function onlineResumeGeoPoint(value) {
  const source = value && typeof value === 'object' ? value : {};
  const latitude = Number(source.latitude);
  const longitude = Number(source.longitude);
  const accuracy = Number(source.accuracy);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy) || accuracy <= 0) return null;
  return { latitude, longitude, accuracy, verifiedAt: String(source.verifiedAt || nowIso()) };
}

function onlineResumeGeoDistanceMeters(left, right) {
  const a = onlineResumeGeoPoint(left);
  const b = onlineResumeGeoPoint(right);
  if (!a || !b) return Number.POSITIVE_INFINITY;
  const toRadians = value => value * Math.PI / 180;
  const latitude = toRadians(b.latitude - a.latitude);
  const longitude = toRadians(b.longitude - a.longitude);
  const haversine = Math.sin(latitude / 2) ** 2
    + Math.cos(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude)) * Math.sin(longitude / 2) ** 2;
  return 2 * 6371000 * Math.atan2(Math.sqrt(haversine), Math.sqrt(Math.max(0, 1 - haversine)));
}

function onlineOfficeResumeLocationCheck(state, attendance, location) {
  const current = onlineResumeGeoPoint(location);
  if (!current) return { ok: false, code: 'RESUME_LOCATION_REQUIRED', message: 'Aktifkan izin lokasi dan coba klik Lanjut Live lagi.' };
  const linkedPresence = attendance?.presenceId
    ? (state.presenceRecords || []).find(item => String(item.id) === String(attendance.presenceId))
    : (state.presenceRecords || []).find(item => String(item.hostId) === String(attendance?.hostId) && String(item.date) === String(attendance?.date) && item.status !== 'Dibatalkan');
  const anchor = onlineResumeGeoPoint(attendance?.location) || onlineResumeGeoPoint(linkedPresence?.location);
  if (!anchor) return { ok: false, code: 'OFFICE_LOCATION_UNAVAILABLE', message: 'Lokasi kantor pada absensi awal belum tersedia. Ulangi absensi kehadiran dengan GPS yang aktif sebelum melanjutkan live.' };
  const officeRadius = Math.min(500, Math.max(50, Number(state.operationalSettings?.officeRadiusMeters) || 150));
  const distanceMeters = onlineResumeGeoDistanceMeters(anchor, current);
  const allowedRadiusMeters = officeRadius + Math.min(100, current.accuracy) + Math.min(50, anchor.accuracy);
  if (!Number.isFinite(distanceMeters) || distanceMeters > allowedRadiusMeters) {
    return { ok: false, code: 'OFFICE_GEOFENCE_FAILED', distanceMeters: Math.round(distanceMeters), allowedRadiusMeters: Math.round(allowedRadiusMeters), message: `Live belum dapat dilanjutkan karena Anda berada di luar area kantor (jarak terdeteksi sekitar ${Math.round(distanceMeters)} m). Kembali ke area kantor lalu coba lagi.` };
  }
  return { ok: true, location: current, distanceMeters: Math.round(distanceMeters), allowedRadiusMeters: Math.round(allowedRadiusMeters) };
}

function onlineSessionAccounts(live) {
  const rows = Array.isArray(live?.accounts) ? live.accounts : [];
  if (rows.length) return rows.map(item => ({
    accountId: String(item.accountId || item.id || ''),
    accountName: String(item.accountName || item.name || 'Akun Live'),
    platform: String(item.platform || 'Lainnya'),
    active: item.active !== false,
    cumulativeGmv: Math.max(0, Number(item.cumulativeGmv) || 0),
    cumulativeOrders: Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0)),
    startedAt: item.startedAt || live?.startAt || '',
    lastUpdatedAt: item.lastUpdatedAt || live?.startAt || ''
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

function onlineAccountSnapshots(live, snapshots, at = nowIso()) {
  const input = new Map((Array.isArray(snapshots) ? snapshots : []).map(item => [String(item?.accountId || ''), item]));
  const baseline = live?.segmentBaseline && typeof live.segmentBaseline === 'object' ? live.segmentBaseline : {};
  const orderBaseline = live?.segmentOrderBaseline && typeof live.segmentOrderBaseline === 'object' ? live.segmentOrderBaseline : {};
  const accountReports = [];
  const accounts = onlineSessionAccounts(live).map(account => {
    if (account.active === false) return account;
    const snapshot = input.get(account.accountId) || {};
    const cumulativeGmv = Math.max(0, Number(snapshot.cumulativeGmv) || 0);
    const cumulativeOrders = Math.max(0, Math.trunc(Number(snapshot.cumulativeOrders) || 0));
    const previousGmv = Math.max(0, Number(account.cumulativeGmv) || 0);
    const previousOrders = Math.max(0, Math.trunc(Number(account.cumulativeOrders) || 0));
    const baseGmv = Math.max(0, Number(baseline[account.accountId]) || 0);
    const baseOrders = Math.max(0, Math.trunc(Number(orderBaseline[account.accountId]) || 0));
    if (cumulativeGmv < previousGmv || cumulativeGmv < baseGmv) throw Object.assign(new Error(`Omset kumulatif ${account.accountName} tidak boleh turun.`), { code: 'INVALID_CUMULATIVE_GMV' });
    if (cumulativeOrders < previousOrders || cumulativeOrders < baseOrders) throw Object.assign(new Error(`Pesanan kumulatif ${account.accountName} tidak boleh turun.`), { code: 'INVALID_CUMULATIVE_ORDERS' });
    const liveTurnedOff = Boolean(snapshot.liveTurnedOff);
    accountReports.push({
      accountId: account.accountId, accountName: account.accountName, platform: account.platform,
      baselineGmv: baseGmv, previousCumulativeGmv: previousGmv, cumulativeGmv,
      contributionGmv: Math.max(0, cumulativeGmv - baseGmv),
      baselineOrders: baseOrders, previousCumulativeOrders: previousOrders, cumulativeOrders,
      contributionOrders: Math.max(0, cumulativeOrders - baseOrders), liveTurnedOff
    });
    return { ...account, active: !liveTurnedOff, cumulativeGmv, cumulativeOrders, lastUpdatedAt: at };
  });
  const activeAccounts = accounts.filter(item => item.active !== false);
  return {
    accounts, activeAccounts, accountReports,
    hostContributionGmv: accountReports.reduce((sum, item) => sum + item.contributionGmv, 0),
    totalCumulativeGmv: accounts.reduce((sum, item) => sum + Number(item.cumulativeGmv || 0), 0),
    hostContributionOrders: accountReports.reduce((sum, item) => sum + item.contributionOrders, 0),
    totalCumulativeOrders: accounts.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0)), 0),
    nextBaseline: Object.fromEntries(activeAccounts.map(item => [item.accountId, Number(item.cumulativeGmv) || 0])),
    nextOrderBaseline: Object.fromEntries(activeAccounts.map(item => [item.accountId, Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0))]))
  };
}

function onlineMetricNumber(value, metric = '') {
  if (value === undefined || value === null || value === '') return 0;
  const text = String(value).trim();
  if (metric === 'watchSeconds' && /^\d{1,3}:\d{2}$/.test(text)) {
    const [minutes, seconds] = text.split(':').map(Number);
    return Math.max(0, minutes * 60 + seconds);
  }
  let normalized = text.replace(/%/g, '').replace(/[^0-9.,-]/g, '');
  if (!normalized) return 0;
  if (normalized.includes('.') && normalized.includes(',')) {
    const dot = normalized.lastIndexOf('.');
    const comma = normalized.lastIndexOf(',');
    normalized = comma > dot ? normalized.replaceAll('.', '').replace(',', '.') : normalized.replaceAll(',', '');
  } else if (normalized.includes(',') && metric === 'ctr') normalized = normalized.replace(',', '.');
  else if (normalized.includes(',') && normalized.split(',')[1]?.length === 3) normalized = normalized.replace(',', '');
  else if (normalized.split('.').length > 2) normalized = normalized.replaceAll('.', '');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function onlineMetricSnapshot(values, fields = []) {
  const source = values && typeof values === 'object' ? values : {};
  const aliases = {
    views: ['views', 'viewers', 'viewerCount', 'totalViews'],
    ctr: ['ctr', 'clickThroughRate', 'click_rate'],
    tapLove: ['tapLove', 'tap_love', 'tapLoveCount', 'likes', 'love'],
    watchSeconds: ['watchDuration', 'watchSeconds', 'avgWatchSeconds', 'durationMenonton', 'watchTime', 'averageWatchTime'],
    shares: ['shares', 'share', 'shareCount', 'jumlahShare'],
    comments: ['comments', 'comment', 'commentCount', 'jumlahKomentar']
  };
  const lower = Object.fromEntries(Object.keys(source).map(key => [String(key).toLowerCase(), key]));
  const fieldMetric = field => {
    const haystack = `${field?.id || ''} ${field?.label || ''}`.toLowerCase();
    if (/ctr|click.*through/.test(haystack)) return 'ctr';
    if (/tap\s*love|like|love/.test(haystack)) return 'tapLove';
    if (/watch|durasi.*tonton|menonton/.test(haystack)) return 'watchSeconds';
    if (/share/.test(haystack)) return 'shares';
    if (/comment|komentar/.test(haystack)) return 'comments';
    if (/view|viewer/.test(haystack)) return 'views';
    return '';
  };
  return Object.fromEntries(Object.entries(aliases).map(([metric, names]) => {
    const field = (Array.isArray(fields) ? fields : []).find(item => fieldMetric(item) === metric);
    const candidates = [field?.id, ...names].filter(Boolean);
    const key = candidates.find(candidate => Object.prototype.hasOwnProperty.call(source, candidate))
      || candidates.map(candidate => lower[String(candidate).toLowerCase()]).find(Boolean)
      || Object.keys(source).find(candidate => fieldMetric({ id: candidate, label: candidate }) === metric);
    return [metric, onlineMetricNumber(key ? source[key] : 0, metric)];
  }));
}

function onlineQueueEntry(attendance) {
  return {
    id: attendance.waitingQueueId || `hq-${attendance.id}`,
    attendanceId: attendance.id,
    scheduleId: attendance.scheduleId,
    studio: attendance.waitingStudio || attendance.studio,
    hostId: attendance.hostId,
    hostName: attendance.hostName || 'Host',
    selfie: attendance.selfie || '',
    joinedAt: attendance.waitingSince || attendance.createdAt || nowIso(),
    queueMode: 'studio-until-empty', waitUntilStudioEmpty: true,
    eligibleAt: '', handoverEligibleAt: '', status: 'Menunggu'
  };
}

function onlineRebuildQueueForHost(state, hostId) {
  for (const studio of onlineStudioNames(state)) state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.hostId) !== String(hostId));
  state.attendance.filter(item => String(item.hostId) === String(hostId) && item.status === 'Menunggu').forEach(item => {
    const entry = onlineQueueEntry(item);
    const studio = entry.studio;
    if (!state.handoverQueues[studio]) state.handoverQueues[studio] = [];
    state.handoverQueues[studio].push(entry);
  });
  for (const studio of onlineStudioNames(state)) state.handoverQueues[studio].sort((a, b) => String(a.joinedAt).localeCompare(String(b.joinedAt)));
}

function onlineEligibleQueueEntry(state, studio) {
  return (state.handoverQueues?.[studio] || []).slice().sort((a, b) => String(a.joinedAt).localeCompare(String(b.joinedAt))).find(entry => {
    return entry.status === 'Menunggu' && state.attendance.some(item => String(item.id) === String(entry.attendanceId) && item.status === 'Menunggu');
  }) || null;
}

function onlineCreateLive(state, attendance, host, schedule, selected, at, inherited = false) {
  const timing = onlineTiming(schedule, new Date(at));
  const team = onlineIsTeamSchedule(schedule);
  const assignedHostIds = team ? onlineUniqueIds([...(Array.isArray(attendance.hostIds) ? attendance.hostIds : []), ...onlineScheduleHostIds(schedule), host.id]) : [String(host.id)];
  const accounts = selected.map(item => ({
    accountId: String(item.accountId || item.id), accountName: String(item.accountName || item.name), platform: String(item.platform || 'Lainnya'),
    active: true, cumulativeGmv: Math.max(0, Number(item.cumulativeGmv) || 0), cumulativeOrders: Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0)), startedAt: item.startedAt || at, lastUpdatedAt: at
  }));
  return {
    active: true, reserved: false, status: 'Live', studio: attendance.studio,
    hostId: host.id, hostName: host.name, hostIds: assignedHostIds, sharedHostIds: team && assignedHostIds.length > 1 ? assignedHostIds : [],
    scheduleType: team ? 'team' : 'individual', assignmentType: team ? 'team' : 'individual', isTeamSchedule: team,
    teamId: team ? String(attendance.teamId || schedule?.teamId || schedule?.id || '') : '',
    primaryHostId: attendance.primaryHostId || schedule?.primaryHostId || host.id,
    reportDelegateHostId: team ? (attendance.reportDelegateHostId || schedule?.reportDelegateHostId || assignedHostIds[0] || host.id) : '',
    scheduleId: attendance.scheduleId, attendanceId: attendance.id,
    accountId: accounts[0]?.accountId || '', accountName: accounts.map(item => item.accountName).join(', '),
    platform: [...new Set(accounts.map(item => item.platform))].join(', '), accounts,
    segmentBaseline: Object.fromEntries(accounts.map(item => [item.accountId, Number(item.cumulativeGmv) || 0])),
    segmentOrderBaseline: Object.fromEntries(accounts.map(item => [item.accountId, Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0))])),
    segmentBaselineLocked: true, segmentId: randomId('seg'), selfie: attendance.selfie || '', startAt: at, segmentStartedAt: at,
    actualGmv: accounts.reduce((sum, item) => sum + Number(item.cumulativeGmv || 0), 0), actualOrders: accounts.reduce((sum, item) => sum + Number(item.cumulativeOrders || 0), 0),
    scheduledStartAt: timing.scheduledStartAt, earlyMinutes: timing.earlyMinutes, lateMinutes: timing.lateMinutes, isEarly: timing.isEarly, isLate: timing.isLate,
    punctualityStatus: timing.punctualityStatus, assignedDurationMinutes: attendance.assignedDurationMinutes || attendance.scheduledMinutes || onlineScheduleMinutes(schedule),
    inheritedAccounts: inherited, gmvUpdatedAt: at
  };
}

function onlineCreateReport({ live, attendance, host, action, values, fieldSnapshot, accountResult, at, body }) {
  const hostIds = onlineLiveHostIds(live);
  const team = hostIds.length > 1 && String(live?.scheduleType || live?.assignmentType || '').toLowerCase() !== 'individual';
  const metricSnapshot = onlineMetricSnapshot(values, fieldSnapshot);
  return {
    id: randomId('live-report'), reportRequestId: String(body.reportRequestId || '').trim().slice(0, 160), date: today(),
    hostId: team ? String(live.reportDelegateHostId || host.id) : String(host.id), hostName: team ? (live.hostName || host.name) : host.name,
    hostIds: hostIds.length ? hostIds : [String(host.id)], sharedHostIds: team ? hostIds : [], scheduleType: team ? 'team' : 'individual', assignmentType: team ? 'team' : 'individual', isTeamSchedule: team,
    reportDelegateHostId: team ? String(live.reportDelegateHostId || host.id) : '', attendanceId: attendance.id, scheduleId: live.scheduleId || '', action,
    fromStudio: live.studio, toStudio: body.targetStudio || '', segmentId: String(live.segmentId || ''), segmentStartedAt: live.segmentStartedAt || live.startAt || '', segmentEndedAt: at,
    values: values && typeof values === 'object' ? values : {}, fieldSnapshot: Array.isArray(fieldSnapshot) ? fieldSnapshot : [], metricSnapshot,
    accountReports: accountResult.accountReports, hostContributionGmv: accountResult.hostContributionGmv, totalCumulativeGmv: accountResult.totalCumulativeGmv,
    hostContributionOrders: accountResult.hostContributionOrders, totalCumulativeOrders: accountResult.totalCumulativeOrders,
    actualDurationMinutes: Math.max(0, Math.round((new Date(at).getTime() - new Date(live.segmentStartedAt || live.startAt || at).getTime()) / 60000)),
    shortfallNote: String(body.shortfallNote || ''), bottleneck: String(body.bottleneck || ''), continuousImprovement: String(body.continuousImprovement || ''),
    supportActivities: body.supportActivities || {}, shareStatus: 'Belum dibagikan', shareType: 'report-image', evidenceVersion: '1.0', sharedAt: '', sharedBy: '', evidenceGeneratedAt: '', createdAt: at,
    auditHistory: [{ at, action: 'created', actorRole: 'Host', actorId: String(host.id), actorName: host.name, requestId: String(body.reportRequestId || ''), note: 'Report final tersimpan melalui Worker online.' }]
  };
}

function onlineAutoPromote(state, studio, previousLive, at, reportId = '') {
  if (onlineStudioOccupied(state.liveSessions?.[studio])) return null;
  const entry = onlineEligibleQueueEntry(state, studio);
  if (!entry) return null;
  const attendance = state.attendance.find(item => String(item.id) === String(entry.attendanceId) && item.status === 'Menunggu');
  const host = state.hosts.find(item => String(item.id) === String(entry.hostId) && item.accountStatus !== 'Nonaktif');
  if (!attendance || !host) return null;
  const schedule = state.schedules.find(item => String(item.id) === String(attendance.scheduleId)) || {};
  const inheritedIds = onlineUniqueIds([
    ...(Array.isArray(attendance.selectedAccountIds) ? attendance.selectedAccountIds : []),
    ...(Array.isArray(previousLive?.accounts) ? previousLive.accounts.map(item => item.accountId || item.id) : [])
  ]);
  let selected = state.liveAccounts.filter(item => inheritedIds.includes(String(item.id)) && String(item.studio || '') === studio && item.status !== 'Nonaktif')
    .map(item => ({ accountId: String(item.id), accountName: String(item.name || item.accountName || 'Akun Live'), platform: String(item.platform || 'Lainnya'), active: true, cumulativeGmv: 0, cumulativeOrders: 0 }));
  if (!selected.length && Array.isArray(previousLive?.accounts)) selected = previousLive.accounts.filter(item => item.active !== false);
  if (!selected.length) return null;
  attendance.studio = studio;
  const live = onlineCreateLive(state, attendance, host, schedule, selected, at, true);
  live.autoPromoted = true;
  live.autoPromotedAt = at;
  live.autoPromotedFromHostId = String(previousLive?.hostId || '');
  live.autoPromotedFromHostName = String(previousLive?.hostName || '');
  attendance.status = 'Live';
  attendance.waitingEndedAt = at;
  attendance.waitingReleasedAt = at;
  attendance.waitingReleaseReason = 'Studio kosong; sistem otomatis memulai antrean terdepan.';
  attendance.waitingStudio = '';
  attendance.waitingMode = '';
  attendance.queueMode = '';
  attendance.waitUntilStudioEmpty = false;
  attendance.waitingForHostId = '';
  attendance.waitingForHostName = '';
  attendance.liveStartedAt = attendance.liveStartedAt || at;
  attendance.selectedAccountIds = selected.map(item => item.accountId);
  attendance.accountId = selected[0].accountId;
  attendance.accountName = selected.map(item => item.accountName).join(', ');
  attendance.platform = [...new Set(selected.map(item => item.platform))].join(', ');
  attendance.backupAutoStarted = true;
  attendance.backupAutoStartedAt = at;
  attendance.backupForHostId = String(previousLive?.hostId || '');
  attendance.backupForHostName = String(previousLive?.hostName || '');
  state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.id) !== String(entry.id) && String(item.attendanceId) !== String(attendance.id));
  state.returnRequests[studio] = null;
  state.liveSessions[studio] = live;
  state.handoverHistory.push({ id: randomId('handover'), studio, action: 'automatic-empty-studio-handover', fromHostId: String(previousLive?.hostId || ''), fromHostName: String(previousLive?.hostName || ''), toHostId: host.id, toHostName: host.name, at, reportId, queueId: entry.id, reason: 'Host sebelumnya mematikan seluruh akun live; studio kosong.' });
  return { entry, attendance, host, live };
}

async function onlineCommit(env, current, state, session, payload = {}) {
  const version = Number(current.version || 1) + 1;
  state.updatedAt = nowIso();
  await writeState(env, state, version);
  return json({ ok: true, ...payload, state: projectedState(state, session), version });
}

function workerAccountPointSystem(platform) {
  const value = String(platform || '').toLowerCase();
  if (value.includes('shopee')) return 'shopee-violation';
  if (value.includes('tiktok')) return 'tiktok-health';
  if (value.includes('lazada')) return 'lazada-unconfigured';
  return 'unconfigured';
}
function workerAccountPointBalance(account, system) {
  if (system === 'shopee-violation') return Math.max(0, Math.trunc(Number(account.violationPoints) || 0));
  if (system !== 'tiktok-health') return null;
  return account.healthPointsConfigured === true || (typeof account.healthPoints === 'number' && Number.isFinite(account.healthPoints))
    ? Math.max(0, Math.trunc(Number(account.healthPoints) || 0)) : null;
}

async function mutate(request, env, session, path) {
  if (!session) return bad('Sesi login sudah berakhir. Silakan login kembali.', 401);
  if (session.mustChangePassword === true && path !== '/api/pic/profile/update') {
    return bad('Password baru wajib dibuat sebelum dashboard dapat dibuka.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
  }
  const role = onlineRole(session);
  const picOnlyPaths = new Set([
    '/api/pic/targets', '/api/pic/maintenance/save', '/api/pic/schedule/save', '/api/pic/schedule/bulk-save', '/api/pic/schedule/delete', '/api/pic/schedule/import', '/api/pic/studio-control',
    '/api/pic/support/catalog/toggle-sharing', '/api/pic/support/catalog/save', '/api/pic/support/report/save', '/api/pic/support/report/delete',
    '/api/pic/account-health/save', '/api/pic/account-health/delete', '/api/pic/store-product/save', '/api/pic/store-rating/save', '/api/pic/operational-request/save',
    '/api/pic/performance/assessment/save', '/api/pic/performance/assessment/delete', '/api/pic/performance/settings',
    '/api/pic/host-violation/save', '/api/pic/host-violation/delete', '/api/pic/host-violation-category/save', '/api/pic/host-violation-category/delete',
    '/api/pic/assets/save', '/api/pic/assets/delete', '/api/platform-data/import', '/api/platform-data/delete', '/api/pic/free-allocation/settings/save', '/api/pic/free-stock/absorption/save',
    '/api/pic/cleaning-duty/save', '/api/pic/cleaning-duty/delete', '/api/pic/attendance/upsert', '/api/pic/attendance/delete',
    '/api/pic/attendance/clock-in', '/api/pic/attendance/clock-out', '/api/pic/host/save', '/api/pic/host/password',
    '/api/pic/host/password/reveal', '/api/pic/host/profile-photo', '/api/pic/support/catalog/delete', '/api/support/report/delete',
    '/api/pic/live-sop/document/save', '/api/pic/live-sop/document/delete',
    '/api/pic/live-sop/tutorial/save', '/api/pic/live-sop/tutorial/delete', '/api/pic/notification/settings',
    '/api/pic/operational-settings', '/api/pic/qr/settings', '/api/pic/schedule-reminder/settings', '/api/pic/strategy-calendar-access/save',
    '/api/pic/strategy-calendar-access/delete', '/api/pic/kpi/save', '/api/pic/email-config', '/api/pic/whatsapp-config',
    '/api/pic/asset-loan/receipt-template', '/api/pic/asset-loan/submit', '/api/pic/asset-loan/delete',
    '/api/pic/live-report/recover-legacy-cache',
    '/api/pic/asset-loans/view', '/api/pic/asset-loans/decision', '/api/pic/schedule-reminder/send-now',
    '/api/pic/email-test', '/api/pic/whatsapp-test', '/api/pic/ujroh/rule/save',
    '/api/pic/ujroh/attendance-adjustment/save', '/api/manager/ujroh/settings'
  ]);
  const managerOnlyPaths = new Set([
    '/api/manager/kpi/review', '/api/manager/kpi/template', '/api/manager/kpi/template/review',
    '/api/manager/operational-request/read', '/api/manager/operational-request/decision', '/api/manager/operational-request/purchased',
    '/api/manager/asset-loans/decision'
  ]);
  const hostOnlyPaths = new Set(['/api/host/profile', '/api/host/kpi/save', '/api/host/cleaning-duty/report', '/api/live/report/draft']);
  if (picOnlyPaths.has(path) && role !== 'pic') return bad('Hanya PIC yang dapat menjalankan tindakan ini.', 403);
  if (managerOnlyPaths.has(path) && role !== 'manager') return bad('Hanya SPV/Manager yang dapat menjalankan tindakan ini.', 403);
  if (hostOnlyPaths.has(path) && role !== 'host') return bad('Login Host diperlukan untuk menjalankan tindakan ini.', 403);
  if (path === '/api/support/report/save' && !['pic', 'host'].includes(role)) return bad('Hanya PIC atau Host yang dapat menyimpan report Support Host.', 403);
  const body = await request.json().catch(() => ({}));
  const current = await readState(env);
  let state = preservePrivateFields(current.state, current.state);
  const opPic=path.split('/').pop();

  if(['create','update','delete'].includes(opPic)
    && path==='/api/pic/live-accounts/'+opPic){

    if(role!=='pic'||request.method!=='POST')
      return bad('Akses khusus PIC.',403);

    let id;

    try {
      id=picAccountChange(state,opPic,body)
    }
    catch(e){
      return bad(e.message,e.accountStatus||400)
    }

    const version=await writeStateIfVersion(
      env,state,current.version
    );

    if(!version)
      return bad('Data berubah. Coba lagi.',409);

    return json({
      ok:true,
      id,
      action:opPic,
      version,
      state:projectedState(state,session)
    });
  }

  let result = null;
  let obsoleteMediaKey = '';
  if (path === '/api/pic/account-health/save' && body.pointRecordType) {
    const account = (state.liveAccounts || []).find(item => String(item.id) === String(body.accountId || ''));
    if (!account) return bad('Akun live tidak ditemukan.', 404);
    const system = workerAccountPointSystem(account.platform);
    if (!['shopee-violation', 'tiktok-health'].includes(system)) return bad('Poin untuk platform ini belum dikonfigurasi.', 400);
    const pointRecordType = String(body.pointRecordType || '');
    if (!['violation', 'adjustment', 'opening-balance'].includes(pointRecordType)) return bad('Jenis catatan poin tidak valid.', 400);
    const rows = Array.isArray(state.accountHealthRecords) ? state.accountHealthRecords : [];
    const existingIndex = body.id ? rows.findIndex(item => String(item.id) === String(body.id)) : -1;
    const existing = existingIndex >= 0 ? rows[existingIndex] : null;
    if (existing?.voided) return bad('Catatan ini sudah dibatalkan dan tidak dapat diubah.', 409);
    if (existing && !existing.pointRecordType) return bad('Catatan lama tetap sebagai arsip. Buat catatan baru untuk koreksi.', 409);
    if (existing && String(existing.accountId) !== String(account.id)) return bad('Akun tujuan pada riwayat tidak dapat diganti.', 400);
    if (existing?.pointSystem && existing.pointSystem !== system) return bad('Sistem poin akun berubah. Catatan lama tidak dapat dipindahkan antar platform.', 409);
    const hostId = String(body.hostId || '').trim();
    const host = hostId ? (state.hosts || []).find(item => String(item.id) === hostId) : null;
    if (hostId && !host) return bad('Host yang dipilih tidak ditemukan.', 404);
    if (pointRecordType === 'violation' && !host) return bad('Host terkait wajib dipilih untuk catatan pelanggaran.', 400);
    const violationType = String(body.violationType || '').trim();
    if (!violationType) return bad('Jenis pelanggaran atau alasan wajib diisi.', 400);
    const appealStatus = pointRecordType === 'violation' ? String(body.appealStatus || 'Menunggu') : '';
    if (pointRecordType === 'violation' && !['Menunggu', 'Diterima', 'Ditolak'].includes(appealStatus)) return bad('Status banding tidak valid.', 400);
    const direction = String(body.pointDirection || (pointRecordType === 'violation' ? (system === 'tiktok-health' ? 'subtract' : 'add') : ''));
    if (!['add', 'subtract', 'set'].includes(direction)) return bad('Arah penyesuaian poin tidak valid.', 400);
    if (system === 'shopee-violation' && pointRecordType === 'adjustment' && direction === 'add') return bad('Poin pelanggaran Shopee hanya dapat dikoreksi atau dikurangi.', 400);
    if (system === 'shopee-violation' && pointRecordType === 'opening-balance') return bad('Saldo awal hanya tersedia untuk Poin Kesehatan TikTok.', 400);
    const maximum = system === 'tiktok-health' ? Math.min(1000, Math.max(1, Math.trunc(Number(body.pointMaximum ?? account.healthPointsMaximum) || 1000))) : null;
    const storedBalance = workerAccountPointBalance(account, system);
    const priorDelta = existing ? Number(existing.accountPointDelta) || 0 : 0;
    let before = storedBalance;
    if (existing && before != null) before -= priorDelta;
    if (existing && existing.accountPointBefore == null && existing.pointRecordType === 'opening-balance') before = null;
    if (before != null && (!Number.isSafeInteger(before) || before < 0)) return bad('Saldo akun saat ini tidak valid. Periksa riwayat poin sebelum melanjutkan.', 409);
    const amount = Math.trunc(Number(body.accountPointAmount));
    if (!Number.isSafeInteger(amount) || amount < 0 || (pointRecordType !== 'opening-balance' && amount <= 0)) return bad('Jumlah poin harus berupa bilangan bulat yang valid dan lebih dari nol.', 400);
    if (system === 'tiktok-health' && amount > maximum) return bad(`Jumlah poin tidak boleh melebihi batas ${maximum}.`, 400);
    if (pointRecordType === 'violation' && appealStatus === 'Ditolak' && before == null) return bad('Atur saldo awal TikTok sebelum menolak banding dan menerapkan dampak poin.', 400);
    let after = before;
    if (pointRecordType === 'opening-balance') after = amount;
    else if (pointRecordType === 'adjustment') {
      if (before == null && direction !== 'set') return bad('Atur saldo awal sebelum menambah atau mengurangi poin.', 400);
      after = direction === 'set' ? amount : before + (direction === 'add' ? amount : -amount);
    } else if (appealStatus === 'Ditolak') after = before + (system === 'tiktok-health' ? -amount : amount);
    if (after != null && (!Number.isSafeInteger(after) || after < 0 || (system === 'tiktok-health' && after > maximum))) return bad(system === 'tiktok-health' ? `Saldo setelah perubahan harus berada antara 0 dan ${maximum}.` : 'Poin pelanggaran Shopee tidak boleh kurang dari nol.', 400);
    const weightValue = state.performanceSettings?.violationPenalty;
    const weightConfigured = Object.prototype.hasOwnProperty.call(state.performanceSettings || {}, 'violationPenalty') && Number.isFinite(Number(weightValue));
    const hostPenalty = pointRecordType === 'violation' && appealStatus === 'Ditolak' && host && weightConfigured ? Math.max(0, Math.min(100, Number(weightValue))) : 0;
    const hostPenaltyStatus = pointRecordType !== 'violation' || appealStatus !== 'Ditolak' ? 'not-required' : weightConfigured ? 'applied' : 'weight-not-configured';
    const delta = before == null ? (after == null ? 0 : after) : (after == null ? 0 : after - before);
    const previousHostPenalty = existing ? Number(existing.hostPenaltyPoints ?? existing.penaltyPoints) || 0 : 0;
    if (system === 'shopee-violation') account.violationPoints = after == null ? 0 : after;
    else if (after == null) { delete account.healthPoints; account.healthPointsConfigured = false; }
    else { account.healthPoints = after; account.healthPointsMaximum = maximum; account.healthPointsConfigured = true; }
    const evidenceImage = String(body.evidenceImage || body.evidence || '');
    if (evidenceImage && (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(evidenceImage) || evidenceImage.length > 2800000)) return bad('Bukti foto harus JPG/PNG/WEBP maksimal 2 MB.', 400);
    const now = nowIso();
    const auditEntry = { at: now, actorId: String(session.principalId || session.picId || ''), actor: session.name || 'PIC', action: existing ? 'updated' : 'created', appealStatus, accountPointBefore: before, accountPointAfter: after, accountPointDelta: delta, hostPenaltyBefore: previousHostPenalty, hostPenaltyAfter: hostPenalty, note: String(body.decisionNote || body.actionTaken || '').trim().slice(0, 600) };
    result = {
      ...(existing || {}), id: existing?.id || randomId('account-health'), accountId: account.id, accountName: account.name, platform: account.platform, studio: account.studio || '',
      hostId, hostName: host?.name || '', date: onlineJakartaDateFromIso(body.recordedAt || now) || String(body.recordedAt || now).slice(0, 10), recordedAt: body.recordedAt || now,
      remainingPoints: after == null ? Number(existing?.remainingPoints) || 0 : after, violationType: violationType.slice(0, 240),
      violationDetail: String(body.violationDetail || '').trim().slice(0, 2000), actionTaken: String(body.actionTaken || '').trim().slice(0, 1200),
      penaltyPoints: hostPenalty, hostPenaltyPoints: hostPenalty, hostPenaltyStatus, performanceWeightApplied: hostPenaltyStatus === 'applied' ? Number(weightValue) : null,
      hostPenaltyBefore: previousHostPenalty, hostPenaltyAfter: hostPenalty, pointRecordType, pointSystem: system, pointDirection: direction,
      accountPointAmount: amount, accountPointBefore: before, accountPointAfter: after, accountPointDelta: delta, pointMaximum: maximum,
      appealStatus, appealNarrative: String(body.appealNarrative || '').trim().slice(0, 2000), decisionNote: String(body.decisionNote || '').trim().slice(0, 1200),
      evidenceImage, evidenceFileName: String(body.evidenceFileName || '').slice(0, 180), createdBy: existing?.createdBy || session.name || 'PIC', createdAt: existing?.createdAt || now,
      updatedAt: now, voided: false, auditHistory: [...(existing?.auditHistory || []), auditEntry].slice(-50)
    };
    if (existingIndex >= 0) rows[existingIndex] = result; else rows.unshift(result);
    state.accountHealthRecords = rows;
    return onlineCommit(env, current, state, session, { record: result, message: appealStatus === 'Ditolak' ? 'Banding ditolak. Poin akun dan bobot performa Host sudah dicatat.' : 'Catatan tersimpan. Poin belum berubah selama banding Menunggu atau Diterima.' });
  }
  if (path === '/api/pic/account-health/delete') {
    const id = String(body.id || '');
    const record = (state.accountHealthRecords || []).find(item => String(item.id) === id);
    if (!record) return bad('Riwayat kesehatan akun tidak ditemukan.', 404);
    if (!record.pointRecordType) {
      state.accountHealthRecords = state.accountHealthRecords.filter(item => String(item.id) !== id);
      return onlineCommit(env, current, state, session, {});
    }
    if (record.voided) return json({ ok: true, idempotent: true, state: projectedState(state, session), version: current.version });
    const account = (state.liveAccounts || []).find(item => String(item.id) === String(record.accountId));
    const system = String(record.pointSystem || workerAccountPointSystem(account?.platform));
    const currentBalance = account ? workerAccountPointBalance(account, system) : null;
    if (account && Number(record.accountPointDelta || 0) !== 0) {
      if (currentBalance == null) return bad('Saldo akun belum tersedia untuk membatalkan catatan ini.', 409);
      const nextBalance = currentBalance - Number(record.accountPointDelta || 0);
      const maximum = Math.min(1000, Math.max(1, Number(account.healthPointsMaximum) || 1000));
      if (!Number.isSafeInteger(nextBalance) || nextBalance < 0 || (system === 'tiktok-health' && nextBalance > maximum)) return bad('Catatan lanjutan perlu dibatalkan lebih dahulu agar saldo ini dapat dipulihkan dengan aman.', 409);
      if (system === 'shopee-violation') account.violationPoints = nextBalance; else account.healthPoints = nextBalance;
    }
    const now = nowIso();
    const hostPenalty = Number(record.hostPenaltyPoints || 0);
    record.voided = true; record.voidedAt = now; record.voidedBy = String(session.name || 'PIC'); record.penaltyPoints = 0; record.hostPenaltyPoints = 0; record.hostPenaltyStatus = 'voided'; record.updatedAt = now;
    record.auditHistory = [...(record.auditHistory || []), { at: now, actorId: String(session.principalId || session.picId || ''), actor: String(session.name || 'PIC'), action: 'voided', appealStatus: record.appealStatus || '', accountPointBefore: record.accountPointAfter ?? null, accountPointAfter: record.accountPointAfter == null ? null : Number(record.accountPointAfter) - Number(record.accountPointDelta || 0), accountPointDelta: -Number(record.accountPointDelta || 0), hostPenaltyBefore: hostPenalty, hostPenaltyAfter: 0, note: 'Catatan dibatalkan oleh PIC.' }].slice(-50);
    return onlineCommit(env, current, state, session, {});
  }
  if (path === '/api/pic/free-stock/absorption/save') {
    let snapshot = current;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const outcome = createFreeStockAbsorption(snapshot.state, body, session);
      if (outcome.error) return bad(outcome.error, outcome.status || 400, { ...(outcome.status === 409 ? { code: 'FREE_STOCK_ALLOCATION_CHANGED' } : {}) });
      if (outcome.duplicate) return json({ ok: true, record: outcome.duplicate, idempotent: true, state: projectedState(snapshot.state, session), version: snapshot.version });
      const next = preservePrivateFields(snapshot.state, snapshot.state);
      next.freeStockAbsorptions = [...normalizeFreeStockAbsorptions(next.freeStockAbsorptions), outcome.record];
      next.updatedAt = nowIso();
      const version = await writeStateIfVersion(env, next, snapshot.version);
      if (version) return json({ ok: true, record: outcome.record, idempotent: false, state: projectedState(next, session), version });
      snapshot = await readState(env);
    }
    return bad('Data berubah saat penyerapan disimpan. Data terbaru sudah dimuat; periksa sisa alokasi lalu coba lagi.', 409, { code: 'STATE_VERSION_CONFLICT' });
  }
  if (path === '/api/pic/free-allocation/settings/save') {
    const requested = body?.settings;
    if (!requested || typeof requested !== 'object' || Array.isArray(requested) || !Array.isArray(requested.items) || !Array.isArray(requested.allocations)) return bad('Format pengaturan alokasi Free tidak valid.', 400);
    if (requested.items.length > 500 || requested.allocations.length > 1000) return bad('Batas konfigurasi Free terlampaui.', 400);
    const itemIds = new Set();
    const itemNames = new Set();
    for (const item of requested.items) {
      const date = String(item?.date || '');
      const name = String(item?.name || '').trim();
      const condition = String(item?.purchaseCondition || '').trim();
      const key = `${date}|${name.toLocaleLowerCase('id-ID')}`;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name || !condition || itemIds.has(String(item?.id || '')) || itemNames.has(key)) return bad('Nama Free, syarat pembelian, tanggal, dan identitas item harus valid serta unik.', 400);
      itemIds.add(String(item.id)); itemNames.add(key);
    }
    const allocationKeys = new Set();
    for (const allocation of requested.allocations) {
      const date = String(allocation?.date || '');
      const warehouseName = String(allocation?.warehouseName || '').trim();
      const accountId = String(allocation?.accountId || '').trim();
      const key = `${date}|${warehouseName.toLocaleLowerCase('id-ID')}|${accountId}`;
      const lines = Array.isArray(allocation?.items) ? allocation.items : [];
      const lineIds = new Set();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !warehouseName || !accountId || !state.liveAccounts.some(account => String(account.id) === accountId) || allocationKeys.has(key) || !lines.length) return bad('Gudang, tanggal, akun channel, dan alokasi wajib valid serta unik.', 400);
      for (const line of lines) {
        const itemId = String(line?.freeItemId || '');
        const quantity = Number(line?.quantity);
        if (!itemIds.has(itemId) || !requested.items.some(item => String(item.id) === itemId && String(item.date) === date) || lineIds.has(itemId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000000) return bad('Jenis Free dan jumlah pcs pada alokasi tidak valid.', 400);
        lineIds.add(itemId);
      }
      allocationKeys.add(key);
    }
    state.freeAllocationSettings = { ...normalizeFreeAllocationSettings(requested), updatedAt: nowIso(), updatedBy: String(session.name || 'PIC') };
    const version = await writeStateIfVersion(env, state, current.version);
    if (!version) return bad('Data berubah saat pengaturan disimpan. Muat ulang data terbaru lalu simpan kembali.', 409, { code: 'STATE_VERSION_CONFLICT' });
    return json({ ok: true, state: projectedState(state, session), version });
  }
  const campaignMutationPaths = new Set([
    '/api/pic/campaign/save',
    '/api/pic/campaign/delete',
    '/api/pic/campaign/day-style/save',
    '/api/pic/campaign/day-style/delete',
    '/api/pic/campaign/conditional/save',
    '/api/pic/campaign/conditional/delete'
  ]);
  if (campaignMutationPaths.has(path) && String(session.role || '').toLowerCase() !== 'pic') {
    return bad('Hanya PIC yang dapat mengelola Kalender Strategi.', 403);
  }
  if (path === '/api/pic/campaign/save') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) || !String(body.title || '').trim()) return bad('Tanggal dan nama strategi wajib diisi.', 400);
    body.activityTypes = Array.isArray(body.activityTypes) ? body.activityTypes.map(item => String(item || '').trim()).filter(Boolean).slice(0, 12) : [];
    body.calendarColor = /^#[0-9a-f]{6}$/i.test(String(body.calendarColor || '')) ? String(body.calendarColor) : '';
    const existingCampaign = state.campaignEvents.find(item => String(item.id) === String(body.id || ''));
    if (Array.isArray(body.promos)) {
      body.promos = normalizeWorkerCampaignPromos(body.promos);
      body.requirements = String(body.promos[0]?.requirements || '').slice(0, 2200);
    } else if (Array.isArray(existingCampaign?.promos) && Object.hasOwn(body, 'requirements')) {
      body.promos = normalizeWorkerCampaignPromos(existingCampaign.promos.map((promo, index) => index === 0 ? { ...promo, requirements: body.requirements } : promo));
    }
  }
  if (path === '/api/pic/campaign/day-style/save') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ''))) return bad('Tanggal warna kalender tidak valid.', 400);
    if (!/^#[0-9a-f]{6}$/i.test(String(body.color || ''))) return bad('Warna tanggal tidak valid.', 400);
    body.id = String(body.id || `campaign-day-${body.date}`);
    body.color = String(body.color);
  }
  if (path === '/api/pic/campaign/conditional/save') {
    if (!String(body.title || '').trim() || !String(body.condition || '').trim()) return bad('Nama strategi dan kondisi pemicu wajib diisi.', 400);
    body.activityTypes = Array.isArray(body.activityTypes) ? body.activityTypes.map(item => String(item || '').trim()).filter(Boolean).slice(0, 12) : [];
  }

  if (path === '/api/manager/ujroh/settings') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Pengaturan Ujroh sekarang hanya dapat dikelola PIC.', 403);
    const settings = normalizeUjrohSettings(body.settings || body, state.ujrohSettings);
    settings.updatedAt = nowIso();
    settings.updatedBy = String(session.name || 'PIC');
    state.ujrohSettings = settings;
    return onlineCommit(env, current, state, session, { settings: state.ujrohSettings, history: refreshUjrohHistory(state) });
  }

  if (path === '/api/pic/ujroh/rule/save') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Hanya PIC yang dapat menyimpan aturan ujroh.', 403);
    const input = body.rule && typeof body.rule === 'object' ? body.rule : {};
    const scopeType = ['all', 'category', 'host'].includes(String(input.scopeType || '')) ? String(input.scopeType) : '';
    const categoryValue = String(input.categoryValue || '').trim();
    const hostId = String(input.hostId || '').trim();
    const effectiveFrom = String(input.effectiveFrom || '').trim();
    if (!scopeType || !validUjrohDate(effectiveFrom)) return bad('Cakupan dan tanggal mulai aturan wajib valid.', 400);
    const categoryKey = value => ['karyawan', 'host inti'].includes(String(value || '').trim().toLowerCase()) ? 'Karyawan' : String(value || '').trim();
    if (scopeType === 'category' && !(state.hosts || []).some(host => host.accountStatus !== 'Nonaktif' && categoryKey(host.employment || 'Karyawan') === categoryKey(categoryValue))) return bad('Kategori host tidak ditemukan atau tidak aktif.', 400);
    if (scopeType === 'host' && !(state.hosts || []).some(host => host.accountStatus !== 'Nonaktif' && String(host.id) === hostId)) return bad('Host tidak ditemukan atau tidak aktif.', 400);
    const validationError = validateAttendanceUjrohConfig(input.config);
    if (validationError) return bad(validationError, 400);
    const config = normalizeAttendanceUjrohConfig(input.config);
    const rules = normalizeAttendanceUjrohRules(state.attendanceUjrohRules);
    const existingIndex = rules.findIndex(rule => rule.scopeType === scopeType && rule.categoryValue === (scopeType === 'category' ? categoryValue : '') && rule.hostId === (scopeType === 'host' ? hostId : '') && rule.effectiveFrom === effectiveFrom);
    const updatedAt = nowIso();
    const updatedBy = String(session.name || 'PIC');
    const existing = existingIndex >= 0 ? rules[existingIndex] : null;
    const sameConfig = existing && JSON.stringify(existing.config) === JSON.stringify(config);
    const revisions = existing ? [...(existing.revisions || []), ...(sameConfig ? [] : [{ effectiveFrom, config: existing.config, updatedAt: existing.updatedAt, updatedBy: existing.updatedBy }])] : [];
    const savedRule = { id: existing?.id || randomId('ujroh-rule'), scopeType, categoryValue: scopeType === 'category' ? categoryKey(categoryValue) : '', hostId: scopeType === 'host' ? hostId : '', effectiveFrom, config, updatedAt, updatedBy, revisions };
    if (existingIndex >= 0) rules[existingIndex] = savedRule; else rules.push(savedRule);
    state.attendanceUjrohRules = rules;
    return onlineCommit(env, current, state, session, { rule: savedRule, rules: state.attendanceUjrohRules });
  }

  if (path === '/api/pic/ujroh/attendance-adjustment/save') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Hanya PIC yang dapat mengoreksi kehadiran Host.', 403);
    const hostId = String(body.hostId || '').trim();
    const date = String(body.date || '').trim();
    const status = body.status === 'absent' ? 'absent' : 'active';
    if (!hostId || !validUjrohDate(date)) return bad('Host dan tanggal kehadiran wajib valid.', 400);
    const host = (state.hosts || []).find(item => String(item.id) === hostId);
    if (!host) return bad('Data Host tidak ditemukan.', 404);
    const oldRows = normalizeUjrohAttendanceAdjustments(state.ujrohAttendanceAdjustments);
    const existingIndex = oldRows.findIndex(item => item.hostId === hostId && item.date === date);
    const previous = existingIndex >= 0 ? oldRows[existingIndex] : null;
    if (status === 'absent' && Object.values(state.liveSessions || {}).some(live => live?.active && onlineLiveHostIds(live).includes(hostId))) return bad('Host masih live. Selesaikan sesi sebelum menandai Tidak Hadir.', 409);
    let fields;
    if (body.restore === true) fields = { status: 'active', isHoliday: false, startTime: '', endTime: '', breakStartTime: '', breakEndTime: '', actualLiveMinutes: null, note: '' };
    else {
      const startTime = String(body.startTime || '').trim();
      const endTime = String(body.endTime || '').trim();
      const breakStartTime = String(body.breakStartTime || '').trim();
      const breakEndTime = String(body.breakEndTime || '').trim();
      const actual = body.actualLiveMinutes == null || body.actualLiveMinutes === '' ? null : Number(body.actualLiveMinutes);
      if (Boolean(startTime) !== Boolean(endTime) || Boolean(breakStartTime) !== Boolean(breakEndTime)) return bad('Jam mulai dan selesai harus diisi berpasangan.', 400);
      if ((startTime && !validUjrohClock(startTime)) || (endTime && !validUjrohClock(endTime)) || (breakStartTime && !validUjrohClock(breakStartTime)) || (breakEndTime && !validUjrohClock(breakEndTime))) return bad('Jam kehadiran tidak valid.', 400);
      if (breakStartTime && !startTime) return bad('Jam istirahat memerlukan jam mulai dan selesai live.', 400);
      if (startTime) {
        const minutes = value => { const [hour, minute] = value.split(':').map(Number); return hour * 60 + minute; };
        const liveStart = minutes(startTime);
        const liveEnd = minutes(endTime) + (minutes(endTime) < liveStart ? 1440 : 0);
        const gross = liveEnd - liveStart;
        if (gross <= 0 || gross > 1440) return bad('Durasi rentang live harus lebih dari 0 dan paling lama 24 jam.', 400);
        if (breakStartTime) {
          const breakStartClock = minutes(breakStartTime);
          const breakEndClock = minutes(breakEndTime);
          const breakDayOffset = breakStartClock < liveStart ? 1440 : 0;
          const breakStart = breakStartClock + breakDayOffset;
          const breakEnd = breakEndClock + breakDayOffset + (breakEndClock < breakStartClock ? 1440 : 0);
          if (breakStart < liveStart || breakEnd > liveEnd || breakEnd <= breakStart) return bad('Jam istirahat harus berada di dalam rentang live.', 400);
        }
      }
      if (actual != null && (!Number.isInteger(actual) || actual < 0 || actual > 1440)) return bad('Durasi bersih harus berupa bilangan bulat 0 sampai 1.440 menit.', 400);
      fields = { status, isHoliday: body.isHoliday === true, startTime, endTime, breakStartTime, breakEndTime, actualLiveMinutes: actual, note: String(body.note || '').trim().slice(0, 500) };
    }
    const updatedAt = nowIso();
    const updatedBy = String(session.name || 'PIC');
    const previousSnapshot = previous ? { status: previous.status, isHoliday: previous.isHoliday, startTime: previous.startTime, endTime: previous.endTime, breakStartTime: previous.breakStartTime, breakEndTime: previous.breakEndTime, actualLiveMinutes: previous.actualLiveMinutes, note: previous.note, updatedAt: previous.updatedAt, updatedBy: previous.updatedBy } : null;
    const saved = { id: previous?.id || randomId('ujroh-attendance'), hostId, date, ...fields, updatedAt, updatedBy, auditHistory: [...(previous?.auditHistory || []), { action: body.restore === true ? 'restored' : status === 'absent' ? 'marked-absent' : previous ? 'edited' : 'created', at: updatedAt, by: updatedBy, previous: previousSnapshot }].slice(-200) };
    if (existingIndex >= 0) oldRows[existingIndex] = saved; else oldRows.push(saved);
    state.ujrohAttendanceAdjustments = oldRows;
    return onlineCommit(env, current, state, session, { adjustment: saved, adjustments: state.ujrohAttendanceAdjustments });
  }

  if (path === '/api/host/absence') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const host = state.hosts.find(item => String(item.id) === String(session.principalId) && item.accountStatus !== 'Nonaktif');
    if (!host) return bad('Akun Host tidak aktif.', 403);
    const date = String(body.date || '').trim();
    const reason = String(body.reason || '').trim();
    const reasonDetail = String(body.reasonDetail || '').trim();
    const from = String(body.from || '').trim();
    const until = String(body.until || '').trim();
    let documentData = String(body.documentData || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !reason || (reason === 'Lainnya' && !reasonDetail)) return bad('Tanggal dan alasan tidak hadir wajib lengkap.', 400);
    const fromMs = new Date(from).getTime();
    const untilMs = new Date(until).getTime();
    if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || untilMs <= fromMs) return bad('Rentang waktu tidak hadir tidak valid.', 400);
    if (!body.confirmed || !validateAbsenceDocument(documentData)) return bad('Konfirmasi dan surat izin/bukti pendukung JPG, PNG, WEBP, atau PDF maksimal 4 MB wajib lengkap.', 400);
    const schedules = state.schedules.filter(item => String(item.date || '') === date && onlineScheduleIncludesHost(item, host.id));
    if (!schedules.length) return bad('Jadwal Host pada tanggal tersebut tidak ditemukan.', 400);
    const existing = (state.absenceRequests || []).find(item => String(item.hostId) === String(host.id) && String(item.date) === date && item.status !== 'Dibatalkan');
    if (existing) return bad('Pengajuan tidak hadir untuk tanggal tersebut sudah tersimpan.', 409, { code: 'ABSENCE_EXISTS', request: publicState(existing), state: projectedState(state, session) });
    const hasActivity = (state.presenceRecords || []).some(item => String(item.hostId) === String(host.id) && String(item.date) === date && item.status !== 'Dibatalkan')
      || (state.attendance || []).some(item => String(item.hostId) === String(host.id) && String(item.date) === date && item.status !== 'Dibatalkan')
      || (state.liveReports || []).some(item => {
        const ids = Array.isArray(item.hostIds) ? item.hostIds : [item.hostId, item.primaryHostId];
        return ids.filter(Boolean).map(String).includes(String(host.id)) && String(item.date || '') === date;
      });
    if (hasActivity) return bad('Absensi atau aktivitas live pada tanggal tersebut sudah tercatat sehingga pengajuan tidak hadir tidak dapat dibuat.', 409, { code: 'ABSENCE_ACTIVITY_EXISTS' });
    if (env?.BUCKET) {
      const stored = await storeImageDataUrl(env, documentData, 'absence');
      if (stored) documentData = stored.url;
    }
    const createdAt = nowIso();
    const requestRecord = {
      id: randomId('absence'), date, hostId: host.id, hostName: host.name,
      workDayType: body.workDayType === 'Hari Weekend' ? 'Hari Weekend' : 'Hari Kerja',
      reason, reasonDetail, from, until, documentData,
      documentFileName: String(body.documentFileName || '').slice(0, 240),
      documentMimeType: String(body.documentMimeType || '').slice(0, 80),
      status: 'Diajukan', submittedAt: createdAt, createdAt, updatedAt: createdAt
    };
    state.absenceRequests = [requestRecord, ...(state.absenceRequests || [])];
    state.absences = clone(state.absenceRequests);
    return onlineCommit(env, current, state, session, { request: publicState(requestRecord) });
  }

  if (path === '/api/host/presence') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const host = state.hosts.find(item => String(item.id) === String(session.principalId) && item.accountStatus !== 'Nonaktif');
    if (!host) return bad('Akun Host tidak aktif.', 403);
    const date = today();
    const existing = state.presenceRecords.find(item => String(item.hostId) === String(host.id) && String(item.date) === date && item.status !== 'Dibatalkan');
    if (existing) return bad('Absensi kehadiran hari ini sudah tercatat.', 409, { code: 'PRESENCE_EXISTS', presence: publicState(existing), state: projectedState(state, session) });
    const location = body.location && typeof body.location === 'object' ? body.location : {};
    const latitude = Number(location.latitude);
    const longitude = Number(location.longitude);
    const accuracy = Number(location.accuracy);
    const selfie = String(body.selfie || '');
    if (!body.confirmed || !Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(accuracy) || accuracy <= 0) return bad('Lokasi GPS dan konfirmasi absensi wajib lengkap.', 400);
    if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(selfie)) return bad('Foto selfie wajib diambil atau diunggah.', 400);
    const createdAt = nowIso();
    const presence = {
      id: randomId('presence'), date, hostId: host.id, hostName: host.name, selfie,
      location: { latitude, longitude, accuracy, verifiedAt: String(location.verifiedAt || createdAt) },
      attendanceConfirmed: true, verificationStatus: 'Terverifikasi', verifiedAt: createdAt, confirmedAt: createdAt,
      workDayType: body.workDayType === 'Hari Weekend' ? 'Hari Weekend' : 'Hari Kerja', status: 'Hadir',
      shareStatus: 'Belum dibagikan', shareType: 'presence-image', evidenceVersion: '1.0', sharedAt: '', sharedBy: '', evidenceGeneratedAt: '', createdAt
    };
    state.presenceRecords.push(presence);
    state.presence = clone(state.presenceRecords);
    return onlineCommit(env, current, state, session, { presence: publicState(presence) });
  }

  if (path === '/api/host/live-checkin/cancel') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const attendanceId = String(body.attendanceId || '');
    const attendance = state.attendance.find(item => String(item.id) === attendanceId && String(item.hostId) === String(session.principalId));
    if (!attendance) return bad('Absen live tidak ditemukan.', 404);
    if (!['Hadir', 'Menunggu'].includes(String(attendance.status))) return bad('Absen live yang sudah dimulai atau selesai tidak dapat dibatalkan.', 409);
    const occupied = Object.values(state.liveSessions || {}).find(live => String(live?.attendanceId || '') === attendanceId && onlineStudioOccupied(live));
    if (occupied) return bad('Studio sudah aktif. Gunakan menu report untuk mengakhiri sesi.', 409);
    const cancelledAt = nowIso();
    attendance.status = 'Dibatalkan';
    attendance.cancelledAt = cancelledAt;
    attendance.waitingCancelledAt = attendance.waitingSince ? cancelledAt : '';
    attendance.cancellationReason = String(body.reason || 'Dibatalkan oleh Host sebelum live dimulai.').slice(0, 500);
    for (const studio of onlineStudioNames(state)) state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.attendanceId) !== attendanceId);
    return onlineCommit(env, current, state, session, { cancelledAt });
  }

  if (path === '/api/host/live-checkin') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const host = state.hosts.find(item => String(item.id) === String(session.principalId) && item.accountStatus !== 'Nonaktif');
    const date = today();
    const presence = state.presenceRecords.find(item => String(item.hostId) === String(session.principalId) && String(item.date) === date && item.status !== 'Dibatalkan');
    if (!host || !presence) return bad('Absensi kehadiran hari ini harus diselesaikan terlebih dahulu.', 409);
    if (!onlinePresenceVerified(presence)) return bad('Absensi kehadiran belum terverifikasi sistem. Lengkapi GPS, selfie, dan konfirmasi terlebih dahulu.', 409, { code: 'ATTENDANCE_NOT_VERIFIED' });
    const existingAttendance = state.attendance.find(item => String(item.hostId) === String(host.id) && String(item.date) === date && !onlineCompletedAttendance(item.status));
    if (existingAttendance) return bad('Masih ada absen live yang aktif atau menunggu.', 409, { code: 'ACTIVE_ATTENDANCE_EXISTS', attendance: publicState(existingAttendance), state: projectedState(state, session) });
    if (!body.confirmed) return bad('Centang konfirmasi absen live terlebih dahulu.', 400);
    const schedule = state.schedules.find(item => String(item.id) === String(body.scheduleId || '') && String(item.date) === date && onlineScheduleIncludesHost(item, host.id));
    if (!schedule) return bad('Jadwal live hari ini tidak ditemukan atau bukan milik Host.', 400);
    const studio = String(schedule.studio || '').trim();
    if (!onlineValidStudio(state, studio, true)) return bad(`${studio || 'Studio'} tidak tersedia atau sedang dinonaktifkan PIC.`, 409);
    const team = onlineIsTeamSchedule(schedule);
    const assignedHostIds = team ? onlineScheduleHostIds(schedule) : [String(host.id)];
    const live = state.liveSessions[studio] || {};
    const liveHosts = onlineLiveHostIds(live);
    const coHostMode = Boolean(team && live.active && String(live.scheduleId) === String(schedule.id) && assignedHostIds.length > 1 && assignedHostIds.includes(String(host.id)) && liveHosts.some(id => assignedHostIds.includes(id)));
    const waitingMode = Boolean(onlineStudioOccupied(live) && !liveHosts.includes(String(host.id)) && !coHostMode);
    let selectedAccountIds = Array.isArray(body.selectedAccountIds) ? onlineUniqueIds(body.selectedAccountIds) : [];
    let selectedAccounts = [];
    let inheritedAccounts = [];
    if (waitingMode) {
      inheritedAccounts = onlineSessionAccounts(live).filter(item => item.active !== false);
      selectedAccountIds = inheritedAccounts.map(item => item.accountId);
      selectedAccounts = inheritedAccounts;
    } else {
      selectedAccounts = state.liveAccounts.filter(item => selectedAccountIds.includes(String(item.id)) && String(item.studio || '') === studio && item.status !== 'Nonaktif')
        .map(item => ({ accountId: String(item.id), accountName: String(item.name || item.accountName || 'Akun Live'), platform: String(item.platform || 'Lainnya'), active: true, cumulativeGmv: 0, cumulativeOrders: 0 }));
      if (!selectedAccounts.length || selectedAccounts.length !== selectedAccountIds.length) return bad('Pilih minimal satu akun aktif yang sesuai dengan studio.', 400);
    }
    if (!selectedAccountIds.length) return bad('Akun live tidak tersedia.', 400);
    const createdAt = nowIso();
    const timing = onlineTiming(schedule, new Date(createdAt), 'Absen Terlalu Cepat');
    const attendance = {
      id: randomId('attendance'), presenceId: presence.id, date, hostId: host.id, hostName: host.name,
      hostIds: assignedHostIds, sharedHostIds: team && assignedHostIds.length > 1 ? assignedHostIds : [], coHostMode,
      scheduleType: team ? 'team' : 'individual', assignmentType: team ? 'team' : 'individual', isTeamSchedule: team,
      teamId: team ? String(schedule.teamId || schedule.id || '') : '', reportDelegateHostId: team ? String(schedule.reportDelegateHostId || assignedHostIds[0] || host.id) : '',
      scheduleId: schedule.id, studio, selectedAccountIds, accountId: selectedAccountIds[0] || '',
      accountName: selectedAccounts.map(item => item.accountName).join(', '), platform: [...new Set(selectedAccounts.map(item => item.platform))].join(', '),
      selfie: presence.selfie, location: presence.location || null, attendanceConfirmed: true, verificationStatus: 'Terverifikasi', verifiedAt: presence.verifiedAt || createdAt,
      confirmedAt: createdAt, workDayType: presence.workDayType || 'Hari Kerja', shiftType: 'Shift Siang', scheduledStart: schedule.start, scheduledEnd: schedule.end,
      scheduleStart: schedule.start, scheduleEnd: schedule.end, scheduledMinutes: onlineScheduleMinutes(schedule), assignedDurationMinutes: onlineScheduleMinutes(schedule), createdAt, liveCheckInAt: createdAt,
      liveStartedAt: coHostMode ? (live.startAt || live.segmentStartedAt || createdAt) : '', scheduledStartAt: timing.scheduledStartAt,
      checkInEarlyMinutes: timing.earlyMinutes, checkInLateMinutes: timing.lateMinutes, checkInIsEarly: timing.isEarly, checkInIsLate: timing.isLate,
      checkInPunctualityStatus: timing.punctualityStatus, status: waitingMode ? 'Menunggu' : coHostMode ? 'Live' : 'Hadir', waitingStudio: waitingMode ? studio : '',
      waitingSince: waitingMode ? createdAt : '', waitingEligibleAt: '', handoverEligibleAt: '', waitingMode: waitingMode ? 'studio-until-empty' : '', queueMode: waitingMode ? 'studio-until-empty' : '',
      waitUntilStudioEmpty: waitingMode, waitingQueueId: waitingMode ? randomId('hq') : '', waitingForHostId: waitingMode ? String(live.hostId || '') : '', waitingForHostName: waitingMode ? String(live.hostName || '') : '',
      inheritedAccounts, shareStatus: 'Belum dibagikan', actualGmv: 0, actualOrders: 0
    };
    state.attendance.push(attendance);
    if (coHostMode) {
      state.liveSessions[studio] = { ...live, hostIds: assignedHostIds, sharedHostIds: assignedHostIds, isTeamSchedule: true, scheduleType: 'team', assignmentType: 'team', reportDelegateHostId: schedule.reportDelegateHostId || live.reportDelegateHostId || assignedHostIds[0] };
    }
    if (waitingMode) {
      state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.hostId) !== String(host.id));
      state.handoverQueues[studio].push(onlineQueueEntry(attendance));
    }
    return onlineCommit(env, current, state, session, { waitingMode, coHostMode, assignedHostIds, attendance: publicState(attendance) });
  }

  if (path === '/api/host/live-start') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const host = state.hosts.find(item => String(item.id) === String(session.principalId) && item.accountStatus !== 'Nonaktif');
    const attendance = state.attendance.find(item => String(item.id) === String(body.attendanceId || '') && String(item.hostId) === String(session.principalId));
    if (!host || !attendance) return bad('Data absen live tidak ditemukan. Muat ulang halaman lalu coba kembali.', 404, { code: 'LIVE_ATTENDANCE_NOT_FOUND' });
    const studio = String(attendance.waitingStudio || attendance.studio || '');
    const existing = state.liveSessions[studio] || {};
    if (attendance.status === 'Live' && existing.active && onlineLiveHostIds(existing).includes(String(host.id))) return onlineCommit(env, current, state, session, { alreadyStarted: true, attendance: publicState(attendance), message: `${studio} sudah aktif atas nama ${host.name}.` });
    if (!['Hadir', 'Menunggu'].includes(String(attendance.status))) return bad(`Absen live berstatus ${attendance.status || 'tidak diketahui'} dan tidak dapat dimulai.`, 409, { code: 'LIVE_ATTENDANCE_NOT_READY' });
    if (!onlineValidStudio(state, studio, true)) return bad(`${studio} tidak tersedia atau sedang dinonaktifkan PIC.`, 409);
    if (onlineStudioOccupied(existing) && !onlineLiveHostIds(existing).includes(String(host.id))) {
      return bad(`Studio ${studio} masih digunakan ${existing.hostName || 'host lain'}. Anda tetap berada di antrean sampai host tersebut selesai dan studio benar-benar kosong.`, 409, { code: 'STUDIO_OCCUPIED', queueEntry: (state.handoverQueues?.[studio] || []).find(item => String(item.attendanceId) === String(attendance.id)) || null, state: projectedState(state, session) });
    }
    const schedule = state.schedules.find(item => String(item.id) === String(attendance.scheduleId)) || {};
    const selectedIds = onlineUniqueIds(attendance.selectedAccountIds || []);
    let selected = state.liveAccounts.filter(item => selectedIds.includes(String(item.id)) && String(item.studio || '') === studio && item.status !== 'Nonaktif')
      .map(item => ({ accountId: String(item.id), accountName: String(item.name || item.accountName || 'Akun Live'), platform: String(item.platform || 'Lainnya'), active: true, cumulativeGmv: 0, cumulativeOrders: 0 }));
    if (!selected.length && Array.isArray(attendance.inheritedAccounts)) selected = attendance.inheritedAccounts.filter(item => item.active !== false);
    if (!selected.length) return bad('Akun live tidak tersedia. Hubungi PIC.', 400);
    const startAt = nowIso();
    const live = onlineCreateLive(state, attendance, host, schedule, selected, startAt, Boolean(attendance.inheritedAccounts?.length));
    state.liveSessions[studio] = live;
    const timing = onlineTiming(schedule, new Date(startAt));
    Object.assign(attendance, { studio, status: 'Live', waitingEndedAt: attendance.status === 'Menunggu' ? startAt : attendance.waitingEndedAt || '', waitingStudio: '', waitingMode: '', queueMode: '', waitUntilStudioEmpty: false, liveStartedAt: attendance.liveStartedAt || startAt, scheduledStartAt: timing.scheduledStartAt, earlyMinutes: timing.earlyMinutes, lateMinutes: timing.lateMinutes, isEarly: timing.isEarly, isLate: timing.isLate, punctualityStatus: timing.punctualityStatus, actualGmv: 0, actualOrders: 0 });
    state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.attendanceId) !== String(attendance.id));
    return onlineCommit(env, current, state, session, { alreadyStarted: false, attendance: publicState(attendance), punctualityStatus: timing.punctualityStatus, earlyMinutes: timing.earlyMinutes, lateMinutes: timing.lateMinutes });
  }

  if (path === '/api/pic/live-report/recover-legacy-cache') {
    if (onlineRole(session) !== 'pic') return bad('Pemulihan riwayat report hanya dapat dijalankan oleh PIC.', 403);
    if (state.liveReportLegacyRecovery.completedAt) {
      return json({ ok: true, restoredCount: 0, skippedCount: 0, recoveryCompleted: true, state: projectedState(state, session), version: current.version });
    }
    const sourceReports = Array.isArray(body.reports) ? body.reports : [];
    if (!sourceReports.length || sourceReports.length > 25) return bad('Pemulihan report harus berisi 1–25 data per kiriman.', 400);
    const reportKey = report => String(report?.reportRequestId || report?.clientSubmissionId || report?.id || '').trim();
    const existingKeys = new Set((state.liveReports || []).map(reportKey).filter(Boolean));
    const batchKeys = new Set();
    let restoredCount = 0;
    let skippedCount = 0;
    const recoveredAttendanceIds = new Set();
    for (const source of sourceReports) {
      if (!source || typeof source !== 'object' || Array.isArray(source)) { skippedCount += 1; continue; }
      const report = clone(source);
      const key = reportKey(report);
      if (!key || !String(report.id || '').trim() || (!String(report.hostId || '').trim() && !String(report.hostName || report.specialTalentName || '').trim())) {
        skippedCount += 1;
        continue;
      }
      if (existingKeys.has(key) || batchKeys.has(key)) continue;
      batchKeys.add(key);
      report.id = String(report.id).slice(0, 180);
      report.hostId = String(report.hostId || '').slice(0, 180);
      report.hostName = String(report.hostName || report.specialTalentName || 'Host').slice(0, 180);
      report.date = String(report.date || '').slice(0, 10);
      report.values = report.values && typeof report.values === 'object' && !Array.isArray(report.values) ? { ...report.values } : {};
      const imageFieldIds = new Set([
        ...(Array.isArray(report.fieldSnapshot) ? report.fieldSnapshot.filter(field => field?.type === 'image').map(field => String(field.id || '')) : []),
        'revenueScreenshot', 'manual-report-photo', 'manual-report-attendance-selfie'
      ].filter(Boolean));
      const storedImageValues = new Map();
      for (const fieldId of imageFieldIds) {
        if (!(fieldId in report.values)) continue;
        const sourceValue = report.values[fieldId];
        const imageList = Array.isArray(sourceValue) ? sourceValue : [sourceValue];
        const hasInlineMedia = imageList.some(value => parseDataUrl(String(value || '')));
        if (!hasInlineMedia) continue;
        const stored = [];
        for (const value of imageList.slice(0, 8)) {
          const raw = String(value || '');
          if (storedImageValues.has(raw)) { stored.push(storedImageValues.get(raw)); continue; }
          const result = await maybeStoreReportImageList(env, [raw], 'reports/legacy-recovery');
          const persisted = result[0] || raw;
          storedImageValues.set(raw, persisted);
          stored.push(persisted);
        }
        report.values[fieldId] = Array.isArray(sourceValue) ? stored : (stored[0] || '');
      }
      state.liveReports.push(report);
      if (report.attendanceId) recoveredAttendanceIds.add(String(report.attendanceId));
      restoredCount += 1;
    }
    state.liveReportLegacyRecovery.restoredCount += restoredCount;
    state.liveReportLegacyRecovery.skippedCount += skippedCount;
    for (const attendanceId of recoveredAttendanceIds) {
      const attendance = state.attendance.find(item => String(item.id) === attendanceId);
      if (!attendance) continue;
      const linked = state.liveReports.filter(item => String(item.attendanceId || '') === attendanceId);
      attendance.actualGmv = linked.reduce((sum, item) => sum + Math.max(0, Number(item.hostContributionGmv ?? item.totalCumulativeGmv) || 0), 0);
      attendance.actualOrders = linked.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.hostContributionOrders ?? item.totalCumulativeOrders) || 0)), 0);
    }
    if (body.finalChunk === true && state.liveReportLegacyRecovery.skippedCount === 0) {
      state.liveReportLegacyRecovery.completedAt = nowIso();
    }
    const recoveryCompleted = Boolean(state.liveReportLegacyRecovery.completedAt);
    if (!restoredCount && !body.finalChunk) {
      return json({ ok: true, restoredCount, skippedCount, recoveryCompleted, state: projectedState(state, session), version: current.version });
    }
    return onlineCommit(env, current, state, session, { restoredCount, skippedCount, recoveryCompleted });
  }

  if (path === '/api/pic/live-report/create') {
    if (onlineRole(session) !== 'pic') return bad('Hanya PIC yang dapat menambahkan report manual.', 403);
    const specialTalent = body.reportType === 'special-talent' || body.hostCategory === 'special-talent';
    const specialTalentName = specialTalent ? normalizeSpecialTalentName(body.specialTalentName || body.hostName) : '';
    if (specialTalent && specialTalentName.length < 2) return bad('Nama Host Special Talent wajib diisi minimal 2 karakter.', 400);
    const hostId = specialTalent ? specialTalentHostId(specialTalentName) : String(body.hostId || '').trim();
    const host = specialTalent ? { id: hostId, name: specialTalentName, profilePhoto: '' } : state.hosts.find(item => String(item.id) === hostId && item.accountStatus !== 'Nonaktif');
    if (!host) return bad('Host tidak ditemukan atau sudah nonaktif.', 404);
    const specialTalentPlatform = specialTalent ? String(body.specialTalentPlatform || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const reportRequestId = String(body.reportRequestId || '').trim().slice(0, 160);
    const existingReports = reportRequestId
      ? state.liveReports.filter(item => String(item.hostId || '') === hostId && (String(item.manualGroupId || '') === reportRequestId || String(item.reportRequestId || '') === reportRequestId || String(item.reportRequestId || '').startsWith(`${reportRequestId}:studio:`))).sort((a, b) => Number(a.manualStudioIndex || 0) - Number(b.manualStudioIndex || 0))
      : [];
    if (existingReports.length) return onlineCommit(env, current, state, session, {
      report: publicState(existingReports[0]), reports: publicState(existingReports),
      totalGmv: existingReports.reduce((sum, item) => sum + Math.max(0, Number(item.hostContributionGmv ?? item.totalCumulativeGmv) || 0), 0),
      totalOrders: existingReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.hostContributionOrders ?? item.totalCumulativeOrders) || 0)), 0),
      idempotent: true
    });
    const dateCandidate = String(body.date || '');
    const dateProbe = /^\d{4}-\d{2}-\d{2}$/.test(dateCandidate) ? new Date(`${dateCandidate}T00:00:00Z`) : null;
    const date = dateProbe && !Number.isNaN(dateProbe.getTime()) && dateProbe.toISOString().slice(0, 10) === dateCandidate ? dateCandidate : '';
    if (!date) return bad('Tanggal report wajib valid.', 400);
    const normalizeTime = value => {
      const match = /^(?:([01]\d|2[0-3]):([0-5]\d))(?::([0-5]\d))?$/.exec(String(value || ''));
      return match ? `${match[1]}:${match[2]}:${match[3] || '00'}` : '';
    };
    const availableStudios = [...new Set([...onlineStudioNames(state), ...(specialTalent ? ['Studio Eksternal'] : [])])];
    const resolveStudio = value => {
      const candidate = String(value || '').trim();
      return availableStudios.includes(candidate) ? candidate : '';
    };
    const requestedStudioReports = Array.isArray(body.studioReports) ? body.studioReports.slice(0, 2) : [];
    const requestedScope = Array.isArray(body.studioScope) ? body.studioScope.map(resolveStudio).filter(Boolean) : [];
    const duplicateStudios = new Set();
    let reportMode = String(body.reportMode || 'single') === 'dual' ? 'dual' : String(body.reportMode || '') === 'manual-total' ? 'manual-total' : 'single';
    let entries;
    if (requestedStudioReports.length) {
      entries = [];
      for (let index = 0; index < requestedStudioReports.length; index += 1) {
        const item = requestedStudioReports[index] || {};
        const studio = resolveStudio(item.studio) || requestedScope[index] || '';
        const start = normalizeTime(item.start);
        const end = normalizeTime(item.end);
        if (!studio || duplicateStudios.has(studio)) return bad('Studio pada rincian report harus valid dan tidak boleh sama.', 400);
        if (!start || !end) return bad(`Waktu Studio ${index + 1} wajib memakai format 24 jam WIB.`, 400);
        if (!Object.prototype.hasOwnProperty.call(item, 'gmv')) return bad(`GMV ${studio} wajib diisi.`, 400);
        duplicateStudios.add(studio);
        entries.push({ ...item, studio, start, end, values: item.values && typeof item.values === 'object' ? { ...item.values } : {} });
      }
      if (entries.length !== 2) return bad('Rincian dua studio harus berisi Studio 1 dan Studio 2.', 400);
      reportMode = 'dual';
    } else {
      if (reportMode === 'dual') return bad('Rincian untuk kedua studio wajib diisi.', 400);
      const studio = resolveStudio(body.fromStudio) || requestedScope[0] || availableStudios[0] || 'Studio 1';
      const start = normalizeTime(body.start || '09:00');
      const end = normalizeTime(body.end || '13:00');
      if (!start || !end) return bad('Waktu mulai dan selesai wajib memakai format 24 jam WIB.', 400);
      entries = [{ ...body, studio, start, end, values: body.values && typeof body.values === 'object' ? { ...body.values } : {} }];
    }
    if (specialTalent && entries.length > 1) {
      const selectedAcrossStudios = entries.flatMap(entry => Array.isArray(entry.accountIds) ? entry.accountIds.map(value => String(value || '').trim()).filter(Boolean) : []);
      if (new Set(selectedAcrossStudios).size !== selectedAcrossStudios.length) return bad('Akun yang sama hanya dapat dipilih satu kali di antara dua rincian studio.', 400);
    }
    const studioScope = [...new Set((requestedScope.length ? requestedScope : entries.map(item => item.studio)).filter(Boolean))];
    for (const entry of entries) {
      if (!(specialTalent && entry.studio === 'Studio Eksternal') && !onlineValidStudio(state, entry.studio, false)) return bad(`Studio ${entry.studio} tidak terdaftar.`, 400);
      if (Array.isArray(entry.accountIds)) {
        const requestedAccountIds = [...new Set(entry.accountIds.map(value => String(value || '').trim()).filter(Boolean))].slice(0, 40);
        const selectedAccounts = requestedAccountIds.map(accountId => state.liveAccounts.find(account => String(account.id) === accountId && (specialTalent || account.status !== 'Nonaktif') && (specialTalent || account.studio === entry.studio)));
        if (selectedAccounts.some(account => !account)) return bad(specialTalent ? 'Akun live yang dipilih tidak lagi aktif atau tidak tersedia.' : `Akun live ${entry.studio} tidak lagi aktif atau tidak terdaftar pada studio tersebut.`, 400);
        entry.accountIds = requestedAccountIds;
        if (entry.accountGmv !== undefined) {
          if (!entry.accountGmv || typeof entry.accountGmv !== 'object' || Array.isArray(entry.accountGmv) || !selectedAccounts.length) return bad(`GMV per akun ${entry.studio} tidak valid.`, 400);
          const expectedIds = selectedAccounts.map(account => String(account.id));
          const suppliedIds = Object.keys(entry.accountGmv);
          if (suppliedIds.length !== expectedIds.length || suppliedIds.some(id => !expectedIds.includes(id))) return bad(`GMV per akun ${entry.studio} harus sesuai dengan akun yang dipilih.`, 400);
          if (expectedIds.some(id => String(entry.accountGmv[id] ?? '').trim() === '')) return bad(`GMV untuk setiap akun ${entry.studio} wajib diisi.`, 400);
          const accountTotal = expectedIds.reduce((sum, id) => sum + Math.max(0, Number(String(entry.accountGmv[id] || 0).replace(/[^0-9-]/g, '')) || 0), 0);
          const reportTotal = Math.max(0, Number(String(entry.gmv || 0).replace(/[^0-9-]/g, '')) || 0);
          if (accountTotal !== reportTotal) return bad(`Total GMV ${entry.studio} harus sama dengan jumlah GMV seluruh akun.`, 400);
        }
      } else if (entry.accountGmv !== undefined) {
        return bad(`GMV per akun ${entry.studio} memerlukan pilihan akun live.`, 400);
      }
    }
    const baseValues = body.values && typeof body.values === 'object' ? { ...body.values } : {};
    const photoSource = baseValues['manual-report-photo'];
    const rawPhotos = Array.isArray(photoSource) ? photoSource : [photoSource];
    const validPhotos = rawPhotos.filter(value => /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(String(value || ''))).slice(0, 8);
    if (!validPhotos.length) return bad('Foto bukti report PIC wajib diunggah.', 400, { code: 'MANUAL_REPORT_PHOTO_REQUIRED' });
    const attendancePhotoId = 'manual-report-attendance-selfie';
    const attendancePhotoSource = baseValues[attendancePhotoId];
    const rawAttendancePhotos = Array.isArray(attendancePhotoSource) ? attendancePhotoSource : [attendancePhotoSource];
    const validAttendancePhotos = rawAttendancePhotos.filter(value => /^(?:data:image\/(?:jpeg|jpg|png|webp);base64,|https?:\/\/|\/api\/media\/)/i.test(String(value || ''))).slice(0, 1);
    const hostProfilePhoto = String(host.profilePhoto || '').trim();
    const attendancePhotos = validAttendancePhotos.length ? validAttendancePhotos : (/^(?:data:image\/(?:jpeg|jpg|png|webp);base64,|https?:\/\/|\/api\/media\/)/i.test(hostProfilePhoto) ? [hostProfilePhoto] : []);
    const manualPhotos = await maybeStoreReportImageList(env, validPhotos, 'reports/manual');
    const storedAttendancePhotos = await maybeStoreReportImageList(env, attendancePhotos, 'reports/manual-attendance');
    const suppliedFields = Array.isArray(body.fieldSnapshot) && body.fieldSnapshot.length ? body.fieldSnapshot : (state.reportSettings || []);
    const manualImageIds = ['manual-report-photo', attendancePhotoId];
    const fieldSnapshot = [...suppliedFields.filter(field => !manualImageIds.includes(String(field?.id || '')) && (field?.type !== 'image' || field?.source === 'accountMetric')).map(field => field?.type === 'image' && field?.source !== 'accountMetric' ? { ...field, required: false } : field), { id: 'manual-report-photo', label: 'Foto Omset / Bukti Report PIC', type: 'image', required: true, source: 'pic' }, { id: attendancePhotoId, label: 'Foto Absensi Host ketika Live', type: 'image', required: false, source: 'pic' }].map(field => field.id === 'manual-report-photo' ? { ...field, required: true } : field.source === 'accountMetric' ? field : { ...field, required: false });
    baseValues['manual-report-photo'] = manualPhotos;
    baseValues[attendancePhotoId] = storedAttendancePhotos;
    baseValues.revenueScreenshot = manualPhotos;
    const createdAt = nowIso();
    const groupReportId = reportRequestId || randomId('manual-report');
    const reports = entries.map((entry, index) => {
      const values = { ...baseValues, ...(entry.values || {}), 'manual-report-photo': manualPhotos, [attendancePhotoId]: storedAttendancePhotos, revenueScreenshot: manualPhotos };
      const startAt = new Date(`${date}T${entry.start}+07:00`).toISOString();
      const startMinutes = Number(entry.start.slice(0, 2)) * 60 + Number(entry.start.slice(3));
      const endMinutes = Number(entry.end.slice(0, 2)) * 60 + Number(entry.end.slice(3));
      const endDate = endMinutes <= startMinutes ? new Date(new Date(`${date}T12:00:00+07:00`).getTime() + 86400000).toISOString().slice(0, 10) : date;
      const endAt = new Date(`${endDate}T${entry.end}+07:00`).toISOString();
      const gmv = Math.max(0, Number(String(entry.gmv || 0).replace(/[^0-9-]/g, '')) || 0);
      const orders = Math.max(0, Math.trunc(Number(entry.orders) || 0));
      const hasAccountIds = Array.isArray(entry.accountIds);
      const accountIds = hasAccountIds ? [...new Set(entry.accountIds.map(value => String(value || '').trim()).filter(Boolean))].slice(0, 40) : [];
      const selectedAccounts = hasAccountIds
        ? accountIds.map(accountId => state.liveAccounts.find(account => String(account.id) === accountId && (specialTalent || account.status !== 'Nonaktif') && (specialTalent || account.studio === entry.studio)))
        : [];
      const accountNames = hasAccountIds ? [] : (Array.isArray(entry.accountNames) ? entry.accountNames : String(entry.accountNames || '').split(',')).map(value => String(value || '').trim()).filter(Boolean).slice(0, 40);
      const accountCount = selectedAccounts.length || accountNames.length;
      if (specialTalent && !selectedAccounts.length && !specialTalentPlatform) return bad('Pilih akun live atau tentukan Platform report untuk Host Special Talent.', 400);
      const explicitAccountGmv = entry.accountGmv && typeof entry.accountGmv === 'object' && !Array.isArray(entry.accountGmv) ? entry.accountGmv : null;
      const perAccount = accountIndex => explicitAccountGmv ? Math.max(0, Number(String(explicitAccountGmv[String(selectedAccounts[accountIndex]?.id)] ?? 0).replace(/[^0-9-]/g, '')) || 0) : accountCount ? splitIntegerGmv(gmv, accountIndex, accountCount) : gmv;
      const accountReports = selectedAccounts.length
        ? selectedAccounts.map((account, accountIndex) => ({ accountId: String(account.id), accountName: String(account.name || account.accountName || 'Akun Live'), platform: String(account.platform || 'Lainnya'), baselineGmv: 0, previousCumulativeGmv: 0, cumulativeGmv: perAccount(accountIndex), contributionGmv: perAccount(accountIndex), baselineOrders: 0, previousCumulativeOrders: 0, cumulativeOrders: accountIndex === 0 ? orders : 0, contributionOrders: accountIndex === 0 ? orders : 0, liveTurnedOff: true }))
        : (specialTalent ? [{ accountId: `manual-special-${hostId}-${index + 1}`, accountName: specialTalentName, platform: specialTalentPlatform, baselineGmv: 0, previousCumulativeGmv: 0, cumulativeGmv: gmv, contributionGmv: gmv, baselineOrders: 0, previousCumulativeOrders: 0, cumulativeOrders: orders, contributionOrders: orders, liveTurnedOff: true, source: 'manual-special-talent' }] : accountNames.map((name, accountIndex) => ({ accountId: `manual-${index}-${accountIndex}`, accountName: name, platform: 'Manual PIC', baselineGmv: 0, previousCumulativeGmv: 0, cumulativeGmv: perAccount(accountIndex), contributionGmv: perAccount(accountIndex), baselineOrders: 0, previousCumulativeOrders: 0, cumulativeOrders: accountIndex === 0 ? orders : 0, contributionOrders: accountIndex === 0 ? orders : 0, liveTurnedOff: true })));
      const attendance = specialTalent ? null : state.attendance.find(item => String(item.hostId) === hostId && String(item.date || '').slice(0, 10) === date && String(item.studio || '') === entry.studio && (!entry.attendanceId || String(item.id) === String(entry.attendanceId)))
        || state.attendance.find(item => String(item.id || '') === String(entry.attendanceId || '') && String(item.hostId) === hostId)
        || null;
      const schedule = specialTalent ? null : state.schedules.find(item => String(item.date || '').slice(0, 10) === date && String(item.studio || '') === entry.studio && onlineScheduleIncludesHost(item, hostId)) || null;
      const isGrouped = reportMode === 'dual' || reportMode === 'manual-total' || entries.length > 1;
      const persistedRequestId = isGrouped ? `${groupReportId}:studio:${index + 1}` : groupReportId;
      return {
        id: randomId('lr-pic'), reportRequestId: persistedRequestId, manualGroupId: groupReportId,
        manualStudioIndex: index, manualStudioCount: entries.length, manualReportMode: reportMode,
        manualStudioDetail: entries.length > 1 || reportMode === 'dual', studioScope,
        date, hostId, hostName: host.name, reportType: specialTalent ? 'special-talent' : 'host', ...(specialTalent ? { hostCategory: 'special-talent', specialTalentName, specialTalentPlatform: selectedAccounts.length ? '' : specialTalentPlatform } : {}), hostIds: [hostId], sharedHostIds: [],
        scheduleType: 'individual', assignmentType: 'individual', isTeamSchedule: false,
        reportDelegateHostId: '', attendanceId: String(entry.attendanceId || attendance?.id || ''),
        scheduleId: String(entry.scheduleId || schedule?.id || attendance?.scheduleId || ''), action: 'manual-pic',
        fromStudio: entry.studio, toStudio: '', segmentId: `manual-${groupReportId}-${index + 1}`,
        segmentStartedAt: startAt, segmentEndedAt: endAt, values, fieldSnapshot,
        metricSnapshot: onlineMetricSnapshot(values, fieldSnapshot), accountReports,
        hostContributionGmv: gmv, totalCumulativeGmv: gmv,
        hostContributionOrders: orders, totalCumulativeOrders: orders,
        actualDurationMinutes: Math.max(0, Math.round((new Date(endAt).getTime() - new Date(startAt).getTime()) / 60000)),
        shortfallNote: String(entry.shortfallNote ?? body.shortfallNote ?? ''),
        bottleneck: String(entry.bottleneck ?? body.bottleneck ?? ''),
        continuousImprovement: String(entry.continuousImprovement ?? body.continuousImprovement ?? ''),
        supportActivities: entry.supportActivities || body.supportActivities || {},
        correctedByPic: true, correctedAt: createdAt, correctedBy: session.name || 'PIC',
        correctionNote: entries.length > 1 ? 'Report manual dua studio ditambahkan PIC' : 'Report manual ditambahkan PIC',
        shareStatus: 'Belum dibagikan', shareType: 'report-image', evidenceVersion: '1.0',
        sharedAt: '', sharedBy: '', evidenceGeneratedAt: '', createdAt,
        auditHistory: [{ at: createdAt, action: 'created-manual-pic', actorRole: 'PIC', actorId: String(session.principalId || ''), actorName: session.name || 'PIC', requestId: reportRequestId, note: 'Report Host manual dibuat PIC.' }]
      };
    });
    state.liveReports.push(...reports);
    [...new Set(reports.map(report => report.attendanceId).filter(Boolean))].forEach(attendanceId => {
      const attendance = state.attendance.find(item => String(item.id) === String(attendanceId));
      if (!attendance) return;
      const linkedReports = state.liveReports.filter(item => String(item.attendanceId || '') === String(attendanceId));
      attendance.actualGmv = linkedReports.reduce((sum, item) => sum + Math.max(0, Number(item.hostContributionGmv ?? item.totalCumulativeGmv) || 0), 0);
      attendance.actualOrders = linkedReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.hostContributionOrders ?? item.totalCumulativeOrders) || 0)), 0);
    });
    const canonicalState = normalizeState(state);
    const canonicalReports = reports.map(report => canonicalState.liveReports.find(item => item.id === report.id) || report);
    return onlineCommit(env, current, state, session, {
      report: publicState(canonicalReports[0]), reports: publicState(canonicalReports),
      totalGmv: canonicalReports.reduce((sum, item) => sum + Math.max(0, Number(item.hostContributionGmv ?? item.totalCumulativeGmv) || 0), 0),
      totalOrders: canonicalReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.hostContributionOrders ?? item.totalCumulativeOrders) || 0)), 0)
    });
  }

  if (path === '/api/pic/live-report/update') {
    if (onlineRole(session) !== 'pic') return bad('Hanya PIC yang dapat mengoreksi report dan absensi host.', 403);
    const reportId = String(body.reportId || '').trim();
    const index = state.liveReports.findIndex(item => String(item.id) === reportId);
    if (reportId && index < 0) return bad('Report host tidak ditemukan.', 404);
    const original = index >= 0 ? state.liveReports[index] : null;
    const attendanceId = String(body.attendanceId || body.attendancePatch?.attendanceId || original?.attendanceId || '').trim();
    const attendanceIndex = attendanceId ? state.attendance.findIndex(item => String(item.id) === attendanceId) : -1;
    if (attendanceId && attendanceIndex < 0) return bad('Data absensi Host tidak ditemukan.', 404);
    if (index < 0 && attendanceIndex < 0) return bad('Pilih riwayat live atau absensi yang akan dikoreksi.', 400);
    const correctionNote = String(body.correctionNote || '').trim();
    if (correctionNote.length < 3) return bad('Catatan koreksi PIC wajib diisi minimal 3 karakter.', 400, { code: 'CORRECTION_NOTE_REQUIRED' });
    let correctedAttendance = null;
    if (attendanceIndex >= 0 && body.attendancePatch && typeof body.attendancePatch === 'object') {
      const current = state.attendance[attendanceIndex];
      const patch = body.attendancePatch;
      const validIso = (value, label, fallback) => {
        if (!Object.prototype.hasOwnProperty.call(patch, value)) return fallback;
        const raw = patch[value];
        if (raw === '' || raw == null) return '';
        const timestamp = new Date(raw).getTime();
        if (!Number.isFinite(timestamp)) throw Object.assign(new Error(`${label} tidak valid.`), { code: 'INVALID_ATTENDANCE_TIME' });
        return new Date(timestamp).toISOString();
      };
      const date = String(patch.date || current.date || '');
      const dateTimestamp = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`).getTime() : NaN;
      if (!Number.isFinite(dateTimestamp) || new Date(dateTimestamp).toISOString().slice(0, 10) !== date) return bad('Tanggal riwayat live tidak valid.', 400);
      const statusOptions = ['Hadir', 'Menunggu', 'Live', 'Istirahat', 'Selesai', 'Selesai Backup', 'Dibatalkan'];
      const status = patch.status === 'Belum Dimulai' ? 'Hadir' : statusOptions.includes(String(patch.status || '')) ? String(patch.status) : String(current.status || 'Hadir');
      const studio = String(patch.studio || current.studio || '').trim();
      if (!onlineValidStudio(state, studio)) return bad('Studio riwayat live tidak valid.', 400);
      const scheduleTime = (value, fallback, label) => {
        if (!Object.prototype.hasOwnProperty.call(patch, value)) return fallback || '';
        const raw = String(patch[value] || '').trim();
        if (!raw) return fallback || '';
        if (!/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(raw)) throw Object.assign(new Error(`${label} harus menggunakan format 24 jam.`), { code: 'INVALID_ATTENDANCE_TIME' });
        return raw.slice(0, 8);
      };
      const createdAt = validIso('createdAt', 'Waktu absensi', current.createdAt || '');
      const liveStartedAt = validIso('liveStartedAt', 'Waktu mulai live', current.liveStartedAt || '');
      const liveEndedAt = validIso('liveEndedAt', 'Waktu selesai live', current.liveEndedAt || '');
      if (liveStartedAt && liveEndedAt && new Date(liveEndedAt) < new Date(liveStartedAt)) return bad('Waktu selesai live tidak boleh lebih awal dari waktu mulai live.', 400, { code: 'INVALID_ATTENDANCE_TIME' });
      const scheduleStart = scheduleTime('scheduleStart', current.scheduleStart || current.scheduledStart, 'Jam jadwal mulai');
      const scheduleEnd = scheduleTime('scheduleEnd', current.scheduleEnd || current.scheduledEnd, 'Jam jadwal selesai');
      const assignedDurationMinutes = Object.hasOwn(patch, 'assignedDurationMinutes') ? Math.max(0, Math.round(Number(patch.assignedDurationMinutes) || 0)) : Math.max(0, Number(current.assignedDurationMinutes ?? current.scheduledMinutes) || 0);
      const actualLiveMinutesOverride = Object.hasOwn(patch, 'actualLiveMinutesOverride') ? (patch.actualLiveMinutesOverride === '' || patch.actualLiveMinutesOverride == null ? '' : Math.max(0, Math.round(Number(patch.actualLiveMinutesOverride) || 0))) : current.actualLiveMinutesOverride;
      const actualGmvOverride = Object.hasOwn(patch, 'actualGmvOverride') ? (patch.actualGmvOverride === '' || patch.actualGmvOverride == null ? '' : Math.max(0, Math.round(Number(patch.actualGmvOverride) || 0))) : current.actualGmvOverride;
      const actualOrdersOverride = Object.hasOwn(patch, 'actualOrdersOverride') ? (patch.actualOrdersOverride === '' || patch.actualOrdersOverride == null ? '' : Math.max(0, Math.trunc(Number(patch.actualOrdersOverride) || 0))) : current.actualOrdersOverride;
      const at = nowIso();
      const previous = { editedAt: at, editor: session.name || 'PIC', correctionNote, previousStatus: current.status || '', previousCreatedAt: current.createdAt || '', previousLiveStartedAt: current.liveStartedAt || '', previousLiveEndedAt: current.liveEndedAt || '', previousActualGmv: current.actualGmv || 0, previousActualOrders: current.actualOrders || 0 };
      const schedule = state.schedules.find(item => String(item.id) === String(current.scheduleId || ''));
      const timingAt = new Date(liveStartedAt || createdAt || at);
      const timing = onlineTiming({ ...schedule, date, start: scheduleStart || schedule?.start }, timingAt);
      correctedAttendance = {
        ...current, date, status, studio, accountName: Object.hasOwn(patch, 'accountName') ? String(patch.accountName || '').trim().slice(0, 300) : current.accountName,
        scheduleStart, scheduledStart: scheduleStart, scheduleEnd, scheduledEnd: scheduleEnd, createdAt, liveCheckInAt: createdAt,
        liveStartedAt, liveEndedAt, assignedDurationMinutes, scheduledMinutes: assignedDurationMinutes,
        scheduledStartAt: timing.scheduledStartAt, earlyMinutes: timing.earlyMinutes, lateMinutes: timing.lateMinutes,
        isEarly: timing.isEarly, isLate: timing.isLate, punctualityStatus: timing.punctualityStatus,
        actualLiveMinutesOverride, actualGmvOverride, actualOrdersOverride,
        shareStatus: ['Belum dibagikan', 'Dibagikan'].includes(patch.shareStatus) ? patch.shareStatus : current.shareStatus,
        correctedByPic: true, correctedAt: at, correctedBy: session.name || 'PIC', correctionNote,
        attendanceEditHistory: [...(Array.isArray(current.attendanceEditHistory) ? current.attendanceEditHistory : []), previous].slice(-50)
      };
      if (actualGmvOverride !== '' && actualGmvOverride != null) correctedAttendance.actualGmv = actualGmvOverride;
      if (actualOrdersOverride !== '' && actualOrdersOverride != null) correctedAttendance.actualOrders = actualOrdersOverride;
      state.attendance[attendanceIndex] = correctedAttendance;
      const currentLiveEntry = Object.entries(state.liveSessions || {}).find(([, live]) => String(live?.attendanceId || '') === attendanceId);
      if (status === 'Live' && currentLiveEntry) {
        const [oldStudio, live] = currentLiveEntry;
        const occupied = state.liveSessions[studio];
        if (studio !== oldStudio && onlineStudioOccupied(occupied) && String(occupied?.attendanceId || '') !== attendanceId) return bad(`${studio} sedang digunakan host lain. Riwayat tidak dapat dipindahkan.`, 409, { code: 'STUDIO_OCCUPIED' });
        if (studio !== oldStudio) state.liveSessions[oldStudio] = { active: false, reserved: false, status: 'Tidak Aktif', accounts: [], segmentBaseline: {}, segmentOrderBaseline: {}, lastSession: live };
        state.liveSessions[studio] = { ...live, studio, startAt: liveStartedAt || live.startAt || '', segmentStartedAt: liveStartedAt || live.segmentStartedAt || live.startAt || '', scheduledStartAt: timing.scheduledStartAt, earlyMinutes: timing.earlyMinutes, lateMinutes: timing.lateMinutes, isEarly: timing.isEarly, isLate: timing.isLate, punctualityStatus: timing.punctualityStatus, assignedDurationMinutes };
      } else if (status !== 'Live' && currentLiveEntry) {
        const [liveStudio, live] = currentLiveEntry;
        state.liveSessions[liveStudio] = { active: false, reserved: false, status: 'Tidak Aktif', accounts: [], segmentBaseline: {}, segmentOrderBaseline: {}, lastSession: { ...live, active: false, status: 'Tidak Aktif', liveEndedAt: liveEndedAt || nowIso() } };
      }
      state.liveReports = state.liveReports.map(item => String(item.attendanceId || '') === attendanceId ? { ...item, date, hostName: correctedAttendance.hostName || item.hostName, fromStudio: studio, correctedByPic: true, correctedAt: at, correctedBy: session.name || 'PIC', correctionNote } : item);
    }
    if (index < 0) {
      if (attendanceIndex < 0 || !correctedAttendance) return bad('Data absensi belum menerima perubahan.', 400);
      return onlineCommit(env, current, state, session, { attendance: publicState(correctedAttendance) });
    }
    const fields = Array.isArray(original.fieldSnapshot) ? original.fieldSnapshot : [];
    const incomingValues = body.values && typeof body.values === 'object' ? body.values : {};
    const values = { ...(original.values && typeof original.values === 'object' ? original.values : {}) };
    for (const field of fields.filter(item => item && item.source !== 'accountMetric')) {
      if (!Object.prototype.hasOwnProperty.call(incomingValues, field.id)) continue;
      if (field.type === 'image') {
        const incoming = Array.isArray(incomingValues[field.id]) ? incomingValues[field.id] : [incomingValues[field.id]];
        const valid = incoming.filter(value => /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(String(value || '')) || /^(?:https?:\/\/|\/api\/media\/|data:image\/)/i.test(String(value || ''))).slice(0, 8);
        values[field.id] = await maybeStoreReportImageList(env, valid, 'reports/correction');
      } else values[field.id] = incomingValues[field.id];
    }
    if (String(original.action) === 'manual-pic') {
      const photoValues = Array.isArray(values['manual-report-photo']) ? values['manual-report-photo'] : [];
      if (!photoValues.length) return bad('Foto bukti report PIC wajib tetap tersedia saat diedit.', 400, { code: 'MANUAL_REPORT_PHOTO_REQUIRED' });
    }
    const incomingAccounts = new Map((Array.isArray(body.accountReports) ? body.accountReports : []).map(item => [String(item?.accountId || ''), item]));
    const accountReports = (Array.isArray(original.accountReports) ? original.accountReports : []).map(account => {
      const incoming = incomingAccounts.get(String(account.accountId || ''));
      if (!incoming) return { ...account };
      const cumulativeGmv = Math.max(0, Number(incoming.cumulativeGmv) || 0);
      const cumulativeOrders = Math.max(0, Math.trunc(Number(incoming.cumulativeOrders) || 0));
      const baselineGmv = Math.max(0, Number(account.baselineGmv) || 0);
      const baselineOrders = Math.max(0, Math.trunc(Number(account.baselineOrders) || 0));
      if (cumulativeGmv < baselineGmv || cumulativeOrders < baselineOrders) throw new Error(`${account.accountName || 'Akun'} tidak boleh lebih kecil dari baseline report.`);
      return { ...account, cumulativeGmv, contributionGmv: Math.max(0, cumulativeGmv - baselineGmv), cumulativeOrders, contributionOrders: Math.max(0, cumulativeOrders - baselineOrders) };
    });
    const editedAt = nowIso();
    const reportPatch = body.reportPatch && typeof body.reportPatch === 'object' ? body.reportPatch : {};
    const corrected = {
      ...original, values, metricSnapshot: onlineMetricSnapshot(values, fields), accountReports,
      createdAt: Object.hasOwn(reportPatch, 'createdAt') ? (() => { const value = reportPatch.createdAt; if (value === '' || value == null) return ''; const parsed = new Date(value); if (!Number.isFinite(parsed.getTime())) throw Object.assign(new Error('Waktu report tidak valid.'), { code: 'INVALID_ATTENDANCE_TIME' }); return parsed.toISOString(); })() : original.createdAt,
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(reportPatch.date || '')) ? String(reportPatch.date) : original.date,
      action: ['move','move-handover','finish','handover','break-handover','break-off','finish-handover','return-auto','return-handover'].includes(String(reportPatch.action)) ? String(reportPatch.action) : original.action,
      fromStudio: onlineValidStudio(state, reportPatch.fromStudio, true) ? String(reportPatch.fromStudio) : original.fromStudio,
      toStudio: reportPatch.toStudio === '' || onlineValidStudio(state, reportPatch.toStudio, true) ? String(reportPatch.toStudio || '') : original.toStudio,
      shortfallNote: Object.hasOwn(body, 'shortfallNote') ? String(body.shortfallNote || '').slice(0, 2000) : String(original.shortfallNote || ''),
      bottleneck: Object.hasOwn(body, 'bottleneck') ? String(body.bottleneck || '').trim().slice(0, 1200) : String(original.bottleneck || ''),
      continuousImprovement: Object.hasOwn(body, 'continuousImprovement') ? String(body.continuousImprovement || '').trim().slice(0, 1200) : String(original.continuousImprovement || ''),
      hostContributionGmv: accountReports.reduce((sum, item) => sum + Math.max(0, Number(item.contributionGmv) || 0), 0) || Math.max(0, Number(original.hostContributionGmv) || 0),
      totalCumulativeGmv: accountReports.reduce((sum, item) => sum + Math.max(0, Number(item.cumulativeGmv) || 0), 0) || Math.max(0, Number(original.totalCumulativeGmv) || 0),
      hostContributionOrders: accountReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.contributionOrders) || 0)), 0) || Math.max(0, Math.trunc(Number(original.hostContributionOrders) || 0)),
      totalCumulativeOrders: accountReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.cumulativeOrders) || 0)), 0) || Math.max(0, Math.trunc(Number(original.totalCumulativeOrders) || 0)),
      correctedByPic: true, correctedAt: editedAt, correctedBy: session.name || 'PIC', correctionNote,
      editHistory: [...(Array.isArray(original.editHistory) ? original.editHistory : []), { editedAt, editor: session.name || 'PIC', correctionNote, previousHostContributionGmv: original.hostContributionGmv || 0, previousHostContributionOrders: original.hostContributionOrders || 0 }].slice(-50),
      auditHistory: [...(Array.isArray(original.auditHistory) ? original.auditHistory : []), { at: editedAt, action: 'pic-correction', actorRole: 'PIC', actorId: String(session.principalId || ''), actorName: session.name || 'PIC', requestId: String(original.reportRequestId || ''), note: correctionNote }].slice(-100)
    };
    state.liveReports[index] = corrected;
    if (correctedAttendance && corrected.attendanceId) {
      state.liveReports = state.liveReports.map(item => String(item.attendanceId || '') === String(correctedAttendance.id) ? {
        ...item, date: correctedAttendance.date || item.date, hostName: correctedAttendance.hostName || item.hostName,
        fromStudio: correctedAttendance.studio || item.fromStudio, correctedByPic: true,
        correctedAt: correctedAttendance.correctedAt, correctedBy: session.name || 'PIC', correctionNote
      } : item);
      const linked = state.liveReports.filter(item => String(item.attendanceId || '') === String(corrected.attendanceId));
      correctedAttendance.actualGmv = linked.reduce((sum, item) => sum + Math.max(0, Number(item.hostContributionGmv) || 0), 0);
      correctedAttendance.actualOrders = linked.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.hostContributionOrders) || 0)), 0);
      state.attendance = state.attendance.map(item => String(item.id) === String(correctedAttendance.id) ? correctedAttendance : item);
    }
    if (corrected.attendanceId) {
      const attendance = state.attendance.find(item => String(item.id) === String(corrected.attendanceId));
      if (attendance) {
        const linkedReports = state.liveReports.filter(item => String(item.attendanceId || '') === String(corrected.attendanceId));
        attendance.actualGmv = linkedReports.reduce((sum, item) => sum + Math.max(0, Number(item.hostContributionGmv) || 0), 0);
        attendance.actualOrders = linkedReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.hostContributionOrders) || 0)), 0);
      }
    }
    return onlineCommit(env, current, state, session, { report: publicState(corrected), attendance: correctedAttendance ? publicState(correctedAttendance) : undefined });
  }

  if (path === '/api/pic/live-report/delete') {
    if (onlineRole(session) !== 'pic') return bad('Hanya PIC yang dapat menghapus report Host.', 403);
    const reportId = String(body.id || '').trim();
    const index = state.liveReports.findIndex(item => String(item.id) === reportId);
    if (index < 0) return bad('Report tidak ditemukan.', 404);
    if (Object.values(state.liveSessions || {}).some(live => live?.baselineSourceReportId === reportId && live?.active)) return bad('Report sedang menjadi baseline live aktif. Selesaikan sesi terlebih dahulu.', 409);
    const [removed] = state.liveReports.splice(index, 1);
    if (removed?.attendanceId) {
      const attendance = state.attendance.find(item => String(item.id) === String(removed.attendanceId));
      if (attendance) {
        const linkedReports = state.liveReports.filter(item => String(item.attendanceId || '') === String(removed.attendanceId));
        attendance.actualGmv = linkedReports.reduce((sum, item) => sum + Math.max(0, Number(item.hostContributionGmv) || 0), 0);
        attendance.actualOrders = linkedReports.reduce((sum, item) => sum + Math.max(0, Math.trunc(Number(item.hostContributionOrders) || 0)), 0);
      }
    }
    return onlineCommit(env, current, state, session, { deletedId: reportId });
  }

  if (path === '/api/live/report') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const studio = String(body.studio || '').trim();
    const action = ['finish', 'move', 'return'].includes(String(body.action || '')) ? String(body.action) : 'finish';
    const live = state.liveSessions[studio];
    const host = state.hosts.find(item => String(item.id) === String(session.principalId) && item.accountStatus !== 'Nonaktif');
    if (!host || !live?.active || !onlineLiveHostIds(live).includes(String(host.id))) return bad('Sesi live aktif tidak ditemukan atau sudah berubah.', 409);
    const reportRequestId = String(body.reportRequestId || '').trim();
    const previousReport = reportRequestId && state.liveReports.find(item => String(item.reportRequestId) === reportRequestId && String(item.hostId) === String(host.id));
    if (previousReport) return onlineCommit(env, current, state, session, { action: previousReport.action, reportId: previousReport.id, idempotent: true, hostContributionGmv: Number(previousReport.hostContributionGmv || 0), hostContributionOrders: Number(previousReport.hostContributionOrders || 0) });
    const attendance = state.attendance.find(item => String(item.id) === String(live.attendanceId)) || state.attendance.find(item => String(item.hostId) === String(host.id) && !onlineCompletedAttendance(item.status) && String(item.studio) === studio);
    if (!attendance) return bad('Data absen live tidak ditemukan.', 409);
    if (live.reportDelegateHostId && onlineLiveHostIds(live).length > 1 && String(live.reportDelegateHostId) !== String(host.id)) return bad('Report sesi bersama diwakilkan kepada Host yang dipilih pada jadwal.', 403, { code: 'REPORT_DELEGATED' });
    const at = nowIso();
    let accountResult;
    try { accountResult = onlineAccountSnapshots(live, body.accountSnapshots, at); } catch (error) { return bad(error.message, 400, { code: error.code || 'REPORT_INVALID' }); }
    if (action === 'return') return bad('Pengembalian ke host utama hanya dapat dilakukan setelah alur istirahat handover aktif.', 409, { code: 'RETURN_NOT_READY' });
    if (action === 'move') {
      const targetStudio = String(body.targetStudio || '').trim();
      const targetIds = onlineUniqueIds(body.targetAccountIds || []);
      if (!onlineValidStudio(state, targetStudio, true) || targetStudio === studio) return bad('Pilih studio tujuan yang valid.', 400);
      if (onlineStudioOccupied(state.liveSessions[targetStudio])) return bad(`${targetStudio} sedang digunakan atau dikunci host lain.`, 409);
      const backupEntry = onlineEligibleQueueEntry(state, studio);
      if (!backupEntry || !accountResult.activeAccounts.length) return bad('Pindah studio memerlukan host backup dan minimal satu akun lama tetap LIVE.', 409, { code: 'NO_ELIGIBLE_BACKUP' });
      const backupAttendance = state.attendance.find(item => String(item.id) === String(backupEntry.attendanceId) && item.status === 'Menunggu');
      const backupHost = state.hosts.find(item => String(item.id) === String(backupEntry.hostId) && item.accountStatus !== 'Nonaktif');
      const targetAccounts = state.liveAccounts.filter(item => targetIds.includes(String(item.id)) && String(item.studio || '') === targetStudio && item.status !== 'Nonaktif')
        .map(item => ({ accountId: String(item.id), accountName: String(item.name || item.accountName || 'Akun Live'), platform: String(item.platform || 'Lainnya'), active: true, cumulativeGmv: 0, cumulativeOrders: 0 }));
      if (!backupAttendance || !backupHost || !targetAccounts.length || targetAccounts.length !== targetIds.length) return bad('Data host backup atau akun studio tujuan belum lengkap.', 400);
      const backupSource = { ...backupAttendance, studio, selectedAccountIds: accountResult.activeAccounts.map(item => item.accountId), accountName: accountResult.activeAccounts.map(item => item.accountName).join(', '), platform: [...new Set(accountResult.activeAccounts.map(item => item.platform))].join(', ') };
      state.liveSessions[studio] = onlineCreateLive(state, backupSource, backupHost, state.schedules.find(item => String(item.id) === String(backupAttendance.scheduleId)) || {}, accountResult.activeAccounts, at, true);
      state.liveSessions[studio].handoverFromHostId = host.id;
      Object.assign(backupAttendance, { status: 'Live', waitingEndedAt: at, liveStartedAt: backupAttendance.liveStartedAt || at, studio, selectedAccountIds: accountResult.activeAccounts.map(item => item.accountId), accountName: accountResult.activeAccounts.map(item => item.accountName).join(', '), platform: [...new Set(accountResult.activeAccounts.map(item => item.platform))].join(', '), backupForHostId: host.id, backupForHostName: host.name });
      Object.assign(attendance, { status: 'Live', studio: targetStudio, selectedAccountIds: targetAccounts.map(item => item.accountId), accountName: targetAccounts.map(item => item.accountName).join(', '), platform: [...new Set(targetAccounts.map(item => item.platform))].join(', '), actualGmv: Math.max(0, Number(attendance.actualGmv) || 0) + accountResult.hostContributionGmv, actualOrders: Math.max(0, Number(attendance.actualOrders) || 0) + accountResult.hostContributionOrders });
      state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.id) !== String(backupEntry.id));
      state.liveSessions[targetStudio] = onlineCreateLive(state, attendance, host, state.schedules.find(item => String(item.id) === String(attendance.scheduleId)) || {}, targetAccounts, at, false);
      state.liveReports.push(onlineCreateReport({ live, attendance, host, action: 'move-handover', values: body.values, fieldSnapshot: body.fieldSnapshot, accountResult, at, body }));
      return onlineCommit(env, current, state, session, { action: 'move-handover', reportId: state.liveReports[0].id, nextHostName: backupHost.name, targetStudio });
    }
    const report = onlineCreateReport({ live, attendance, host, action: 'finish', values: body.values, fieldSnapshot: body.fieldSnapshot, accountResult, at, body });
    state.liveReports.push(report);
    Object.assign(attendance, { status: 'Selesai', liveEndedAt: at, actualGmv: Math.max(0, Number(attendance.actualGmv) || 0) + accountResult.hostContributionGmv, actualOrders: Math.max(0, Math.trunc(Number(attendance.actualOrders) || 0)) + accountResult.hostContributionOrders, finalReportId: report.id, shortfallNote: String(body.shortfallNote || '') });
    state.liveSessions[studio] = { active: false, reserved: false, status: 'Tidak Aktif', studio, accounts: [], segmentBaseline: {}, segmentOrderBaseline: {}, actualGmv: 0, actualOrders: 0, lastSession: { ...live, active: false, accounts: accountResult.accounts, actualGmv: accountResult.totalCumulativeGmv, actualOrders: accountResult.totalCumulativeOrders, endAt: at, reportId: report.id } };
    const autoPromotion = accountResult.activeAccounts.length ? null : onlineAutoPromote(state, studio, live, at, report.id);
    if (accountResult.activeAccounts.length) {
      const backupEntry = onlineEligibleQueueEntry(state, studio);
      if (backupEntry) {
        const backupAttendance = state.attendance.find(item => String(item.id) === String(backupEntry.attendanceId) && item.status === 'Menunggu');
        const backupHost = state.hosts.find(item => String(item.id) === String(backupEntry.hostId) && item.accountStatus !== 'Nonaktif');
        if (backupAttendance && backupHost) {
          const inherited = { ...backupAttendance, studio, selectedAccountIds: accountResult.activeAccounts.map(item => item.accountId), accountName: accountResult.activeAccounts.map(item => item.accountName).join(', '), platform: [...new Set(accountResult.activeAccounts.map(item => item.platform))].join(', ') };
          state.liveSessions[studio] = onlineCreateLive(state, inherited, backupHost, state.schedules.find(item => String(item.id) === String(backupAttendance.scheduleId)) || {}, accountResult.activeAccounts, at, true);
          state.liveSessions[studio].handoverFromHostId = host.id;
          Object.assign(backupAttendance, { status: 'Live', waitingEndedAt: at, liveStartedAt: backupAttendance.liveStartedAt || at, selectedAccountIds: accountResult.activeAccounts.map(item => item.accountId), accountName: inherited.accountName, platform: inherited.platform, backupForHostId: host.id, backupForHostName: host.name });
          state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.id) !== String(backupEntry.id));
          report.action = 'finish-handover';
        } else return bad('Data host backup tidak lengkap. Matikan seluruh akun live atau segarkan antrean.', 409, { code: 'NO_ELIGIBLE_BACKUP', recommendLiveOff: true });
      } else return bad('Tidak ada host backup yang sedang menunggu. Matikan seluruh akun live atau minta Host berikutnya melakukan absen live.', 409, { code: 'NO_ELIGIBLE_BACKUP', recommendLiveOff: true });
    }
    return onlineCommit(env, current, state, session, { action: report.action, reportId: report.id, nextHostName: autoPromotion?.host?.name || state.liveSessions[studio]?.hostName || '', autoPromoted: Boolean(autoPromotion), hostContributionGmv: report.hostContributionGmv, hostContributionOrders: report.hostContributionOrders });
  }

  if (path === '/api/live/break') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const studio = String(body.studio || '').trim();
    const live = state.liveSessions[studio];
    const host = state.hosts.find(item => String(item.id) === String(session.principalId));
    if (!host || !live?.active || String(live.hostId) !== String(host.id)) return bad('Sesi live aktif tidak ditemukan atau sudah berubah.', 409);
    const attendance = state.attendance.find(item => String(item.id) === String(live.attendanceId));
    if (!attendance) return bad('Data absen live host utama tidak ditemukan.', 409);
    const at = nowIso();
    let accountResult;
    try { accountResult = onlineAccountSnapshots(live, body.accountSnapshots, at); } catch (error) { return bad(error.message, 400, { code: error.code || 'REPORT_INVALID' }); }
    const keepLive = Boolean(body.keepLive);
    if (!keepLive && accountResult.activeAccounts.length) return bad('Jika live dimatikan selama istirahat, seluruh akun harus berstatus Matikan akun.', 400, { code: 'BREAK_OFF_REQUIRES_ALL_ACCOUNTS_OFF' });
    if (keepLive && !accountResult.activeAccounts.length) return bad('Minimal satu akun harus tetap LIVE untuk handover.', 409);
    const report = onlineCreateReport({ live, attendance, host, action: keepLive ? 'break-handover' : 'break-off', values: body.values, fieldSnapshot: body.fieldSnapshot, accountResult, at, body });
    state.liveReports.push(report);
    const breakMinutes = Math.max(1, Math.min(720, Number(body.durationMinutes) || 1));
    const breakUntil = new Date(Date.now() + breakMinutes * 60000).toISOString();
    Object.assign(attendance, { status: 'Istirahat', breakStartedAt: at, breakUntil, actualGmv: Math.max(0, Number(attendance.actualGmv) || 0) + accountResult.hostContributionGmv, actualOrders: Math.max(0, Math.trunc(Number(attendance.actualOrders) || 0)) + accountResult.hostContributionOrders, activeBreak: { startedAt: at, breakUntil, durationMinutes: breakMinutes, studio, reportId: report.id, liveTurnedOff: !keepLive, handoverMode: keepLive } });
    if (keepLive) {
      const entry = onlineEligibleQueueEntry(state, studio);
      const backupAttendance = entry && state.attendance.find(item => String(item.id) === String(entry.attendanceId) && item.status === 'Menunggu');
      const backupHost = entry && state.hosts.find(item => String(item.id) === String(entry.hostId) && item.accountStatus !== 'Nonaktif');
      if (!entry || !backupAttendance || !backupHost) return bad('Tidak ada host backup yang sudah absen live dan menunggu di studio.', 409, { code: 'NO_ELIGIBLE_BACKUP', recommendLiveOff: true });
      const inherited = { ...backupAttendance, studio, selectedAccountIds: accountResult.activeAccounts.map(item => item.accountId), accountName: accountResult.activeAccounts.map(item => item.accountName).join(', '), platform: [...new Set(accountResult.activeAccounts.map(item => item.platform))].join(', ') };
      state.liveSessions[studio] = onlineCreateLive(state, inherited, backupHost, state.schedules.find(item => String(item.id) === String(backupAttendance.scheduleId)) || {}, accountResult.activeAccounts, at, true);
      Object.assign(backupAttendance, { status: 'Live', waitingEndedAt: at, liveStartedAt: backupAttendance.liveStartedAt || at, selectedAccountIds: accountResult.activeAccounts.map(item => item.accountId), accountName: inherited.accountName, platform: inherited.platform, backupForHostId: host.id, backupForHostName: host.name });
      state.handoverQueues[studio] = (state.handoverQueues[studio] || []).filter(item => String(item.id) !== String(entry.id));
      state.handoverHistory.push({ id: randomId('handover'), studio, action: 'backup-started', fromHostId: host.id, fromHostName: host.name, toHostId: backupHost.id, toHostName: backupHost.name, at, reportId: report.id, plannedReturnAt: breakUntil });
      return onlineCommit(env, current, state, session, { mode: 'handover', backupHostName: backupHost.name, reportId: report.id });
    }
    state.liveSessions[studio] = { ...live, active: false, reserved: true, status: 'Istirahat', accounts: accountResult.accounts.map(item => ({ ...item, active: false })), restartAccounts: accountResult.accounts, breakUntil, breakStartedAt: at, breakDurationMinutes: breakMinutes, liveTurnedOff: true, gmvResetPending: true, preBreakReportId: report.id };
    return onlineCommit(env, current, state, session, { mode: 'off', reportId: report.id });
  }

  if (path === '/api/live/return-request') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const studio = String(body.studio || '').trim();
    if (!onlineValidStudio(state, studio, true)) return bad('Studio tidak valid atau sedang nonaktif.', 400);
    const live = state.liveSessions[studio];
    const primaryAttendance = state.attendance
      .filter(item => String(item.hostId) === String(session.principalId) && item.status === 'Istirahat' && item.activeBreak?.studio === studio && item.activeBreak?.handoverMode)
      .sort((a, b) => String(b.breakStartedAt || '').localeCompare(String(a.breakStartedAt || '')))[0];
    if (!primaryAttendance || !live?.active || String(live.primaryHostId || '') !== String(session.principalId)) {
      return bad('Live backup sudah tidak aktif. Lakukan absen live baru untuk memulai kembali.', 409);
    }
    const locationCheck = onlineOfficeResumeLocationCheck(state, primaryAttendance, body.location);
    if (!locationCheck.ok) return bad(locationCheck.message, 403, { code: locationCheck.code, distanceMeters: locationCheck.distanceMeters || null, allowedRadiusMeters: locationCheck.allowedRadiusMeters || null });
    const requestedAt = nowIso();
    const existing = state.returnRequests?.[studio];
    const request = existing && existing.status === 'Menunggu Konfirmasi' && String(existing.primaryHostId) === String(session.principalId)
      ? { ...existing, requestedAt, requestLocation: locationCheck.location, requestDistanceMeters: locationCheck.distanceMeters }
      : {
          id: randomId('rr'), studio, primaryHostId: session.principalId,
          primaryHostName: session.name || 'Host Utama', primaryAttendanceId: primaryAttendance.id,
          backupHostId: live.hostId, backupHostName: live.hostName || 'Host Backup', backupAttendanceId: live.attendanceId,
          requestedAt, requestLocation: locationCheck.location, requestDistanceMeters: locationCheck.distanceMeters,
          eligibleAt: '', status: 'Menunggu Konfirmasi'
        };
    state.returnRequests[studio] = request;
    return onlineCommit(env, current, state, session, { request });
  }

  if (path === '/api/live/resume') {
    if (onlineRole(session) !== 'host') return bad('Login Host diperlukan.', 401);
    const studio = String(body.studio || '').trim();
    const live = state.liveSessions[studio];
    const attendance = state.attendance.find(item => String(item.id) === String(live?.attendanceId) && String(item.hostId) === String(session.principalId));
    const host = state.hosts.find(item => String(item.id) === String(session.principalId));
    if (!live || !attendance || !host || live.status !== 'Istirahat') return bad('Sesi istirahat tidak ditemukan atau sudah berubah.', 409);
    const locationCheck = onlineOfficeResumeLocationCheck(state, attendance, body.location);
    if (!locationCheck.ok) return bad(locationCheck.message, 403, { code: locationCheck.code, distanceMeters: locationCheck.distanceMeters || null, allowedRadiusMeters: locationCheck.allowedRadiusMeters || null });
    const at = nowIso();
    const accounts = (live.restartAccounts || live.accounts || []).map(item => ({ ...item, active: true, cumulativeGmv: 0, cumulativeOrders: 0, startedAt: at, lastUpdatedAt: at }));
    if (!accounts.length) return bad('Akun live untuk melanjutkan sesi tidak tersedia.', 400);
    state.liveSessions[studio] = { ...live, active: true, reserved: false, status: 'Live', hostId: host.id, hostName: host.name, accounts, segmentBaseline: Object.fromEntries(accounts.map(item => [item.accountId, 0])), segmentOrderBaseline: Object.fromEntries(accounts.map(item => [item.accountId, 0])), segmentId: randomId('seg'), segmentStartedAt: at, startAt: live.startAt || at, breakResumedAt: at, actualGmv: 0, actualOrders: 0, lastResumeLocation: locationCheck.location, lastResumeDistanceMeters: locationCheck.distanceMeters };
    Object.assign(attendance, { status: 'Live', resumedAt: at, lastResumeLocation: locationCheck.location, lastResumeDistanceMeters: locationCheck.distanceMeters, breakUntil: '', breakStartedAt: '', activeBreak: null, liveStartedAt: attendance.liveStartedAt || at });
    return onlineCommit(env, current, state, session, { resumedAt: at, studio });
  }

  if (path === '/api/presence/share-status' || path === '/api/attendance/share-status' || path === '/api/live-report/share-status') {
    const role = onlineRole(session);
    const id = String(body.presenceId || body.attendanceId || body.reportId || '');
    const key = path.includes('presence') ? 'presenceRecords' : path.includes('attendance') ? 'attendance' : 'liveReports';
    if (role !== 'host' && !(role === 'pic' && key === 'liveReports')) return bad('Pengiriman bukti hanya dapat dilakukan oleh Host atau PIC untuk report manual.', 403);
    const row = (state[key] || []).find(item => String(item.id) === id);
    if (!row) return bad('Data bukti tidak ditemukan.', 404);
    const manualPicReport = role === 'pic' && key === 'liveReports' && String(row.action || '') === 'manual-pic';
    if (role === 'pic' && !manualPicReport) return bad('PIC hanya dapat membagikan report manual yang tersimpan.', 403);
    const ownerIds = key === 'liveReports' ? onlineLiveHostIds(row) : [String(row.hostId || '')];
    if (role === 'host' && !ownerIds.includes(String(session.principalId))) return bad('Data bukti ini bukan milik akun Host Anda.', 403);
    if (key === 'presenceRecords' && !onlinePresenceVerified(row)) return bad('Bukti absensi belum terverifikasi sistem.', 409, { code: 'ATTENDANCE_NOT_VERIFIED' });
    const at = nowIso();
    Object.assign(row, { shareStatus: 'Dibagikan', sharedAt: at, sharedBy: session.name || (role === 'pic' ? 'PIC' : 'Host'), shareType: body.shareType || row.shareType || (key === 'presenceRecords' ? 'presence-image' : key === 'attendance' ? 'attendance-image' : 'report-image'), evidenceVersion: String(body.evidenceVersion || row.evidenceVersion || '1.0'), evidenceGeneratedAt: String(body.evidenceGeneratedAt || at) });
    if (key === 'presenceRecords') state.presence = clone(state.presenceRecords);
    return onlineCommit(env, current, state, session, { sharedAt: at, [key === 'presenceRecords' ? 'presence' : key === 'attendance' ? 'attendance' : 'report']: publicState(row) });
  }

  if (path === '/api/pic/maintenance/save') {
    const targetRole = String(body.targetRole || '');
    const sectionId = String(body.sectionId || '');
    const locks = normalizeMaintenanceLocks(state.maintenanceLocks);
    if (!Object.hasOwn(MAINTENANCE_SECTION_IDS, targetRole)) return bad('Pilih halaman Host atau SPV / Manager.', 400);
    if (body.action === 'reset-role') locks[targetRole] = {};
    else {
      if (!MAINTENANCE_SECTION_IDS[targetRole].includes(sectionId) || typeof body.locked !== 'boolean') return bad('Pilihan halaman atau status maintenance tidak valid.', 400);
      if (body.locked) locks[targetRole][sectionId] = { locked: true, updatedAt: nowIso(), updatedBy: String(session.name || 'PIC') };
      else delete locks[targetRole][sectionId];
    }
    state.maintenanceLocks = locks;
    result = { maintenanceLocks: locks };
  } else if (path === '/api/pic/targets') {
    const hasHostTargetMode = Object.prototype.hasOwnProperty.call(body, 'hostTargetMode');
    const nextHostTargetMode = hasHostTargetMode ? String(body.hostTargetMode || '') : (state.targets?.hostTargetMode === 'automatic' ? 'automatic' : 'manual');
    if (hasHostTargetMode && !['manual', 'automatic'].includes(nextHostTargetMode)) return bad('Mode target Host tidak valid.', 400);
    const hasFreelanceAutoSettings = Object.prototype.hasOwnProperty.call(body, 'freelanceAutoSettings');
    let freelanceAutoSettings = normalizeWorkerFreelanceTargetSettings(state.targets?.freelanceAutoSettings);
    if (hasFreelanceAutoSettings) {
      const raw = body.freelanceAutoSettings;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)
        || !Number.isSafeInteger(raw.referenceMinutes) || raw.referenceMinutes < 1 || raw.referenceMinutes > 1440
        || !Number.isSafeInteger(raw.gmvPerReference) || raw.gmvPerReference < 0 || raw.gmvPerReference > 1000000000000
        || !Number.isSafeInteger(raw.defaultShiftMinutes) || raw.defaultShiftMinutes < 0 || raw.defaultShiftMinutes > 1440
        || !Number.isFinite(raw.twinDateMultiplier) || raw.twinDateMultiplier < 1 || raw.twinDateMultiplier > 10
        || !Number.isFinite(raw.day25Multiplier) || raw.day25Multiplier < 1 || raw.day25Multiplier > 10) {
        return bad('Nilai acuan, durasi, atau pengali tanggal target freelance tidak valid.', 400);
      }
      freelanceAutoSettings = normalizeWorkerFreelanceTargetSettings(raw);
    }
    if (nextHostTargetMode === 'automatic' && freelanceAutoSettings.gmvPerReference < 1) return bad('Target GMV per acuan freelance harus lebih dari Rp0 untuk mengaktifkan mode Otomatis.', 400);
    const accountGmvTargets = calculateWorkerStudioGmvTargets(state.liveAccounts, state.studios);
    const expectedDailyGmv = accountGmvTargets.daily;
    const expectedMonthlyGmv = accountGmvTargets.monthly;
    const formatGmvRupiah = amount => `Rp${new Intl.NumberFormat('id-ID').format(amount)}`;
    if ((body.companyMonthly !== undefined || body.globalMonthly !== undefined)
      && workerGmvAmount(body.companyMonthly ?? body.globalMonthly) !== expectedMonthlyGmv) return bad(`Target GMV bulanan harus mengikuti total akun di semua studio (${formatGmvRupiah(expectedMonthlyGmv)}).`, 400);
    if (body.companyWeekly !== undefined && workerGmvAmount(body.companyWeekly) !== expectedDailyGmv * 7) return bad(`Target GMV mingguan harus sama dengan total target harian semua studio × 7 (${formatGmvRupiah(expectedDailyGmv * 7)}).`, 400);
    if (body.globalDaily !== undefined && workerGmvAmount(body.globalDaily) !== expectedDailyGmv) return bad(`Target GMV harian harus sama dengan total target akun di semua studio (${formatGmvRupiah(expectedDailyGmv)}).`, 400);
    if (body.specialTalentMonthlyTargets !== undefined) {
      const plans = body.specialTalentMonthlyTargets;
      const month = String(body.month || '');
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !plans || typeof plans !== 'object' || Array.isArray(plans) || Object.keys(plans).some(key => !/^\d{4}-(0[1-9]|1[0-2])$/.test(key))) return bad('Periode target Special Talent tidak valid.', 400);
      for (const [targetMonth, rows] of Object.entries(plans)) {
        if (!Array.isArray(rows) || rows.length > 500) return bad('Daftar target Special Talent tidak valid.', 400);
        const maxDays = new Date(Number(targetMonth.slice(0, 4)), Number(targetMonth.slice(5, 7)), 0).getDate();
        const seen = new Set();
        for (const row of rows) {
          const name = String(row?.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
          const key = name.normalize('NFKC').toLocaleLowerCase('id-ID');
          const gmv = Number(row?.gmv);
          const durationMinutes = Number(row?.durationMinutes);
          const activeDays = Number(row?.activeDays);
          const profilePhoto = String(row?.profilePhoto || '');
          const photoPayload = profilePhoto.split(',')[1] || '';
          const photoPadding = photoPayload.endsWith('==') ? 2 : photoPayload.endsWith('=') ? 1 : 0;
          const profilePhotoValid = !profilePhoto || (/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(profilePhoto) && /^[A-Za-z0-9+/]+={0,2}$/.test(photoPayload) && photoPayload.length > 0 && Math.floor(photoPayload.length * 3 / 4) - photoPadding <= 2 * 1024 * 1024);
          if (name.length < 2 || name.length > 80 || typeof row?.gmv !== 'number' || !Number.isSafeInteger(gmv) || gmv < 0 || typeof row?.durationMinutes !== 'number' || !Number.isSafeInteger(durationMinutes) || durationMinutes < 0 || durationMinutes > maxDays * 1440 || durationMinutes % 15 !== 0 || typeof row?.activeDays !== 'number' || !Number.isInteger(activeDays) || activeDays < 1 || activeDays > maxDays || !profilePhotoValid || seen.has(key)) return bad('Nama, hari aktif, GMV, durasi, atau foto target Special Talent tidak valid atau duplikat.', 400);
          seen.add(key);
        }
      }
    }
    const hasCompanyMonthlyAllocations = body.companyMonthlyAllocations !== undefined;
    const hasCompanyMonthlyTarget = body.companyMonthly !== undefined || body.globalMonthly !== undefined;
    const monthlyTargetPatches = (Array.isArray(body.hosts) ? body.hosts : []).filter(item => item?.monthlyTarget !== undefined);
    if (monthlyTargetPatches.length && !hasCompanyMonthlyAllocations) return bad('Target GMV bulanan Host hanya dapat diubah melalui pembagian Target GMV Perusahaan / Bulan.', 400);
    let companyAllocationMap = null;
    if (hasCompanyMonthlyAllocations) {
      const rawAllocations = body.companyMonthlyAllocations;
      const activeHosts = state.hosts.filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif');
      const activeHostIds = new Set(activeHosts.map(host => String(host.id)));
      if (!rawAllocations || typeof rawAllocations !== 'object' || Array.isArray(rawAllocations)) return bad('Daftar alokasi target Host tidak valid.', 400);
      const allocationIds = Object.keys(rawAllocations);
      if (allocationIds.length !== activeHostIds.size || allocationIds.some(id => !activeHostIds.has(id))) return bad('Alokasi harus mencakup semua Host aktif, tanpa Host yang tidak aktif.', 400);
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
        if (amount === null) return bad(`Nominal alokasi untuk ${host.name || 'Host'} harus berupa angka rupiah nonnegatif.`, 400);
        companyAllocationMap.set(hostId, amount);
      }
      const companyMonthly = workerGmvAmount(body.companyMonthly ?? body.globalMonthly ?? expectedMonthlyGmv);
      const totalAllocation = [...companyAllocationMap.values()].reduce((total, amount) => total + amount, 0);
      if (companyMonthly !== expectedMonthlyGmv || totalAllocation !== expectedMonthlyGmv) return bad(`Total alokasi host (${formatGmvRupiah(totalAllocation)}) harus sama persis dengan target akun semua studio (${formatGmvRupiah(expectedMonthlyGmv)}).`, 400);
      for (const targetPatch of monthlyTargetPatches) {
        const requestedMonthlyTarget = parseAllocationAmount(targetPatch.monthlyTarget);
        const targetHostId = String(targetPatch.hostId || targetPatch.id || '');
        if (requestedMonthlyTarget === null || requestedMonthlyTarget !== companyAllocationMap.get(targetHostId)) return bad('Nilai Target GMV bulanan Host harus mengikuti alokasi perusahaan yang tersimpan.', 400);
      }
    }
    for (const hostPatch of Array.isArray(body.hosts) ? body.hosts : []) {
      const hostId = String(hostPatch?.hostId || hostPatch?.id || '');
      if (!hostId || !state.hosts.some(host => String(host.id) === hostId)) return bad('Host yang dipilih tidak ditemukan.', 404);
      if (hostPatch.dailyTargetPlan !== undefined) {
        const planError = validateWorkerDailyTargetPlan(hostPatch.dailyTargetPlan);
        if (planError) return bad(planError, 400);
      }
    }
    const incomingHosts = Array.isArray(body.hosts) ? body.hosts : [];
    const incomingById = new Map(incomingHosts.map(item => [String(item?.hostId || item?.id || ''), item]));
    const hasDailyHostTargetPatches = incomingHosts.some(item => item?.dailyTarget !== undefined);
    if (nextHostTargetMode !== 'automatic' && (hasDailyHostTargetPatches || body.companyWeekly !== undefined || body.globalDaily !== undefined)) {
      const activeHosts = state.hosts.filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif');
      const totalDailyHostAllocation = activeHosts.reduce((sum, host) => {
        const patch = incomingById.get(String(host.id));
        return sum + workerGmvAmount(patch?.dailyTarget === undefined ? host.dailyTarget : patch.dailyTarget);
      }, 0);
      if (totalDailyHostAllocation !== expectedDailyGmv) return bad(`Total alokasi harian Host (${formatGmvRupiah(totalDailyHostAllocation)}) harus sama persis dengan target harian semua studio (${formatGmvRupiah(expectedDailyGmv)}).`, 400);
    }
    if (nextHostTargetMode !== 'automatic' && hasCompanyMonthlyTarget && !hasCompanyMonthlyAllocations) {
      const activeHosts = state.hosts.filter(host => String(host.accountStatus || 'Aktif') !== 'Nonaktif');
      const totalMonthlyHostAllocation = activeHosts.reduce((sum, host) => sum + workerGmvAmount(host.monthlyTarget), 0);
      if (totalMonthlyHostAllocation !== expectedMonthlyGmv) return bad(`Total alokasi bulanan Host (${formatGmvRupiah(totalMonthlyHostAllocation)}) harus sama persis dengan target akun semua studio (${formatGmvRupiah(expectedMonthlyGmv)}).`, 400);
    }
    upsertTargets(state, {
      ...body,
      ...(hasHostTargetMode ? { hostTargetMode: nextHostTargetMode } : {}),
      ...(hasFreelanceAutoSettings ? { freelanceAutoSettings } : {})
    });
    if (companyAllocationMap) {
      const updatedAt = nowIso();
      state.hosts = state.hosts.map(host => companyAllocationMap.has(String(host.id))
        ? { ...host, monthlyTarget: companyAllocationMap.get(String(host.id)), targetUpdatedAt: updatedAt, targetUpdatedBy: session.name || 'PIC' }
        : host);
    }
    result = { targets: state.targets };
  } else if (path === '/api/support/pickup/confirm') {
    if (!['host', 'pic'].includes(String(session.role || '').toLowerCase())) return bad('Hanya Host atau PIC yang dapat melakukan pengambilan Support Host.', 403);
    result = confirmSupportPickup(state, body, session);
  } else if (path === '/api/pic/support/catalog/toggle-sharing') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat mengelola katalog Support Host.', 403);
    const item = getCollection(state, 'supportCatalog').find(row => String(row.id) === String(body.id || body.itemId));
    if (!item) return bad('Jenis Support Host tidak ditemukan.', 404);
    if (body.inventoryMode) item.inventoryMode = body.inventoryMode === 'stock' ? 'stock' : 'sharing';
    if (body.sharingStatus) item.sharingStatus = body.sharingStatus;
    item.isAvailable = item.inventoryMode === 'sharing' ? item.sharingStatus !== 'Habis' : Number(item.availableQuantity || 0) > 0;
    item.updatedAt = nowIso();
    result = item;
  } else if (path === '/api/pic/support/catalog/save') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat mengelola katalog Support Host.', 403);
    const rows = getCollection(state, 'supportCatalog');
    const id = String(body.id || randomId('support'));
    const old = rows.find(row => String(row.id) === id) || {};
    const item = normalizeSupportItem({ ...body, id }, old);
    await maybeStoreImageFields(env, body, item, [['image', 'image'], ['supportImage', 'image']], 'support');
    const index = rows.findIndex(row => String(row.id) === id);
    if (index >= 0) rows[index] = item;
    else rows.unshift(item);
    result = item;
  } else if (path === '/api/pic/support/report/save') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat menyimpan report Support Host manual.', 403);
    const report = saveCollection(state, 'supportReports', body, session);
    result = await maybeStoreBlob(env, body, report);
  } else if (path === '/api/pic/support/report/delete') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat menghapus report Support Host.', 403);
    result = deleteCollection(state, 'supportReports', body);
  } else if (path === '/api/pic/targets') {
    result = state.targets;
  } else if (path === '/api/pic/schedule/save') {
    const requestedId = String(body.id || '').trim();
    const existingIndex = requestedId ? state.schedules.findIndex(row => String(row.id || '') === requestedId) : -1;
    if (requestedId && existingIndex < 0) return bad('Jadwal yang akan diedit tidak ditemukan. Muat ulang halaman lalu coba lagi.', 404);
    const existing = existingIndex >= 0 ? state.schedules[existingIndex] : null;
    if (existing && workerScheduleHasActiveUse(state, existing.id)) return bad('Jadwal sedang dipakai untuk live atau antrean aktif. Selesaikan sesi tersebut sebelum mengubah jadwal.', 409);
    const built = workerBuildScheduleRecord(state, body, existing, session.name || 'PIC');
    if (built.error) return bad(built.error, 400);
    const conflict = workerScheduleConflict(state, built.record, existing?.id || '');
    if (conflict) return bad(`Jadwal bentrok dengan ${conflict.studio}, pukul ${conflict.start}–${conflict.end}.`, 409);
    if (existingIndex >= 0) state.schedules[existingIndex] = built.record;
    else state.schedules.push(built.record);
    state.scheduleSettings = { ...(state.scheduleSettings || {}), activeMonth: built.record.date.slice(0, 7), lastManualUpdateAt: nowIso(), lastManualUpdateBy: session.name || 'PIC' };
    result = { schedule: built.record, action: existingIndex >= 0 ? 'updated' : 'created' };
  } else if (path === '/api/pic/schedule/bulk-save') {
    const schedules = Array.isArray(body.schedules) ? body.schedules.slice(0, 1000) : [];
    if (!schedules.length) return bad('Minimal satu jadwal wajib dikirim.', 400);
    const conflictMode = body.conflictMode === 'replace' ? 'replace' : 'skip';
    let created = 0, updated = 0, replaced = 0, skipped = 0;
    for (const item of schedules) {
      const requestedId = String(item?.id || '').trim();
      const existingIndex = requestedId ? state.schedules.findIndex(row => String(row.id || '') === requestedId) : -1;
      const existing = existingIndex >= 0 ? state.schedules[existingIndex] : null;
      if (existing && workerScheduleHasActiveUse(state, existing.id)) return bad('Salah satu jadwal sedang dipakai untuk live atau antrean aktif. Selesaikan sesi tersebut sebelum membuat ulang jadwal.', 409);
      const built = workerBuildScheduleRecord(state, item, existing, session.name || 'PIC');
      if (built.error) return bad(built.error, 400);
      const conflict = workerScheduleConflict(state, built.record, existing?.id || '');
      if (conflict && conflictMode === 'skip') { skipped += 1; continue; }
      if (conflict && conflictMode === 'replace') {
        if (workerScheduleHasActiveUse(state, conflict.id)) return bad('Jadwal yang akan diganti sedang dipakai untuk live atau antrean aktif.', 409);
        state.schedules = state.schedules.filter(row => String(row.id || '') !== String(conflict.id || ''));
        replaced += 1;
      }
      const replacementIndex = state.schedules.findIndex(row => String(row.id || '') === String(built.record.id || ''));
      if (replacementIndex >= 0) { state.schedules[replacementIndex] = built.record; updated += 1; }
      else { state.schedules.push(built.record); created += 1; }
    }
    if (!created && !updated && !replaced) return bad('Tidak ada jadwal baru yang dapat dibuat karena seluruh tanggal bentrok.', 409);
    const firstSaved = schedules.find(row => row?.date) || {};
    state.scheduleSettings = { ...(state.scheduleSettings || {}), activeMonth: String(firstSaved.date || '').slice(0, 7) || state.scheduleSettings?.activeMonth, lastManualUpdateAt: nowIso(), lastManualUpdateBy: session.name || 'PIC' };
    result = { summary: { created, updated, replaced, skipped, conflictMode } };
  } else if (path === '/api/pic/schedule/delete') {
    const id = String(body.id || '').trim();
    const found = state.schedules.find(row => String(row.id || '') === id);
    if (!found) return bad('Jadwal Host tidak ditemukan. Muat ulang halaman lalu coba lagi.', 404);
    if (workerScheduleHasActiveUse(state, id)) return bad('Jadwal sedang dipakai untuk live atau antrean aktif sehingga belum dapat dihapus.', 409);
    state.schedules = state.schedules.filter(row => String(row.id || '') !== id);
    state.scheduleSettings = { ...(state.scheduleSettings || {}), lastManualUpdateAt: nowIso(), lastManualUpdateBy: session.name || 'PIC' };
    result = { deletedId: id };
  } else if (path === '/api/pic/studio-control') {
    const studio = String(body.studio || '').trim();
    const action = ['activate', 'deactivate', 'repair-live-off', 'release-queue'].includes(String(body.action || '')) ? String(body.action) : '';
    if (!studio || !action) return bad('Studio dan tindakan kontrol wajib dipilih.', 400);
    if (!onlineValidStudio(state, studio)) return bad('Studio tidak ditemukan.', 404);
    const studioConfig = state.studios.find(item => String(item.name) === studio);
    const currentLive = state.liveSessions?.[studio] || { active: false, reserved: false, status: 'Tidak Aktif', accounts: [], segmentBaseline: {}, segmentOrderBaseline: {} };
    const now = nowIso();
    const previousHostId = String(currentLive.hostId || '').trim();
    const previousHostName = String(currentLive.hostName || state.hosts.find(item => String(item.id) === previousHostId)?.name || '').trim();
    const suppliedNote = String(body.note || '').trim().slice(0, 1200);
    if (action === 'repair-live-off' && suppliedNote.length < 3) return bad('Catatan koreksi PIC wajib diisi minimal 3 karakter.', 400, { code: 'CORRECTION_NOTE_REQUIRED' });
    const note = suppliedNote || (action === 'activate' ? 'Studio diaktifkan oleh PIC.' : action === 'deactivate' ? 'Studio dinonaktifkan oleh PIC.' : 'Antrean diproses oleh PIC.');
    let autoPromotion = null;
    let report = null;
    let correctedAttendance = null;
    let message = '';
    const updateStudioMeta = status => {
      state.studios = state.studios.map(item => String(item.name) === studio ? { ...item, status: status || item.status, controlUpdatedAt: now, controlUpdatedBy: session.name || 'PIC', controlAction: action, controlNote: note, updatedAt: now } : item);
    };
    if (action === 'activate') {
      updateStudioMeta('Aktif');
      message = `${studio} diaktifkan. Jadwal dan akun live studio tetap tersimpan.`;
    } else if (action === 'deactivate') {
      if (onlineStudioOccupied(currentLive)) return bad(`${studio} masih digunakan atau dikunci. Tutup sesi live terlebih dahulu.`, 409, { code: 'STUDIO_OCCUPIED' });
      const waiting = (state.handoverQueues?.[studio] || []).filter(item => item.status === 'Menunggu');
      if (waiting.length) return bad(`${studio} masih memiliki ${waiting.length} host dalam antrean. Proses antrean atau batalkan absennya terlebih dahulu.`, 409, { code: 'QUEUE_NOT_EMPTY' });
      updateStudioMeta('Nonaktif');
      message = `${studio} dinonaktifkan. Jadwal dan histori tetap aman.`;
    } else if (action === 'release-queue') {
      if (studioConfig?.status === 'Nonaktif') return bad(`${studio} masih nonaktif. Aktifkan studio sebelum memproses antrean.`, 409, { code: 'STUDIO_NOT_ACTIVE' });
      if (onlineStudioOccupied(currentLive)) return bad(`${studio} belum kosong. Antrean akan berjalan otomatis setelah seluruh akun live dimatikan.`, 409, { code: 'STUDIO_OCCUPIED' });
      const queue = (state.handoverQueues?.[studio] || []).filter(item => item.status === 'Menunggu');
      if (!queue.length) return bad(`Belum ada host berstatus Menunggu di ${studio}.`, 409, { code: 'QUEUE_EMPTY' });
      const preferredHostId = String(body.nextHostId || '').trim();
      if (preferredHostId && !queue.some(item => String(item.hostId) === preferredHostId)) return bad('Host pilihan PIC tidak ada di antrean studio tersebut.', 400);
      if (preferredHostId) state.handoverQueues[studio] = [...queue.filter(item => String(item.hostId) === preferredHostId), ...queue.filter(item => String(item.hostId) !== preferredHostId), ...(state.handoverQueues[studio] || []).filter(item => item.status !== 'Menunggu')];
      autoPromotion = onlineAutoPromote(state, studio, null, now);
      if (!autoPromotion) return bad('Host antrean belum memiliki akun aktif yang dapat dijalankan di studio ini.', 409, { code: 'QUEUE_HOST_NOT_READY' });
      updateStudioMeta('Aktif');
      message = `${autoPromotion.host.name} otomatis masuk ke ${studio}.`;
    } else {
      if (!onlineStudioOccupied(currentLive)) return bad(`${studio} tidak memiliki sesi live atau kunci istirahat yang perlu ditutup.`, 409, { code: 'LIVE_SESSION_NOT_FOUND' });
      const attendance = state.attendance.find(item => String(item.id) === String(currentLive.attendanceId || '')) || state.attendance.find(item => String(item.hostId) === previousHostId && item.status === 'Live' && String(item.studio) === studio);
      const inputSnapshots = Array.isArray(body.accountSnapshots) && body.accountSnapshots.length ? body.accountSnapshots : onlineSessionAccounts(currentLive).map(account => ({ accountId: account.accountId, cumulativeGmv: account.cumulativeGmv, cumulativeOrders: account.cumulativeOrders, liveTurnedOff: true }));
      let accountResult;
      try { accountResult = onlineAccountSnapshots(currentLive, inputSnapshots, now); }
      catch (error) { return bad(error.message, 400, { code: error.code || 'REPORT_INVALID' }); }
      accountResult.accounts = accountResult.accounts.map(item => ({ ...item, active: false }));
      accountResult.activeAccounts = [];
      accountResult.nextBaseline = {};
      accountResult.nextOrderBaseline = {};
      const hostIds = onlineLiveHostIds(currentLive);
      const ownerHost = state.hosts.find(item => String(item.id) === String(currentLive.reportDelegateHostId || currentLive.hostId || attendance?.hostId || '')) || state.hosts.find(item => String(item.id) === previousHostId);
      if (!ownerHost) return bad('Host pada sesi live tidak ditemukan.', 409);
      const existing = state.liveReports.find(item => String(item.attendanceId || '') === String(attendance?.id || '') && (!currentLive.segmentId || String(item.segmentId || '') === String(currentLive.segmentId) || String(item.segmentStartedAt || '') === String(currentLive.segmentStartedAt || currentLive.startAt || '')));
      const fields = Array.isArray(existing?.fieldSnapshot) && existing.fieldSnapshot.length ? existing.fieldSnapshot : state.reportSettings;
      const values = existing?.values && typeof existing.values === 'object' ? existing.values : {};
      const generated = onlineCreateReport({ live: currentLive, attendance: attendance || { id: currentLive.attendanceId || '', hostId: ownerHost.id }, host: ownerHost, action: 'pic-repair-live-off', values, fieldSnapshot: fields, accountResult, at: now, body: {} });
      report = {
        ...(existing || {}), ...generated,
        id: existing?.id || generated.id,
        reportRequestId: existing?.reportRequestId || generated.reportRequestId,
        hostIds: hostIds.length ? hostIds : [String(ownerHost.id)],
        correctedByPic: true, correctedAt: now, correctedBy: session.name || 'PIC', correctionNote: note,
        auditHistory: [...(Array.isArray(existing?.auditHistory) ? existing.auditHistory : []), { at: now, action: 'pic-live-repair', actorRole: 'PIC', actorId: String(session.principalId || ''), actorName: session.name || 'PIC', requestId: String(existing?.reportRequestId || ''), note }].slice(-100)
      };
      const reportIndex = state.liveReports.findIndex(item => String(item.id) === String(report.id));
      if (reportIndex >= 0) state.liveReports[reportIndex] = report;
      else state.liveReports.unshift(report);
      if (attendance) {
        correctedAttendance = { ...attendance, status: 'Selesai', studio, liveEndedAt: now, actualGmv: report.hostContributionGmv, actualOrders: report.hostContributionOrders, finalReportId: report.id, correctedByPic: true, correctedAt: now, correctedBy: session.name || 'PIC', correctionNote: note, waitingStudio: '', waitingForHostId: '', waitingForHostName: '' };
        state.attendance = state.attendance.map(item => String(item.id) === String(attendance.id) ? correctedAttendance : item);
      }
      state.returnRequests[studio] = null;
      state.liveSessions[studio] = { active: false, reserved: false, status: 'Tidak Aktif', studio, accounts: [], segmentBaseline: {}, segmentOrderBaseline: {}, actualGmv: 0, actualOrders: 0, lastSession: { ...currentLive, active: false, reserved: false, status: 'Tidak Aktif', accounts: accountResult.accounts, actualGmv: accountResult.totalCumulativeGmv, actualOrders: accountResult.totalCumulativeOrders, endAt: now, reportId: report.id, closedByPic: true, closedByPicName: session.name || 'PIC', correctionNote: note } };
      autoPromotion = onlineAutoPromote(state, studio, currentLive, now, report.id);
      updateStudioMeta('Aktif');
      message = autoPromotion ? `Sesi ${previousHostName || 'host sebelumnya'} ditutup oleh PIC; ${autoPromotion.host.name} otomatis masuk ke ${studio}.` : `Sesi ${previousHostName || 'host sebelumnya'} ditutup oleh PIC dan report dikoreksi tanpa membuat data duplikat.`;
    }
    const event = { id: randomId('studio-control'), studio, action, at: now, by: session.name || 'PIC', picId: String(session.principalId || ''), note, previousStatus: studioConfig?.status || '', nextStatus: state.studios.find(item => String(item.name) === studio)?.status || '', previousHostId, previousHostName, nextHostId: autoPromotion?.host?.id || '', nextHostName: autoPromotion?.host?.name || '', reportId: report?.id || '', autoPromoted: Boolean(autoPromotion), autoPromotedHostId: autoPromotion?.host?.id || '', autoPromotedHostName: autoPromotion?.host?.name || '', correctedByPic: action === 'repair-live-off', accountSnapshotCount: report?.accountReports?.length || 0, actualGmv: Math.max(0, Number(report?.hostContributionGmv) || 0), actualOrders: Math.max(0, Math.trunc(Number(report?.hostContributionOrders) || 0)) };
    state.studioControlHistory = [event, ...(Array.isArray(state.studioControlHistory) ? state.studioControlHistory : [])].slice(0, 500);
    result = { action, studio, message, reportId: report?.id || '', autoPromoted: Boolean(autoPromotion), nextHostName: autoPromotion?.host?.name || '', report, attendance: correctedAttendance };
  } else if (path === '/api/pic/host/password/reveal') {
    if (onlineRole(session) !== 'pic') return bad('Hanya PIC yang dapat melihat password aktif Host.', 403);
    const hostId = String(body.hostId || body.id || '').trim();
    const host = getCollection(state, 'hosts').find(row => String(row.id) === hostId);
    if (!host) return bad('Akun Host tidak ditemukan.', 404, { code: 'HOST_NOT_FOUND' });
    let password = await decryptHostPassword(env, host.passwordVault);
    if (!password && host.passwordSecret) {
      password = String(host.passwordSecret);
      host.passwordVault = await encryptHostPassword(env, password);
      delete host.passwordSecret;
    }
    const suppliedCurrentPassword = String(body.currentPassword || '');
    if (!password && suppliedCurrentPassword && await verifyHostPassword(suppliedCurrentPassword, host.passwordHash)) {
      password = suppliedCurrentPassword;
      host.passwordVault = await encryptHostPassword(env, password);
    }
    if (!password) return bad('Password lama akun ini sebelumnya hanya tersimpan sebagai hash dan tidak dapat dibaca kembali. Atur password baru sekali untuk mengaktifkan tampilan password aktif.', 409, { code: 'HOST_PASSWORD_VAULT_MISSING', needsPasswordSetup: true });
    result = { hostId, password, passwordUpdatedAt: host.passwordUpdatedAt || '' };
  } else if (path === '/api/pic/host/password') {
    if (onlineRole(session) !== 'pic') return bad('Hanya PIC yang dapat mengganti password Host.', 403);
    const hostId = String(body.hostId || body.id || '').trim();
    const newPassword = String(body.newPassword || body.password || '');
    if (!hostId) return bad('Akun Host yang akan diubah belum dipilih.', 400, { code: 'HOST_ID_REQUIRED' });
    if (newPassword.length < 8) return bad('Password Host minimal 8 karakter.', 400, { code: 'HOST_PASSWORD_INVALID' });
    const hosts = getCollection(state, 'hosts');
    const host = hosts.find(row => String(row.id) === hostId);
    if (!host) return bad('Akun Host tidak ditemukan.', 404, { code: 'HOST_NOT_FOUND' });
    const updatedAt = nowIso();
    host.passwordHash = await hashHostPassword(newPassword);
    host.passwordVault = await encryptHostPassword(env, newPassword);
    host.passwordSecret = '';
    host.passwordUpdatedAt = updatedAt;
    host.updatedAt = updatedAt;
    host.updatedBy = String(session.name || 'PIC');
    delete host.password;
    delete host.newPassword;
    delete host.passwordConfirm;
    host.passwordConfigured = true;
    result = (projectedState(state, session).hosts || []).find(row => String(row.id) === hostId) || { id: hostId, passwordConfigured: true };
  } else if (path === '/api/pic/host/save') {
    if (onlineRole(session) !== 'pic') return bad('Hanya PIC yang dapat mengelola akun Host.', 403);
    const hosts = getCollection(state, 'hosts');
    const old = hosts.find(row => String(row.id) === String(body.id));
    const hostBody = { ...body, ...(old ? { dailyTarget: old.dailyTarget, monthlyTarget: old.monthlyTarget } : { dailyTarget: 0, monthlyTarget: 0 }) };
    const host = saveCollection(state, 'hosts', hostBody, session);
    const requestedPassword = String(body.newPassword || body.password || '').trim();
    if (requestedPassword) {
      host.passwordHash = await hashHostPassword(requestedPassword);
      host.passwordVault = await encryptHostPassword(env, requestedPassword);
      host.passwordSecret = '';
      host.passwordUpdatedAt = nowIso();
    } else {
      if (old?.passwordSecret && !host.passwordSecret) host.passwordSecret = old.passwordSecret;
      if (old?.passwordHash && !host.passwordHash) host.passwordHash = old.passwordHash;
      if (old?.passwordVault && !host.passwordVault) host.passwordVault = old.passwordVault;
    }
    delete host.newPassword;
    delete host.password;
    delete host.passwordConfirm;
    host.passwordConfigured = Boolean(host.passwordVault || host.passwordSecret || host.passwordHash);
    result = (projectedState(state, session).hosts || []).find(row => String(row.id) === String(host.id)) || { id: host.id, passwordConfigured: host.passwordConfigured };
  } else if (path === '/api/pic/host/profile-photo') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Hanya PIC yang dapat mengubah foto profil Host.', 403);
    const host = getCollection(state, 'hosts').find(row => String(row.id) === String(body.hostId));
    if (!host) return bad('Host tidak ditemukan.', 404);
    host.profilePhoto = body.profilePhoto || '';
    await maybeStoreImageFields(env, body, host, [['profilePhoto', 'profilePhoto']], 'profiles/host');
    host.profileUpdatedAt = nowIso();
    result = host;
  } else if (path === '/api/pic/attendance/clock-in') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Hanya PIC yang dapat melakukan Clock In PIC.', 403);
    const rows = getCollection(state, 'picAttendance');
    const record = saveCollection(state, 'picAttendance', {
      ...body,
      id: body.id || randomId('pic-attendance'),
      picId: session.principalId,
      picName: session.name,
      date: body.date || today(),
      clockInTime: body.clockInTime || nowIso(),
      status: 'Hadir'
    }, session);
    result = record;
  } else if (path === '/api/pic/attendance/clock-out') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Hanya PIC yang dapat melakukan Clock Out PIC.', 403);
    const rows = getCollection(state, 'picAttendance');
    const open = [...rows].reverse().find(row => String(row.picId) === String(session.principalId) && !row.clockOutTime);
    if (!open) return bad('Clock In PIC aktif tidak ditemukan.', 400);
    open.clockOutTime = body.clockOutTime || nowIso();
    open.status = 'Selesai';
    open.updatedAt = nowIso();
    result = open;
  } else if (path === '/api/live/report/draft') {
    const rows = getCollection(state, 'liveReportDrafts');
    const existing = rows.find(row => String(row.id) === String(body.draftId || body.id));
    result = saveCollection(state, 'liveReportDrafts', {
      ...body,
      id: body.draftId || body.id || randomId('live-draft'),
      hostId: body.hostId || (String(session.role || '').toLowerCase() === 'host' ? session.principalId : ''),
      hostName: body.hostName || (String(session.role || '').toLowerCase() === 'host' ? session.name : ''),
      status: 'Draft',
      revision: Number(existing?.revision || 0) + 1,
      serverSavedAt: nowIso()
    }, session);
  } else if (path === '/api/pic/profile/update') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Hanya PIC yang dapat mengubah profil PIC.', 403);
    const profiles = getCollection(state, 'picProfiles');
    const target = profiles.find(row => String(row.id) === String(session.principalId));
    if (!target) return bad('Profil PIC tidak ditemukan.', 404);
    const newPassword = String(body.newPassword || body.password || '');
    if (session.mustChangePassword === true && newPassword.length < 8) return bad('Password baru minimal 8 karakter.', 400, { code: 'NEW_PASSWORD_TOO_SHORT' });
    if (newPassword && newPassword.length < 6) return bad('Password baru minimal 6 karakter.', 400);
    const previousEmail = String(target.email || '').trim().toLowerCase();
    const nextEmail = String(body.email ?? target.email ?? '').trim();
    const nextFields = {
      name: String(body.name ?? target.name ?? '').trim(),
      username: String(body.username ?? target.username ?? '').trim(),
      email: nextEmail,
      profilePhoto: String(body.profilePhoto ?? target.profilePhoto ?? '')
    };
    Object.assign(target, nextFields, { updatedAt: nowIso() });
    await maybeStoreImageFields(env, body, target, [['profilePhoto', 'profilePhoto']], 'profiles/pic');
    if (newPassword) {
      target.passwordSecret = newPassword;
      target.passwordChangeRequired = false;
      target.mustChangePassword = false;
      target.temporaryPassword = '';
      target.temporaryPasswordExpiresAt = '';
      target.temporaryPasswordUsedAt = '';
      target.passwordUpdatedAt = nowIso();
      session.mustChangePassword = false;
      await writeSession(env, session);
    }
    if (previousEmail !== nextEmail.toLowerCase()) {
      target.emailVerified = false;
      target.emailVerifiedAt = '';
      target.emailVerificationPending = false;
      delete target.emailVerification;
    }
    delete target.password;
    delete target.newPassword;
    delete target.passwordConfirm;
    target.passwordConfigured = Boolean(target.passwordSecret || target.passwordHash);
    result = target;
  } else if (path === '/api/pic/email/verification/request' || path === '/api/pic/profile/email/request-verification' || path === '/api/pic/profile/email-verification/request') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Login PIC diperlukan.', 403);
    const profiles = getCollection(state, 'picProfiles');
    const target = profiles.find(row => String(row.id) === String(session.principalId));
    const email = String(body.email || '').trim().toLowerCase();
    if (!target || !email) return bad('Email PIC belum diisi.', 400);
    if (!validEmail(email)) return bad('Format email PIC tidak valid.', 400);
    const duplicate = profiles.find(row => String(row.id) !== String(target.id) && String(row.email || '').trim().toLowerCase() === email);
    if (duplicate) return bad('Email sudah digunakan oleh PIC lain.', 409);
    if (!env?.RESEND_API_KEY || !env?.EMAIL_FROM) return bad(emailProviderError(), 503, { code: 'EMAIL_PROVIDER_NOT_CONFIGURED' });
    const code = verificationCode();
    const requestedAt = nowIso();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const delivery = await sendEmail(env, email, 'Kode verifikasi email Profil PIC Ciomy', `Kode verifikasi email PIC Ciomy: ${code}\n\nKode berlaku 15 menit.`, `<p>Kode verifikasi email PIC Ciomy:</p><p style="font-size:32px;letter-spacing:8px;font-weight:800">${code}</p><p>Kode berlaku 15 menit.</p>`);
    if (!delivery.sent) return bad(emailDeliveryMessage(delivery), 503, { code: 'EMAIL_DELIVERY_FAILED', reason: delivery.reason });
    target.email = email;
    target.emailVerified = false;
    target.emailVerifiedAt = '';
    target.emailVerificationPending = true;
    target.emailVerification = { email, code, requestedAt, expiresAt, verified: false, sentAt: nowIso() };
    result = { delivery: 'email', email, expiresAt };
  } else if (path === '/api/pic/email/verification/confirm' || path === '/api/pic/profile/email/confirm-verification' || path === '/api/pic/profile/email-verification/confirm') {
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Login PIC diperlukan.', 403);
    const profiles = getCollection(state, 'picProfiles');
    const target = profiles.find(row => String(row.id) === String(session.principalId));
    const verification = target?.emailVerification;
    if (!target || !verification || !verification.code || new Date(verification.expiresAt || 0).getTime() <= Date.now()) return bad('Kode verifikasi tidak valid atau sudah kedaluwarsa.', 400);
    if (String(verification.code) !== String(body.code || body.verificationCode)) return bad('Kode verifikasi tidak valid.', 400);
    target.emailVerified = true;
    target.emailVerifiedAt = nowIso();
    target.emailVerificationPending = false;
    target.emailVerification = { ...verification, verified: true, verifiedAt: target.emailVerifiedAt };
    result = { verified: true, email: target.email };
  } else if (path === '/api/pic/recovery/request' || path === '/api/pic/credentials/recovery') {
    return requestPicRecovery(env, body);
  } else if (path === '/api/pic/notification/settings' || path === '/api/analysis/settings' || path === '/api/analysis/view-settings' || path === '/api/pic/operational-settings' || path === '/api/pic/qr/settings' || path === '/api/pic/schedule-reminder/settings') {
    if (path.startsWith('/api/pic/') && role !== 'pic') return bad('Hanya PIC yang dapat mengubah pengaturan ini.', 403);
    if (path === '/api/analysis/view-settings') {
      const viewId = String(body.viewId || '').trim();
      const prefix = role === 'pic' ? 'pic-' : role === 'host' ? 'host-' : role === 'manager' ? 'manager-' : '';
      const validViews = new Set(['pic-overview', 'pic-performance', 'manager-overview', 'manager-performance', 'host-overview', 'host-performance']);
      if (!prefix || !validViews.has(viewId) || !viewId.startsWith(prefix)) return bad('Halaman analisis tidak sesuai dengan role aktif.', 403);
      state.analysisViewSettings = { ...(state.analysisViewSettings || {}), [viewId]: body.settings || {} };
    }
    if (path === '/api/analysis/settings' && !['pic', 'host', 'manager'].includes(role)) return bad('Login diperlukan untuk mengatur periode analisis.', 401);
    const settingKey = path.split('/').filter(Boolean).slice(1).join('_');
    state.settings[settingKey] = { ...(state.settings[settingKey] || {}), ...body, updatedAt: nowIso() };
    if (path === '/api/pic/notification/settings') state.notificationSettings = { ...(state.notificationSettings || {}), ...(body.settings || body) };
    if (path === '/api/analysis/settings') state.analysisSettings = { ...(state.analysisSettings || {}), ...body };
    if (path === '/api/pic/operational-settings') state.operationalSettings = { ...(state.operationalSettings || {}), ...body };
    if (path === '/api/pic/qr/settings') state.picQrSettings = { ...(state.picQrSettings || {}), ...body };
    if (path === '/api/pic/schedule-reminder/settings') state.scheduleReminderSettings = { ...(state.scheduleReminderSettings || {}), ...body };
    result = state.settings[settingKey];
  } else if (path === '/api/pic/performance/settings') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat mengatur performa Host.', 403);
    const now = nowIso();
    state.performanceSettings = { ...(state.performanceSettings || {}), ...(body.settings || body), updatedAt: now, updatedBy: session.name || 'PIC' };
    const weightValue = state.performanceSettings.violationPenalty;
    const weightConfigured = Object.prototype.hasOwnProperty.call(state.performanceSettings, 'violationPenalty') && Number.isFinite(Number(weightValue));
    let appliedViolationWeights = 0;
    if (weightConfigured) {
      const weight = Math.max(0, Math.min(100, Number(weightValue)));
      const activeHostIds = new Set((state.hosts || []).map(host => String(host.id)));
      state.accountHealthRecords = (state.accountHealthRecords || []).map(item => {
        if (item.voided || item.pointRecordType !== 'violation' || item.appealStatus !== 'Ditolak' || item.hostPenaltyStatus !== 'weight-not-configured' || !item.hostId || !activeHostIds.has(String(item.hostId))) return item;
        appliedViolationWeights += 1;
        const auditEntry = { at: now, actorId: String(session.principalId || session.picId || ''), actor: session.name || 'PIC', action: 'host-weight-applied', appealStatus: item.appealStatus, accountPointBefore: item.accountPointAfter, accountPointAfter: item.accountPointAfter, accountPointDelta: 0, hostPenaltyBefore: Number(item.hostPenaltyPoints || 0), hostPenaltyAfter: weight, note: 'Bobot pelanggaran dari Bobot Performa Host diterapkan setelah pengaturan tersedia.' };
        return { ...item, penaltyPoints: weight, hostPenaltyPoints: weight, hostPenaltyStatus: 'applied', performanceWeightApplied: weight, hostPenaltyBefore: Number(item.hostPenaltyPoints || 0), hostPenaltyAfter: weight, updatedAt: now, auditHistory: [...(item.auditHistory || []), auditEntry].slice(-50) };
      });
    }
    result = { settings: state.performanceSettings, appliedViolationWeights };
  } else if (path === '/api/pic/asset-loans/view') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat membuka daftar peminjaman aset.', 403);
    for (const loan of state.assetLoans) if (loan.status === 'Menunggu' && !loan.picViewedAt) loan.picViewedAt = nowIso();
    result = { viewedAt: nowIso() };
  } else if (path === '/api/pic/asset-loans/decision') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat memproses peminjaman aset.', 403);
    const loan = state.assetLoans.find(item => String(item.id) === String(body.id));
    if (!loan) return bad('Pengajuan peminjaman tidak ditemukan.', 404);
    loan.status = body.action === 'approve' ? 'Disetujui' : 'Ditolak';
    loan.picSignature = body.picSignature || '';
    loan.picName = session.name;
    loan.decisionNote = body.decisionNote || '';
    loan.decidedAt = nowIso();
    loan.updatedAt = nowIso();
    result = loan;
  } else if (path === '/api/pic/asset-loan/receipt-template') {
    state.assetLoanReceiptTemplate = { ...(state.assetLoanReceiptTemplate || {}), ...body, updatedAt: nowIso() };
    result = { template: state.assetLoanReceiptTemplate };
  } else if (path === '/api/notifications/dismiss') {
    const id = String(body.id || '').trim().slice(0, 240);
    if (!id) return bad('ID notifikasi tidak valid.', 400);
    const scope = role === 'host' ? `Host:${session.principalId || ''}` : role === 'pic' ? `PIC:${session.principalId || ''}` : `Manager:${session.accessLogId || 'manager'}`;
    state.notificationDismissals = { ...(state.notificationDismissals || {}), [scope]: [...new Set([...(state.notificationDismissals?.[scope] || []), id])].slice(-300) };
    result = { scope, id, dismissedAt: nowIso() };
  } else if (path === '/api/host/profile') {
    const host = state.hosts.find(row => String(row.id) === String(session.principalId));
    if (!host) return bad('Profil Host tidak ditemukan.', 404);
    Object.assign(host, body, { updatedAt: nowIso(), profileUpdatedAt: nowIso() });
    result = host;
  } else if (path === '/api/host/cleaning-duty/report') {
    const host = state.hosts.find(row => String(row.id) === String(session.principalId) && row.accountStatus !== 'Nonaktif');
    const dutyId = String(body.dutyId || '').trim();
    const duty = state.cleaningDutySchedules.find(row => String(row.id) === dutyId && onlineScheduleIncludesHost(row, session.principalId));
    const image = parseDataUrl(String(body.photo || ''));
    if (!host) return bad('Akun Host tidak aktif.', 403);
    if (!duty) return bad('Jadwal piket tidak ditemukan atau bukan jadwal Anda.', 404);
    if (String(duty.date || '') !== today()) return bad('Foto laporan hanya dapat dibuat pada hari piket.', 409, { code: 'CLEANING_DUTY_NOT_TODAY' });
    if (!image || !/^image\/(?:jpeg|jpg|png|webp)$/i.test(image.contentType)) return bad('Laporan piket wajib memakai foto hasil piket.', 400, { code: 'CLEANING_DUTY_PHOTO_REQUIRED' });
    let photoBytes;
    try { photoBytes = Uint8Array.from(atob(image.encoded), character => character.charCodeAt(0)); } catch { photoBytes = new Uint8Array(); }
    if (!photoBytes.length || photoBytes.length > 4 * 1024 * 1024) return bad('Foto hasil piket tidak valid atau melebihi 4 MB.', 413);
    const existingIndex = state.cleaningDutyReports.findIndex(row => String(row.dutyId) === dutyId && String(row.hostId) === String(host.id));
    const existing = existingIndex >= 0 ? state.cleaningDutyReports[existingIndex] : null;
    const at = nowIso();
    const report = { ...(existing || {}), id: existing?.id || `cleaning-duty-report-${dutyId}-${host.id}`, dutyId, date: duty.date, startTime: duty.startTime, endTime: duty.endTime, hostId: host.id, hostName: host.name, photo: String(body.photo), status: 'Selesai', capturedAt: at, createdAt: existing?.createdAt || at, updatedAt: at };
    await maybeStoreImageFields(env, { photo: report.photo }, report, [['photo', 'photo']], 'cleaning-duty');
    if (existingIndex >= 0) state.cleaningDutyReports[existingIndex] = report;
    else state.cleaningDutyReports.unshift(report);
    result = { report };
  } else if (path === '/api/pic/live-sop/document/save') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat mengelola SOP Live Streaming.', 403);
    const id = String(body.id || '').trim();
    const existingIndex = state.liveSopDocuments.findIndex(row => String(row.id) === id);
    const existing = existingIndex >= 0 ? state.liveSopDocuments[existingIndex] : null;
    const sourceFileName = String(body.fileName || body.sourceFileName || existing?.sourceFileName || '').trim().slice(0, 240);
    const incoming = String(body.fileData || body.dataBase64 || '').trim();
    let sourceType = String(body.sourceType || existing?.sourceType || (/\.pdf$/i.test(sourceFileName) ? 'pdf' : 'docx')).toLowerCase() === 'pdf' ? 'pdf' : 'docx';
    let content = String(body.text || body.content || '').replace(/\r\n?/g, '\n').trim().slice(0, 120000);
    let fileData = sourceType === 'pdf' ? String(existing?.fileData || existing?.pdfData || '') : '';
    let r2Key = sourceType === 'pdf' ? String(existing?.r2Key || '') : '';
    let fileSizeBytes = sourceType === 'pdf' ? Number(existing?.fileSizeBytes) || 0 : 0;
    let replacedPdfKey = '';
    if (incoming) {
      const parsed = parseDataUrl(incoming);
      if (!parsed) return bad('File SOP tidak valid.', 400);
      let bytes;
      try { bytes = Uint8Array.from(atob(parsed.encoded), character => character.charCodeAt(0)); } catch { bytes = new Uint8Array(); }
      if (!bytes.length || bytes.length > 10 * 1024 * 1024) return bad('File SOP maksimal 10 MB dan harus dapat dibaca.', 413);
      if (/\.pdf$/i.test(sourceFileName) || sourceType === 'pdf') {
        if (!/\.pdf$/i.test(sourceFileName)) return bad('File SOP harus berformat PDF.', 400);
        if (!['application/pdf', 'application/octet-stream'].includes(parsed.contentType.toLowerCase()) || bytes.length < 5 || String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') return bad('Isi file tidak dikenali sebagai PDF yang valid.', 400);
        sourceType = 'pdf';
        content = '';
        fileSizeBytes = bytes.length;
        replacedPdfKey = String(existing?.r2Key || '');
        if (env?.BUCKET) {
          r2Key = `uploads/sops/${today()}/${randomId('sop')}.pdf`;
          await env.BUCKET.put(r2Key, bytes, { httpMetadata: { contentType: 'application/pdf', cacheControl: 'private, no-store' } });
          fileData = '';
        } else {
          r2Key = '';
          fileData = incoming;
        }
      } else {
        if (!/\.docx$/i.test(sourceFileName)) return bad('Format SOP lama harus DOCX.', 400);
        content = (await workerDocxText(bytes)).slice(0, 120000).trim();
        sourceType = 'docx';
        fileData = '';
        r2Key = '';
        fileSizeBytes = 0;
      }
    }
    const title = String(body.title || sourceFileName.replace(/\.(?:pdf|docx)$/i, '') || existing?.title || '').trim().slice(0, 240);
    const existingPdf = Boolean(existing && (existing.sourceType === 'pdf' || /\.pdf$/i.test(existing.sourceFileName || '')) && (existing.fileData || existing.pdfData || existing.r2Key || existing.hasFile));
    if (!title || (sourceType === 'pdf' ? !(incoming || existingPdf) : !content)) return bad('Judul dan file PDF SOP wajib diisi.', 400);
    const at = nowIso();
    const document = { ...(existing || {}), id: existing?.id || randomId('live-sop'), title, text: sourceType === 'pdf' ? '' : content, sourceType, mimeType: sourceType === 'pdf' ? 'application/pdf' : '', fileData: sourceType === 'pdf' ? fileData : '', fileSizeBytes: sourceType === 'pdf' ? fileSizeBytes : 0, sourceFileName: sourceFileName || existing?.sourceFileName || `${title}.${sourceType === 'pdf' ? 'pdf' : 'docx'}`, ...(sourceType === 'pdf' && r2Key ? { r2Key } : {}), createdAt: existing?.createdAt || at, updatedAt: at, updatedBy: session.name || 'PIC' };
    if (sourceType !== 'pdf' || !r2Key) delete document.r2Key;
    if (existingIndex >= 0) state.liveSopDocuments[existingIndex] = document;
    else state.liveSopDocuments.unshift(document);
    if (replacedPdfKey && replacedPdfKey !== r2Key && env?.BUCKET) obsoleteMediaKey = replacedPdfKey;
    result = { record: workerSopProjection(document) };
  } else if (path === '/api/pic/live-sop/tutorial/save') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat mengelola video tutorial.', 403);
    const id = String(body.id || '').trim();
    const existingIndex = state.liveTutorialVideos.findIndex(row => String(row.id) === id);
    const existing = existingIndex >= 0 ? state.liveTutorialVideos[existingIndex] : null;
    const fileName = String(body.fileName || existing?.fileName || '').replace(/[\r\n"\\]/g, '_').slice(0, 240);
    const title = String(body.title || '').trim().slice(0, 240);
    if (!title) return bad('Nama tutorial wajib diisi.', 400);
    const incoming = String(body.fileData || body.dataBase64 || '').trim();
    let videoData = existing?.videoData || existing?.fileData || '';
    let mimeType = String(body.mimeType || existing?.mimeType || '').toLowerCase().split(';')[0];
    let uploadedSize = 0;
    const supportedMimes = new Set(['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime']);
    if (incoming) {
      const parsed = parseDataUrl(incoming);
      if (!parsed) return bad('Video tutorial tidak valid.', 400);
      mimeType = parsed.contentType.toLowerCase();
      let videoBytes;
      try { videoBytes = Uint8Array.from(atob(parsed.encoded), character => character.charCodeAt(0)); } catch { videoBytes = new Uint8Array(); }
      if (!videoBytes.length || videoBytes.length > 24 * 1024 * 1024 || !supportedMimes.has(mimeType)) return bad('Video harus MP4, WebM, OGG, atau MOV dengan ukuran maksimal 24 MB.', videoBytes.length > 24 * 1024 * 1024 ? 413 : 400);
      uploadedSize = videoBytes.length;
      if (env?.BUCKET) {
        const key = `uploads/tutorials/${today()}/${randomId('video')}`;
        await env.BUCKET.put(key, videoBytes, { httpMetadata: { contentType: mimeType, cacheControl: 'private, no-store' } });
        if (existing?.r2Key) await env.BUCKET.delete(existing.r2Key).catch(() => undefined);
        videoData = '';
        body.r2Key = key;
      } else { videoData = incoming; body.r2Key = ''; }
    }
    if (!supportedMimes.has(mimeType) || !fileName || (!videoData && !body.r2Key && !existing?.r2Key)) return bad('Nama tutorial dan video tutorial wajib diisi.', 400);
    const at = nowIso();
    const tutorial = { ...(existing || {}), id: existing?.id || randomId('live-tutorial'), title, description: String(body.description || existing?.description || '').trim().slice(0, 1200), fileName, mimeType, videoData, fileSizeBytes: incoming ? uploadedSize : Number(existing?.fileSizeBytes) || 0, ...(body.r2Key ? { r2Key: body.r2Key } : {}), createdAt: existing?.createdAt || at, updatedAt: at, updatedBy: session.name || 'PIC' };
    if (incoming && !body.r2Key) delete tutorial.r2Key;
    delete body.r2Key;
    if (existingIndex >= 0) state.liveTutorialVideos[existingIndex] = tutorial;
    else state.liveTutorialVideos.unshift(tutorial);
    result = { tutorial: workerTutorialProjection(tutorial) };
  } else if (path === '/api/pic/schedule/import') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat mengupload jadwal.', 403);
    result = await workerScheduleImport(state, body);
  } else if (path === '/api/manager/operational-request/read') {
    for (const row of state.operationalRequests) if (!row.managerReadAt) row.managerReadAt = nowIso();
    result = { readAt: nowIso() };
  } else if (path === '/api/manager/operational-request/decision') {
    const row = state.operationalRequests.find(item => String(item.id) === String(body.id));
    if (!row) return bad('Pengajuan operasional tidak ditemukan.', 404);
    row.status = body.action === 'approve' ? 'Disetujui' : 'Ditolak';
    row.reviewedAt = nowIso();
    row.reviewedBy = session.name;
    result = row;
  } else if (path === '/api/manager/operational-request/purchased') {
    const row = state.operationalRequests.find(item => String(item.id) === String(body.id));
    if (!row) return bad('Pengajuan operasional tidak ditemukan.', 404);
    row.status = 'Sudah Dibeli';
    row.purchasedAt = nowIso();
    row.purchasedBy = session.name;
    result = row;
  } else if (path === '/api/pic/email-config' || path === '/api/pic/whatsapp-config') {
    if (role !== 'pic') return bad('Hanya PIC yang dapat mengatur konfigurasi pengiriman.', 403);
    const key = path.endsWith('email-config') ? 'emailConfig' : 'whatsappConfig';
    if (request.method === 'GET') {
      const config = state.settings[key] || {};
      const visibleConfig = {
        configured: Boolean(key === 'emailConfig' ? (config.host && config.user && (config.password || config.hasPassword)) : (config.phoneNumberId && (config.accessToken || config.hasAccessToken))),
        host: config.host || '', port: config.port || 587, user: config.user || '', security: config.security || 'tls',
        apiVersion: config.apiVersion || '', phoneNumberId: config.phoneNumberId || '', templateName: config.templateName || '', languageCode: config.languageCode || 'id'
      };
      if (key === 'emailConfig') {
        const provider = emailProviderStatus(env);
        visibleConfig.configured = provider.configured;
        visibleConfig.provider = provider.provider;
        visibleConfig.providerStatus = provider.reason;
        visibleConfig.fromAddress = provider.from;
      }
      return json({ ok: true, config: visibleConfig, provider: key === 'emailConfig' ? emailProviderStatus(env) : null });
    } else {
      state.settings[key] = { ...(state.settings[key] || {}), ...body, hasPassword: Boolean(body.password || state.settings[key]?.password || state.settings[key]?.hasPassword), hasAccessToken: Boolean(body.accessToken || state.settings[key]?.accessToken || state.settings[key]?.hasAccessToken), updatedAt: nowIso() };
      result = { configured: key === 'emailConfig' ? emailProviderStatus(env).configured : true, provider: key === 'emailConfig' ? emailProviderStatus(env).provider : '', message: key === 'emailConfig' ? 'Pengaturan lokal tersimpan. Pengiriman online memakai provider email Site.' : 'Konfigurasi tersimpan.' };
    }
  } else if (path === '/api/pic/email-test' || path === '/api/pic/whatsapp-test') {
    return bad('Provider pengiriman belum dikonfigurasi pada Site. Tambahkan RESEND_API_KEY/EMAIL_FROM atau konfigurasi WhatsApp HTTP sebelum mengirim test.', 400);
  } else if (path === '/api/pic/schedule-reminder/send-now') {
    result = { results: [], message: 'Pengiriman otomatis menunggu provider email/WhatsApp HTTP dikonfigurasi.' };
  } else if (path === '/api/platform-data/import') {
    const parsed = await hostPlatformParseFile(body);
    const accountKey = value => String(value || '').trim().toLocaleLowerCase('id-ID');
    const duplicateIndex = state.platformImports.findIndex(item => String(item.month || '') === parsed.month
      && String(item.platform || '') === parsed.platform
      && accountKey(item.accountName) === accountKey(parsed.accountName));
    const existing = duplicateIndex >= 0 ? state.platformImports[duplicateIndex] : null;
    result = {
      ...parsed,
      id: existing?.id || randomId('platform'),
      uploadedAt: nowIso(),
      uploadedBy: String(session.name || 'PIC'),
      createdAt: existing?.createdAt || nowIso()
    };
    if (duplicateIndex >= 0) state.platformImports[duplicateIndex] = result;
    else state.platformImports.unshift(result);
    state.platformImports.sort((a, b) => `${b.month}|${b.uploadedAt}`.localeCompare(`${a.month}|${a.uploadedAt}`));
    return onlineCommit(env, current, state, session, { importRecord: result, replaced: duplicateIndex >= 0 });
  } else {
    const deleteKey = DELETE_COLLECTIONS[path];
    if (deleteKey) {
      if (path === '/api/pic/live-sop/document/delete' || path === '/api/pic/live-sop/tutorial/delete') {
        const id = String(body.id || body.recordId || body.itemId || '');
        const existing = getCollection(state, deleteKey).find(row => String(row.id) === id);
        if (!existing) return bad('Konten SOP Live Streaming tidak ditemukan.', 404);
        obsoleteMediaKey = String(existing.r2Key || '');
      }
      result = deleteCollection(state, deleteKey, body);
      if (path === '/api/pic/live-sop/document/delete') result = workerSopProjection(result);
      if (path === '/api/pic/live-sop/tutorial/delete') result = workerTutorialProjection(result);
    } else {
      const collectionKey = COLLECTION_ALIASES[path];
      if (!collectionKey) return bad(`Endpoint ${path} belum tersedia pada mode online.`, 404);
      if (path === '/api/support/report/save' && role === 'host') {
        const currentReport = state.supportReports.find(row => String(row.id) === String(body.id || ''));
        if (currentReport && String(currentReport.hostId || '') !== String(session.principalId || '')) return bad('Report ini bukan milik akun Host Anda.', 403);
        result = saveCollection(state, collectionKey, { ...body, hostId: session.principalId, hostName: session.name }, session);
      } else result = saveCollection(state, collectionKey, body, session);
      result = await maybeStoreBlob(env, body, result);
    }
  }

  const nextVersion = Number(current.version || 1) + 1;
  state.updatedAt = nowIso();
  await writeState(env, state, nextVersion);
  if (obsoleteMediaKey && env?.BUCKET) await env.BUCKET.delete(obsoleteMediaKey).catch(() => undefined);
  return json({ ok: true, state: projectedState(state, session), version: nextVersion, result, record: result,
    ...(path === '/api/live/report/draft' ? { draft: result, serverSavedAt: result?.serverSavedAt || nowIso() } : {}),
    ...(result && typeof result === 'object' && !Array.isArray(result) ? result : {}) });
}

async function serveStatic(request) {
  const url = new URL(request.url);
  let pathname = url.pathname || '/';
  if (pathname === '/') pathname = '/index.html';
  const asset = STATIC_ASSETS[pathname] || STATIC_ASSETS[`/${pathname.replace(/^\//, '')}`];
  if (!asset) return new Response('Not found', { status: 404 });
  const freshAssetHeaders = {
    'cache-control': 'no-store, no-cache, max-age=0, must-revalidate',
    'cdn-cache-control': 'no-store',
    'surrogate-control': 'no-store',
    'pragma': 'no-cache',
    'expires': '0',
    'x-content-type-options': 'nosniff'
  };
  if (asset.kind === 'base64') {
    const bytes = Uint8Array.from(atob(asset.value), char => char.charCodeAt(0));
    const type = pathname.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return new Response(bytes, { headers: { ...freshAssetHeaders, 'content-type': type } });
  }
  const type = pathname.endsWith('.html') ? 'text/html; charset=utf-8'
    : pathname.endsWith('.css') ? 'text/css; charset=utf-8'
      : pathname.endsWith('.js') ? 'application/javascript; charset=utf-8'
        : pathname.endsWith('.webmanifest') ? 'application/manifest+json'
          : 'text/plain; charset=utf-8';
  return new Response(asset.value, { headers: { ...freshAssetHeaders, 'content-type': type } });
}

async function serveMedia(request, env, path) {
  if (!env?.BUCKET) return new Response('Media storage tidak tersedia', { status: 404 });
  let key = '';
  try { key = decodeURIComponent(path.slice('/api/media/'.length)); } catch { return new Response('Media tidak valid', { status: 400 }); }
  if (!key || key.includes('..') || key.startsWith('/')) return new Response('Media tidak valid', { status: 400 });
  const object = await env.BUCKET.get(key);
  if (!object) return new Response('Media tidak ditemukan', { status: 404 });
  const headers = new Headers({
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff'
  });
  if (object.httpMetadata?.contentType) headers.set('content-type', object.httpMetadata.contentType);
  if (object.httpMetadata?.cacheControl) headers.set('cache-control', object.httpMetadata.cacheControl);
  if (object.httpEtag) headers.set('etag', object.httpEtag);
  return new Response(object.body, { headers });
}

function hostSummaryValidDate(value) {
  const date = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T12:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function hostPlatformDecodeBase64(value) {
  const source = String(value || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s/g, '');
  if (source.length > Math.ceil(20 * 1024 * 1024 / 3) * 4) throw new Error('Ukuran file harus di bawah 20 MB.');
  if (!source || source.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(source)) throw new Error('Data file platform tidak valid.');
  const decoded = atob(source);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return bytes;
}

function hostPlatformParseCsv(source) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const text = String(source || '').replace(/^\uFEFF/, '');
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (field.length || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  return rows;
}

function hostPlatformColumnIndex(reference) {
  const match = String(reference || '').match(/^([A-Z]+)/i);
  if (!match) return 0;
  return match[1].toUpperCase().split('').reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function hostPlatformXmlDecode(value) {
  return String(value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

function hostPlatformParseXlsxXmlRows(xml, sharedStrings) {
  const rows = [];
  const rowPattern = /<(?:[A-Za-z_][\w.-]*:)?row\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?row>)/g;
  for (const rowMatch of String(xml || '').matchAll(rowPattern)) {
    const rowBody = rowMatch[2] || '';
    const cells = [];
    let maxColumn = -1;
    const cellPattern = /<(?:[A-Za-z_][\w.-]*:)?c\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?c>)/g;
    for (const cellMatch of rowBody.matchAll(cellPattern)) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const reference = /\br="([^"]+)"/.exec(attrs)?.[1] || '';
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] || '';
      const column = hostPlatformColumnIndex(reference);
      let value = '';
      if (type === 'inlineStr') value = [...body.matchAll(/<(?:[A-Za-z_][\w.-]*:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?t>/g)].map(item => hostPlatformXmlDecode(item[1])).join('');
      else {
        const raw = /<(?:[A-Za-z_][\w.-]*:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?v>/.exec(body)?.[1] ?? '';
        if (type === 's') value = sharedStrings[Number(raw)] ?? '';
        else if (type === 'b') value = raw === '1';
        else value = hostPlatformXmlDecode(raw);
      }
      cells[column] = value;
      if (column > maxColumn) maxColumn = column;
    }
    if (maxColumn >= 0) {
      for (let index = 0; index <= maxColumn; index += 1) if (cells[index] == null) cells[index] = '';
      rows.push(cells);
    }
  }
  return rows;
}

async function hostPlatformParseXlsx(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signature = 0x06054b50;
  const minimum = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) === signature) { eocd = offset; break; }
  }
  if (eocd < 0) throw new Error('File XLSX tidak valid: struktur ZIP tidak ditemukan.');
  const totalEntries = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map();
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) throw new Error('File XLSX rusak pada central directory.');
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const fileNameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const fileName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + fileNameLength));
    if (uncompressedSize > 40 * 1024 * 1024) throw new Error('Ukuran konten XLSX terlalu besar untuk diproses.');
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('File XLSX rusak pada local header.');
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const isNeededFile = fileName === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/i.test(fileName);
    if (!isNeededFile) {
      cursor += 46 + fileNameLength + extraLength + commentLength;
      continue;
    }
    const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize);
    let content;
    if (method === 0) content = compressed.slice();
    else if (method === 8) {
      try {
        const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        content = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch { throw new Error('Sheet XLSX tidak dapat didekompresi oleh server.'); }
    } else throw new Error(`Metode kompresi XLSX ${method} belum didukung.`);
    if (content.length > 40 * 1024 * 1024) throw new Error('Ukuran konten XLSX terlalu besar untuk diproses.');
    entries.set(fileName, decoder.decode(content));
    cursor += 46 + fileNameLength + extraLength + commentLength;
  }
  const sharedStrings = [];
  const sharedXml = entries.get('xl/sharedStrings.xml') || '';
  for (const match of sharedXml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?si>/g)) {
    const parts = [...match[1].matchAll(/<(?:[A-Za-z_][\w.-]*:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?t>/g)].map(item => hostPlatformXmlDecode(item[1]));
    sharedStrings.push(parts.join(''));
  }
  const sheets = [...entries.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name)).sort((a, b) => Number(/sheet(\d+)/i.exec(a)?.[1] || 0) - Number(/sheet(\d+)/i.exec(b)?.[1] || 0));
  if (!sheets.length) throw new Error('Sheet data tidak ditemukan di file XLSX.');
  return hostPlatformParseXlsxXmlRows(entries.get(sheets[0]), sharedStrings);
}

function hostPlatformNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  let text = String(value ?? '').trim();
  if (!text || text === '-') return 0;
  text = text.replace(/Rp/gi, '').replace(/\s/g, '');
  text = text.replace(/%$/, '');
  if (text.includes(',')) text = text.replace(/\./g, '').replace(',', '.');
  else if (/^[-+]?\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, '');
  const result = Number(text);
  return Number.isFinite(result) ? result : 0;
}

function hostPlatformInteger(value) { return Math.max(0, Math.trunc(hostPlatformNumber(value))); }
function hostPlatformPercentage(value) { return Math.max(0, hostPlatformNumber(value)); }

function hostPlatformDurationSeconds(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text || text === '-') return 0;
  let total = 0;
  for (const [, raw, unit] of text.matchAll(/(\d+)\s*(j|h|m|d|s)/g)) {
    const amount = Number(raw);
    if (unit === 'j' || unit === 'h') total += amount * 3600;
    else if (unit === 'm') total += amount * 60;
    else total += amount;
  }
  return total;
}

function hostPlatformWeightedAverage(records, valueKey, weightKey) {
  const weight = records.reduce((sum, item) => sum + Math.max(0, Number(item[weightKey]) || 0), 0);
  return weight ? records.reduce((sum, item) => sum + (Number(item[valueKey]) || 0) * Math.max(0, Number(item[weightKey]) || 0), 0) / weight
    : records.length ? records.reduce((sum, item) => sum + (Number(item[valueKey]) || 0), 0) / records.length : 0;
}

function hostPlatformFindColumn(headers, label, occurrence = 1) {
  let found = 0;
  for (let index = 0; index < headers.length; index += 1) if (String(headers[index] || '').trim() === label && ++found === occurrence) return index;
  return -1;
}

function hostPlatformValueAt(headers, values, label, occurrence = 1) {
  const index = hostPlatformFindColumn(headers, label, occurrence);
  return index >= 0 ? values[index] : '';
}

function hostPlatformPeriodLabel(month) {
  const [year, monthNumber] = String(month || '').split('-').map(Number);
  return year && monthNumber ? new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, monthNumber - 1, 1))) : String(month || '-');
}

function hostPlatformParseTikTok(rows, month) {
  const headerIndex = rows.findIndex(row => row.some(cell => String(cell || '').trim() === 'Waktu') && row.some(cell => /GMV dari LIVE/i.test(String(cell || ''))));
  if (headerIndex < 0) throw new Error('Format TikTok tidak dikenali. Kolom Waktu dan GMV dari LIVE tidak ditemukan.');
  const records = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const date = String(row[0] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    records.push({ date, gmv: hostPlatformInteger(row[1]), directGmv: hostPlatformInteger(row[2]), indirectGmv: hostPlatformInteger(row[3]), gpm: hostPlatformInteger(row[4]), broadcasts: hostPlatformInteger(row[5]), convertingBroadcasts: hostPlatformInteger(row[6]), productsSold: hostPlatformInteger(row[7]), directProductsSold: hostPlatformInteger(row[8]), indirectProductsSold: hostPlatformInteger(row[9]), orders: hostPlatformInteger(row[10]), directOrders: hostPlatformInteger(row[11]), indirectOrders: hostPlatformInteger(row[12]), buyers: hostPlatformInteger(row[13]), ctr: hostPlatformPercentage(row[14]), conversionRate: hostPlatformPercentage(row[15]), views: hostPlatformInteger(row[16]), avgWatchSeconds: hostPlatformNumber(row[17]) });
  }
  if (!records.length) throw new Error('Tidak ada baris data harian TikTok yang dapat dibaca.');
  const sum = key => records.reduce((total, item) => total + (Number(item[key]) || 0), 0);
  const summary = { gmv: sum('gmv'), directGmv: sum('directGmv'), indirectGmv: sum('indirectGmv'), broadcasts: sum('broadcasts'), liveCount: sum('broadcasts'), convertingBroadcasts: sum('convertingBroadcasts'), productsSold: sum('productsSold'), orders: sum('orders'), buyers: sum('buyers'), views: sum('views'), ctr: hostPlatformWeightedAverage(records, 'ctr', 'views'), conversionRate: hostPlatformWeightedAverage(records, 'conversionRate', 'orders'), avgWatchSeconds: hostPlatformWeightedAverage(records, 'avgWatchSeconds', 'views'), peakViewers: Math.max(...records.map(item => item.views)), durationSeconds: 0, likes: 0, shares: 0, comments: 0, addToCart: 0, productClicks: 0 };
  summary.aov = summary.gmv / Math.max(1, summary.orders);
  summary.gmvPerBroadcast = summary.gmv / Math.max(1, summary.broadcasts);
  summary.ordersPerBroadcast = summary.orders / Math.max(1, summary.broadcasts);
  return { periodLabel: hostPlatformPeriodLabel(month), summary, dailyRecords: records, sourceBreakdown: [], metricLabels: { gmv: 'GMV dari LIVE', orders: 'Pesanan SKU teratribusi', views: 'Tayangan LIVE', ctr: 'Rasio klik tayang LIVE', conversionRate: 'CTOR pesanan SKU LIVE' } };
}

function hostPlatformParseShopee(rows, month) {
  const headerIndex = rows.findIndex(row => row.some(cell => String(cell || '').trim() === 'Periode Data') && row.some(cell => /Penjualan\(Pesanan Dibuat\)/i.test(String(cell || ''))));
  if (headerIndex < 0) throw new Error('Format Shopee tidak dikenali. Kolom Periode Data tidak ditemukan.');
  const headers = rows[headerIndex];
  const values = rows.slice(headerIndex + 1).find(row => String(row[0] || '').trim()) || [];
  if (!values.length) throw new Error('Baris ringkasan Shopee tidak ditemukan.');
  const summary = {
    gmv: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penjualan(Pesanan Dibuat)')),
    readyGmv: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penjualan(Pesanan Siap Dikirim)')),
    newBuyerGmv: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penjualan dari Pembeli Baru(Pesanan Dibuat)')),
    returningBuyerGmv: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penjualan dari Pembeli Lama(Pesanan Dibuat)')),
    orders: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Pesanan(Pesanan Dibuat)')),
    readyOrders: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Pesanan(Pesanan Siap Dikirim)')),
    productsSold: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Produk Terjual(Pesanan Dibuat)')),
    readyProductsSold: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Produk Terjual(Pesanan Siap Dikirim)')),
    aov: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Nilai Penjualan per Pesanan(Pesanan Dibuat)')),
    liveCount: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Jumlah Livestream')),
    broadcasts: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Jumlah Livestream')),
    durationSeconds: hostPlatformDurationSeconds(hostPlatformValueAt(headers, values, 'Jumlah Durasi Livestream')),
    avgBroadcastSeconds: hostPlatformDurationSeconds(hostPlatformValueAt(headers, values, 'Rata-rata durasi Livestream')),
    viewers: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penonton')),
    activeViewers: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penonton Aktif', 1)),
    views: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Dilihat')),
    peakViewers: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penonton Tertinggi')),
    avgWatchSeconds: hostPlatformDurationSeconds(hostPlatformValueAt(headers, values, 'Rata-rata durasi ditonton')),
    liveViewRate: hostPlatformPercentage(hostPlatformValueAt(headers, values, 'Rasio Live Ditonton')),
    viewerRate: hostPlatformPercentage(hostPlatformValueAt(headers, values, 'Rasio Penonton Live')),
    activeViewerRate: hostPlatformPercentage(hostPlatformValueAt(headers, values, 'Rasio Penonton Aktif')),
    clickRate: hostPlatformPercentage(hostPlatformValueAt(headers, values, 'Persentase Klik', 1)),
    orderPerClick: hostPlatformPercentage(hostPlatformValueAt(headers, values, 'Pesanan per Klik(Pesanan Dibuat)')),
    addToCart: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Tambah ke Keranjang')),
    rpm: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Penjualan per mil(Pesanan Dibuat)')),
    productViews: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Jumlah Produk Dilihat')),
    ctr: hostPlatformPercentage(hostPlatformValueAt(headers, values, 'Persentase Klik', 2)),
    productClicks: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Klik Produk')),
    conversionRate: hostPlatformPercentage(hostPlatformValueAt(headers, values, 'Persentase Pesanan(Pesanan Dibuat)')),
    likes: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Suka')),
    shares: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Share')),
    comments: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Komentar')),
    followers: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Pengikut Baru dari Livestream')),
    shopVouchers: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Voucher Toko Diklaim')),
    liveVouchers: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Voucher Spesial Live Diklaim')),
    coins: hostPlatformInteger(hostPlatformValueAt(headers, values, 'Koin Diklaim'))
  };
  summary.gmvPerBroadcast = summary.gmv / Math.max(1, summary.broadcasts);
  summary.ordersPerBroadcast = summary.orders / Math.max(1, summary.broadcasts);
  const sourceBreakdown = [];
  for (let index = headerIndex + 2; index < rows.length - 2; index += 1) {
    const label = rows[index].map(cell => String(cell || '').trim()).find(cell => cell.startsWith('Kunjungan - Sumber Penonton -'));
    if (!label) continue;
    const sourceHeaders = rows[index + 1] || [];
    const sourceValues = rows[index + 2] || [];
    const offset = sourceHeaders.findIndex(cell => String(cell || '').trim() === 'Rasio Live Ditonton');
    if (offset < 0) continue;
    sourceBreakdown.push({ source: label.replace('Kunjungan - Sumber Penonton -', '').trim(), liveViewRate: hostPlatformPercentage(sourceValues[offset]), viewerRate: hostPlatformPercentage(sourceValues[offset + 1]), activeViewerRate: hostPlatformPercentage(sourceValues[offset + 2]), views: hostPlatformInteger(sourceValues[offset + 3]), viewers: hostPlatformInteger(sourceValues[offset + 4]), activeViewers: hostPlatformInteger(sourceValues[offset + 5]) });
  }
  return { periodLabel: hostPlatformPeriodLabel(month), summary, dailyRecords: [], sourceBreakdown, metricLabels: { gmv: 'Penjualan (Pesanan Dibuat)', orders: 'Pesanan (Pesanan Dibuat)', views: 'Dilihat', ctr: 'Persentase Klik Produk', conversionRate: 'Persentase Pesanan' } };
}

async function hostPlatformParseFile({ month, platform, accountName, fileName, dataBase64 }) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) throw new Error('Bulan data wajib dipilih.');
  if (!['TikTok', 'Shopee'].includes(String(platform || ''))) throw new Error('Platform harus TikTok atau Shopee.');
  if (!String(accountName || '').trim()) throw new Error('Nama akun platform wajib diisi.');
  const name = String(fileName || '').trim();
  const extension = name.toLowerCase().split('.').pop();
  if (!['csv', 'xlsx'].includes(extension)) throw new Error('Format file harus .xlsx atau .csv.');
  const bytes = hostPlatformDecodeBase64(dataBase64);
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('Ukuran file harus di bawah 20 MB.');
  const rows = extension === 'csv' ? hostPlatformParseCsv(new TextDecoder('utf-8').decode(bytes)) : await hostPlatformParseXlsx(bytes);
  const parsed = platform === 'TikTok' ? hostPlatformParseTikTok(rows, month) : hostPlatformParseShopee(rows, month);
  return { month, platform, accountName: String(accountName).trim(), fileName: name, sourceFormat: extension, ...parsed };
}

async function hostSummaryRepairLegacyPlatformImports(state) {
  let changed = false;
  const rows = Array.isArray(state?.platformImports) ? state.platformImports : [];
  for (let index = 0; index < rows.length; index += 1) {
    const item = rows[index];
    const savedGmv = item?.summary?.gmv;
    if ((savedGmv !== undefined && savedGmv !== null && savedGmv !== '' && Number.isFinite(Number(savedGmv))) || !item?.dataBase64) continue;
    try {
      const parsed = await hostPlatformParseFile(item);
      const repaired = { ...item, ...parsed, id: item.id, uploadedAt: item.uploadedAt || nowIso(), uploadedBy: item.uploadedBy || 'PIC' };
      delete repaired.dataBase64;
      rows[index] = repaired;
      changed = true;
    } catch { /* Keep the original record untouched when its stored source is not a supported upload. */ }
  }
  return changed;
}

function hostSummaryReportTimestamp(report) {
  return ['correctedAt', 'updatedAt', 'createdAt', 'segmentEndedAt', 'segmentStartedAt']
    .reduce((latest, key) => Math.max(latest, Date.parse(report?.[key] || '') || 0), 0);
}

function hostSummaryDedupeReports(records) {
  const output = [];
  const positions = new Map();
  for (const report of Array.isArray(records) ? records : []) {
    if (!report || typeof report !== 'object') continue;
    const requestId = String(report.reportRequestId || report.clientSubmissionId || '').trim();
    const id = String(report.id || '').trim();
    const key = requestId ? `request:${requestId}` : id ? `id:${id}` : '';
    if (!key) { output.push(report); continue; }
    const position = positions.get(key);
    if (position === undefined) {
      positions.set(key, output.length);
      output.push(report);
      continue;
    }
    const previous = output[position];
    output[position] = hostSummaryReportTimestamp(report) >= hostSummaryReportTimestamp(previous)
      ? { ...previous, ...report }
      : { ...report, ...previous };
  }
  return output;
}

function hostSummaryMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  const digits = String(value ?? '').replace(/[^0-9-]/g, '');
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function hostSummaryReportGmv(report) {
  const accountTotal = (Array.isArray(report?.accountReports) ? report.accountReports : [])
    .reduce((sum, item) => sum + hostSummaryMoney(item?.contributionGmv), 0);
  const raw = report?.hostContributionGmv;
  const hostValue = raw === undefined || raw === null || raw === '' ? NaN : hostSummaryMoney(raw);
  if (accountTotal > 0 && (!Number.isFinite(hostValue) || hostValue <= 0)) return accountTotal;
  return Number.isFinite(hostValue) ? hostValue : accountTotal;
}

function hostSummaryLatestPlatformImports(imports) {
  const latest = new Map();
  for (const item of Array.isArray(imports) ? imports : []) {
    const month = String(item?.month || '');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) continue;
    const key = [month, String(item?.platform || ''), String(item?.accountName || '')].join('|');
    const previous = latest.get(key);
    if (!previous || String(item?.uploadedAt || '') >= String(previous?.uploadedAt || '')) latest.set(key, item);
  }
  return [...latest.values()];
}

function hostSummaryCompanyMonthlyGmv(state, month) {
  const rows = hostSummaryLatestPlatformImports(state?.platformImports)
    .filter(item => String(item?.month || '') === String(month || ''));
  if (!rows.length) return null;
  let total = 0;
  for (const row of rows) {
    const value = row?.summary?.gmv;
    if (value === undefined || value === null || value === '' || !Number.isFinite(Number(value))) return null;
    total += hostSummaryMoney(value);
  }
  return Math.round(total);
}

function hostSummaryCompanyGmv(state, dates) {
  const datesByMonth = new Map();
  for (const date of dates) {
    const month = date.slice(0, 7);
    if (!datesByMonth.has(month)) datesByMonth.set(month, []);
    datesByMonth.get(month).push(date);
  }
  const imports = hostSummaryLatestPlatformImports(state?.platformImports);
  let total = 0;
  for (const [month, selectedDates] of datesByMonth) {
    const rows = imports.filter(item => String(item.month) === month);
    if (!rows.length) return null;
    const endOfMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    const fullMonth = selectedDates[0] === `${month}-01` && selectedDates.at(-1) === `${month}-${String(endOfMonth).padStart(2, '0')}`;
    for (const row of rows) {
      if (fullMonth) {
        const value = row?.summary?.gmv;
        if (value === undefined || value === null || value === '' || !Number.isFinite(Number(value))) return null;
        total += hostSummaryMoney(value);
        continue;
      }
      const daily = new Map();
      for (const record of Array.isArray(row?.dailyRecords) ? row.dailyRecords : []) {
        const date = String(record?.date || '').slice(0, 10);
        if (selectedDates.includes(date)) daily.set(date, (daily.get(date) || 0) + hostSummaryMoney(record?.gmv));
      }
      if (selectedDates.some(date => !daily.has(date))) return null;
      total += selectedDates.reduce((sum, date) => sum + daily.get(date), 0);
    }
  }
  return Math.round(total);
}

function buildHostSummaryGmv(state, start, end, version = 0) {
  const startTime = new Date(`${start}T12:00:00.000Z`).getTime();
  const endTime = new Date(`${end}T12:00:00.000Z`).getTime();
  const days = Math.floor((endTime - startTime) / 86400000) + 1;
  const dates = Array.from({ length: days }, (_, index) => new Date(startTime + index * 86400000).toISOString().slice(0, 10));
  const selected = new Set(dates);
  const reports = hostSummaryDedupeReports(state?.liveReports).filter(item => selected.has(String(item?.date || '').slice(0, 10)));
  const latestReportAt = reports.reduce((latest, item) => {
    const timestamp = hostSummaryReportTimestamp(item);
    return timestamp > latest.timestamp ? { timestamp, value: String(item?.correctedAt || item?.updatedAt || item?.createdAt || item?.segmentEndedAt || '') } : latest;
  }, { timestamp: 0, value: '' }).value;
  const selectedMonths = new Set(dates.map(date => date.slice(0, 7)));
  const latestImportAt = hostSummaryLatestPlatformImports(state?.platformImports)
    .filter(item => selectedMonths.has(String(item?.month || '')))
    .reduce((latest, item) => String(item?.uploadedAt || '') > latest ? String(item.uploadedAt) : latest, '');
  const months = [...selectedMonths];
  const monthlyFallbackMonth = months.length === 1 ? months[0] : '';
  const teamGmv = Math.round(reports.reduce((sum, item) => sum + hostSummaryReportGmv(item), 0));
  return {
    start,
    end,
    teamGmv,
    teamReportCount: reports.length,
    // Team and company actuals follow the same canonical Host + PIC report
    // stream. Their targets are scoped separately in PIC target settings.
    companyGmv: teamGmv,
    companyMonthlyGmv: monthlyFallbackMonth ? hostSummaryCompanyMonthlyGmv(state, monthlyFallbackMonth) : null,
    companyMonthlyMonth: monthlyFallbackMonth,
    updatedAt: latestReportAt > latestImportAt ? latestReportAt : latestImportAt,
    version: Math.max(0, Number(version) || 0)
  };
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { allow: 'GET,POST,PUT,DELETE,OPTIONS' } });

  if (path === '/api/health' && request.method === 'GET') {
    return json({ ok: true, service: 'ciomy-live-dashboard', appVersion: APP_VERSION, onlineOnly: true, secure: true, loginMode: 'username-password', cloudClientEngine: true, storage: 'D1/R2' });
  }
  if (path.startsWith('/api/media/') && request.method === 'GET') return serveMedia(request, env, path);
  if (path === '/api/host/summary-gmv' && request.method === 'GET') {
    const session = await currentSession(request, env);
    if (!session) return bad('Sesi login diperlukan.', 401);
    if (session.mustChangePassword === true) return bad('Password baru wajib dibuat sebelum dashboard dapat dibuka.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
    if (String(session.role || '').toLowerCase() !== 'host') return bad('Ringkasan GMV Team hanya tersedia untuk akun Host.', 403);
    const start = String(url.searchParams.get('start') || '').trim();
    const end = String(url.searchParams.get('end') || '').trim();
    if (!hostSummaryValidDate(start) || !hostSummaryValidDate(end) || start > end) return bad('Rentang tanggal Ringkasan Host tidak valid.', 400);
    const dayCount = Math.floor((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400000) + 1;
    if (dayCount > 4000) return bad('Rentang tanggal maksimal 4.000 hari.', 400);
    const current = await readState(env);
    if (await hostSummaryRepairLegacyPlatformImports(current.state)) {
      const repairedVersion = await writeStateIfVersion(env, current.state, current.version).catch(() => null);
      if (repairedVersion) current.version = repairedVersion;
    }
    return json({ ok: true, ...buildHostSummaryGmv(current.state, start, end, current.version) }, 200, {
      'cache-control': 'no-store, no-cache, max-age=0, must-revalidate, private',
      pragma: 'no-cache'
    });
  }
  if (path === '/api/state' && request.method === 'GET') {
    const suppliedToken = tokenFrom(request);
    const activeSession = await currentSession(request, env);
    if (suppliedToken && !activeSession) return bad('Sesi login Host sudah berakhir. Silakan login kembali.', 401, { code: 'SESSION_EXPIRED' });
    if (activeSession?.mustChangePassword === true) return bad('Password baru wajib dibuat sebelum dashboard dapat dibuka.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
    if (activeSession && new Date(activeSession.expiresAt).getTime() - Date.now() < SESSION_REFRESH_WINDOW_MS) {
      activeSession.expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      await writeSession(env, activeSession);
    }
    // Check the version only after authentication and session renewal. An
    // unchanged poll does not need to read or transmit the full snapshot.
    const since = Number(url.searchParams.get('since'));
    if (since > 0 && Number.isSafeInteger(since)) {
      const current = env?.DB ? (await env.DB.prepare('SELECT version FROM ciomy_state WHERE id = 1').first())?.version : memory.version;
      if (Number(current) === since) return json({ ok: true, unchanged: true, version: since, cloudClientEngine: true });
    }
    const { state, version } = await readState(env);
    return json({ ok: true, session: activeSession ? sessionView(activeSession) : null, state: projectedState(state, activeSession), version, cloudClientEngine: true, serverMode: false });
  }
  if (path === '/api/pic/screen-monitor/access-code' && ['GET', 'POST', 'DELETE'].includes(request.method)) {
    const session = await currentSession(request, env);
    if (!session || String(session.role || '').toLowerCase() !== 'pic') return bad('Hanya PIC yang dapat mengelola kode akses Ringkasan Layar.', 403);
    if (session.mustChangePassword === true) return bad('Password baru wajib dibuat sebelum dashboard dapat dibuka.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
    if (request.method === 'GET') {
      const { state } = await readState(env);
      const managed = state.security?.screenMonitorAccess;
      const configured = managed && typeof managed === 'object' ? managed.enabled === true : Boolean(env?.RINGKASAN_LAYAR_ACCESS_CODE);
      return json({ ok: true, configured, source: managed ? (managed.enabled === true ? 'pic' : 'disabled') : (configured ? 'legacy' : 'none'), updatedAt: String(managed?.updatedAt || '') });
    }
    let code = '';
    if (request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      code = String(body.code || '').trim();
      if (code.length < 4 || code.length > 64) return bad('Kode akses harus terdiri dari 4 sampai 64 karakter.', 400);
    }
    const salt = request.method === 'POST' ? crypto.randomUUID().replaceAll('-', '') : '';
    let digest = '';
    if (request.method === 'POST') {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: SCREEN_MONITOR_CODE_PBKDF2_ITERATIONS, hash: 'SHA-256' }, key, 256);
      digest = [...new Uint8Array(bits)].map(value => value.toString(16).padStart(2, '0')).join('');
    }
    const now = nowIso();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await readState(env);
      const state = current.state;
      state.security = { ...(state.security || {}) };
      state.security.screenMonitorAccess = request.method === 'POST'
        ? { enabled: true, salt, digest, revision: crypto.randomUUID().replaceAll('-', ''), updatedAt: now, updatedBy: String(session.name || 'PIC') }
        : { enabled: false, revision: crypto.randomUUID().replaceAll('-', ''), updatedAt: now, updatedBy: String(session.name || 'PIC') };
      const version = await writeStateIfVersion(env, state, current.version);
      if (!version) continue;
      return json({ ok: true, configured: request.method === 'POST', updatedAt: now, state: projectedState(state, session), version });
    }
    return bad('Data berubah bersamaan. Muat ulang pengaturan lalu coba lagi.', 409, { code: 'STATE_VERSION_CONFLICT' });
  }
  if (path === '/api/screen/monitor/clock' && request.method === 'GET') {
    const now = Date.now();
    return json({ ok: true, serverTime: nowIso(), operationalDate: screenMonitorOperationalDate(now) });
  }
  if (path === '/api/screen/monitor/access' && request.method === 'POST') {
    const current = await readState(env);
    const credential = screenMonitorCredential(current.state, env);
    if (!credential) return bad('Kode akses Ringkasan Layar belum diatur oleh PIC.', 503);
    const body = await request.json().catch(() => ({}));
    let accessToken = String(body.accessToken || '').trim();
    if (!await verifyScreenMonitorAccessToken(accessToken, credential)) {
      accessToken = '';
      const suppliedCode = String(body.code || '').trim();
      if (!await screenMonitorCodeMatches(suppliedCode, credential)) return bad('Kode akses tidak sesuai.', 401, { code: 'INVALID_SCREEN_ACCESS_CODE' });
      accessToken = await createScreenMonitorAccessToken(credential);
    }
    const now = Date.now();
    return json({ ok: true, accessToken, expiresAt: new Date(now + SCREEN_MONITOR_TOKEN_TTL_MS).toISOString(), serverTime: nowIso(), operationalDate: screenMonitorOperationalDate(now) });
  }
  if (path === '/api/screen/monitor/snapshot' && request.method === 'GET') {
    const current = await readState(env);
    const credential = screenMonitorCredential(current.state, env);
    const token = String(request.headers.get('x-screen-monitor-token') || '').trim();
    if (!credential || !await verifyScreenMonitorAccessToken(token, credential)) return bad('Masukkan kembali kode akses Ringkasan Layar.', 403, { code: 'SCREEN_ACCESS_REQUIRED' });
    const now = Date.now();
    const meta = screenMonitorSnapshotMeta(current.state, now);
    return json({ ok: true, serverTime: nowIso(), ...meta, monitorState: screenMonitorDataProjection(current.state, meta.operationalDate), version: Number(current.version || 0) });
  }
  if (path === '/api/login' && request.method === 'POST') return login(request, env, await request.json().catch(() => ({})));
  if (path === '/api/manager/login' && request.method === 'POST') return managerLogin(request, env, await request.json().catch(() => ({})));
  if (path === '/api/pic/manager-access/reveal' && request.method === 'GET') {
    const session = await currentSession(request, env);
    if (!session) return bad('Sesi login diperlukan.', 401);
    if (String(session.role || '').toLowerCase() !== 'pic') return bad('Kode akses hanya dapat dilihat oleh PIC.', 403);
    const id = String(url.searchParams.get('id') || '').trim();
    if (!id) return bad('Kode akses tidak valid.', 400);
    const { state } = await readState(env);
    const managerCode = (state.managerAccess?.codes || []).find(item => String(item.id) === id);
    if (!managerCode) return bad('Kode akses tidak ditemukan.', 404);
    const code = String(managerCode.code || '');
    if (!code) return bad('Kode lama tidak tersedia untuk ditampilkan. Edit dan ganti kode satu kali untuk mengaktifkan fitur lihat.', 409, { code: 'MANAGER_CODE_NOT_REVEALABLE' });
    return json({ ok: true, code }, 200, { 'cache-control': 'no-store, no-cache, max-age=0, must-revalidate, private', pragma: 'no-cache' });
  }
  if (path === '/api/logout' && request.method === 'POST') {
    await deleteSession(env, tokenFrom(request));
    return json({ ok: true });
  }
  if (path === '/api/manager/heartbeat' && request.method === 'POST') {
    const session = await currentSession(request, env);
    if (!session || String(session.role || '').toLowerCase() !== 'manager') return bad('Sesi manager tidak valid.', 401);
    return json({ ok: true, lastSeenAt: nowIso() });
  }
  /* Credential recovery is intentionally unauthenticated: the user is
     requesting access precisely because no active session is available. */
  if ((path === '/api/pic/credentials/recovery' || path === '/api/pic/recovery/request') && request.method === 'POST') {
    return requestPicRecovery(env, await request.json().catch(() => ({})));
  }
  if (path === '/api/events/ticket' && request.method === 'POST') return json({ ok: true, ticket: tokenFrom(request) || crypto.randomUUID() });
  if (path === '/api/events' && request.method === 'GET') {
    const { state, version } = await readState(env);
    return new Response(`event: state\ndata: ${JSON.stringify({ state: projectedState(state, await currentSession(request, env)), version })}\n\n`, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
  }
  if (path === '/api/live/report/media' && request.method === 'GET') {
    const session = await currentSession(request, env);
    if (!session || !['pic', 'host', 'manager'].includes(String(session.role || '').toLowerCase())) return bad('Login diperlukan untuk membaca media report.', 401);
    if (session.mustChangePassword === true) return bad('Password baru wajib dibuat sebelum dashboard dapat dibuka.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
    const reportId = String(url.searchParams.get('reportId') || '').trim();
    if (!reportId) return bad('Media report tidak ditemukan.', 404);
    const { state } = await readState(env);
    const report = state.liveReports.find(item => String(item.id) === reportId);
    const hostCanRead = String(session.role || '').toLowerCase() !== 'host' || onlineLiveHostIds(report || {}).includes(String(session.principalId || ''));
    if (!report || !hostCanRead) return bad('Media report tidak ditemukan.', 404);
    return json({ ok: true, report: publicState(report), serverTime: nowIso() });
  }
  if (path === '/api/pic/support/report/detail' && request.method === 'GET') {
    const session = await currentSession(request, env);
    if (!session || !['pic', 'manager'].includes(String(session.role || '').toLowerCase())) return bad('Akses detail Support Host hanya untuk PIC/SPV/Manager.', 403);
    const { state } = await readState(env);
    const id = new URL(request.url).searchParams.get('id') || '';
    const reports = getCollection(state, 'supportReports').filter(row => !id || String(row.id) === id || String(row.pickupId) === id);
    return json({ ok: true, reports: publicState(reports) });
  }
  if (path.startsWith('/api/live-sop/document/') && request.method === 'GET') {
    const session = await currentSession(request, env);
    if (!session || !['pic', 'host', 'manager'].includes(String(session.role || '').toLowerCase())) return bad('Login diperlukan untuk membuka SOP.', 403);
    if (session.mustChangePassword === true) return bad('Password baru wajib dibuat sebelum dashboard dapat dibuka.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
    const id = decodeURIComponent(path.split('/').pop() || '');
    const { state } = await readState(env);
    const document = (state.liveSopDocuments || []).find(item => String(item.id) === id);
    if (!document || (document.sourceType !== 'pdf' && !/\.pdf$/i.test(document.sourceFileName || ''))) return bad('Dokumen PDF SOP tidak ditemukan.', 404);
    const fileName = String(document.sourceFileName || `${document.title || 'SOP Live Streaming'}.pdf`).replace(/[\r\n"\\]/g, '_');
    const headers = {
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="${fileName}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes'
    };
    if (document.r2Key && env?.BUCKET) {
      const object = await env.BUCKET.get(document.r2Key);
      if (object) return new Response(object.body, { headers });
      return bad('File PDF SOP tidak tersedia.', 404);
    }
    const parsed = parseDataUrl(String(document.fileData || document.pdfData || ''));
    if (!parsed || !['application/pdf', 'application/octet-stream'].includes(parsed.contentType.toLowerCase())) return bad('File PDF SOP tidak tersedia.', 404);
    try {
      const bytes = Uint8Array.from(atob(parsed.encoded), char => char.charCodeAt(0));
      if (bytes.length < 5 || String.fromCharCode(...bytes.slice(0, 5)) !== '%PDF-') return bad('File PDF SOP tidak valid.', 410);
      return new Response(bytes, { headers });
    } catch {
      return bad('Data PDF SOP tidak valid.', 410);
    }
  }
  if (path.startsWith('/api/live-sop/tutorial/') && request.method === 'GET') {
    const session = await currentSession(request, env);
    if (!session || !['pic', 'host', 'manager'].includes(String(session.role || '').toLowerCase())) return bad('Login diperlukan untuk membuka video tutorial.', 403);
    if (session.mustChangePassword === true) return bad('Password baru wajib dibuat sebelum dashboard dapat dibuka.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
    const id = decodeURIComponent(path.split('/').pop() || '');
    const { state } = await readState(env);
    const tutorial = (state.liveTutorialVideos || []).find(item => String(item.id) === id);
    if (!tutorial) return bad('Tutorial tidak ditemukan.', 404);
    const headers = {
      'content-type': workerTutorialMime(tutorial.mimeType) || 'video/mp4',
      'content-disposition': `inline; filename="${String(tutorial.fileName || 'tutorial-live-streaming.mp4').replace(/[\r\n"\\]/g, '_')}"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    };
    if (tutorial.r2Key && env?.BUCKET) {
      const object = await env.BUCKET.get(tutorial.r2Key);
      if (object) return new Response(object.body, { headers: { ...headers, ...(object.httpMetadata?.contentType ? { 'content-type': object.httpMetadata.contentType } : {}) } });
    }
    const source = String(tutorial.videoData || tutorial.fileData || '');
    const parsed = parseDataUrl(source);
    if (!parsed) return bad('File tutorial belum tersedia.', 404);
    try {
      const bytes = Uint8Array.from(atob(parsed.encoded), char => char.charCodeAt(0));
      return new Response(bytes, { headers: { ...headers, 'content-type': workerTutorialMime(parsed.contentType) || headers['content-type'] } });
    } catch {
      return bad('Data video tutorial tidak valid.', 410);
    }
  }
  if (path === '/api/support/export' && request.method === 'GET') {
    const session = await currentSession(request, env);
    if (!session) return bad('Sesi login diperlukan.', 401);
    const { state } = await readState(env);
    const month = new URL(request.url).searchParams.get('month') || '';
    const role = String(session.role || '').toLowerCase();
    const reports = (state.supportReports || []).filter(row => (!month || String(row.date || '').startsWith(month)) && (role !== 'host' || String(row.hostId) === String(session.principalId)));
    const escapeCsv = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const lines = [['Tanggal', 'Host', 'Item', 'Kategori', 'Mode', 'Jumlah', 'Studio', 'Tujuan', 'Status', 'Catatan'], ...reports.map(row => [row.date, row.hostName, row.itemName, row.category, row.inventoryMode, row.quantity, row.studio, row.purpose, row.status, row.note])].map(row => row.map(escapeCsv).join(','));
    return new Response(`\ufeff${lines.join('\n')}`, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="support-host-${month || 'semua'}.csv"` } });
  }
  if (path.startsWith('/api/public/asset-loans/') && request.method === 'POST') return publicAssetEndpoint(request, env, path);
  if (path === '/api/public/strategy-calendar/access' && request.method === 'POST') return publicStrategyCalendarEndpoint(request, env);
  if (path === '/api/support/catalog' && request.method === 'GET') {
    const { state } = await readState(env);
    return json({ ok: true, catalog: publicState(state.supportCatalog || []) });
  }
  if (path === '/api/state' && request.method === 'PUT') {
    const session = await currentSession(request, env);
    if (!session) return bad('Sesi login diperlukan.', 401);
    if (session.mustChangePassword === true) return bad('Password baru wajib dibuat sebelum data dapat disimpan.', 403, { code: 'PASSWORD_CHANGE_REQUIRED' });
    const body = await request.json().catch(() => ({}));
    const current = await readState(env);
    const expectedVersion = Number(body.expectedVersion);
    if (Number.isFinite(expectedVersion) && expectedVersion > 0 && expectedVersion !== Number(current.version || 1)) {
      return bad('Data sudah diperbarui pengguna lain. Tampilan dimuat ulang; ulangi perubahan setelah memeriksa data terbaru.', 409, { code: 'STATE_VERSION_CONFLICT', version: Number(current.version || 1) });
    }
    const incoming = body.state || body;
    const role = String(session.role || '').toLowerCase();
    let next;
    if (role === 'pic') {
      if(!keepPicAccounts(current.state,incoming,body.studioAccountChanges))
        return bad('Akun berubah atau sedang live. Buka kembali studio.',409);
      next = mergeWorkerPicUpdate(current.state, incoming);
      if (!next) return bad('Data PIC tidak lengkap untuk disimpan.', 400);
    } else if (role === 'host') {
      next = mergeWorkerHostUpdate(current.state, incoming, session);
      if (!next) return bad('Data Host tidak valid.', 400);
    } else {
      return bad('Akses SPV / Manager bersifat hanya-baca.', 403);
    }
    let version;
    if (Number.isFinite(expectedVersion) && expectedVersion > 0) {
      version = await writeStateIfVersion(env, next, expectedVersion);
      if (!version) {
        const latest = await readState(env);
        return bad('Data sudah diperbarui pengguna lain. Tampilan dimuat ulang; ulangi perubahan setelah memeriksa data terbaru.', 409, { code: 'STATE_VERSION_CONFLICT', version: Number(latest.version || 1) });
      }
    } else {
      version = Number(current.version || 1) + 1;
      await writeState(env, next, version);
    }
    return json({ ok: true, state: projectedState(next, session), version, cloudClientEngine: true });
  }
  if (path.startsWith('/api/')) {
    const session = await currentSession(request, env);
    try {
      return await mutate(request, env, session, path);
    } catch (error) {
      return bad(error?.message || 'Permintaan tidak dapat diproses.', 400);
    }
  }
  return serveStatic(request);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (error) {
      return json({ ok: false, message: 'Kesalahan server online.', detail: error?.message || String(error) }, 500);
    }
  }
};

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
