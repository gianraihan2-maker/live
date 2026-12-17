(function exposeFreelanceTargetEngine(root, factory) {
  const engine = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = engine;
  if (root) root.CiomyFreelanceTargetEngine = engine;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createFreelanceTargetEngine() {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    referenceMinutes: 60,
    gmvPerReference: 475000,
    defaultShiftMinutes: 240,
    twinDateMultiplier: 2,
    day25Multiplier: 1.5
  });

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const safeInteger = (value, fallback, min, max) => {
    const number = Number(value);
    return Number.isFinite(number) ? clamp(Math.round(number), min, max) : fallback;
  };
  const safeMultiplier = (value, fallback) => {
    const number = Number(value);
    // Old records may contain a currency amount (for example 500000) in a
    // multiplier field. Treat values outside the UI/API range as invalid and
    // use the configured default instead of silently turning them into 10×.
    if (!Number.isFinite(number) || number < 1 || number > 10) return fallback;
    return Math.round(number * 100) / 100;
  };

  function normalizeSettings(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
      referenceMinutes: safeInteger(source.referenceMinutes, DEFAULT_SETTINGS.referenceMinutes, 1, 1440),
      gmvPerReference: safeInteger(source.gmvPerReference, DEFAULT_SETTINGS.gmvPerReference, 0, 1000000000000),
      defaultShiftMinutes: safeInteger(source.defaultShiftMinutes, DEFAULT_SETTINGS.defaultShiftMinutes, 0, 1440),
      twinDateMultiplier: safeMultiplier(source.twinDateMultiplier, DEFAULT_SETTINGS.twinDateMultiplier),
      day25Multiplier: safeMultiplier(source.day25Multiplier, DEFAULT_SETTINGS.day25Multiplier)
    };
  }

  function clockMinutes(value) {
    const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  function scheduleDurationMinutes(schedule) {
    const start = clockMinutes(schedule?.start || schedule?.startTime);
    const end = clockMinutes(schedule?.end || schedule?.endTime);
    if (start === null || end === null) return 0;
    let duration = end - start;
    if (duration < 0) duration += 1440;
    if (schedule?.breakMode !== 'Tanpa istirahat' && schedule?.breakStart && schedule?.breakEnd) {
      const breakStart = clockMinutes(schedule.breakStart);
      const breakEnd = clockMinutes(schedule.breakEnd);
      if (breakStart !== null && breakEnd !== null) {
        let breakDuration = breakEnd - breakStart;
        if (breakDuration < 0) breakDuration += 1440;
        duration -= breakDuration;
      }
    }
    return clamp(Math.round(duration), 0, 1440);
  }

  function assignedHostIds(schedule) {
    const ids = [...new Set([
      ...(Array.isArray(schedule?.hostIds) ? schedule.hostIds : []),
      schedule?.hostId,
      schedule?.primaryHostId
    ].map(value => String(value || '').trim()).filter(Boolean))];
    const kind = String(schedule?.scheduleType || schedule?.assignmentType || '').trim().toLowerCase();
    if (['individual', 'personal', 'single', 'orang'].includes(kind)) {
      const owner = String(schedule?.hostId || schedule?.primaryHostId || ids[0] || '').trim();
      return owner ? [owner] : [];
    }
    return ids;
  }

  function dateMultiplier(date, settings) {
    const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return 1;
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (day === month || day === month - 1) return settings.twinDateMultiplier;
    if (day === 25) return settings.day25Multiplier;
    return 1;
  }

  function isFreelance(host) {
    return String(host?.employment || '').trim().toLocaleLowerCase('id-ID').includes('freelance');
  }

  function isActive(host) {
    return String(host?.accountStatus || 'Aktif').trim().toLocaleLowerCase('id-ID') !== 'nonaktif';
  }

  function computeDateTargets(state, date, settingsValue) {
    const settings = normalizeSettings(settingsValue || state?.targets?.freelanceAutoSettings);
    const activeFreelancers = (Array.isArray(state?.hosts) ? state.hosts : [])
      .filter(host => isFreelance(host) && isActive(host))
      .map(host => ({ ...host, id: String(host.id || '') }))
      .filter(host => host.id);
    const hostById = new Map(activeFreelancers.map(host => [host.id, host]));
    const scheduledMinutes = new Map(activeFreelancers.map(host => [host.id, 0]));
    const scheduledIds = new Set();
    for (const schedule of Array.isArray(state?.schedules) ? state.schedules : []) {
      if (String(schedule?.date || '').slice(0, 10) !== String(date || '').slice(0, 10)) continue;
      const duration = scheduleDurationMinutes(schedule);
      if (duration <= 0) continue;
      for (const hostId of assignedHostIds(schedule)) {
        if (!hostById.has(hostId)) continue;
        scheduledIds.add(hostId);
        scheduledMinutes.set(hostId, Math.min(1440, (scheduledMinutes.get(hostId) || 0) + duration));
      }
    }

    const multiplier = dateMultiplier(date, settings);
    const amountForDuration = minutes => Math.max(0, Math.round(settings.gmvPerReference * minutes / settings.referenceMinutes * multiplier));
    const sortedScheduledIds = [...scheduledIds].sort((a, b) => a.localeCompare(b, 'id'));
    const rows = activeFreelancers.map(host => {
      const hostId = host.id;
      const scheduled = scheduledIds.has(hostId);
      const durationMinutes = scheduled ? scheduledMinutes.get(hostId) || 0 : 0;
      const baseMinutes = scheduled ? durationMinutes : settings.defaultShiftMinutes;
      return {
        hostId,
        hostName: String(host.name || 'Host'),
        scheduled,
        durationMinutes,
        baselineMinutes: baseMinutes,
        baseGmv: amountForDuration(baseMinutes),
        redistributedGmv: 0,
        targetGmv: 0,
        transferredOutGmv: 0
      };
    });
    const rowById = new Map(rows.map(row => [row.hostId, row]));
    const scheduledRows = sortedScheduledIds.map(id => rowById.get(id)).filter(Boolean);
    const absentRows = rows.filter(row => !row.scheduled);
    const absentPoolGmv = absentRows.reduce((sum, row) => sum + row.baseGmv, 0);
    absentRows.forEach(row => { row.transferredOutGmv = row.baseGmv; });
    const shareBase = scheduledRows.length ? Math.floor(absentPoolGmv / scheduledRows.length) : 0;
    const remainder = scheduledRows.length ? absentPoolGmv % scheduledRows.length : 0;
    scheduledRows.forEach((row, index) => {
      row.redistributedGmv = shareBase + (index < remainder ? 1 : 0);
      row.targetGmv = row.baseGmv + row.redistributedGmv;
    });
    const unallocatedGmv = scheduledRows.length ? 0 : absentPoolGmv;
    const scheduledBaseGmv = scheduledRows.reduce((sum, row) => sum + row.baseGmv, 0);
    return {
      date: String(date || '').slice(0, 10),
      multiplier,
      activeCount: activeFreelancers.length,
      scheduledCount: scheduledRows.length,
      absentCount: absentRows.length,
      scheduledDurationMinutes: scheduledRows.reduce((sum, row) => sum + row.durationMinutes, 0),
      scheduledBaseGmv,
      redistributedGmv: scheduledRows.reduce((sum, row) => sum + row.redistributedGmv, 0),
      baselineTotalGmv: rows.reduce((sum, row) => sum + row.baseGmv, 0),
      assignedGmv: rows.reduce((sum, row) => sum + row.targetGmv, 0),
      unallocatedGmv,
      rows
    };
  }

  function actualGmvForHostDate(state, hostId, date) {
    const source = state?.freelanceActualGmvByHostDate;
    if (!source || typeof source !== 'object') return 0;
    const day = source[String(date || '').slice(0, 10)];
    if (typeof day === 'number' || typeof day === 'string') return safeInteger(day, 0, 0, 1000000000000);
    return safeInteger(day?.[String(hostId || '')], 0, 0, 1000000000000);
  }

  function allocateProportionally(totalValue, weightsValue) {
    const total = safeInteger(totalValue, 0, 0, Number.MAX_SAFE_INTEGER);
    const weights = Array.isArray(weightsValue) ? weightsValue.map(value => Math.max(0, Number(value) || 0)) : [];
    const weightTotal = weights.reduce((sum, value) => sum + value, 0);
    if (!weights.length || !weightTotal || !total) return weights.map(() => 0);
    const rows = weights.map((weight, index) => {
      const exact = total * weight / weightTotal;
      const amount = Math.floor(exact);
      return { index, amount, remainder: exact - amount };
    });
    let remainder = total - rows.reduce((sum, row) => sum + row.amount, 0);
    rows.slice().sort((a, b) => b.remainder - a.remainder || a.index - b.index)
      .slice(0, remainder).forEach(row => { rows[row.index].amount += 1; });
    return rows.map(row => row.amount);
  }

  function reduceFutureTargets(targets, fromIndex, amountValue) {
    const indexes = [];
    for (let index = Math.max(0, Number(fromIndex) || 0); index < targets.length; index += 1) {
      if (targets[index] > 0) indexes.push(index);
    }
    const weights = indexes.map(index => targets[index]);
    const available = weights.reduce((sum, value) => sum + value, 0);
    const reduction = Math.min(available, safeInteger(amountValue, 0, 0, Number.MAX_SAFE_INTEGER));
    if (!indexes.length || !reduction) return 0;
    const newAmounts = allocateProportionally(available - reduction, weights);
    indexes.forEach((index, offset) => { targets[index] = newAmounts[offset]; });
    return reduction;
  }

  function computeMonthTargets(state, month, settingsValue) {
    const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
    if (!match) return { month: '', dayCount: 0, assignedGmv: 0, baselineAssignedGmv: 0, actualGmv: 0, remainingGmv: 0, unallocatedGmv: 0, rows: [], dates: [] };
    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
    const summaries = new Map();
    const settings = normalizeSettings(settingsValue || state?.targets?.freelanceAutoSettings);
    const dates = [];
    let baselineAssignedGmv = 0;
    let unallocatedGmv = 0;
    for (let day = 1; day <= dayCount; day += 1) {
      const date = `${match[1]}-${match[2]}-${String(day).padStart(2, '0')}`;
      const summary = computeDateTargets(state, date, settings);
      baselineAssignedGmv += summary.assignedGmv;
      unallocatedGmv += summary.unallocatedGmv;
      summary.rows.forEach(row => {
        const current = summaries.get(row.hostId) || { hostId: row.hostId, hostName: row.hostName, scheduledDays: 0, durationMinutes: 0, targetGmv: 0, redistributedGmv: 0, transferredOutGmv: 0, actualGmv: 0 };
        if (row.scheduled) current.scheduledDays += 1;
        current.durationMinutes += row.durationMinutes;
        current.targetGmv += row.targetGmv;
        current.redistributedGmv += row.redistributedGmv;
        current.transferredOutGmv += row.transferredOutGmv;
        summaries.set(row.hostId, current);
      });
      dates.push({
        ...summary,
        baselineAssignedGmv: summary.assignedGmv,
        rows: summary.rows.map(row => ({ ...row, plannedTargetGmv: row.targetGmv, carryInGmv: 0, performanceAdjustmentGmv: 0, actualGmv: actualGmvForHostDate(state, row.hostId, date) }))
      });
    }
    const asOfDate = /^\d{4}-\d{2}-\d{2}$/.test(String(state?.freelanceTargetAsOfDate || ''))
      ? String(state.freelanceTargetAsOfDate)
      : new Date().toISOString().slice(0, 10);
    const dailyRowsByHost = new Map();
    const allHosts = [...summaries.values()];
    allHosts.forEach(host => {
      const plannedTargets = dates.map(item => Number(item.rows.find(row => String(row.hostId) === String(host.hostId))?.targetGmv) || 0);
      let carryDebt = 0;
      const hostDaily = [];
      dates.forEach((summary, index) => {
        const source = summary.rows.find(row => String(row.hostId) === String(host.hostId));
        if (!source) { hostDaily.push(null); return; }
        const carryInGmv = source.scheduled ? carryDebt : 0;
        const targetGmv = source.scheduled ? Math.max(0, Math.round(plannedTargets[index] + carryDebt)) : 0;
        const actualGmv = actualGmvForHostDate(state, host.hostId, summary.date);
        const performanceAdjustmentGmv = targetGmv - source.plannedTargetGmv - carryInGmv;
        hostDaily.push({
          ...source,
          targetGmv,
          carryInGmv,
          performanceAdjustmentGmv,
          actualGmv,
          currentShortfallGmv: Math.max(0, targetGmv - actualGmv),
          remainingTargetGmv: Math.max(0, targetGmv - actualGmv),
          overTargetGmv: Math.max(0, actualGmv - targetGmv)
        });

        // Today's GMV changes forecasts for later dates, but never changes the
        // target that was already set for today. Unknown future days are not
        // treated as missed shifts while building the rest-of-month preview.
        if (summary.date > asOfDate) {
          // The outstanding debt is forecast on the next scheduled shift only.
          // Clear it after that forecasted shift so it is not counted twice.
          if (source.scheduled) carryDebt = 0;
          hostDaily[index].carryOutGmv = carryDebt;
          return;
        }
        if (!source.scheduled) {
          if (carryDebt > 0) {
            const debtPaid = Math.min(carryDebt, actualGmv);
            carryDebt -= debtPaid;
            const surplus = actualGmv - debtPaid;
            if (surplus > 0) reduceFutureTargets(plannedTargets, index + 1, surplus);
          } else if (actualGmv > 0) {
            reduceFutureTargets(plannedTargets, index + 1, actualGmv);
          }
          hostDaily[index].carryOutGmv = carryDebt;
          return;
        }
        const difference = targetGmv - actualGmv;
        if (difference > 0) {
          carryDebt = difference;
        } else {
          carryDebt = 0;
          if (difference < 0) reduceFutureTargets(plannedTargets, index + 1, Math.abs(difference));
        }
        hostDaily[index].carryOutGmv = carryDebt;
      });
      dailyRowsByHost.set(String(host.hostId), hostDaily);
    });

    let actualGmv = 0;
    dates.forEach((summary, index) => {
      summary.rows = summary.rows.map(source => {
        const hostDaily = dailyRowsByHost.get(String(source.hostId))?.[index];
        if (!hostDaily) return source;
        return hostDaily;
      });
      summary.assignedGmv = summary.rows.reduce((sum, row) => sum + (row.scheduled ? row.targetGmv : 0), 0);
      summary.actualGmv = summary.rows.reduce((sum, row) => sum + row.actualGmv, 0);
      summary.remainingGmv = Math.max(0, summary.baselineAssignedGmv - summary.rows.reduce((sum, row) => sum + row.actualGmv, 0));
      actualGmv += summary.actualGmv;
    });
    summaries.forEach((row, hostId) => {
      row.actualGmv = dates.reduce((sum, summary) => sum + actualGmvForHostDate(state, hostId, summary.date), 0);
      row.remainingGmv = Math.max(0, row.targetGmv - row.actualGmv);
      row.overTargetGmv = Math.max(0, row.actualGmv - row.targetGmv);
      const futureRow = dates.filter(summary => summary.date > asOfDate)
        .map(summary => summary.rows.find(item => String(item.hostId) === String(hostId)))
        .find(item => item?.scheduled && item.targetGmv > 0);
      row.nextTargetGmv = Math.max(0, Math.round(Number(futureRow?.targetGmv) || 0));
      row.nextTargetDate = futureRow ? String(dates.find(summary => summary.rows.includes(futureRow))?.date || '') : '';
      row.carriedDebtGmv = Math.max(0, Math.round(Number(dailyRowsByHost.get(String(hostId))?.at(-1)?.carryOutGmv) || 0));
    });
    const assignedGmv = summaries.values ? [...summaries.values()].reduce((sum, row) => sum + row.targetGmv, 0) : 0;
    return {
      month: `${match[1]}-${match[2]}`,
      dayCount,
      assignedGmv,
      baselineAssignedGmv,
      actualGmv,
      remainingGmv: Math.max(0, assignedGmv - actualGmv),
      unallocatedGmv,
      asOfDate,
      rows: [...summaries.values()].sort((a, b) => a.hostName.localeCompare(b.hostName, 'id')),
      dates
    };
  }

  function hostTargetForDate(state, hostId, date, settingsValue) {
    const targetDate = String(date || '').slice(0, 10);
    const result = computeMonthTargets(state, targetDate.slice(0, 7), settingsValue).dates.find(item => item.date === targetDate)
      || computeDateTargets(state, targetDate, settingsValue);
    const row = result.rows.find(item => String(item.hostId) === String(hostId));
    return row ? { ...row, multiplier: result.multiplier } : { hostId: String(hostId || ''), hostName: '', scheduled: false, durationMinutes: 0, baselineMinutes: 0, baseGmv: 0, redistributedGmv: 0, targetGmv: 0, transferredOutGmv: 0, multiplier: result.multiplier };
  }

  return { DEFAULT_SETTINGS, normalizeSettings, scheduleDurationMinutes, assignedHostIds, dateMultiplier, computeDateTargets, computeMonthTargets, hostTargetForDate };
});
