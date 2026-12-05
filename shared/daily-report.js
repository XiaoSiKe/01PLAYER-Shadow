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
