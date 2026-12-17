(() => {
  'use strict';

  const STORAGE_PREFIX = 'ciomyKpiDraftV188';

  const safeParse = value => {
    try { return JSON.parse(value); } catch { return null; }
  };

  const keyFor = ({ targetType, targetId, month }) =>
    `${STORAGE_PREFIX}:${String(targetType || '').toUpperCase()}:${String(targetId || '')}:${String(month || '')}`;

  const normalizeActivities = activities => (Array.isArray(activities) ? activities : []).map(activity => ({
    activityId: String(activity?.activityId || ''),
    workNote: String(activity?.workNote || ''),
    weeks: (Array.isArray(activity?.weeks) ? activity.weeks : []).map(week => ({
      week: Number(week?.week) || 0,
      status: String(week?.status || ''),
      progress: String(week?.progress || ''),
      challengeSolution: String(week?.challengeSolution || ''),
      supportNeeded: String(week?.supportNeeded || '')
    }))
  }));

  const get = identity => {
    if (!identity?.targetId || !identity?.month) return null;
    const payload = safeParse(localStorage.getItem(keyFor(identity)) || '');
    if (!payload || !Array.isArray(payload.activities)) return null;
    return {
      ...payload,
      activities: normalizeActivities(payload.activities)
    };
  };

  const set = (identity, payload) => {
    if (!identity?.targetId || !identity?.month || !payload) return null;
    const record = {
      month: identity.month,
      targetType: identity.targetType,
      targetId: identity.targetId,
      action: 'draft',
      selectedWeek: Math.min(4, Math.max(1, Number(payload.selectedWeek) || 1)),
      activities: normalizeActivities(payload.activities),
      savedAt: new Date().toISOString()
    };
    localStorage.setItem(keyFor(identity), JSON.stringify(record));
    return record;
  };

  const remove = identity => {
    if (!identity?.targetId || !identity?.month) return;
    localStorage.removeItem(keyFor(identity));
  };

  const mergeActivities = (baseActivities, draftActivities, settings) => {
    const drafts = Array.isArray(draftActivities) ? draftActivities : [];
    return (Array.isArray(settings?.activities) ? settings.activities : []).map(template => {
      const base = (Array.isArray(baseActivities) ? baseActivities : []).find(item => String(item?.activityId || '') === String(template.id)) || {};
      const draft = drafts.find(item => String(item?.activityId || '') === String(template.id)) || {};
      return {
        ...template,
        activityId: template.id,
        workNote: String(template.workNote || base.workNote || ''),
        weeks: (Array.isArray(settings?.weeks) ? settings.weeks : [1, 2, 3, 4]).map(weekNumber => {
          const baseWeek = (Array.isArray(base.weeks) ? base.weeks : []).find(item => Number(item?.week) === Number(weekNumber)) || {};
          const draftWeek = (Array.isArray(draft.weeks) ? draft.weeks : []).find(item => Number(item?.week) === Number(weekNumber)) || {};
          return {
            week: Number(weekNumber),
            status: String(draftWeek.status ?? baseWeek.status ?? ''),
            progress: String(draftWeek.progress ?? baseWeek.progress ?? ''),
            challengeSolution: String(draftWeek.challengeSolution ?? baseWeek.challengeSolution ?? ''),
            supportNeeded: String(draftWeek.supportNeeded ?? baseWeek.supportNeeded ?? '')
          };
        })
      };
    });
  };

  window.CiomyKpiDraftStore = Object.freeze({ get, set, remove, mergeActivities, keyFor });
})();
