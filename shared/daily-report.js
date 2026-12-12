export const reportTopics = { schedule: '日程提醒', tasks: '计划', goals: '人生主线' };
export const reportDefaults = { reportTime: '08:00', reportTopics: Object.keys(reportTopics) };

export function validReportTopics(value) {
  return Array.isArray(value) && value.length === new Set(value).size &&
    value.every(topic => typeof topic === 'string' && Object.hasOwn(reportTopics, topic));
}

export function validReportTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function reportPreferences(preferences = {}) {
  return {
    reportTime: validReportTime(preferences.reportTime) ? preferences.reportTime : reportDefaults.reportTime,
    reportTopics: validReportTopics(preferences.reportTopics) ? preferences.reportTopics : reportDefaults.reportTopics,
  };
}

export const editions = {morning:'早报', evening:'晚报'};
export const promptLimit = 1500;
export const editionLimit = 12;
export function validEditionId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}
export function editionLabel(entry) {
  return entry?.name || editions[entry?.id] || '日报';
}
function defaultEditions(preferences) {
  return [
    {id:'morning',name:editions.morning,time:reportPreferences(preferences).reportTime,prompt:'按时间列出今天的安排，指出最先要准备的事。'},
    {id:'evening',name:editions.evening,time:'20:00',prompt:'回顾今天已完成和仍待处理的计划，给我一个下一步建议。'},
  ];
}
export function editionSettings(preferences = {}) {
  const settings = preferences.reportEditions;
  if (Array.isArray(settings)) return settings;
  if (settings && typeof settings === 'object') return Object.entries(editions).map(([id,name]) => ({
    id,name,time:settings[id]?.time,prompt:settings[id]?.prompt,
  }));
  return defaultEditions(preferences);
}
export function validEditions(settings) {
  if (Array.isArray(settings)) return settings.length<=editionLimit && new Set(settings.map(entry=>entry?.id)).size===settings.length &&
    settings.every(entry=>entry && Object.keys(entry).length===4 && validEditionId(entry.id) && typeof entry.name==='string' &&
      entry.name.trim().length>0 && entry.name.length<=40 && validReportTime(entry.time) && typeof entry.prompt==='string' &&
      entry.prompt.trim().length>0 && entry.prompt.length<=promptLimit);
  return settings && typeof settings==='object' && Object.keys(editions).every(id => {
    const entry=settings[id];
    return validReportTime(entry?.time) && Object.keys(entry).length===2 && typeof entry.prompt==='string' &&
      entry.prompt.trim().length>0 && entry.prompt.length<=promptLimit;
  }) && Object.keys(settings).length===2;
}
