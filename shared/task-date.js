import { adjacentDay, isCalendarDay } from './calendar-week.js';

export const relativeTaskDays = { 今天:0, 今日:0, 今早:0, 今晚:0, 明天:1, 明早:1, 明晚:1, 后天:2 };
export const taskDatePattern = /今天|今日|今早|今晚|明天|明早|明晚|后天|[本这下]?(?:周|星期)[一二三四五六日天]|\d+-\d+-\d+|\d+\s*年\s*\d+\s*月\s*\d+\s*[日号]/u;
const alternativeDay = /(?:或者是?|或是?|还是|不对[，,]?|改成|以及|和|再到|至|到|[~～])\s*(?:今天|明天|后天|明早|明晚|[本这下]?(?:周|星期)|\d+[年月/.-])/u;
export const hasAlternativeDay = text => alternativeDay.test(text);

export function absoluteTaskDate(word) {
  const parts = /^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]$/u.exec(word);
  const value = parts ? `${parts[1]}-${parts[2].padStart(2,'0')}-${parts[3].padStart(2,'0')}` : word;
  return isCalendarDay(value) ? value : null;
}

export function taskDateValue(word, today) {
  if (!word) return null;
  if (/^\d/u.test(word)) return absoluteTaskDate(word);
  if (!isCalendarDay(today)) return null;
  let offset = Object.hasOwn(relativeTaskDays,word) ? relativeTaskDays[word] : undefined;
  if (offset === undefined) {
    const week = /^([本这下]?)(?:周|星期)([一二三四五六日天])$/u.exec(word);
    if (!week) return null;
    const weekday = '一二三四五六日'.indexOf(week[2].replace('天','日'));
    const current = (new Date(today).getUTCDay() + 6) % 7;
    offset = weekday - current;
    if (week[1] === '下' || (!week[1] && offset < 0)) offset += 7;
  }
  const result = adjacentDay(today, offset);
  return isCalendarDay(result) ? result : null;
}

export function taskDueDate(command, today) {
  return taskDateValue(command?.dateText, today);
}
