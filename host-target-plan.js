(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CiomyHostTargetPlan = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const isValidDate = value => {
    const date = String(value || '');
    if (!DATE_RE.test(date)) return false;
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  };
  const integer = (value, max = Number.MAX_SAFE_INTEGER) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(0, Math.round(number))) : 0;
  };

  function dateRange(start, end, maxDays = 7) {
    if (!isValidDate(start) || !isValidDate(end) || end < start) return [];
    const first = new Date(`${start}T00:00:00Z`);
    const last = new Date(`${end}T00:00:00Z`);
    const count = Math.floor((last.getTime() - first.getTime()) / 86400000) + 1;
    if (count < 1 || count > maxDays) return [];
    return Array.from({ length: count }, (_, index) => {
      const date = new Date(first.getTime() + index * 86400000);
      return date.toISOString().slice(0, 10);
    });
  }

  function splitEvenly(total, count) {
    const length = Math.max(0, Math.trunc(Number(count) || 0));
    if (!length) return [];
    const amount = integer(total);
    const quotient = Math.floor(amount / length);
    const remainder = amount % length;
    return Array.from({ length }, (_, index) => quotient + (index < remainder ? 1 : 0));
  }

  function rebalanceGmv(rows, target) {
    const source = Array.isArray(rows) ? rows : [];
    const hasTarget = target !== '' && target !== null && target !== undefined && Number.isFinite(Number(target)) && Number(target) >= 0;
    const weeklyTarget = hasTarget ? integer(target) : null;
    const normalized = source.map(row => ({
      date: String(row?.date || ''),
      gmv: integer(row?.gmv),
      gmvMode: row?.gmvMode === 'manual' ? 'manual' : 'automatic',
      durationMinutes: integer(row?.durationMinutes, 1440)
    }));
    if (weeklyTarget === null || !normalized.length) {
      return { rows: normalized, total: normalized.reduce((sum, row) => sum + row.gmv, 0), target: weeklyTarget, gap: null, valid: false, manualTotal: normalized.filter(row => row.gmvMode === 'manual').reduce((sum, row) => sum + row.gmv, 0) };
    }
    const manualTotal = normalized.filter(row => row.gmvMode === 'manual').reduce((sum, row) => sum + row.gmv, 0);
    const automaticIndexes = normalized.map((row, index) => row.gmvMode === 'manual' ? -1 : index).filter(index => index >= 0);
    const remaining = weeklyTarget - manualTotal;
    const automaticAmounts = remaining >= 0 ? splitEvenly(remaining, automaticIndexes.length) : automaticIndexes.map(() => 0);
    automaticIndexes.forEach((index, order) => { normalized[index].gmv = automaticAmounts[order] || 0; });
    const total = normalized.reduce((sum, row) => sum + row.gmv, 0);
    return {
      rows: normalized,
      total,
      target: weeklyTarget,
      gap: total - weeklyTarget,
      manualTotal,
      valid: total === weeklyTarget && remaining >= 0
    };
  }

  function normalizeDatePlan(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const rows = {};
    for (const [date, raw] of Object.entries(source)) {
      if (!isValidDate(date) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      rows[date] = {
        gmv: integer(raw.gmv),
        durationMinutes: integer(raw.durationMinutes, 1440),
        gmvMode: raw.gmvMode === 'manual' ? 'manual' : 'automatic',
        periodStart: isValidDate(raw.periodStart) ? String(raw.periodStart) : '',
        periodEnd: isValidDate(raw.periodEnd) ? String(raw.periodEnd) : ''
      };
    }
    return rows;
  }

  function validateDatePlan(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Format rincian target harian tidak valid.';
    for (const [date, raw] of Object.entries(value)) {
      if (!isValidDate(date) || !raw || typeof raw !== 'object' || Array.isArray(raw)) return 'Tanggal target harian tidak valid.';
      const gmv = Number(raw.gmv);
      const minutes = Number(raw.durationMinutes);
      if (!Number.isSafeInteger(gmv) || gmv < 0) return 'Target GMV harian harus berupa bilangan bulat rupiah Rp0 atau lebih.';
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return 'Target jam harian harus 0–24 jam.';
      if (raw.gmvMode !== undefined && !['automatic', 'manual'].includes(raw.gmvMode)) return 'Status target harian tidak valid.';
      const start = raw.periodStart === undefined ? '' : String(raw.periodStart);
      const end = raw.periodEnd === undefined ? '' : String(raw.periodEnd);
      if (Boolean(start) !== Boolean(end)) return 'Rentang periode target harian tidak lengkap.';
      if (start || end) {
        const dates = dateRange(start, end, 7);
        if (!dates.length || !dates.includes(date)) return 'Tanggal target harus berada dalam rentang maksimal 7 hari.';
      }
    }
    return '';
  }

  return { dateRange, isValidDate, splitEvenly, rebalanceGmv, normalizeDatePlan, validateDatePlan };
});
