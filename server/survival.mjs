import { localDay, problem, zoneOf } from './domain-common.mjs';
import { healthStates } from './health-evidence.mjs';

export const selfSavior = {
  id: 'own-savior', hidden: true, title: '自己的救世主', icon: 'lantern',
  message: '当你意识到世界上根本不存在什么救世主，真正的救世主就在这一刻降临了。',
};
const chapters = [
  { eyebrow: '状态事件 · 一', title: '留一盏灯', icon: 'lantern',
    message: '今晚把安排留松一点，为自己留一份余量。' },
  { eyebrow: '状态事件 · 二', title: '卸下行囊', icon: 'chest',
    message: '把今天的清单折短一点。留下一件最要紧的事，其余的可以改天再做。' },
  { eyebrow: '即将到达新副本', title: '任务目标《存活》', icon: 'flag',
    message: '今天的主线只有一件事。把自己照顾好。' },
];
const chapterIds = chapters.map((_, i) => 'survival-' + (i + 1));
export function chapterCard(eventId, reason) {
  const card = chapters[chapterIds.indexOf(eventId)];
  return card && { kind: 'chapter', itemId: eventId, eyebrow: card.eyebrow,
    title: card.title, icon: card.icon, description: card.message,
    basis: { health: '来自最近的健康自评', funds: '来自最近的生活费记录', both: '来自最近的健康自评和生活费记录' }[reason] };
}

export function supplyReport(db, owner) {
  return db.prepare(`SELECT version, available_cents AS availableCents, daily_cents AS dailyCents,
    recorded_at AS recordedAt FROM supply_reports WHERE owner_id=? ORDER BY version DESC LIMIT 1`).get(owner) ?? null;
}
export function moneyCents(value, { signed = false } = {}) {
  const format = signed ? /^-?\d{1,9}(?:\.\d{1,2})?$/ : /^\d{1,9}(?:\.\d{1,2})?$/;
  if (!['number', 'string'].includes(typeof value) || !format.test(String(value)))
    problem(400, '请输入有效金额，最多九位整数、两位小数。');
  const [whole, fraction = ''] = String(value).replace('-', '').split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return String(value).startsWith('-') ? -amount : amount;
}
export function recordFundsBalance(db, owner, version, available, daily, stamp) {
  if (Math.abs(available) > 99999999999) problem(400, '记账后余额超出可记录的范围。');
  db.prepare('INSERT INTO supply_reports VALUES(?,?,?,?,?)').run(owner, version + 1, available, daily, stamp);
  checkSurvivalRecovery(db, owner, Date.parse(stamp));
  return { version: version + 1 };
}
export function saveSupplies(db, owner, body, stamp = new Date().toISOString()) {
  const available = moneyCents(body.available, { signed: true }), daily = moneyCents(body.daily);
  if (daily < 1) problem(400, '每日必要开销须大于零。');
  const previous = supplyReport(db, owner);
  const version = previous?.version ?? 0;
  if (body.version !== version) problem(409, '生活费记录已更新，请重新打开后核对。');
  const delta = available - (previous?.availableCents ?? 0);
  if (!previous || delta) {
    db.prepare(`INSERT INTO fund_entries(owner_id, kind, category, delta_cents, local_date) VALUES(?,?,?,?,?)`)
      .run(owner, previous ? 'adjustment' : 'opening', previous ? '余额校准' : '期初余额', delta, localDay(stamp, zoneOf(db, owner)));
  }
  return recordFundsBalance(db, owner, version, available, daily, stamp);
}
function inputs(db, owner, zone, ms, report = supplyReport(db, owner)) {
  const today = localDay(ms, zone);
  const from = new Date(Date.parse(today) - 6 * 86400000).toISOString().slice(0, 10);
  const asOf = new Date(ms).toISOString();
  const [health] = healthStates(db, owner, { summary: true, metric: 'life', window: { from, today, asOf } });
  const funds = report && report.recordedAt <= asOf && localDay(report.recordedAt, zone) >= from ? report : null;
  return { health, funds };
}
const warningScore = 40;
const warningDays = 7;

export function attentionSignals(db, owner, zone, ms = Date.now(), report) {
  const { health, funds } = inputs(db, owner, zone, ms, report);
  return {
    health: health && health.value <= warningScore ? { value: health.value, at: health.at } : null,
    funds: funds && funds.availableCents <= funds.dailyCents * warningDays ? funds : null,
  };
}
function stage({ health, funds }) {
  if (health?.value <= 15 && funds && funds.availableCents <= funds.dailyCents)
    return { level: 3, reason: 'both' };
  for (const [level, score, days] of [[2, 25, 3], [1, warningScore, warningDays]]) {
    const low = health != null && health.value <= score;
    const short = funds != null && funds.availableCents <= funds.dailyCents * days;
    if (low || short) return { level, reason: low && short ? 'both' : low ? 'health' : 'funds' };
  }
  return { level: 0 };
}

export function survivalChapter(db, owner) {
  return db.prepare("SELECT created_at FROM reward_deliveries WHERE owner_id=? AND kind='event' AND event_id='survival-3'").get(owner)?.created_at ?? null;
}
export function checkSurvivalRecovery(db, owner, ms) {
  const entered = survivalChapter(db, owner);
  if (!entered || db.prepare('SELECT 1 FROM reward_unlocks WHERE owner_id=? AND achievement_id=?').get(owner, selfSavior.id)) return;
  const zone = zoneOf(db, owner);
  const { health, funds } = inputs(db, owner, zone, ms);
  if (!health || !funds || health.value <= 40 || funds.availableCents <= 7 * funds.dailyCents) return;
  // A correction exposing an earlier healthy baseline is not a new recovery observation.
  const afterEntry = health.at.length === 10 ? health.at > localDay(entered, zone) : Date.parse(health.at) > Date.parse(entered);
  if (afterEntry && funds.recordedAt > entered)
    db.prepare('INSERT OR IGNORE INTO reward_unlocks(owner_id,achievement_id,unlocked_at,notify) VALUES(?,?,?,1)')
      .run(owner, selfSavior.id, new Date(ms).toISOString());
}

export function nextSurvivalChapter(db, owner, zone, ms) {
  const last = db.prepare(`SELECT id,event_id,acknowledged_at FROM reward_deliveries WHERE owner_id=?
    AND kind='event' AND event_id IN (?,?,?) ORDER BY event_id DESC LIMIT 1`).get(owner, ...chapterIds);
  const highest = last ? chapterIds.indexOf(last.event_id) + 1 : 0;
  if (highest === 3 && last.acknowledged_at) return null;
  const { level, reason } = stage(inputs(db, owner, zone, ms));
  if (level > highest) return { eventId: chapterIds[level - 1], reason };
  if (level && level === highest && !last.acknowledged_at) return { retryId: last.id, reason };
  return null;
}
