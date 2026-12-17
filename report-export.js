'use strict';

/*
 * Report/export engine kept dependency-free so the dashboard can be moved to
 * another laptop/server without npm install surprises.  The generated files
 * are real OOXML packages (.docx, .pptx, .xlsx), not renamed HTML files.
 */

const DAY_MS = 86400000;
const EMU_PER_INCH = 914400;
const PT_100 = 100;
const MONTH_NAMES = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlText(value) {
  return xmlEscape(value).replace(/\r?\n/g, '&#10;');
}

function textValue(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return fallback; }
  }
  return String(value);
}

function numberValue(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function integerValue(value, fallback = 0) {
  return Math.trunc(numberValue(value, fallback));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, numberValue(value, min)));
}

function unique(values) {
  return [...new Set((Array.isArray(values) ? values : [values]).map(value => String(value ?? '').trim()).filter(Boolean))];
}

function dateOnly(value) {
  const match = String(value || '').match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function validMonth(value) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || '')) ? String(value) : '';
}

function monthDates(month) {
  const [year, monthNumber] = String(month).split('-').map(Number);
  if (!year || !monthNumber) return [];
  const total = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return Array.from({ length: total }, (_, index) => `${year}-${String(monthNumber).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`);
}

function weekRange(month, week) {
  const dates = monthDates(month);
  const weekNumber = Math.max(1, Math.min(4, integerValue(week, 1)));
  const startIndex = (weekNumber - 1) * 7;
  const selected = weekNumber === 4 ? dates.slice(startIndex) : dates.slice(startIndex, startIndex + 7);
  return { week: weekNumber, dates: selected, start: selected[0] || '', end: selected[selected.length - 1] || '' };
}

function formatDateId(value, options = {}) {
  const date = dateOnly(value);
  if (!date) return '-';
  const parsed = new Date(`${date}T00:00:00Z`);
  try { return new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', ...options }).format(parsed); }
  catch { return date; }
}

function formatMonth(month) {
  const [year, monthNumber] = String(month || '').split('-').map(Number);
  return year && monthNumber ? `${MONTH_NAMES[monthNumber - 1]} ${year}` : String(month || '-');
}

function formatNumber(value) {
  return new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(numberValue(value));
}

function formatDecimal(value, digits = 1) {
  return new Intl.NumberFormat('id-ID', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(numberValue(value));
}

function formatRupiah(value) {
  return `Rp${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(Math.max(0, numberValue(value)))}`;
}

function formatCompactRupiah(value) {
  const amount = Math.max(0, numberValue(value));
  if (amount >= 1000000000) return `Rp${formatDecimal(amount / 1000000000, 2)} M`;
  if (amount >= 1000000) return `Rp${formatDecimal(amount / 1000000, 2)} jt`;
  if (amount >= 1000) return `Rp${formatDecimal(amount / 1000, 1)} rb`;
  return formatRupiah(amount);
}

function formatDuration(minutes) {
  const total = Math.max(0, integerValue(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (!hours) return `${rest} mnt`;
  return `${hours}j ${String(rest).padStart(2, '0')}m`;
}

function parseClockSeconds(value) {
  const match = String(value || '').trim().match(/^(\d{1,2})[:.](\d{1,2})(?:[:.](\d{1,2}))?$/);
  if (!match) return null;
  const hour = integerValue(match[1]);
  const minute = integerValue(match[2]);
  const second = integerValue(match[3] || 0);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return hour * 3600 + minute * 60 + second;
}

function durationMinutes(start, end) {
  const first = parseClockSeconds(start);
  let last = parseClockSeconds(end);
  if (first === null || last === null) return 0;
  if (last <= first) last += 86400;
  return Math.max(0, Math.round((last - first) / 60));
}

function isoDurationMinutes(start, end) {
  const first = new Date(String(start || '')).getTime();
  const last = new Date(String(end || '')).getTime();
  if (!Number.isFinite(first) || !Number.isFinite(last)) return 0;
  return Math.max(0, Math.round((last - first) / 60000));
}

function scheduleAssignedHostIds(item) {
  return unique([...(Array.isArray(item?.hostIds) ? item.hostIds : []), item?.hostId, item?.primaryHostId]);
}

function reportAssignedHostIds(item) {
  return unique([...(Array.isArray(item?.hostIds) ? item.hostIds : []), ...(Array.isArray(item?.sharedHostIds) ? item.sharedHostIds : []), item?.hostId]);
}

function reportGmv(report) {
  if (Number.isFinite(Number(report?.hostContributionGmv))) return Math.max(0, numberValue(report.hostContributionGmv));
  if (Array.isArray(report?.accountReports)) return report.accountReports.reduce((sum, row) => sum + Math.max(0, numberValue(row?.contributionGmv)), 0);
  const snapshot = Array.isArray(report?.fieldSnapshot) ? report.fieldSnapshot : [];
  const field = snapshot.find(item => item?.type === 'currency' || /gmv|omset/i.test(String(item?.label || '')));
  return Math.max(0, numberValue(field ? report?.values?.[field.id] : 0));
}

function reportOrders(report) {
  if (Number.isFinite(Number(report?.hostContributionOrders))) return Math.max(0, integerValue(report.hostContributionOrders));
  if (Array.isArray(report?.accountReports)) return report.accountReports.reduce((sum, row) => sum + Math.max(0, integerValue(row?.contributionOrders)), 0);
  const snapshot = Array.isArray(report?.fieldSnapshot) ? report.fieldSnapshot : [];
  const field = snapshot.find(item => /pesanan|order/i.test(String(item?.label || '')));
  return Math.max(0, integerValue(field ? report?.values?.[field.id] : 0));
}

function reportDuration(report) {
  const explicit = report?.actualDurationMinutes ?? report?.durationMinutes ?? report?.liveMinutes;
  if (explicit !== undefined && explicit !== null && Number.isFinite(Number(explicit))) return Math.max(0, integerValue(explicit));
  return isoDurationMinutes(report?.segmentStartedAt || report?.liveStartedAt, report?.segmentEndedAt || report?.liveEndedAt || report?.createdAt);
}

function reportMetric(report, patterns, fallback = 0) {
  const regex = patterns instanceof RegExp ? patterns : new RegExp(patterns, 'i');
  const fields = Array.isArray(report?.fieldSnapshot) ? report.fieldSnapshot : [];
  for (const field of fields) {
    if (!regex.test(String(field?.label || field?.id || ''))) continue;
    const value = report?.values?.[field.id];
    if (Number.isFinite(Number(value))) return numberValue(value);
  }
  for (const [key, value] of Object.entries(report?.values || {})) {
    if (regex.test(key) && Number.isFinite(Number(value))) return numberValue(value);
  }
  return fallback;
}

function accountNames(report) {
  const values = Array.isArray(report?.accountReports)
    ? report.accountReports.map(item => item?.accountName || item?.name || item?.accountId)
    : [report?.accountName];
  return unique(values).join(' · ');
}

function dedupeReports(reports) {
  const map = new Map();
  for (const report of Array.isArray(reports) ? reports : []) {
    if (!report || typeof report !== 'object') continue;
    const key = String(report.id || report.reportRequestId || `${report.attendanceId || ''}|${report.segmentId || ''}|${report.createdAt || ''}|${report.hostId || ''}`);
    const previous = map.get(key);
    if (!previous || String(report.updatedAt || report.correctedAt || report.createdAt || '').localeCompare(String(previous.updatedAt || previous.correctedAt || previous.createdAt || '')) >= 0) map.set(key, report);
  }
  return [...map.values()];
}

function hostLabel(state, hostId, fallback = '') {
  const host = (state.hosts || []).find(item => String(item.id) === String(hostId));
  return host?.name || fallback || 'Host';
}

function getHostRecords(state, reports) {
  const records = [...(Array.isArray(state?.hosts) ? state.hosts : [])];
  const knownIds = new Set(records.map(item => String(item.id)));
  for (const report of reports) {
    const ids = reportAssignedHostIds(report);
    if (!ids.length && report.hostName) {
      const name = String(report.hostName).trim();
      if (name && !records.some(item => item.name === name)) records.push({ id: `report-host-${records.length + 1}`, name, employment: 'Imported report', dailyTarget: 0, dailyHoursTarget: 0, accountStatus: 'Aktif' });
      continue;
    }
    ids.forEach(id => {
      if (knownIds.has(String(id))) return;
      records.push({ id: String(id), name: hostLabel(state, id, 'Host tidak terdaftar'), employment: 'Imported report', dailyTarget: 0, dailyHoursTarget: 0, accountStatus: 'Nonaktif' });
      knownIds.add(String(id));
    });
  }
  return records;
}

function reportAllocations(state, reports) {
  const rows = [];
  for (const report of reports) {
    const ids = reportAssignedHostIds(report);
    const hostIds = ids.length ? ids : [String(report.hostId || `report-host-${rows.length + 1}`)];
    const count = Math.max(1, hostIds.length);
    const totalGmv = reportGmv(report);
    const totalOrders = reportOrders(report);
    const orderBase = Math.floor(totalOrders / count);
    hostIds.forEach((hostId, index) => rows.push({
      report,
      hostId,
      hostName: hostLabel(state, hostId, report.hostName),
      gmv: totalGmv / count,
      orders: orderBase + (index < totalOrders % count ? 1 : 0),
      duration: reportDuration(report),
      viewers: reportMetric(report, /views?|viewers?|penonton/i),
      watchMinutes: reportMetric(report, /durasi\s*menonton|watch\s*time|watchtime|menit\s*menonton/i),
      ctr: reportMetric(report, /\bctr\b/i),
      tapLove: reportMetric(report, /tap\s*love|likes?|suka/i),
      shares: reportMetric(report, /share/i),
      comments: reportMetric(report, /comment|komentar/i)
    }));
  }
  return rows;
}

function scheduledForHostDate(state, hostId, date) {
  return (state.schedules || []).some(item => dateOnly(item.date) === date && scheduleAssignedHostIds(item).includes(String(hostId)));
}

function eligibleHostDate(state, hostId, date, allocations) {
  return scheduledForHostDate(state, hostId, date)
    || (state.attendance || []).some(item => dateOnly(item.date) === date && String(item.hostId) === String(hostId))
    || (state.presenceRecords || []).some(item => dateOnly(item.date) === date && String(item.hostId) === String(hostId) && item.status !== 'Dibatalkan')
    || allocations.some(item => dateOnly(item.report.date) === date && String(item.hostId) === String(hostId));
}

function hostTargetSeries(state, host, dates, allocations) {
  let carryGmv = 0;
  let carryDuration = 0;
  const rows = [];
  for (const date of dates) {
    const relevant = allocations.filter(item => String(item.hostId) === String(host.id) && dateOnly(item.report.date) === date);
    const actualGmv = relevant.reduce((sum, item) => sum + item.gmv, 0);
    const actualDuration = relevant.reduce((sum, item) => sum + item.duration, 0);
    const eligible = eligibleHostDate(state, host.id, date, allocations);
    const baseGmv = Math.max(0, numberValue(host.dailyTarget));
    const baseDuration = Math.max(0, numberValue(host.dailyHoursTarget) * 60);
    const targetGmv = eligible ? baseGmv + carryGmv : 0;
    const targetDuration = eligible ? baseDuration + carryDuration : 0;
    const gapGmv = Math.max(0, targetGmv - actualGmv);
    const gapDuration = Math.max(0, targetDuration - actualDuration);
    carryGmv = gapGmv;
    carryDuration = gapDuration;
    rows.push({ date, eligible, actualGmv, targetGmv, gapGmv, actualDuration, targetDuration, gapDuration, relevant });
  }
  return rows;
}

function globalTargetSeries(state, dates, reports) {
  let carry = 0;
  const hostBase = (state.hosts || []).reduce((sum, host) => sum + Math.max(0, numberValue(host.dailyTarget)), 0);
  const base = Math.max(0, numberValue(state.targets?.globalDaily) || hostBase);
  return dates.map(date => {
    const actual = reports.filter(item => dateOnly(item.date) === date).reduce((sum, item) => sum + reportGmv(item), 0);
    const eligible = (state.schedules || []).some(item => dateOnly(item.date) === date)
      || (state.attendance || []).some(item => dateOnly(item.date) === date)
      || reports.some(item => dateOnly(item.date) === date);
    const target = eligible ? base + carry : 0;
    const gap = Math.max(0, target - actual);
    carry = gap;
    return { date, actual, target, gap, achievement: target ? actual / target * 100 : 0 };
  });
}

function studioRecords(state) {
  const source = Array.isArray(state?.studios) && state.studios.length ? state.studios : [{ name: 'Studio 1', dailyHoursTarget: 23 }, { name: 'Studio 2', dailyHoursTarget: 23 }];
  return source.map(item => ({ name: String(item.name || 'Studio'), dailyHoursTarget: numberValue(item.dailyHoursTarget || state.operationalSettings?.dailyStudioHoursTarget || 23) }));
}

function attendanceRows(state, dates, hostMap) {
  return (state.attendance || [])
    .filter(item => dates.includes(dateOnly(item.date)))
    .sort((a, b) => `${a.date}|${a.createdAt || ''}`.localeCompare(`${b.date}|${b.createdAt || ''}`))
    .map(item => ({
      date: dateOnly(item.date),
      host: hostMap.get(String(item.hostId || '')) || item.hostName || unique(Array.isArray(item.hostIds) ? item.hostIds : []).map(id => hostMap.get(String(id))).filter(Boolean).join(' · ') || 'Host',
      studio: item.studio || item.waitingStudio || '-',
      status: item.status || '-',
      start: item.liveStartedAt || '',
      end: item.liveEndedAt || item.endAt || '',
      duration: numberValue(item.actualDurationMinutes) || isoDurationMinutes(item.liveStartedAt, item.liveEndedAt || item.endAt),
      gmv: numberValue(item.actualGmv),
      orders: integerValue(item.actualOrders),
      note: item.note || item.shortfallNote || ''
    }));
}

function payrollPeriodRows(state, dates, suppliedRows = []) {
  const dateSet = new Set(dates);
  const rows = Array.isArray(suppliedRows) ? suppliedRows : [];
  if (rows.length) return rows.map(row => {
    const days = (Array.isArray(row.days) ? row.days : []).filter(day => dateSet.has(dateOnly(day.date)));
    return {
      hostId: String(row.hostId || ''), host: String(row.hostName || row.host || 'Host'), employment: String(row.employment || '-'),
      attendanceDays: days.filter(day => day.attended === true).length,
      actualMinutes: days.reduce((sum, day) => sum + Math.max(0, integerValue(day.actualMinutes)), 0),
      baseAmount: days.reduce((sum, day) => sum + Math.max(0, numberValue(day.baseAmount)), 0),
      shiftBonus: days.reduce((sum, day) => sum + Math.max(0, numberValue(day.shiftBonus)), 0),
      transportAmount: days.reduce((sum, day) => sum + Math.max(0, numberValue(day.transportAmount)), 0),
      overtimeMinutes: days.reduce((sum, day) => sum + Math.max(0, integerValue(day.overtimeMinutes)), 0),
      overtimeAmount: days.reduce((sum, day) => sum + Math.max(0, numberValue(day.overtimeAmount)), 0),
      deficitMinutes: days.length ? Math.max(0, integerValue(days.at(-1).deficitRemaining)) : 0,
      totalAmount: days.reduce((sum, day) => sum + Math.max(0, numberValue(day.baseAmount)) + Math.max(0, numberValue(day.shiftBonus)) + Math.max(0, numberValue(day.transportAmount)) + Math.max(0, numberValue(day.overtimeAmount)), 0),
      source: 'Rincian Ujroh harian'
    };
  }).filter(row => row.hostId);

  /* Server/export callers without the PIC browser's detailed Ujroh breakdown
     can still include the canonical monthly history when exporting the month. */
  const month = dates[0]?.slice(0, 7) || '';
  const fullMonth = month && dates.length === monthDates(month).length;
  if (!fullMonth) return [];
  const snapshot = (state.ujrohHistory || []).find(item => item.month === month);
  return (snapshot?.rows || []).map(row => ({
    hostId: String(row.hostId || ''), host: String(row.hostName || 'Host'), employment: String(row.employment || '-'),
    attendanceDays: integerValue(row.attendanceDays), actualMinutes: integerValue(row.actualLiveMinutes),
    baseAmount: numberValue(row.amount), shiftBonus: 0, transportAmount: 0, overtimeMinutes: 0, overtimeAmount: 0,
    deficitMinutes: 0, totalAmount: numberValue(row.amount), source: 'Riwayat Ujroh bulanan'
  }));
}

function freeStockRows(state, dates) {
  const dateSet = new Set(dates);
  const settings = state.freeAllocationSettings || {};
  const itemById = new Map((settings.items || []).map(item => [String(item.id), item]));
  const campaignsByDate = new Map();
  for (const event of state.campaignEvents || []) {
    const date = dateOnly(event.date);
    if (!dateSet.has(date)) continue;
    const names = campaignsByDate.get(date) || [];
    if (event.title) names.push(String(event.title));
    campaignsByDate.set(date, names);
  }
  const rows = new Map();
  const keyOf = (date, warehouse, accountId, itemId) => `${date}|${String(warehouse || '').toLocaleLowerCase('id-ID')}|${String(accountId || '')}|${itemId}`;
  for (const allocation of settings.allocations || []) {
    const date = dateOnly(allocation.date);
    if (!dateSet.has(date)) continue;
    for (const line of allocation.items || []) {
      const itemId = String(line.freeItemId || '');
      const item = itemById.get(itemId);
      if (!item) continue;
      const key = keyOf(date, allocation.warehouseName, allocation.accountId, itemId);
      const row = rows.get(key) || { date, campaign: unique(campaignsByDate.get(date) || []).join(' · ') || '—', warehouse: allocation.warehouseName || '—', channel: allocation.channel || '', platform: allocation.platform || '', item: item.name || line.freeName || 'Free item', allocated: 0, absorbed: 0, remaining: 0 };
      row.allocated += Math.max(0, integerValue(line.quantity));
      row.remaining = row.allocated - row.absorbed;
      rows.set(key, row);
    }
  }
  for (const record of state.freeStockAbsorptions || []) {
    const date = dateOnly(record.date);
    if (!dateSet.has(date) || record.status === 'Dibatalkan') continue;
    for (const line of record.items || []) {
      const itemId = String(line.freeItemId || '');
      const item = itemById.get(itemId);
      const key = keyOf(date, record.warehouseName, record.accountId, itemId);
      const row = rows.get(key) || { date, campaign: record.campaignName || unique(campaignsByDate.get(date) || []).join(' · ') || '—', warehouse: record.warehouseName || '—', channel: record.channel || '', platform: record.platform || '', item: line.freeName || item?.name || 'Free item', allocated: record.accountId ? 0 : null, absorbed: 0, remaining: null };
      row.absorbed += Math.max(0, integerValue(line.quantity));
      if (row.allocated !== null) row.remaining = Math.max(0, row.allocated - row.absorbed);
      if (!row.campaign || row.campaign === '—') row.campaign = record.campaignName || row.campaign;
      row.channel = row.channel || record.channel || (record.accountId ? (line.channels || []).join(' · ') : 'Legacy · platform tidak tercatat');
      row.platform = row.platform || record.platform || '';
      rows.set(key, row);
    }
  }
  return [...rows.values()].sort((a, b) => `${a.date}|${a.warehouse}|${a.platform}|${a.item}`.localeCompare(`${b.date}|${b.warehouse}|${b.platform}|${b.item}`));
}

function violationRows(state, dates, hostMap) {
  const dateSet = new Set(dates);
  return (state.hostViolations || []).filter(item => dateSet.has(dateOnly(item.date))).map(item => ({
    date: dateOnly(item.date), host: hostMap.get(String(item.hostId)) || 'Host tidak terdaftar',
    category: item.category || 'Lainnya', detail: item.detail || '—', points: numberValue(item.points),
    createdBy: item.createdBy || 'PIC'
  })).sort((a, b) => `${a.date}|${a.host}`.localeCompare(`${b.date}|${b.host}`));
}

function buildReportPack(state, { kind = 'weekly', month = '', week = 1, payrollRows: suppliedPayrollRows = [], hostRankingRows: suppliedHostRankingRows = [] } = {}) {
  const normalizedMonth = validMonth(month) || validMonth(state?.targets?.month) || `${new Date().getUTCFullYear()}-${String(new Date().getUTCMonth() + 1).padStart(2, '0')}`;
  const range = kind === 'imc' ? { week: 0, dates: monthDates(normalizedMonth), start: monthDates(normalizedMonth)[0] || '', end: monthDates(normalizedMonth).slice(-1)[0] || '' } : weekRange(normalizedMonth, week);
  const dates = range.dates;
  const allReports = dedupeReports(state?.liveReports || []);
  const reports = allReports.filter(item => dates.includes(dateOnly(item.date)));
  const hasReportData = reports.length > 0;
  const allocations = reportAllocations(state, reports);
  const hostMap = new Map((state.hosts || []).map(item => [String(item.id), item.name]));
  const hosts = getHostRecords(state, reports);
  const targetByHost = new Map(hosts.map(host => [String(host.id), hostTargetSeries(state, host, dates, allocations)]));
  const globalDaily = globalTargetSeries(state, dates, reports);
  const studioList = studioRecords(state);
  const dailyRows = dates.map(date => {
    const gmv = globalDaily.find(row => row.date === date) || { actual: 0, target: 0, gap: 0, achievement: 0 };
    const dayAllocations = allocations.filter(item => dateOnly(item.report.date) === date);
    const duration = dayAllocations.reduce((sum, item) => sum + item.duration / Math.max(1, reportAssignedHostIds(item.report).length), 0);
    const orders = reports.filter(item => dateOnly(item.date) === date).reduce((sum, item) => sum + reportOrders(item), 0);
    return { date, actualGmv: gmv.actual, targetGmv: gmv.target, gapGmv: gmv.gap, achievement: gmv.achievement, duration, targetDuration: studioList.reduce((sum, studio) => sum + studio.dailyHoursTarget * 60, 0), gapDuration: Math.max(0, studioList.reduce((sum, studio) => sum + studio.dailyHoursTarget * 60, 0) - duration), orders, reportCount: reports.filter(item => dateOnly(item.date) === date).length };
  });
  const hostRows = hosts.map(host => {
    const series = targetByHost.get(String(host.id)) || [];
    const relevant = allocations.filter(item => String(item.hostId) === String(host.id));
    const actualGmv = relevant.reduce((sum, item) => sum + item.gmv, 0);
    const actualDuration = relevant.reduce((sum, item) => sum + item.duration, 0);
    const targetGmv = series.reduce((sum, item) => sum + item.targetGmv, 0);
    const targetDuration = series.reduce((sum, item) => sum + item.targetDuration, 0);
    const presentDates = new Set((state.presenceRecords || []).filter(item => String(item.hostId) === String(host.id) && dates.includes(dateOnly(item.date)) && item.status !== 'Dibatalkan').map(item => dateOnly(item.date)));
    const scheduledDates = new Set((state.schedules || []).filter(item => dates.includes(dateOnly(item.date)) && scheduleAssignedHostIds(item).includes(String(host.id))).map(item => dateOnly(item.date)));
    const attendanceRate = scheduledDates.size ? presentDates.size / scheduledDates.size * 100 : 0;
    return {
      hostId: String(host.id), host: host.name || 'Host', employment: host.employment || '-',
      actualGmv, targetGmv, gapGmv: Math.max(0, targetGmv - actualGmv), gmvAchievement: targetGmv ? actualGmv / targetGmv * 100 : 0,
      actualDuration, targetDuration, gapDuration: Math.max(0, targetDuration - actualDuration), durationAchievement: targetDuration ? actualDuration / targetDuration * 100 : 0,
      orders: relevant.reduce((sum, item) => sum + item.orders, 0), reports: new Set(relevant.map(item => String(item.report.id || item.report.reportRequestId || item.report.createdAt))).size,
      viewers: relevant.reduce((sum, item) => sum + item.viewers, 0), ctr: relevant.length ? relevant.reduce((sum, item) => sum + item.ctr * Math.max(1, item.viewers), 0) / Math.max(1, relevant.reduce((sum, item) => sum + item.viewers, 0)) : 0,
      tapLove: relevant.reduce((sum, item) => sum + item.tapLove, 0), shares: relevant.reduce((sum, item) => sum + item.shares, 0), comments: relevant.reduce((sum, item) => sum + item.comments, 0), watchMinutes: relevant.reduce((sum, item) => sum + item.watchMinutes, 0), attendanceRate
    };
  /* Jadwal/target adalah rencana. Host baru masuk ke hasil export setelah ada
     report canonical atau angka aktual, supaya periode kosong tidak terlihat
     seperti sudah memiliki pencapaian. */
  }).filter(row => hasReportData && (row.reports > 0 || row.actualGmv > 0 || row.actualDuration > 0 || row.viewers > 0 || row.tapLove > 0 || row.shares > 0 || row.comments > 0));
  const hostRanks = new Map([...hostRows].sort((a, b) => b.actualGmv - a.actualGmv || a.host.localeCompare(b.host, 'id-ID')).map((row, index) => [row.hostId, index + 1]));
  hostRows.forEach(row => { row.rank = hostRanks.get(row.hostId) || 0; });
  const studioRows = studioList.map(studio => {
    const studioReports = reports.filter(item => String(item.fromStudio || item.studio || '') === studio.name);
    const actualDuration = studioReports.reduce((sum, item) => sum + reportDuration(item), 0);
    const targetDuration = studio.dailyHoursTarget * 60 * dates.length;
    const scheduledMinutes = (state.schedules || []).filter(item => item.studio === studio.name && dates.includes(dateOnly(item.date))).reduce((sum, item) => sum + durationMinutes(item.start, item.end), 0);
    return { studio: studio.name, actualDuration, targetDuration, gapDuration: Math.max(0, targetDuration - actualDuration), scheduledMinutes, utilization: targetDuration ? actualDuration / targetDuration * 100 : 0, reports: studioReports.length };
  }).filter(row => hasReportData && (row.reports > 0 || row.actualDuration > 0));
  const scheduleRows = (state.schedules || []).filter(item => dates.includes(dateOnly(item.date))).sort((a, b) => `${a.date}|${a.start}`.localeCompare(`${b.date}|${b.start}`)).map(item => ({
    date: dateOnly(item.date), host: (Array.isArray(item.hostNames) && item.hostNames.length ? item.hostNames : scheduleAssignedHostIds(item).map(id => hostMap.get(String(id)) || 'Host')).join(' · '), studio: item.studio || '-', start: item.start || '-', end: item.end || '-', duration: durationMinutes(item.start, item.end), note: [item.studioLabel && item.studioLabel !== item.studio ? item.studioLabel : '', item.note || ''].filter(Boolean).join(' · ')
  }));
  const hostAttendanceRows = attendanceRows(state, dates, hostMap);
  const campaigns = (state.campaignEvents || []).filter(item => dates.includes(dateOnly(item.date))).sort((a, b) => `${a.date}|${a.startTime || ''}`.localeCompare(`${b.date}|${b.startTime || ''}`)).map(item => ({ date: dateOnly(item.date), title: item.title || 'Campaign', time: [item.startTime, item.endTime].filter(Boolean).join('–') || '-', platform: item.platform || 'Semua platform', account: item.accountName || '-', requirements: item.requirements || '-', details: item.details || '-' }));
  const platformImports = (state.platformImports || []).filter(item => item.month === normalizedMonth);
  const platformDailyRows = platformImports.flatMap(item => (item.dailyRecords || []).filter(day => dates.includes(dateOnly(day.date))).map(day => ({ date: dateOnly(day.date), platform: item.platform || '-', account: item.accountName || '-', studio: item.studio || '', gmv: numberValue(day.gmv), orders: integerValue(day.orders), views: integerValue(day.views), ctr: numberValue(day.ctr), duration: numberValue(day.durationMinutes) || numberValue(day.durationSeconds) / 60 })));
  const platformRows = platformImports.flatMap(item => {
    if (kind === 'imc') return [{ month: item.month, platform: item.platform || '-', account: item.accountName || '-', file: item.fileName || '-', gmv: numberValue(item.summary?.gmv), orders: integerValue(item.summary?.orders), views: integerValue(item.summary?.views), ctr: numberValue(item.summary?.ctr), duration: integerValue(item.summary?.durationSeconds) / 60, accountId: String(item.accountId || ''), studio: String(item.studio || '') }];
    const periodDays = (item.dailyRecords || []).filter(day => dates.includes(dateOnly(day.date)));
    if (!periodDays.length) return [];
    const views = periodDays.reduce((sum, day) => sum + integerValue(day.views), 0);
    return [{ month: item.month, platform: item.platform || '-', account: item.accountName || '-', file: item.fileName || '', gmv: periodDays.reduce((sum, day) => sum + numberValue(day.gmv), 0), orders: periodDays.reduce((sum, day) => sum + integerValue(day.orders), 0), views, ctr: views ? periodDays.reduce((sum, day) => sum + numberValue(day.ctr) * integerValue(day.views), 0) / views : 0, duration: periodDays.reduce((sum, day) => sum + (numberValue(day.durationMinutes) || numberValue(day.durationSeconds) / 60), 0), accountId: String(item.accountId || ''), studio: String(item.studio || '') }];
  });
  const liveAccountRows = Array.isArray(state.liveAccounts) ? state.liveAccounts : [];
  const studioPlatformMap = new Map();
  for (const item of platformRows) {
    const account = liveAccountRows.find(row => (item.accountId && String(row.id) === item.accountId) || (item.account && String(row.name || '').toLocaleLowerCase('id-ID') === String(item.account).toLocaleLowerCase('id-ID')));
    const studio = item.studio || account?.studio || 'Studio tidak terpetakan';
    const key = `${studio}|${item.platform}`;
    const row = studioPlatformMap.get(key) || { studio, platform: item.platform, accounts: [], gmv: 0, orders: 0, views: 0, ctrWeighted: 0, duration: 0 };
    row.accounts.push(item.account);
    row.gmv += numberValue(item.gmv);
    row.orders += integerValue(item.orders);
    row.views += integerValue(item.views);
    row.ctrWeighted += numberValue(item.ctr) * Math.max(0, integerValue(item.views));
    row.duration += numberValue(item.duration);
    studioPlatformMap.set(key, row);
  }
  const studioPlatformRows = [...studioPlatformMap.values()].map(row => ({ ...row, accounts: unique(row.accounts).join(' · '), ctr: row.views ? row.ctrWeighted / row.views : 0 })).sort((a, b) => `${a.studio}|${a.platform}`.localeCompare(`${b.studio}|${b.platform}`));
  const issueRows = reports.filter(item => String(item.bottleneck || item.continuousImprovement || '').trim()).map(item => ({ date: dateOnly(item.date), host: item.hostName || hostLabel(state, item.hostId), studio: item.fromStudio || '-', bottleneck: item.bottleneck || '-', improvement: item.continuousImprovement || '-' }));
  const violations = violationRows(state, dates, hostMap);
  const freeStock = freeStockRows(state, dates);
  const payroll = payrollPeriodRows(state, dates, suppliedPayrollRows);
  const hostRankingRows = (Array.isArray(suppliedHostRankingRows) ? suppliedHostRankingRows : [])
    .filter(row => row && row.hasData !== false && String(row.hostId || '').trim())
    .map(row => ({
      rankPosition: Math.max(1, integerValue(row.rankPosition || row.rank, 1)),
      hostId: String(row.hostId || ''), host: String(row.hostName || row.host || hostLabel(state, row.hostId)),
      employment: String(row.employment || '-'), score: numberValue(row.score), tier: String(row.tier || '—'),
      reports: Math.max(0, integerValue(row.reports)), gmv: Math.max(0, numberValue(row.gmv)),
      durationMinutes: Math.max(0, numberValue(row.durationMinutes)), attendanceRate: clamp(row.attendanceRate, 0, 100),
      violationPenalty: Math.max(0, numberValue(row.violationPenalty)), lateLivePenalty: Math.max(0, numberValue(row.lateLivePenalty)),
      supportBonus: Math.max(0, numberValue(row.supportBonus)), manualScore: row.manualScore === '' || row.manualScore == null ? null : numberValue(row.manualScore)
    }))
    .sort((a, b) => a.rankPosition - b.rankPosition || b.score - a.score || a.host.localeCompare(b.host, 'id-ID'));
  const ratingRows = (state.storeRatingRecords || []).filter(item => normalizedMonth === dateOnly(item.occurredAt || item.date).slice(0, 7)).map(item => ({ date: dateOnly(item.occurredAt || item.date), account: item.accountName || item.accountId || '-', rating: numberValue(item.rating), buyer: item.buyerName || '-', product: item.productName || '-', comment: item.comment || '-', followUp: item.followUp || '-' }));
  const totalGmv = reports.reduce((sum, item) => sum + reportGmv(item), 0);
  const visibleDailyRows = hasReportData ? dailyRows : [];
  const visibleStudioRows = hasReportData ? studioRows : [];
  const targetGmv = visibleDailyRows.reduce((sum, item) => sum + item.targetGmv, 0);
  const targetDuration = visibleDailyRows.reduce((sum, item) => sum + item.targetDuration, 0);
  const actualDuration = reports.reduce((sum, item) => sum + reportDuration(item), 0);
  const totalOrders = reports.reduce((sum, item) => sum + reportOrders(item), 0);
  const scheduledHostDates = new Set((state.schedules || []).filter(item => dates.includes(dateOnly(item.date))).flatMap(item => scheduleAssignedHostIds(item).map(id => `${id}|${dateOnly(item.date)}`)));
  const confirmedHostDates = new Set((state.presenceRecords || []).filter(item => dates.includes(dateOnly(item.date)) && item.status !== 'Dibatalkan' && item.attendanceConfirmed !== false).map(item => `${item.hostId}|${dateOnly(item.date)}`));
  const attendanceCompliance = scheduledHostDates.size ? confirmedHostDates.size / scheduledHostDates.size * 100 : 0;
  const recommendations = [];
  if (!hasReportData) {
    recommendations.push('Belum ada report Host canonical pada periode ini. KPI, grafik, target efektif, gap, dan ranking akan muncul setelah report live tersimpan.');
  } else {
    if (targetGmv && totalGmv < targetGmv) recommendations.push(`Prioritaskan recovery GMV ${formatRupiah(targetGmv - totalGmv)} melalui host/studio dengan gap terbesar.`);
    if (targetDuration && actualDuration < targetDuration) recommendations.push(`Tutup gap durasi ${formatDuration(targetDuration - actualDuration)} dengan menjaga pergantian host dan antrean studio.`);
    if (attendanceCompliance < 100 && scheduledHostDates.size) recommendations.push(`Kepatuhan absensi ${formatDecimal(attendanceCompliance)}%; PIC perlu memastikan selfie dan konfirmasi tercatat sebelum live.`);
    if (!issueRows.length) recommendations.push('Belum ada catatan bottleneck pada periode ini; tetap minta Host mengisi evaluasi setelah live selesai.');
    if (!recommendations.length) recommendations.push('Target utama tercapai; pertahankan ritme operasional dan validasi data platform secara berkala.');
  }
  const headline = {
    actualGmv: totalGmv, targetGmv, gapGmv: Math.max(0, targetGmv - totalGmv), achievementGmv: targetGmv ? totalGmv / targetGmv * 100 : 0,
    actualDuration, targetDuration, gapDuration: Math.max(0, targetDuration - actualDuration), achievementDuration: targetDuration ? actualDuration / targetDuration * 100 : 0,
    orders: totalOrders, reports: reports.length, schedules: scheduleRows.length, campaigns: campaigns.length, attendanceCompliance,
    violations: violations.length, freeStockAbsorbed: freeStock.reduce((sum, row) => sum + row.absorbed, 0), payroll: payroll.reduce((sum, row) => sum + row.totalAmount, 0)
  };
  const weeklyBreakdown = kind === 'imc' ? Array.from({ length: 4 }, (_, index) => {
    const period = weekRange(normalizedMonth, index + 1);
    const periodReports = allReports.filter(item => period.dates.includes(dateOnly(item.date)));
    const actual = periodReports.reduce((sum, item) => sum + reportGmv(item), 0);
    const target = globalTargetSeries(state, period.dates, periodReports).reduce((sum, item) => sum + item.target, 0);
    const actualDuration = periodReports.reduce((sum, item) => sum + reportDuration(item), 0);
    const targetDuration = studioRecords(state).reduce((sum, studio) => sum + studio.dailyHoursTarget * 60, 0) * period.dates.length;
    return { week: index + 1, start: period.start, end: period.end, actualGmv: actual, targetGmv: target, gapGmv: Math.max(0, target - actual), achievement: target ? actual / target * 100 : 0, actualDuration, targetDuration, gapDuration: Math.max(0, targetDuration - actualDuration), reports: periodReports.length };
  }).filter(item => item.start) : [];
  return {
    kind, month: normalizedMonth, week: range.week, periodLabel: kind === 'imc' ? formatMonth(normalizedMonth) : `Week ${range.week} · ${formatDateId(range.start, { day: '2-digit', month: 'short' })}–${formatDateId(range.end, { day: '2-digit', month: 'short' })}`,
    range, dates, generatedAt: new Date().toISOString(), hasReportData, headline, dailyRows: visibleDailyRows, hostRows, hostRankingRows, studioRows: visibleStudioRows, reports, allocations, scheduleRows, attendanceRows: hostAttendanceRows, campaigns, platformRows, platformDailyRows, studioPlatformRows, issueRows, violations, freeStock, payroll, ratingRows, weeklyBreakdown, recommendations,
    analysis: { topHosts: [...hostRows].sort((a, b) => b.actualGmv - a.actualGmv).slice(0, 8), topStudios: [...visibleStudioRows].sort((a, b) => b.actualDuration - a.actualDuration), averageCtr: allocations.length ? allocations.reduce((sum, item) => sum + item.ctr * Math.max(1, item.viewers), 0) / Math.max(1, allocations.reduce((sum, item) => sum + Math.max(1, item.viewers), 0)) : 0, averageViewers: allocations.length ? allocations.reduce((sum, item) => sum + item.viewers, 0) / allocations.length : 0 }
  };
}

function chartLabel(value) {
  const text = String(value || '');
  return text.length > 11 ? `${text.slice(0, 10)}…` : text;
}

function chartSvg(title, categories, series, options = {}) {
  const width = 960;
  const height = options.height || 370;
  const left = 118;
  const right = 28;
  const top = 52;
  const bottom = 62;
  const chartWidth = width - left - right;
  const chartHeight = height - top - bottom;
  const values = series.flatMap(item => item.values.map(numberValue));
  const max = Math.max(1, ...values);
  const colors = options.colors || ['#bf1020', '#f4a24c', '#263b65'];
  const labels = categories.map(chartLabel);
  const ticks = Array.from({ length: 5 }, (_, index) => max * index / 4);
  const groupWidth = chartWidth / Math.max(1, categories.length);
  const barWidth = Math.max(7, Math.min(34, groupWidth / Math.max(2, series.length + 1)));
  const grid = ticks.map((tick, index) => {
    const y = top + chartHeight - chartHeight * tick / max;
    return `<line x1="${left}" y1="${y.toFixed(1)}" x2="${width - right}" y2="${y.toFixed(1)}" stroke="#e9edf3" stroke-width="1"/><text x="${left - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#788396">${xmlEscape(options.valueLabel ? options.valueLabel(tick) : formatNumber(tick))}</text>`;
  }).join('');
  const bars = series.map((item, seriesIndex) => item.values.map((value, index) => {
    const heightValue = chartHeight * numberValue(value) / max;
    const x = left + index * groupWidth + groupWidth / 2 - (series.length * barWidth) / 2 + seriesIndex * barWidth;
    const y = top + chartHeight - heightValue;
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(5, barWidth - 3).toFixed(1)}" height="${Math.max(0, heightValue).toFixed(1)}" rx="4" fill="${colors[seriesIndex % colors.length]}" opacity="${seriesIndex ? '.76' : '.94'}"><title>${xmlEscape(item.name)} · ${xmlEscape(categories[index])}: ${xmlEscape(options.valueLabel ? options.valueLabel(value) : formatNumber(value))}</title></rect>`;
  }).join('')).join('');
  const labelStep = labels.length > 14 ? Math.ceil(labels.length / 10) : 1;
  const labelFontSize = labels.length > 14 ? 9 : 10;
  const xLabels = labels.map((label, index) => {
    const shouldShow = labels.length <= 14 || index === 0 || index === labels.length - 1 || index % labelStep === 0;
    return shouldShow ? `<text x="${(left + index * groupWidth + groupWidth / 2).toFixed(1)}" y="${height - 28}" text-anchor="middle" font-size="${labelFontSize}" fill="#697589">${xmlEscape(label)}</text>` : '';
  }).join('');
  const legend = series.map((item, index) => `<g transform="translate(${left + index * 150},22)"><rect width="12" height="12" rx="3" fill="${colors[index % colors.length]}"/><text x="18" y="10" font-size="11" fill="#526074">${xmlEscape(item.name)}</text></g>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" rx="18" fill="#ffffff"/><text x="${left}" y="22" font-size="15" font-weight="700" fill="#202b3c">${xmlEscape(title)}</text>${legend}${grid}${bars}${xLabels}</svg>`;
}

function reportCharts(pack) {
  const categories = pack.dailyRows.map(item => formatDateId(item.date, { day: '2-digit', month: 'short' }));
  const gmv = chartSvg('GMV aktual vs target efektif', categories, [{ name: 'Aktual', values: pack.dailyRows.map(item => item.actualGmv) }, { name: 'Target', values: pack.dailyRows.map(item => item.targetGmv) }], { valueLabel: formatRupiah });
  const duration = chartSvg('Durasi live aktual vs target', categories, [{ name: 'Aktual', values: pack.dailyRows.map(item => item.duration) }, { name: 'Target', values: pack.dailyRows.map(item => item.targetDuration) }], { colors: ['#1f8a70', '#f4a24c'], valueLabel: formatDuration });
  const hostCategories = pack.analysis.topHosts.map(item => item.host);
  const hosts = chartSvg('Ranking GMV host', hostCategories, [{ name: 'GMV', values: pack.analysis.topHosts.map(item => item.actualGmv) }, { name: 'Target', values: pack.analysis.topHosts.map(item => item.targetGmv) }], { height: 330, valueLabel: formatRupiah });
  return { gmv, duration, hosts };
}

function docxRun(value, { bold = false, color = '', size = 20, italic = false } = {}) {
  const properties = [bold ? '<w:b/>' : '', italic ? '<w:i/>' : '', color ? `<w:color w:val="${xmlEscape(color)}"/>` : '', `<w:sz w:val="${Math.max(12, integerValue(size, 20))}"/>`].join('');
  const parts = String(value ?? '').split(/\r?\n/);
  return parts.map((part, index) => `${index ? '<w:br/>' : ''}<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${xmlEscape(part)}</w:t></w:r>`).join('');
}

function docxParagraph(value = '', style = 'Normal', options = {}) {
  const content = options.runs ? options.runs : docxRun(value, options);
  return `<w:p><w:pPr><w:pStyle w:val="${xmlEscape(style)}"/>${options.keepNext ? '<w:keepNext/>' : ''}${options.pageBreakBefore ? '<w:pageBreakBefore/>' : ''}</w:pPr>${content}</w:p>`;
}

function docxTable(headers, rows, options = {}) {
  const bodyRows = Array.isArray(rows) && rows.length ? rows : [headers.map((_, index) => index === 0 ? (options.emptyText || 'Belum ada data pada periode ini.') : '')];
  const allRows = [headers, ...bodyRows].slice(0, options.maxRows || 80);
  const widths = Array.isArray(options.widths) ? options.widths : [];
  const columns = headers.length;
  const grid = Array.from({ length: columns }, (_, index) => `<w:gridCol w:w="${integerValue(widths[index] || Math.floor(9000 / Math.max(1, columns)))}"/>`).join('');
  const rowXml = allRows.map((row, rowIndex) => `<w:tr>${headers.map((_, index) => {
    const value = row?.[index] ?? '';
    return `<w:tc><w:tcPr><w:tcW w:w="${integerValue(widths[index] || 9000 / Math.max(1, columns))}" w:type="dxa"/>${rowIndex === 0 ? '<w:shd w:fill="FDEBEC"/><w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:start w:w="90" w:type="dxa"/><w:end w:w="90" w:type="dxa"/></w:tcMar>' : ''}</w:tcPr>${docxParagraph(textValue(value), 'TableText', { bold: rowIndex === 0, color: rowIndex === 0 ? '8C1823' : '344054', size: rowIndex === 0 ? (options.headerSize || 16) : (options.fontSize || 15) })}</w:tc>`;
  }).join('')}</w:tr>`).join('');
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rowXml}</w:tbl>`;
}

function docxImage(relId, name, widthInches = 8.1, heightInches = 3.1) {
  const width = Math.round(widthInches * EMU_PER_INCH);
  const height = Math.round(heightInches * EMU_PER_INCH);
  return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${Math.abs(name.split('').reduce((sum, char) => sum + char.charCodeAt(0), 0))}" name="${xmlEscape(name)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="${xmlEscape(name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${xmlEscape(relId)}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

function docxReportParts(pack) {
  const charts = reportCharts(pack);
  const media = Object.entries(charts).map(([key, svg]) => ({ key, name: `${key}.svg`, data: Buffer.from(svg, 'utf8') }));
  const imageRels = media.map((item, index) => `<Relationship Id="rId${index + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${item.name}"/>`).join('');
  const metricRows = [
    ['GMV aktual', formatRupiah(pack.headline.actualGmv), 'Target GMV efektif', formatRupiah(pack.headline.targetGmv)],
    ['Gap GMV', formatRupiah(pack.headline.gapGmv), 'Pencapaian GMV', `${formatDecimal(pack.headline.achievementGmv)}%`],
    ['Durasi live', formatDuration(pack.headline.actualDuration), 'Target durasi', formatDuration(pack.headline.targetDuration)],
    ['Gap durasi', formatDuration(pack.headline.gapDuration), 'Pesanan', formatNumber(pack.headline.orders)],
    ['Report canonical', formatNumber(pack.headline.reports), 'Kepatuhan absensi', `${formatDecimal(pack.headline.attendanceCompliance)}%`],
    ['Rata-rata CTR', `${formatDecimal(pack.analysis.averageCtr)}%`, 'Rata-rata viewers', formatNumber(pack.analysis.averageViewers)],
    ['Total Ujroh Host', formatRupiah(pack.headline.payroll), 'Pelanggaran Host', formatNumber(pack.headline.violations)]
  ];
  const hostTable = pack.hostRows.slice().sort((a, b) => a.rank - b.rank).map(row => [row.rank || '—', row.host, row.employment, formatCompactRupiah(row.actualGmv), formatCompactRupiah(row.targetGmv), formatCompactRupiah(row.gapGmv), `${formatDecimal(row.gmvAchievement)}%`, formatDuration(row.actualDuration), formatDuration(row.gapDuration), formatNumber(row.orders)]);
  const hostRankingTable = pack.hostRankingRows.map(row => [row.rankPosition, row.host, row.employment, `${formatDecimal(row.score)} poin`, row.tier, formatCompactRupiah(row.gmv), formatDuration(row.durationMinutes), `${formatDecimal(row.attendanceRate)}%`, formatNumber(row.violationPenalty), formatNumber(row.lateLivePenalty)]);
  const hostQualityTable = pack.hostRows.map(row => [row.host, formatNumber(row.viewers), `${formatDecimal(row.ctr)}%`, formatNumber(row.tapLove), formatNumber(row.shares), formatNumber(row.comments), formatDuration(row.watchMinutes), `${formatDecimal(row.attendanceRate)}%`, formatNumber(row.reports)]);
  const studioTable = pack.studioRows.map(row => [row.studio, formatDuration(row.actualDuration), formatDuration(row.targetDuration), formatDuration(row.gapDuration), `${formatDecimal(row.utilization)}%`, formatDuration(row.scheduledMinutes)]);
  const detailReportTable = pack.reports.map(report => {
    const fallbackHost = pack.hostRows.find(row => String(row.hostId) === String(report.hostId))?.host || 'Host';
    return [formatDateId(report.date, { day: '2-digit', month: 'short' }), report.hostName || fallbackHost, report.fromStudio || '-', accountNames(report) || '-', formatCompactRupiah(reportGmv(report)), formatNumber(reportOrders(report)), formatDuration(reportDuration(report)), report.bottleneck || '-', report.continuousImprovement || '-'];
  });
  const scheduleTable = pack.scheduleRows.map(row => [formatDateId(row.date, { day: '2-digit', month: 'short' }), row.host, row.studio, `${row.start}–${row.end}`, formatDuration(row.duration), row.note || '-']);
  const campaignTable = pack.campaigns.map(row => [formatDateId(row.date, { day: '2-digit', month: 'short' }), row.title, row.time, row.platform, row.account, row.requirements, row.details]);
  const platformTable = pack.platformRows.map(row => [row.platform, row.account, formatCompactRupiah(row.gmv), formatNumber(row.orders), formatNumber(row.views), `${formatDecimal(row.ctr)}%`, formatDuration(row.duration)]);
  const studioPlatformTable = pack.studioPlatformRows.map(row => [row.studio, row.platform, row.accounts || '—', formatCompactRupiah(row.gmv), formatNumber(row.orders), `${formatDecimal(row.ctr)}%`, formatDuration(row.duration)]);
  const freeStockTable = pack.freeStock.map(row => [formatDateId(row.date, { day: '2-digit', month: 'short' }), row.campaign, row.warehouse, [row.channel, row.platform].filter(Boolean).join(' · ') || '—', row.item, row.allocated == null ? '—' : formatNumber(row.allocated), formatNumber(row.absorbed), row.remaining == null ? '—' : formatNumber(row.remaining)]);
  const payrollTable = pack.payroll.map(row => [row.host, row.employment, formatNumber(row.attendanceDays), formatDuration(row.actualMinutes), formatRupiah(row.baseAmount), formatRupiah(row.shiftBonus), formatRupiah(row.transportAmount), formatRupiah(row.overtimeAmount), formatNumber(row.deficitMinutes), formatRupiah(row.totalAmount)]);
  const violationTable = pack.violations.map(row => [formatDateId(row.date, { day: '2-digit', month: 'short' }), row.host, row.category, row.detail, formatNumber(row.points), row.createdBy]);
  const issueTable = pack.issueRows.map(row => [formatDateId(row.date, { day: '2-digit', month: 'short' }), row.host, row.studio, row.bottleneck, row.improvement]);
  const ratingTable = pack.ratingRows.map(row => [formatDateId(row.date, { day: '2-digit', month: 'short' }), row.account, `${row.rating}/5`, `${row.buyer} · ${row.product}`, row.comment, row.followUp]);
  let body = '';
  body += docxParagraph('CIOMY LIVE OPERATIONS', 'Eyebrow', { bold: true, color: 'BF1020', size: 17 });
  body += docxParagraph(pack.kind === 'imc' ? 'Report IMC · Performance Bulanan Terintegrasi' : `Report Mingguan · ${pack.periodLabel}`, 'Title', { bold: true, color: '202B3C', size: 34 });
  body += docxParagraph(`Periode ${pack.periodLabel} · dibuat ${formatDateId(dateOnly(pack.generatedAt), { day: '2-digit', month: 'long', year: 'numeric' })}. Angka report menggunakan baris canonical agar tidak terjadi duplikasi; target GMV dan target durasi dihitung terpisah.`, 'Subtitle', { color: '667085', size: 18 });
  body += docxTable(['KPI', 'Nilai', 'KPI', 'Nilai'], metricRows, { widths: [2100, 2400, 2100, 2400], maxRows: 12 });
  body += docxParagraph('1. Executive summary', 'Heading1', { bold: true, color: 'BF1020', size: 24, keepNext: true });
  body += docxParagraph(`Pencapaian GMV periode ini ${formatDecimal(pack.headline.achievementGmv)}% dengan gap ${formatRupiah(pack.headline.gapGmv)}. Durasi live mencapai ${formatDecimal(pack.headline.achievementDuration)}% dari target dan menghasilkan ${formatNumber(pack.headline.orders)} pesanan dari ${formatNumber(pack.headline.reports)} report canonical.`, 'Normal', { size: 19 });
  body += docxImage('rId3', 'Grafik GMV aktual dan target', 7.1, 2.75);
  body += docxImage('rId4', 'Grafik durasi live aktual dan target', 7.1, 2.75);
  body += docxParagraph('2. Performa host · target dan gap', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
  body += docxParagraph('Kolom GMV dan durasi ditampilkan terpisah supaya penyebab gap dapat dibaca jelas. Pencapaian hijau berarti aktual memenuhi target; gap tetap ditampilkan untuk dasar tindak lanjut.', 'Normal', { size: 18 });
  body += docxTable(['Peringkat GMV', 'Host', 'Status', 'GMV aktual', 'Target GMV', 'Gap GMV', 'GMV %', 'Durasi', 'Gap durasi', 'Pesanan'], hostTable, { maxRows: 50, fontSize: 14, emptyText: 'Belum ada report host pada periode ini.' });
  body += docxParagraph('Peringkat Host · skor dashboard pada periode laporan', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Posisi', 'Host', 'Kategori', 'Skor', 'Tier', 'GMV', 'Durasi', 'Hadir', 'Poin pelanggaran', 'Poin terlambat'], hostRankingTable, { maxRows: 80, fontSize: 13, emptyText: 'Belum ada skor peringkat Host pada periode ini.' });
  body += docxParagraph('Rincian Ujroh Host · berdasarkan perhitungan harian pada dashboard', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Host', 'Kategori', 'Hari hadir', 'Durasi', 'Dasar', 'Shift', 'Transport', 'Lembur', 'Defisit menit', 'Total Ujroh'], payrollTable, { maxRows: 80, fontSize: 13, emptyText: 'Rincian Ujroh belum tersedia untuk periode ini.' });
  body += docxParagraph('Engagement dan kepatuhan absensi', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Host', 'Views', 'CTR', 'Tap Love', 'Share', 'Komentar', 'Watch', 'Kehadiran', 'Report'], hostQualityTable, { maxRows: 50, fontSize: 14, widths: [1200, 900, 700, 1100, 750, 1050, 850, 1150, 1250], emptyText: 'Belum ada data engagement host pada periode ini.' });
  body += docxImage('rId5', 'Ranking GMV host', 7.1, 2.45);
  body += docxParagraph('3. Operasional studio', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
  body += docxTable(['Studio', 'Aktual', 'Target', 'Gap', 'Utilisasi', 'Jadwal'], studioTable, { maxRows: 30, widths: [1500, 1400, 1500, 1400, 1400, 1800], emptyText: 'Belum ada realisasi studio pada periode ini.' });
  body += docxParagraph('4. Jadwal dan absensi', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
  body += docxParagraph('Jadwal terencana', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Tanggal', 'Host', 'Studio', 'Waktu', 'Durasi', 'Catatan'], scheduleTable, { maxRows: 100, fontSize: 14, widths: [900, 1400, 900, 1500, 800, 3500], emptyText: 'Belum ada jadwal pada periode ini.' });
  body += docxParagraph('Absensi dan realisasi sesi', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Tgl', 'Host', 'Studio', 'Status', 'Mulai', 'Selesai', 'Durasi', 'GMV', 'Order', 'Catatan'], pack.attendanceRows.map(row => [formatDateId(row.date, { day: '2-digit', month: 'short' }), row.host, row.studio, row.status, row.start ? new Date(row.start).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) : '-', row.end ? new Date(row.end).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) : '-', formatDuration(row.duration), formatCompactRupiah(row.gmv), formatNumber(row.orders), row.note || '-']), { maxRows: 100, fontSize: 14, widths: [650, 1100, 850, 800, 750, 850, 800, 900, 800, 1500], emptyText: 'Belum ada absensi dan realisasi sesi pada periode ini.' });
  body += docxParagraph('5. Detail report live canonical', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
  body += docxTable(['Tgl', 'Host', 'Studio', 'Akun', 'GMV', 'Order', 'Durasi', 'Bottleneck', 'CI / Perbaikan'], detailReportTable, { maxRows: 100, fontSize: 14, widths: [650, 950, 850, 900, 900, 650, 750, 1500, 1850], emptyText: 'Belum ada report canonical pada periode ini.' });
  body += docxParagraph('6. Program, kesehatan akun, dan dampak', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
  body += docxTable(['Tanggal', 'Program', 'Waktu', 'Platform', 'Akun', 'Syarat', 'Detail / dampak'], campaignTable, { maxRows: 80, emptyText: 'Belum ada campaign terjadwal pada periode ini.' });
  body += docxParagraph('Alokasi dan penyerapan stok Free', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Tanggal', 'Promo kalender', 'Gudang', 'Platform / channel', 'Item Free', 'Alokasi', 'Terserap', 'Sisa'], freeStockTable, { maxRows: 120, fontSize: 13, emptyText: 'Belum ada alokasi atau penyerapan stok Free pada periode ini.' });
  body += docxParagraph('Data platform dan akun live', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Platform', 'Akun', 'GMV', 'Order', 'Views', 'CTR', 'Durasi'], platformTable, { maxRows: 80, fontSize: 14, widths: [1100, 1900, 1200, 900, 1200, 800, 1900], emptyText: 'Belum ada data platform dan akun live pada periode ini.' });
  body += docxParagraph('Rekap platform per studio', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Studio', 'Platform', 'Akun', 'GMV', 'Order', 'CTR', 'Durasi'], studioPlatformTable, { maxRows: 80, fontSize: 13, emptyText: 'Data akun belum terhubung ke pemetaan studio.' });
  body += docxTable(['Tanggal', 'Akun', 'Rating', 'Buyer / Produk', 'Komentar', 'Tindak lanjut'], ratingTable, { maxRows: 80, emptyText: 'Belum ada rating atau komentar buyer pada periode ini.' });
  body += docxParagraph('7. Bottleneck dan continuous improvement', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
  body += docxTable(['Tanggal', 'Host', 'Studio', 'Bottleneck', 'Perbaikan'], issueTable, { maxRows: 80, emptyText: 'Belum ada bottleneck atau catatan continuous improvement pada periode ini.' });
  body += docxParagraph('Riwayat pelanggaran Host', 'Normal', { bold: true, color: '8C1823', size: 17, keepNext: true });
  body += docxTable(['Tanggal', 'Host', 'Kategori', 'Detail', 'Poin', 'PIC'], violationTable, { maxRows: 100, fontSize: 13, emptyText: 'Tidak ada pelanggaran tercatat pada periode ini.' });
  body += docxParagraph('8. Rekomendasi prioritas', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
  body += pack.recommendations.map((item, index) => docxParagraph(`${index + 1}. ${item}`, 'Normal', { size: 19 })).join('');
  if (pack.kind === 'imc') {
    body += docxParagraph('9. Rekap mingguan dalam bulan', 'Heading1', { bold: true, color: 'BF1020', size: 24, pageBreakBefore: true, keepNext: true });
    body += docxTable(['Week', 'Periode', 'GMV aktual', 'Target GMV', 'Gap', 'Pencapaian', 'Durasi', 'Target durasi', 'Gap durasi', 'Report'], pack.weeklyBreakdown.map(row => [`Week ${row.week}`, `${row.start}–${row.end}`, formatCompactRupiah(row.actualGmv), formatCompactRupiah(row.targetGmv), formatCompactRupiah(row.gapGmv), `${formatDecimal(row.achievement)}%`, formatDuration(row.actualDuration), formatDuration(row.targetDuration), formatDuration(row.gapDuration), formatNumber(row.reports)]), { maxRows: 10, fontSize: 14, widths: [650, 1300, 950, 950, 900, 900, 800, 950, 900, 700], emptyText: 'Belum ada rekap weekly pada bulan ini.' });
  }
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:color w:val="344054"/><w:sz w:val="19"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="110"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="180"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Eyebrow"><w:name w:val="Eyebrow"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="70"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="120"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr></w:style></w:styles>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${imageRels}</Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEscape(pack.kind === 'imc' ? 'Report IMC Ciomy' : `Report Week ${pack.week} Ciomy`)}</dc:title><dc:creator>Ciomy Live Operations</dc:creator><cp:lastModifiedBy>Ciomy Live Operations</cp:lastModifiedBy><dcterms:created xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="dcterms:W3CDTF">${xmlEscape(pack.generatedAt)}</dcterms:created></cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Ciomy Live Dashboard</Application><AppVersion>19.22</AppVersion></Properties>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>${media.map(item => `<Override PartName="/word/media/${item.name}" ContentType="image/svg+xml"/>`).join('')}</Types>`;
  const parts = { '[Content_Types].xml': types, '_rels/.rels': rels, 'word/document.xml': document, 'word/styles.xml': styles, 'word/_rels/document.xml.rels': docRels, 'docProps/core.xml': core, 'docProps/app.xml': app };
  media.forEach(item => { parts[`word/media/${item.name}`] = item.data; });
  return parts;
}

function pptTextShape(id, text, x, y, width, height, options = {}) {
  const fill = options.fill || 'FFFFFF';
  const color = options.color || '243047';
  const fontSize = integerValue(options.fontSize || 20) * PT_100;
  const bold = options.bold ? '<a:b/>' : '';
  const lines = String(text ?? '').split(/\r?\n/);
  const paragraphs = lines.map(line => `<a:p><a:pPr algn="${options.align || 'l'}"/><a:r><a:rPr lang="id-ID" sz="${fontSize}">${bold}<a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:rPr><a:t>${xmlEscape(line)}</a:t></a:r><a:endParaRPr lang="id-ID" sz="${fontSize}"/></a:p>`).join('');
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${integerValue(x)}" y="${integerValue(y)}"/><a:ext cx="${integerValue(width)}" cy="${integerValue(height)}"/></a:xfrm><a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${fill}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}

function pptImageShape(id, relId, name, x, y, width, height) {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEscape(name)}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${xmlEscape(relId)}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${integerValue(x)}" y="${integerValue(y)}"/><a:ext cx="${integerValue(width)}" cy="${integerValue(height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

function pptSlideXml(shapes, name = 'Ciomy Report') {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld name="${xmlEscape(name)}"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

function pptTheme() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Ciomy"><a:themeElements><a:clrScheme name="Ciomy"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="243047"/></a:dk2><a:lt2><a:srgbClr val="F7F8FA"/></a:lt2><a:accent1><a:srgbClr val="BF1020"/></a:accent1><a:accent2><a:srgbClr val="1F8A70"/></a:accent2><a:accent3><a:srgbClr val="F4A24C"/></a:accent3><a:accent4><a:srgbClr val="5D6B82"/></a:accent4><a:accent5><a:srgbClr val="D9E2F3"/></a:accent5><a:accent6><a:srgbClr val="E5B8BD"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Ciomy"><a:majorFont><a:latin typeface="Aptos Display"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/></a:minorFont></a:fontScheme><a:fmtScheme name="Ciomy"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln></a:lnStyleLst><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme></a:themeElements></a:theme>`;
}

function pptMaster() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld name="Master"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="1" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`;
}

function pptLayout() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
}

function pptSlideData(pack) {
  const charts = reportCharts(pack);
  const slideWidth = 12192000;
  const slideHeight = 6858000;
  const margin = 480000;
  const slides = [];
  const media = [];
  const addMedia = (key, svg) => { const name = `${key}.svg`; media.push({ name, data: Buffer.from(svg, 'utf8') }); return media.length - 1; };
  const title = pack.kind === 'imc' ? 'Report IMC · Bulanan Terintegrasi' : `Report Week ${pack.week}`;
  const subtitle = `${pack.periodLabel} · ${formatDateId(pack.generatedAt, { day: '2-digit', month: 'long', year: 'numeric' })}`;
  slides.push({ name: 'Executive Summary', shapes: [
    pptTextShape(2, 'CIOMY LIVE OPERATIONS', margin, 360000, slideWidth - margin * 2, 360000, { fill: 'BF1020', color: 'FFFFFF', fontSize: 15, bold: true }),
    pptTextShape(3, title, margin, 920000, slideWidth - margin * 2, 700000, { fill: 'F7F8FA', color: '243047', fontSize: 31, bold: true }),
    pptTextShape(4, subtitle, margin, 1640000, slideWidth - margin * 2, 360000, { fill: 'F7F8FA', color: '667085', fontSize: 16 }),
    pptTextShape(5, `◆ GMV aktual\n${formatRupiah(pack.headline.actualGmv)}\n${formatDecimal(pack.headline.achievementGmv)}% tercapai`, margin, 2500000, 2700000, 1300000, { fill: 'FDEBEC', color: '8C1823', fontSize: 20, bold: true }),
    pptTextShape(6, `↗ Gap GMV\n${formatRupiah(pack.headline.gapGmv)}\nTarget ${formatRupiah(pack.headline.targetGmv)}`, 3370000, 2500000, 2700000, 1300000, { fill: 'FFF3E0', color: '8A5812', fontSize: 20, bold: true }),
    pptTextShape(7, `◷ Durasi live\n${formatDuration(pack.headline.actualDuration)}\n${formatDecimal(pack.headline.achievementDuration)}% tercapai`, 6190000, 2500000, 2700000, 1300000, { fill: 'E7F6F0', color: '176B57', fontSize: 20, bold: true }),
    pptTextShape(8, `▣ Pesanan\n${formatNumber(pack.headline.orders)}\n${formatNumber(pack.headline.reports)} report canonical`, 9010000, 2500000, 2700000, 1300000, { fill: 'EAF0FA', color: '2F4C7D', fontSize: 20, bold: true }),
    pptTextShape(9, 'Sumber angka: report canonical server. Target GMV dan target durasi dipisahkan; gap tidak disembunyikan.', margin, 5150000, slideWidth - margin * 2, 520000, { fill: 'FFFFFF', color: '667085', fontSize: 15 })
  ]});
  const gmvMedia = addMedia('gmv', charts.gmv);
  slides.push({ name: 'GMV Trend', shapes: [pptTextShape(10, 'GMV · Aktual vs Target Efektif', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptImageShape(11, 'IMAGE_1', 'GMV chart', margin, 980000, 11340000, 4300000), pptTextShape(12, `Pencapaian ${formatDecimal(pack.headline.achievementGmv)}% · gap ${formatRupiah(pack.headline.gapGmv)}`, margin, 5660000, slideWidth - margin * 2, 380000, { fill: 'FDEBEC', color: '8C1823', fontSize: 16, bold: true })], images: [{ index: gmvMedia, placeholder: 'IMAGE_1' }] });
  const durationMedia = addMedia('duration', charts.duration);
  slides.push({ name: 'Studio Utilisation', shapes: [pptTextShape(20, 'Durasi Live · Kapasitas Studio', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptImageShape(21, 'IMAGE_2', 'Duration chart', margin, 980000, 7000000, 4300000), pptTextShape(22, pack.studioRows.map(row => `${row.studio}: ${formatDuration(row.actualDuration)} / ${formatDuration(row.targetDuration)} · gap ${formatDuration(row.gapDuration)}`).join('\n') || 'Belum ada data studio pada periode ini.', 7700000, 1150000, 4100000, 3000000, { fill: 'E7F6F0', color: '176B57', fontSize: 16, bold: true }), pptTextShape(23, `Kepatuhan absensi ${formatDecimal(pack.headline.attendanceCompliance)}%`, 7700000, 4550000, 4100000, 650000, { fill: 'FFF3E0', color: '8A5812', fontSize: 16, bold: true })], images: [{ index: durationMedia, placeholder: 'IMAGE_2' }] });
  const hostMedia = addMedia('hosts', charts.hosts);
  const hostText = pack.analysis.topHosts.map(row => `${row.rank || '•'}. ${row.host} · ${formatRupiah(row.actualGmv)} · ${formatDecimal(row.gmvAchievement)}% GMV · gap ${formatRupiah(row.gapGmv)}\n   ${formatDuration(row.actualDuration)} live · ${formatNumber(row.orders)} order · views ${formatNumber(row.viewers)} · CTR ${formatDecimal(row.ctr)}% · hadir ${formatDecimal(row.attendanceRate)}%`).join('\n') || 'Belum ada data host pada periode ini.';
  slides.push({ name: 'Host Performance', shapes: [pptTextShape(30, 'Performa Host · Gap & Pencapaian', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptImageShape(31, 'IMAGE_3', 'Host chart', margin, 980000, 6200000, 4200000), pptTextShape(32, hostText, 7000000, 1080000, 4900000, 3950000, { fill: 'FFFFFF', color: '344054', fontSize: 15 }), pptTextShape(33, 'GMV, target durasi, pesanan, viewers, CTR, tap love, dan kehadiran mengikuti baris report canonical.', margin, 5550000, slideWidth - margin * 2, 350000, { fill: 'EAF0FA', color: '2F4C7D', fontSize: 14 })], images: [{ index: hostMedia, placeholder: 'IMAGE_3' }] });
  const rankingText = pack.hostRankingRows.slice(0, 10).map(row => `#${row.rankPosition} · ${row.host} · ${formatDecimal(row.score)} poin · ${row.tier}\n   GMV ${formatCompactRupiah(row.gmv)} · ${formatDuration(row.durationMinutes)} · hadir ${formatDecimal(row.attendanceRate)}% · penalti ${formatNumber(row.violationPenalty + row.lateLivePenalty)}`).join('\n') || 'Belum ada skor peringkat Host untuk periode ini.';
  slides.push({ name: 'Host Ranking', shapes: [pptTextShape(35, 'Peringkat Host · Skor Kinerja', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptTextShape(36, `🏆 PERINGKAT MENGIKUTI HALAMAN HOST\n${rankingText}`, margin, 1200000, 7200000, 4100000, { fill: 'FFF8E8', color: '75520A', fontSize: 17 }), pptTextShape(37, 'Skor dihitung dari target dan metrik performa, kehadiran, pelanggaran, keterlambatan, dukungan, serta penilaian PIC sesuai data yang tersedia.', 8000000, 1500000, 3800000, 3200000, { fill: 'EAF0FA', color: '2F4C7D', fontSize: 19, bold: true })] });
  const operationsText = [
    `Jadwal tercatat: ${formatNumber(pack.headline.schedules)} sesi`,
    `Campaign: ${formatNumber(pack.headline.campaigns)} program`,
    `Report dengan evaluasi: ${formatNumber(pack.issueRows.length)} baris`,
    `Ujroh host: ${formatRupiah(pack.headline.payroll)} · Pelanggaran: ${formatNumber(pack.headline.violations)}`,
    `Free terserap: ${formatNumber(pack.headline.freeStockAbsorbed)} pcs`,
    ...pack.recommendations.slice(0, 3).map(item => `• ${item}`)
  ].join('\n');
  slides.push({ name: 'Operations & Action', shapes: [pptTextShape(40, pack.kind === 'imc' ? 'IMC · Program, Risiko & Action Plan' : 'Operasional · Program, Risiko & Action Plan', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptTextShape(41, operationsText, margin, 1250000, slideWidth - margin * 2, 2800000, { fill: 'FFFFFF', color: '344054', fontSize: 18 }), pptTextShape(42, pack.campaigns.slice(0, 5).map(row => `${row.date} · ${row.title} · ${row.platform} · ${row.details}`).join('\n') || 'Belum ada campaign terjadwal pada periode ini.', margin, 4350000, slideWidth - margin * 2, 1150000, { fill: 'FFF3E0', color: '8A5812', fontSize: 14 })] });
  if (pack.kind === 'imc') {
    const weeklyText = pack.weeklyBreakdown.map(row => `Week ${row.week} · ${formatDateId(row.start, { day: '2-digit', month: 'short' })}–${formatDateId(row.end, { day: '2-digit', month: 'short' })} · GMV ${formatCompactRupiah(row.actualGmv)} / ${formatCompactRupiah(row.targetGmv)} · ${formatDecimal(row.achievement)}% · durasi ${formatDuration(row.actualDuration)} / ${formatDuration(row.targetDuration)} · gap ${formatDuration(row.gapDuration)}`).join('\n');
    slides.push({ name: 'Monthly Breakdown', shapes: [pptTextShape(50, 'IMC · Rekap Weekly & Platform', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptTextShape(51, weeklyText || 'Belum ada rekap weekly.', margin, 1200000, 5500000, 3600000, { fill: 'FDEBEC', color: '8C1823', fontSize: 14, bold: true }), pptTextShape(52, pack.platformRows.map(row => `${row.platform} · ${row.account} · ${formatRupiah(row.gmv)} · ${formatNumber(row.orders)} order · CTR ${formatDecimal(row.ctr)}%`).join('\n') || 'Belum ada upload data platform pada bulan ini.', 6250000, 1200000, 5600000, 3400000, { fill: 'EAF0FA', color: '2F4C7D', fontSize: 16 }), pptTextShape(53, 'IMC menggabungkan GMV, durasi, studio, campaign, platform, evaluasi host, dan action plan tanpa mengulang sumber yang sama.', margin, 5200000, slideWidth - margin * 2, 500000, { fill: 'E7F6F0', color: '176B57', fontSize: 15, bold: true })] });
  }
  const payrollText = pack.payroll.slice(0, 8).map((row, index) => `${index + 1}. ${row.host} · ${formatRupiah(row.totalAmount)} · ${formatDuration(row.actualMinutes)}`).join('\n') || 'Rincian Ujroh belum tersedia.';
  const stockText = pack.freeStock.slice(0, 8).map(row => `${row.date} · ${row.warehouse} · ${row.item} · ${formatNumber(row.absorbed)} / ${row.allocated == null ? 'alokasi tidak tercatat' : formatNumber(row.allocated)} pcs`).join('\n') || 'Belum ada data alokasi atau penyerapan stok Free.';
  const violationText = pack.violations.slice(0, 4).map(row => `${row.date} · ${row.host} · ${row.category} · ${formatNumber(row.points)} poin`).join('\n') || 'Tidak ada pelanggaran tercatat.';
  slides.push({ name: 'Host Pay & Free Stock', shapes: [pptTextShape(60, 'Ujroh Host · Promo Free · Pelanggaran', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptTextShape(61, `UJROH PER HOST\n${payrollText}`, margin, 1200000, 5600000, 3350000, { fill: 'E7F6F0', color: '176B57', fontSize: 15 }), pptTextShape(62, `ALOKASI & PENYERAPAN FREE\n${stockText}`, 6200000, 1200000, 5600000, 3350000, { fill: 'FFF3E0', color: '8A5812', fontSize: 15 }), pptTextShape(63, `RIWAYAT PELANGGARAN · ${formatNumber(pack.violations.length)} catatan\n${violationText}`, margin, 4750000, slideWidth - margin * 2, 1150000, { fill: 'FDEBEC', color: '8C1823', fontSize: 14 })] });
  const platformText = pack.platformRows.slice(0, 10).map(row => `${row.platform} · ${row.account} · ${formatRupiah(row.gmv)} · ${formatNumber(row.orders)} order · CTR ${formatDecimal(row.ctr)}% · ${formatDuration(row.duration)}`).join('\n') || 'Belum ada data platform untuk tanggal pada minggu ini.';
  const studioPlatformText = pack.studioPlatformRows.slice(0, 10).map(row => `${row.studio} · ${row.platform} · ${formatRupiah(row.gmv)} · ${formatNumber(row.orders)} order · ${formatDuration(row.duration)}`).join('\n') || 'Belum ada durasi platform yang terpetakan ke studio.';
  slides.push({ name: 'Platform & Studio Totals', shapes: [pptTextShape(70, 'Platform · GMV · CTR · Durasi per Studio', margin, 360000, slideWidth - margin * 2, 500000, { fill: 'F7F8FA', color: '243047', fontSize: 26, bold: true }), pptTextShape(71, `PERFORMA PLATFORM & AKUN\n${platformText}`, margin, 1200000, 5600000, 3800000, { fill: 'EAF0FA', color: '2F4C7D', fontSize: 14 }), pptTextShape(72, `TOTAL PLATFORM PER STUDIO\n${studioPlatformText}`, 6200000, 1200000, 5600000, 3800000, { fill: 'E7F6F0', color: '176B57', fontSize: 14 }), pptTextShape(73, 'Sumber platform: impor harian jika report mingguan; rekap penuh bulan untuk IMC.', margin, 5350000, slideWidth - margin * 2, 500000, { fill: 'FFFFFF', color: '667085', fontSize: 14 })] });
  return { slides, media };
}

function pptxParts(pack) {
  const slideData = pptSlideData(pack);
  const slideCount = slideData.slides.length;
  const slideParts = {};
  const slideRels = {};
  const mediaParts = {};
  let mediaCursor = 0;
  slideData.slides.forEach((slide, slideIndex) => {
    const images = slide.images || [];
    let shapes = slide.shapes.map(shape => {
      let current = shape;
      for (const image of images) {
        if (current.includes(image.placeholder)) current = current.replace(image.placeholder, `rId${image.index + 2}`);
      }
      return current;
    });
    const rels = ['<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'];
    images.forEach(image => {
      const media = slideData.media[image.index];
      const relId = `rId${image.index + 2}`;
      rels.push(`<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${media.name}"/>`);
      mediaParts[`ppt/media/${media.name}`] = media.data;
      mediaCursor += 1;
    });
    slideParts[`ppt/slides/slide${slideIndex + 1}.xml`] = pptSlideXml(shapes, slide.name);
    slideRels[`ppt/slides/_rels/slide${slideIndex + 1}.xml.rels`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`;
  });
  const slideIds = slideData.slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 2}"/>`).join('');
  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slideIds}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle><a:defPPr/><a:lvl1pPr marL="0" algn="l"><a:defRPr lang="id-ID" sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`;
  const presentationRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slideData.slides.map((_, index) => `<Relationship Id="rId${index + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`).join('')}<Relationship Id="rId${slideCount + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/><Relationship Id="rId${slideCount + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/><Relationship Id="rId${slideCount + 4}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/></Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEscape(pack.kind === 'imc' ? 'Report IMC Ciomy' : `Report Week ${pack.week} Ciomy`)}</dc:title><dc:creator>Ciomy Live Operations</dc:creator><cp:lastModifiedBy>Ciomy Live Operations</cp:lastModifiedBy></cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Ciomy Live Dashboard</Application><Slides>${slideCount}</Slides><AppVersion>19.22</AppVersion></Properties>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/><Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/><Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>${slideData.slides.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('')}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  return { '[Content_Types].xml': types, '_rels/.rels': rootRels, 'ppt/presentation.xml': presentation, 'ppt/_rels/presentation.xml.rels': presentationRels, 'ppt/slideMasters/slideMaster1.xml': pptMaster(), 'ppt/slideMasters/_rels/slideMaster1.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>', 'ppt/slideLayouts/slideLayout1.xml': pptLayout(), 'ppt/slideLayouts/_rels/slideLayout1.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>', 'ppt/theme/theme1.xml': pptTheme(), 'ppt/presProps.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>', 'ppt/viewProps.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:normalViewPr><p:restoredLeft sz="15620" autoAdjust="0"/><p:restoredTop sz="9460" autoAdjust="0"/></p:normalViewPr><p:slideViewPr><p:cSldView/></p:slideViewPr></p:viewPr>', 'docProps/core.xml': core, 'docProps/app.xml': app, ...slideParts, ...slideRels, ...mediaParts };
}

function crc32(buffer) {
  let crc = 0xFFFFFFFF;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function zipStore(parts) {
  const entries = [];
  let offset = 0;
  for (const [name, value] of Object.entries(parts)) {
    const filename = Buffer.from(String(name), 'utf8');
    const data = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    const checksum = crc32(data);
    const local = Buffer.alloc(30 + filename.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    local.writeUInt16LE(0, 28);
    filename.copy(local, 30);
    entries.push({ name: filename, data, local, checksum, offset });
    offset += local.length + data.length;
  }
  const central = entries.map(entry => {
    const record = Buffer.alloc(46 + entry.name.length);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0, 8);
    record.writeUInt16LE(0, 10);
    record.writeUInt16LE(0, 12);
    record.writeUInt16LE(0, 14);
    record.writeUInt32LE(entry.checksum, 16);
    record.writeUInt32LE(entry.data.length, 20);
    record.writeUInt32LE(entry.data.length, 24);
    record.writeUInt16LE(entry.name.length, 28);
    record.writeUInt16LE(0, 30);
    record.writeUInt16LE(0, 32);
    record.writeUInt16LE(0, 34);
    record.writeUInt16LE(0, 36);
    record.writeUInt32LE(0, 38);
    record.writeUInt32LE(entry.offset, 42);
    entry.name.copy(record, 46);
    return record;
  });
  const centralSize = central.reduce((sum, item) => sum + item.length, 0);
  const centralOffset = offset;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat(entries.flatMap(entry => [entry.local, entry.data]).concat(central).concat(end));
}

function sanitizeSheetName(value, used = new Set()) {
  const base = String(value || 'Sheet').replace(/[\\/:?*\[\]]/g, ' ').trim().slice(0, 31) || 'Sheet';
  let name = base;
  let index = 2;
  while (used.has(name.toLowerCase())) name = `${base.slice(0, 28)} ${index++}`.slice(0, 31);
  used.add(name.toLowerCase());
  return name;
}

function xlsxCell(value, header = false) {
  if (typeof value === 'number' && Number.isFinite(value)) return `<c${header ? ' s="1"' : ''}><v>${String(value)}</v></c>`;
  return `<c t="inlineStr"${header ? ' s="1"' : ''}><is><t xml:space="preserve">${xmlEscape(textValue(value))}</t></is></c>`;
}

function xlsxSheetXml(dataset) {
  const rows = [dataset.headers || [], ...(dataset.rows || [])];
  const rowXml = rows.map((row, index) => `<row r="${index + 1}">${(Array.isArray(row) ? row : [row]).map(value => xlsxCell(value, index === 0)).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetData>${rowXml}</sheetData><autoFilter ref="A1:${String.fromCharCode(64 + Math.min(26, Math.max(1, (dataset.headers || []).length)))}${Math.max(1, rows.length)}"/></worksheet>`;
}

function buildXlsxWorkbook(datasets) {
  const used = new Set();
  const entries = datasets.map(dataset => ({ ...dataset, sheetName: sanitizeSheetName(dataset.name, used) }));
  const sheetXml = {};
  entries.forEach((dataset, index) => { sheetXml[`xl/worksheets/sheet${index + 1}.xml`] = xlsxSheetXml(dataset); });
  const sheets = entries.map((dataset, index) => `<sheet name="${xmlEscape(dataset.sheetName)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('');
  const rels = entries.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('');
  const contentTypes = entries.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets}</sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}<Relationship Id="rId${entries.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Aptos"/></font><font><b/><sz val="10"/><name val="Aptos"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDEBEC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`;
  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${contentTypes}</Types>`;
  return zipStore({ '[Content_Types].xml': types, '_rels/.rels': rootRels, 'xl/workbook.xml': workbook, 'xl/_rels/workbook.xml.rels': workbookRels, 'xl/styles.xml': styles, ...sheetXml });
}

function collectImages(value, currentPath = '$', output = []) {
  const imageMatch = typeof value === 'string' ? value.match(/^data:(image\/[^;]+);base64,/i) : null;
  if (imageMatch) {
    const comma = value.indexOf(',');
    const payload = comma >= 0 ? value.slice(comma + 1).replace(/\s+/g, '') : '';
    output.push({ key: `image-${output.length + 1}`, path: currentPath, mime: imageMatch[1].toLowerCase(), bytes: Math.floor(payload.length * 3 / 4), payload });
    return output;
  }
  if (Array.isArray(value)) value.forEach((item, index) => collectImages(item, `${currentPath}[${index}]`, output));
  else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => collectImages(item, `${currentPath}.${key}`, output));
  return output;
}

function chunkRows(label, value, chunkSize = 24000) {
  const text = textValue(value);
  if (!text) return [[label, 1, '']];
  const rows = [];
  for (let offset = 0; offset < text.length; offset += chunkSize) rows.push([label, rows.length + 1, text.slice(offset, offset + chunkSize)]);
  return rows;
}

function buildDatabaseBackupWorkbook(state) {
  const images = collectImages(state);
  const topLevel = Object.entries(state || {});
  const datasets = [{ name: 'README', headers: ['Item', 'Nilai'], rows: [
    ['Jenis file', 'Backup database Ciomy Live Dashboard'],
    ['Dibuat', new Date().toISOString()],
    ['Catatan', 'Sheet Database JSON berisi state lengkap. Sheet Image Assets menyimpan setiap foto sebagai potongan base64 agar dapat dipulihkan tanpa kehilangan data.'],
    ['Keamanan', 'File ini memuat data operasional dan credential yang tersimpan di state. Simpan di lokasi aman.'],
    ['Jumlah gambar', images.length]
  ] }];
  datasets.push({ name: 'Database JSON', headers: ['Top-level key', 'Chunk', 'JSON / value'], rows: topLevel.flatMap(([key, value]) => chunkRows(key, value)) });
  datasets.push({ name: 'Image Assets', headers: ['Image key', 'Path data', 'MIME', 'Bytes', 'Chunk', 'Base64 data'], rows: images.flatMap(image => chunkRows(image.key, image.payload, 24000).map(row => [image.key, image.path, image.mime, image.bytes, row[1], row[2]])) });
  for (const [key, value] of topLevel) {
    if (Array.isArray(value)) datasets.push({ name: key, headers: ['Index', 'ID', 'Tanggal / Bulan', 'Nama / Label', 'Record JSON'], rows: value.flatMap((item, index) => {
      const id = item && typeof item === 'object' ? item.id || item.hostId || item.accountId || item.name || '' : '';
      const date = item && typeof item === 'object' ? item.date || item.month || item.createdAt || '' : '';
      const name = item && typeof item === 'object' ? item.name || item.hostName || item.accountName || item.title || '' : '';
      return chunkRows(`${index}`, item, 24000).map(row => [index, id, date, name, row[2]]);
    }) });
    else if (value && typeof value === 'object') datasets.push({ name: key, headers: ['Path', 'Chunk', 'Value'], rows: chunkRows(key, value).map(row => [key, row[1], row[2]]) });
  }
  return buildXlsxWorkbook(datasets);
}

function buildViolationHistoryDocx({ rows = [], start = '', end = '', generatedAt = new Date().toISOString() } = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const totalPoints = safeRows.reduce((sum, row) => sum + Math.max(0, numberValue(row?.points)), 0);
  const periodLabel = start && end ? `${start} sampai ${end}` : 'Semua data';
  const tableRows = safeRows.map((row, index) => [
    index + 1,
    formatDateId(row?.date, { day: '2-digit', month: 'short', year: 'numeric' }),
    row?.source || '-',
    row?.host || '-',
    row?.account || '-',
    row?.category || '-',
    numberValue(row?.points).toFixed(1).replace('.0', ''),
    row?.detail || '-',
    row?.action || '-',
    row?.evidenceFileName || (row?.evidenceImage ? 'Bukti foto tersimpan' : 'Tidak ada')
  ]);
  let body = '';
  body += docxParagraph('CIOMY LIVE OPERATIONS', 'Eyebrow', { bold: true, color: 'BF1020', size: 17 });
  body += docxParagraph('Riwayat Pelanggaran Streaming Host', 'Title', { bold: true, color: '202B3C', size: 32 });
  body += docxParagraph(`Periode ${periodLabel} · dibuat ${formatDateId(generatedAt, { day: '2-digit', month: 'long', year: 'numeric' })}. Dokumen ini memakai data canonical dari input PIC dan dapat digunakan sebagai dasar evaluasi performa Host.`, 'Subtitle', { color: '667085', size: 17 });
  body += docxTable(['Ringkasan', 'Nilai', 'Ringkasan', 'Nilai'], [
    ['Total catatan', safeRows.length, 'Total potongan performa', totalPoints.toFixed(1).replace('.0', '')],
    ['Periode mulai', start || 'Semua data', 'Periode selesai', end || 'Semua data']
  ], { widths: [2200, 2100, 2500, 2200], maxRows: 8 });
  body += docxParagraph('Detail riwayat', 'Heading1', { bold: true, color: 'BF1020', size: 24, keepNext: true });
  body += docxTable(['No', 'Tanggal', 'Sumber', 'Host', 'Akun Live', 'Jenis Pelanggaran', 'Potongan', 'Detail', 'Tindakan', 'Bukti'], tableRows, {
    maxRows: 1000,
    fontSize: 12,
    headerSize: 14,
    widths: [420, 800, 950, 1000, 1000, 1200, 650, 1800, 1300, 1250],
    emptyText: 'Tidak ada riwayat pelanggaran pada periode ini.'
  });
  body += docxParagraph('Catatan', 'Heading1', { bold: true, color: 'BF1020', size: 22, pageBreakBefore: true, keepNext: true });
  body += docxParagraph('Potongan performa pada dokumen ini sudah terhubung ke mesin penilaian Host. Perubahan, koreksi, dan penghapusan dari halaman PIC akan memperbarui skor Host serta halaman SPV / Manager secara realtime.', 'Normal', { size: 17 });
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos"/><w:color w:val="344054"/><w:sz w:val="19"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="110"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="180"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Eyebrow"><w:name w:val="Eyebrow"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="70"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="120"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr></w:style></w:styles>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Riwayat Pelanggaran Streaming Host Ciomy</dc:title><dc:creator>Ciomy Live Operations</dc:creator><cp:lastModifiedBy>Ciomy Live Operations</cp:lastModifiedBy><dcterms:created xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="dcterms:W3CDTF">${xmlEscape(generatedAt)}</dcterms:created></cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Ciomy Live Dashboard</Application><AppVersion>19.36</AppVersion></Properties>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  return zipStore({ '[Content_Types].xml': types, '_rels/.rels': rels, 'word/document.xml': document, 'word/styles.xml': styles, 'word/_rels/document.xml.rels': docRels, 'docProps/core.xml': core, 'docProps/app.xml': app });
}

function buildViolationHistoryWorkbook({ rows = [], start = '', end = '', accountLabel = 'Semua akun', generatedAt = new Date().toISOString() } = {}) {
  const safeRows = (Array.isArray(rows) ? rows : []).map(row => [
    row?.dateTime || row?.date || '', row?.account || '', row?.platform || '', row?.studio || '', row?.host || '', row?.recordStatus || 'Aktif',
    row?.category || '', row?.appealStatus || '', row?.appealNarrative || '', row?.detail || '', row?.decisionNote || row?.action || '',
    row?.accountPointBefore ?? '', row?.accountPointAfter ?? '', row?.accountPointDelta ?? '',
    row?.hostPenaltyBefore ?? '', row?.hostPenaltyAfter ?? row?.hostPenaltyPoints ?? '',
    row?.hostPenaltyStatus || '', row?.evidenceFileName || (row?.evidenceImage ? 'Bukti foto tersimpan' : 'Tidak ada'),
    row?.actor || '', row?.updatedAt || ''
  ]);
  const auditRows = (Array.isArray(rows) ? rows : []).flatMap(row => (Array.isArray(row?.auditHistory) ? row.auditHistory : []).map(entry => [
    row?.dateTime || row?.date || '', row?.account || '', row?.platform || '', row?.host || '', row?.recordStatus || 'Aktif', entry?.at || '', entry?.actor || row?.actor || '',
    entry?.action || '', entry?.appealStatus || row?.appealStatus || '', entry?.accountPointBefore ?? '', entry?.accountPointAfter ?? '', entry?.accountPointDelta ?? '',
    entry?.hostPenaltyBefore ?? '', entry?.hostPenaltyAfter ?? '', entry?.note || ''
  ]));
  return buildXlsxWorkbook([
    { name: 'Ringkasan', headers: ['Informasi', 'Nilai'], rows: [
      ['Laporan', 'Riwayat Pelanggaran Akun Live Ciomy'],
      ['Akun', accountLabel], ['Tanggal mulai', start], ['Tanggal akhir', end],
      ['Jumlah catatan', safeRows.length], ['Dibuat', generatedAt]
    ] },
    { name: 'Riwayat Pelanggaran', headers: [
      'Waktu', 'Akun Live', 'Platform', 'Studio', 'Host', 'Status Catatan', 'Jenis Pelanggaran / Alasan', 'Status Banding', 'Narasi Banding', 'Detail Kejadian', 'Catatan PIC',
      'Poin Akun Sebelum', 'Poin Akun Sesudah', 'Perubahan Poin Akun', 'Bobot Host Sebelum', 'Bobot Host Sesudah', 'Status Sinkronisasi Host', 'Bukti', 'PIC', 'Terakhir Diperbarui'
    ], rows: safeRows },
    { name: 'Audit', headers: [
      'Waktu Catatan', 'Akun Live', 'Platform', 'Host', 'Status Catatan', 'Waktu Audit', 'PIC', 'Aksi', 'Status Banding', 'Poin Akun Sebelum', 'Poin Akun Sesudah', 'Perubahan Poin Akun', 'Bobot Host Sebelum', 'Bobot Host Sesudah', 'Catatan Audit'
    ], rows: auditRows }
  ]);
}

function buildReportArtifact(state, options = {}) {
  const pack = buildReportPack(state, options);
  if (String(options.format || '').toLowerCase() === 'pptx') return { buffer: zipStore(pptxParts(pack)), pack, extension: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
  return { buffer: zipStore(docxReportParts(pack)), pack, extension: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
}

module.exports = { buildReportPack, buildReportArtifact, buildDatabaseBackupWorkbook, buildViolationHistoryDocx, buildViolationHistoryWorkbook, zipStore };
