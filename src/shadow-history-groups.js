import { wallTime } from './api.js';

const labels = ['置顶', '今天', '昨天', '7天内', '30天内', '更早'];

export function groupConversations(items, today, zone) {
  const groups = new Map(labels.map(label => [label, []]));
  const todayStart = Date.parse(today);

  for (const item of items) {
    const localDate = wallTime(item.updatedAt, zone).slice(0, 10);
    const daysAgo = (todayStart - Date.parse(localDate)) / 86400000;
    let group = '更早';
    if (item.pinned) group = '置顶';
    else if (daysAgo <= 0) group = '今天';
    else if (daysAgo === 1) group = '昨天';
    else if (daysAgo <= 7) group = '7天内';
    else if (daysAgo <= 30) group = '30天内';
    groups.get(group).push(item);
  }

  return [...groups].filter(([, rows]) => rows.length);
}
