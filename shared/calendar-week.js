export function isCalendarDay(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function adjacentDay(day, offset) {
  return new Date(Date.parse(day) + offset * 86400000).toISOString().slice(0, 10);
}

export function mondayOf(day) {
  return adjacentDay(day, -((new Date(day).getUTCDay() + 6) % 7));
}
