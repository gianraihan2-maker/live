(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CiomyAnalytics = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  const number = value => Math.max(0, Number(value) || 0);
  const validDate = value => DATE_RE.test(String(value || ''));
  const dateAtNoon = value => new Date(`${value}T12:00:00Z`);
  const dateKey = value => {
    const raw = String(value || '');
    if (validDate(raw)) return raw;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return date.toISOString().slice(0, 10);
  };
  const shiftDate = (value, delta) => {
    const source = dateKey(value);
    if (!source) return '';
    const date = dateAtNoon(source);
    date.setUTCDate(date.getUTCDate() + Number(delta || 0));
    return date.toISOString().slice(0, 10);
  };
  const monthDates = month => {
    const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
    if (!match) return [];
    const total = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
    return Array.from({ length: total }, (_, index) => `${match[1]}-${match[2]}-${String(index + 1).padStart(2, '0')}`);
  };
  const mondayOf = value => {
    const source = dateKey(value);
    if (!source) return '';
    const day = dateAtNoon(source).getUTCDay() || 7;
    return shiftDate(source, -(day - 1));
  };

  const periodDates = (period = 'day', anchorDate) => {
    const anchor = dateKey(anchorDate) || new Date().toISOString().slice(0, 10);
    if (period === 'week') {
      const monday = mondayOf(anchor);
      return Array.from({ length: 7 }, (_, index) => shiftDate(monday, index));
    }
    if (period === 'month') return monthDates(anchor.slice(0, 7));
    return [anchor];
  };

  const previousPeriodAnchor = (period = 'day', anchorDate) => {
    const anchor = dateKey(anchorDate) || new Date().toISOString().slice(0, 10);
    if (period === 'week') return shiftDate(anchor, -7);
    if (period === 'month') {
      const source = dateAtNoon(anchor);
      const day = source.getUTCDate();
      const previousMonth = new Date(Date.UTC(source.getUTCFullYear(), source.getUTCMonth(), 0));
      const total = new Date(Date.UTC(previousMonth.getUTCFullYear(), previousMonth.getUTCMonth() + 1, 0)).getUTCDate();
      previousMonth.setUTCDate(Math.min(day, total));
      return previousMonth.toISOString().slice(0, 10);
    }
    return shiftDate(anchor, -1);
  };

  const periodName = period => period === 'week' ? 'Minggu' : period === 'month' ? 'Bulan' : 'Hari';
  const periodLabel = (period, anchorDate) => {
    const dates = periodDates(period, anchorDate);
    if (!dates.length) return '-';
    if (period === 'month') return `${dates[0].slice(0, 7)}`;
    if (period === 'week') return `${dates[0]} – ${dates[dates.length - 1]}`;
    return dates[0];
  };

  const reportIdentity = report => {
    const requestId = String(report?.reportRequestId || report?.clientSubmissionId || '').trim();
    if (requestId) return `request:${requestId}`;
    const id = String(report?.id || '').trim();
    return id ? `id:${id}` : '';
  };

  const reportTimestamp = report => {
    const values = [report?.correctedAt, report?.updatedAt, report?.createdAt, report?.segmentEndedAt, report?.segmentStartedAt];
    return values.reduce((latest, value) => {
      const timestamp = new Date(value || 0).getTime();
      return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
    }, 0);
  };

  /*
     One report is one submitted live segment. Realtime retries can deliver the
     same report more than once, so every consumer uses this stable-id merge
     before adding values. Reports without an id are retained rather than
     guessed together, because two legacy rows may legitimately share a date.
  */
  const dedupeReports = records => {
    const output = [];
    const positions = new Map();
    for (const record of Array.isArray(records) ? records : []) {
      if (!record || typeof record !== 'object') continue;
      const key = reportIdentity(record);
      if (!key) {
        output.push(record);
        continue;
      }
      const position = positions.get(key);
      if (position === undefined) {
        positions.set(key, output.length);
        output.push(record);
        continue;
      }
      const previous = output[position];
      output[position] = reportTimestamp(record) >= reportTimestamp(previous)
        ? { ...previous, ...record }
        : { ...record, ...previous };
    }
    return output;
  };

  const aggregateRecords = (records, dates) => {
    const selected = dates ? new Set(dates.map(dateKey).filter(Boolean)) : null;
    const rows = (Array.isArray(records) ? records : []).filter(row => {
      const date = dateKey(row?.date);
      return date && (!selected || selected.has(date));
    });
    let ctrWeighted = 0;
    let ctrWeight = 0;
    let ctrSum = 0;
    let ctrCount = 0;
    let watchSum = 0;
    let watchCount = 0;
    rows.forEach(row => {
      const views = number(row.views);
      const ctr = Number(row.ctr);
      if (Number.isFinite(ctr)) {
        ctrSum += ctr;
        ctrCount += 1;
        if (views > 0) {
          ctrWeighted += ctr * views;
          ctrWeight += views;
        }
      }
      const watch = Number(row.watchSeconds);
      if (Number.isFinite(watch) && watch >= 0) {
        watchSum += watch;
        watchCount += 1;
      }
    });
    return {
      records: rows.length,
      gmv: rows.reduce((sum, row) => sum + number(row.gmv), 0),
      targetGmv: rows.reduce((sum, row) => sum + number(row.targetGmv), 0),
      durationMinutes: rows.reduce((sum, row) => sum + number(row.durationMinutes), 0),
      targetMinutes: rows.reduce((sum, row) => sum + number(row.targetMinutes), 0),
      orders: rows.reduce((sum, row) => sum + Math.floor(number(row.orders)), 0),
      views: rows.reduce((sum, row) => sum + number(row.views), 0),
      ctr: ctrWeight > 0 ? ctrWeighted / ctrWeight : (ctrCount ? ctrSum / ctrCount : 0),
      tapLove: rows.reduce((sum, row) => sum + number(row.tapLove), 0),
      watchSeconds: watchCount ? watchSum / watchCount : 0,
      shares: rows.reduce((sum, row) => sum + number(row.shares), 0),
      comments: rows.reduce((sum, row) => sum + number(row.comments), 0),
      uniqueHosts: new Set(rows.map(row => String(row.hostId || '')).filter(Boolean)).size,
      uniqueStudios: new Set(rows.map(row => String(row.studio || '')).filter(Boolean)).size
    };
  };

  /*
     Realtime period roll-up.

     A report is the source of actual values, while target entries are the
     source of the plan for each operational date.  The old callers passed
     only report rows to aggregateRecords(), which meant a week/month target
     silently shrank to the dates that already had a report.  Keeping this
     merge in the shared engine makes day/week/month use the same rule in
     every workspace:

       actuals = canonical report rows
       targets = eligible target entries up to the period as-of date

     The function deliberately does not manufacture report rows.  `records`
     and all actual metrics still describe only submitted reports; only the
     target totals are rolled up from the target series.
  */
  const aggregatePeriod = (records, targetEntries = []) => {
    const actual = aggregateRecords(records);
    const entries = Array.isArray(targetEntries) ? targetEntries : [];
    const targetGmv = entries.reduce((sum, row) => {
      if (row?.eligible === false) return sum;
      return sum + number(row?.effectiveGmvTarget ?? row?.targetGmv);
    }, 0);
    const targetMinutes = entries.reduce((sum, row) => {
      if (row?.eligible === false) return sum;
      return sum + number(row?.effectiveDurationTargetMinutes ?? row?.targetMinutes);
    }, 0);
    return { ...actual, targetGmv, targetMinutes };
  };

  const delta = (current, previous, mode = 'number') => {
    const value = Number(current) || 0;
    const before = Number(previous) || 0;
    const difference = value - before;
    const percent = before !== 0 ? difference / Math.abs(before) * 100 : (difference === 0 ? 0 : 100);
    return {
      value,
      previous: before,
      difference,
      percent,
      direction: difference > 0 ? 'up' : difference < 0 ? 'down' : 'same',
      mode
    };
  };

  return {
    dateKey,
    shiftDate,
    periodDates,
    previousPeriodAnchor,
    periodName,
    periodLabel,
    reportIdentity,
    dedupeReports,
    aggregateRecords,
    aggregatePeriod,
    delta
  };
});
