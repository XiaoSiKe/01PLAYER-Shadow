const months = ['一月','二月','三月','四月','五月','六月','七月','八月','九月','十月','十一月','十二月'];

export function monthName(iso) {
  return months[Number(iso.slice(5,7)) - 1];
}

export function dateLabel(iso, withYear = false) {
  if (typeof iso !== 'string' || !monthName(iso) || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '';
  return (withYear ? iso.slice(0,4) + '年' : '') + monthName(iso) + Number(iso.slice(8,10)) + '日';
}

export function deadlineLabel(iso) {
  return iso ? dateLabel(iso,true) + '之前' : '未定日期';
}

export const weekday = iso => '星期' + '日一二三四五六'[new Date(iso).getUTCDay()];

const relativeDays = ['大前天','前天','昨天','今天','明天','后天','大后天'];
export function relativeDay(iso, today) {
  return relativeDays[3 + (Date.parse(iso) - Date.parse(today)) / 86400000] || weekday(iso);
}

// Only format application date labels. API values, input values and user text stay verbatim.
export function calendarText(value) {
  if (!value) return value;
  return String(value).replace(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/g,
    (original, y, m, d) => months[Number(m)-1] ? y + '年' + months[Number(m)-1] + Number(d) + '日' : original)
    .replace(/(\d{1,2})\s*月/g, (_, m) => months[Number(m)-1] || m + '月');
}
