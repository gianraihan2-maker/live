(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CiomyPerformance = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const number = value => Math.max(0, Number(value) || 0);
  const integer = value => Math.max(0, Math.trunc(Number(value) || 0));
  const clamp = (value, min = 0, max = 100) => Math.min(max, Math.max(min, Number(value) || 0));
  const validColor = value => /^#[0-9a-f]{6}$/i.test(String(value || '').trim()) ? String(value).trim() : '';

  /* The score bands are part of the canonical performance settings.  Keeping
     them in the shared engine means Host, PIC, and SPV/Manager always use the
     same label and colour for the same score. */
  const DEFAULT_SCORE_BANDS = [
    { id: 'danger', min: 0, max: 50, label: 'Bahaya', tone: 'danger', color: '#7f0000' },
    { id: 'improve', min: 50, max: 75, label: 'Perlu ditingkatkan', tone: 'improve', color: '#d71920' },
    { id: 'fair', min: 75, max: 90, label: 'Cukup baik', tone: 'fair', color: '#d4a300' },
    { id: 'good', min: 90, max: 95, label: 'Baik', tone: 'good', color: '#1a9b5d' },
    { id: 'best', min: 95, max: 100, label: 'Terbaik', tone: 'best', color: '#2367d1' }
  ];

  const normalizeScoreBands = value => {
    const source = Array.isArray(value) ? value : [];
    return DEFAULT_SCORE_BANDS.map((fallback, index) => {
      const item = source[index] && typeof source[index] === 'object' ? source[index] : {};
      const min = clamp(item.min ?? fallback.min, 0, 100);
      const max = Math.max(min, clamp(item.max ?? fallback.max, 0, 100));
      const tone = ['danger', 'improve', 'fair', 'good', 'best'].includes(String(item.tone)) ? String(item.tone) : fallback.tone;
      return {
        ...fallback,
        ...item,
        id: String(item.id || fallback.id).trim() || fallback.id,
        min,
        max,
        label: String(item.label || fallback.label).trim().slice(0, 80) || fallback.label,
        tone,
        color: validColor(item.color) || fallback.color
      };
    });
  };

  const scoreBandForValue = (value, bands = DEFAULT_SCORE_BANDS) => {
    const score = clamp(value, 0, 100);
    const normalized = normalizeScoreBands(bands);
    /* The first matching row owns an overlapping boundary.  With the default
       setup this keeps 50 in 0–50, 75 in 50–75, and so on. */
    const found = normalized.find(item => score >= item.min && score <= item.max)
      || normalized.find(item => score <= item.max)
      || normalized[normalized.length - 1];
    return { ...found, value: score };
  };
  const dateKey = value => {
    const raw = String(value || '');
    if (DATE_RE.test(raw)) return raw;
    const parsed = new Date(value || 0);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : '';
  };
  const shiftDate = (value, delta) => {
    const source = dateKey(value);
    if (!source) return '';
    const date = new Date(`${source}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + Number(delta || 0));
    return date.toISOString().slice(0, 10);
  };
  const monthDates = month => {
    const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
    if (!match) return [];
    const total = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
    return Array.from({ length: total }, (_, index) => `${match[1]}-${match[2]}-${String(index + 1).padStart(2, '0')}`);
  };
  const periodDates = (period = 'day', anchorDate) => {
    const anchor = dateKey(anchorDate) || new Date().toISOString().slice(0, 10);
    if (period === 'month') return monthDates(anchor.slice(0, 7));
    if (period === 'week') return Array.from({ length: 7 }, (_, index) => shiftDate(anchor, index));
    return [anchor];
  };
  const cycleDates = (period = 'day', anchorDate, resetDay = 1) => {
    if (period !== 'month') return periodDates(period, anchorDate);
    const anchor = dateKey(anchorDate) || new Date().toISOString().slice(0, 10);
    const day = Math.min(28, Math.max(1, integer(resetDay || 1)));
    const start = `${anchor.slice(0, 7)}-${String(day).padStart(2, '0')}`;
    const next = new Date(`${start}T12:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const endExclusive = next.toISOString().slice(0, 10);
    const dates = [];
    for (let current = start; current < endExclusive; current = shiftDate(current, 1)) dates.push(current);
    return dates;
  };

  const DEFAULT_SETTINGS = {
    resetPeriod: 'month',
    resetDay: 1,
    maxScore: 100,
    weights: {
      gmv: 18,
      duration: 13,
      ctr: 9,
      views: 9,
      tapLove: 5,
      watchDuration: 9,
      orders: 14,
      shares: 4,
      comments: 9,
      attendance: 10,
      manualPic: 10
    },
    benchmarks: {
      ctr: 15,
      views: 200,
      tapLove: 1000,
      watchDuration: 90,
      orders: 20,
      shares: 10,
      comments: 10,
      attendance: 100
    },
    supportPoints: {
      mukbang: 3,
      polling: 2,
      teaser: 2,
      interactiveInfo: 1
    },
    scoreBands: DEFAULT_SCORE_BANDS,
    violationPenalty: 10,
    lateLivePenaltyPerEvent: 3,
    lateLivePenaltyMax: 20,
    updatedAt: '',
    updatedBy: 'PIC'
  };

  const mergeNumbers = (source, fallback, max = 100) => Object.fromEntries(Object.keys(fallback).map(key => [key, Math.min(max, number(source?.[key] ?? fallback[key]))]));
  const normalizeSettings = value => {
    const source = value && typeof value === 'object' ? value : {};
    const incomingWeights = source.weights && typeof source.weights === 'object' ? source.weights : {};
    const weights = mergeNumbers({
      ...incomingWeights,
      manualPic: incomingWeights.manualPic ?? source.manualPicWeight ?? DEFAULT_SETTINGS.weights.manualPic
    }, DEFAULT_SETTINGS.weights);
    return {
      ...DEFAULT_SETTINGS,
      ...source,
      resetPeriod: 'month',
      resetDay: Math.min(28, Math.max(1, integer(source.resetDay || DEFAULT_SETTINGS.resetDay))),
      maxScore: Math.min(1000, Math.max(1, number(source.maxScore || DEFAULT_SETTINGS.maxScore))),
      weights,
      benchmarks: mergeNumbers(source.benchmarks, DEFAULT_SETTINGS.benchmarks, 1000000000),
      supportPoints: mergeNumbers(source.supportPoints, DEFAULT_SETTINGS.supportPoints, 100),
      scoreBands: normalizeScoreBands(source.scoreBands),
      violationPenalty: Math.min(100, Math.max(0, number(source.violationPenalty ?? DEFAULT_SETTINGS.violationPenalty))),
      lateLivePenaltyPerEvent: Math.min(25, Math.max(0, number(source.lateLivePenaltyPerEvent ?? DEFAULT_SETTINGS.lateLivePenaltyPerEvent))),
      lateLivePenaltyMax: Math.min(100, Math.max(0, number(source.lateLivePenaltyMax ?? DEFAULT_SETTINGS.lateLivePenaltyMax))),
      updatedAt: String(source.updatedAt || ''),
      updatedBy: String(source.updatedBy || 'PIC')
    };
  };

  const supportActivities = value => {
    const source = value && typeof value === 'object' ? value : {};
    return {
      mukbang: Math.min(20, integer(source.mukbang ?? source.mukbangCount)),
      polling: Math.min(20, integer(source.polling ?? source.pollingCount)),
      teaser: Math.min(20, integer(source.teaser ?? source.countdownTeaser ?? source.countdownTeaserCount)),
      interactiveInfo: Math.min(20, integer(source.interactiveInfo ?? source.interactivePaper ?? source.interactiveInfoCount))
    };
  };

  const readMetric = (report, key) => {
    const values = report?.values && typeof report.values === 'object' ? report.values : {};
    const aliases = {
      views: ['views', 'viewers', 'viewerCount', 'totalViews'],
      ctr: ['ctr', 'clickThroughRate', 'click_rate'],
      tapLove: ['tapLove', 'tap_love', 'tapLoveCount', 'likes', 'love'],
      watchDuration: ['watchDuration', 'watchSeconds', 'avgWatchSeconds', 'durationMenonton', 'watchTime', 'averageWatchTime'],
      shares: ['shares', 'share', 'shareCount', 'jumlahShare'],
      comments: ['comments', 'comment', 'commentCount', 'jumlahKomentar']
    }[key] || [key];
    let raw = '';
    for (const candidate of aliases) {
      if (values[candidate] !== undefined && values[candidate] !== null && values[candidate] !== '') { raw = values[candidate]; break; }
      if (report?.[candidate] !== undefined && report?.[candidate] !== null && report?.[candidate] !== '') { raw = report[candidate]; break; }
    }
    if (raw === '' || raw == null) {
      const found = Object.keys(values).find(candidate => aliases.some(alias => String(candidate).toLowerCase() === String(alias).toLowerCase()));
      raw = found ? values[found] : '';
    }
    if (key === 'watchDuration' && /^\d{1,3}:\d{2}$/.test(String(raw || '').trim())) {
      const [minutes, seconds] = String(raw).split(':').map(Number);
      return Math.max(0, minutes * 60 + seconds);
    }
    return number(String(raw ?? '').replace(/%/g, '').replace(/,/g, ''));
  };

  const reportGmv = report => number(report?.hostContributionGmv ?? report?.gmv ?? report?.totalGmv ?? (Array.isArray(report?.accountReports) ? report.accountReports.reduce((sum, row) => sum + number(row?.contributionGmv), 0) : 0));
  const reportOrders = report => integer(report?.hostContributionOrders ?? report?.orders ?? report?.totalOrders ?? (Array.isArray(report?.accountReports) ? report.accountReports.reduce((sum, row) => sum + integer(row?.contributionOrders), 0) : 0));
  const reportDuration = report => number(report?.durationMinutes ?? report?.actualDurationMinutes ?? report?.liveMinutes ?? (() => {
    const start = new Date(report?.segmentStartedAt || 0).getTime();
    const end = new Date(report?.segmentEndedAt || 0).getTime();
    return start && end > start ? (end - start) / 60000 : 0;
  })());

  const aggregate = reports => {
    const rows = Array.isArray(reports) ? reports : [];
    let ctrWeighted = 0;
    let ctrWeight = 0;
    let ctrSum = 0;
    let ctrCount = 0;
    let watchSum = 0;
    let watchCount = 0;
    const support = { mukbang: 0, polling: 0, teaser: 0, interactiveInfo: 0 };
    rows.forEach(report => {
      const views = readMetric(report, 'views');
      const ctr = readMetric(report, 'ctr');
      if (ctr >= 0) {
        ctrSum += ctr;
        ctrCount += 1;
        if (views > 0) { ctrWeighted += ctr * views; ctrWeight += views; }
      }
      const watch = readMetric(report, 'watchDuration');
      if (watch > 0) { watchSum += watch; watchCount += 1; }
      const extra = supportActivities(report?.supportActivities);
      Object.keys(support).forEach(key => { support[key] += extra[key]; });
    });
    return {
      reports: rows.length,
      gmv: rows.reduce((sum, report) => sum + reportGmv(report), 0),
      durationMinutes: rows.reduce((sum, report) => sum + reportDuration(report), 0),
      orders: rows.reduce((sum, report) => sum + reportOrders(report), 0),
      views: rows.reduce((sum, report) => sum + readMetric(report, 'views'), 0),
      ctr: ctrWeight > 0 ? ctrWeighted / ctrWeight : (ctrCount ? ctrSum / ctrCount : 0),
      tapLove: rows.reduce((sum, report) => sum + readMetric(report, 'tapLove'), 0),
      watchDuration: watchCount ? watchSum / watchCount : 0,
      shares: rows.reduce((sum, report) => sum + readMetric(report, 'shares'), 0),
      comments: rows.reduce((sum, report) => sum + readMetric(report, 'comments'), 0),
      support
    };
  };

  const calculate = ({ host, reports = [], violations = [], dates = [], settings = DEFAULT_SETTINGS, targetEntries = [], attendanceRate = 0, attendance = 0, lateLiveCount = 0, lateLiveMinutes = 0, manualScore = null, manualAssessment = null } = {}) => {
    const safeSettings = normalizeSettings(settings);
    const selectedDates = new Set((Array.isArray(dates) ? dates : []).map(dateKey).filter(Boolean));
    const selectedReports = (Array.isArray(reports) ? reports : []).filter(report => {
      if (host?.id && String(report?.hostId || '') !== String(host.id)) return false;
      const date = dateKey(report?.date || report?.createdAt);
      return !selectedDates.size || selectedDates.has(date);
    });
    const selectedViolations = (Array.isArray(violations) ? violations : []).filter(item => {
      if (host?.id && String(item?.hostId || '') !== String(host.id)) return false;
      const date = dateKey(item?.date || item?.createdAt);
      return !selectedDates.size || selectedDates.has(date);
    });
    const totals = aggregate(selectedReports);
    const entries = Array.isArray(targetEntries) ? targetEntries : [];
    const targetGmv = entries.length ? entries.reduce((sum, item) => sum + number(item?.eligible === false ? 0 : item?.effectiveGmvTarget ?? item?.targetGmv), 0) : (number(host?.dailyTarget) * Math.max(1, dates.length));
    const targetMinutes = entries.length ? entries.reduce((sum, item) => sum + number(item?.eligible === false ? 0 : item?.effectiveDurationTargetMinutes ?? item?.targetMinutes), 0) : (number(host?.dailyHoursTarget) * 60 * Math.max(1, dates.length));
    const safeAttendanceRate = Math.min(100, Math.max(0, Number(attendanceRate ?? attendance) || 0));
    const actuals = { gmv: totals.gmv, duration: totals.durationMinutes, ctr: totals.ctr, views: totals.views, tapLove: totals.tapLove, watchDuration: totals.watchDuration, orders: totals.orders, shares: totals.shares, comments: totals.comments, attendance: safeAttendanceRate };
    const targets = { gmv: targetGmv, duration: targetMinutes, ctr: number(safeSettings.benchmarks.ctr), views: number(safeSettings.benchmarks.views), tapLove: number(safeSettings.benchmarks.tapLove), watchDuration: number(safeSettings.benchmarks.watchDuration), orders: number(safeSettings.benchmarks.orders), shares: number(safeSettings.benchmarks.shares), comments: number(safeSettings.benchmarks.comments), attendance: number(safeSettings.benchmarks.attendance) || 100 };
    const labels = { gmv: 'GMV target', duration: 'Durasi live target', ctr: 'CTR', views: 'Views', tapLove: 'Tap Love', watchDuration: 'Durasi menonton', orders: 'Pesanan', shares: 'Share', comments: 'Komentar', attendance: 'Kehadiran' };
    const rawWeights = { ...safeSettings.weights };
    const rawWeightTotal = Object.values(rawWeights).reduce((sum, value) => sum + number(value), 0);
    const effectiveWeight = key => rawWeightTotal > 0 ? number(rawWeights[key]) / rawWeightTotal * 100 : 0;
    const metrics = Object.keys(labels).map(key => {
      const target = targets[key];
      const ratio = target > 0 ? Math.min(1, actuals[key] / target) : 0;
      const weight = effectiveWeight(key);
      return { key, label: labels[key], actual: actuals[key], target, ratio: ratio * 100, weight, points: ratio * weight };
    });
    const manualScoreAvailable = manualScore !== null && manualScore !== undefined && manualScore !== '';
    const safeManualScore = clamp(manualScoreAvailable ? manualScore : 0, 0, 100);
    const manualMetric = {
      key: 'manualPic',
      label: 'Penilaian PIC',
      actual: safeManualScore,
      target: 100,
      ratio: safeManualScore,
      weight: effectiveWeight('manualPic'),
      points: safeManualScore / 100 * effectiveWeight('manualPic'),
      available: manualScoreAvailable
    };
    const allMetrics = [...metrics, manualMetric];
    const basePoints = allMetrics.reduce((sum, item) => sum + item.points, 0);
    const support = totals.support;
    const supportBonus = support.mukbang * number(safeSettings.supportPoints.mukbang) + support.polling * number(safeSettings.supportPoints.polling) + support.teaser * number(safeSettings.supportPoints.teaser) + support.interactiveInfo * number(safeSettings.supportPoints.interactiveInfo);
    const violationPenalty = selectedViolations.reduce((sum, item) => sum + (item?.points === undefined ? number(safeSettings.violationPenalty) : number(item.points)), 0);
    const safeLateLiveCount = integer(lateLiveCount);
    const safeLateLiveMinutes = integer(lateLiveMinutes);
    const lateLivePenalty = Math.min(number(safeSettings.lateLivePenaltyMax), safeLateLiveCount * number(safeSettings.lateLivePenaltyPerEvent));
    const score = Math.max(0, Math.min(100, number(safeSettings.maxScore), basePoints + supportBonus - violationPenalty - lateLivePenalty));
    const band = scoreBandForValue(score, safeSettings.scoreBands);
    const tone = ['danger', 'improve'].includes(band.tone) ? 'risk' : band.tone === 'fair' ? 'warning' : 'good';
    return {
      hostId: String(host?.id || ''),
      periodDates: [...selectedDates],
      hasData: selectedReports.length > 0,
      totals,
      targets,
      metrics: allMetrics,
      attendanceRate: safeAttendanceRate,
      basePoints,
      rawWeightTotal,
      support,
      supportBonus,
      violations: selectedViolations,
      violationPenalty,
      lateLiveCount: safeLateLiveCount,
      lateLiveMinutes: safeLateLiveMinutes,
      lateLivePenalty,
      manualScore: manualScoreAvailable ? safeManualScore : null,
      manualAssessment: manualAssessment || null,
      score,
      label: band.label,
      tone,
      bandTone: band.tone,
      band
    };
  };

  return { DEFAULT_SETTINGS, DEFAULT_SCORE_BANDS, normalizeSettings, normalizeScoreBands, scoreBandForValue, supportActivities, periodDates, cycleDates, aggregate, calculate };
});
