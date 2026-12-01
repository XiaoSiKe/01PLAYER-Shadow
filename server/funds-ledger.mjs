import { fundCategories } from '../shared/funds.js';
import { choice, date, localDay, problem, string, zoneOf } from './domain-common.mjs';
import { attentionSignals, moneyCents, recordFundsBalance, supplyReport } from './survival.mjs';

export function validateFundMonth(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) problem(400, '请选择有效的账单月份。');
  return month;
}

export function fundMonth(db, owner, month, cursor) {
  validateFundMonth(month);
  const range = [owner, month + '-01', month + '-31'];
  const bounds = 'owner_id=? AND local_date BETWEEN ? AND ?';
  const totals = db.prepare(`SELECT kind, category, sum(delta_cents) AS cents, count(*) AS count
    FROM fund_entries WHERE ${bounds} AND kind IN ('income','expense') GROUP BY kind, category ORDER BY abs(sum(delta_cents)) DESC, category`).all(...range);
  let incomeCents = 0, expenseCents = 0, count = 0;
  const expenses = [];
  for (const row of totals) {
    count += row.count;
    if (row.kind === 'income') incomeCents += row.cents;
    else {
      expenseCents -= row.cents;
      expenses.push({ category: row.category, cents: -row.cents });
    }
  }
  const after = cursor?.match(/^(\d{4}-\d{2}-\d{2})\.(\d{1,15})$/);
  if (cursor && (!after || !after[1].startsWith(month + '-'))) problem(400, '流水分页位置无效。');
  const rows = db.prepare(`SELECT id, version, kind, category, delta_cents AS deltaCents, local_date AS localDate, note
    FROM fund_entries WHERE ${bounds} ${after ? 'AND (local_date,id)<(?,?)' : ''}
    ORDER BY local_date DESC,id DESC LIMIT 41`).all(...range, ...(after ? [after[1], Number(after[2])] : []));
  const more = rows.length > 40;
  if (more) rows.pop();
  const last = rows.at(-1);
  return { month, incomeCents, expenseCents, count, expenses, rows, next: more ? last.localDate + '.' + last.id : null };
}

// Balance, totals and rows must describe the same SQLite read snapshot, including on replay.
export function readFundPage(db, owner, month, { cursor, version, receipt = false } = {}) {
  db.exec('BEGIN');
  try {
    const report = supplyReport(db, owner);
    const current = report?.version ?? 0;
    // If a different device moved or deleted a row, start pagination again at the latest first page.
    const expired = version != null && String(current) !== String(version);
    const statement = { ...fundMonth(db, owner, month, expired ? null : cursor), version: current };
    let result = statement;
    if (receipt || expired) {
      const account = { report, warning: attentionSignals(db, owner, zoneOf(db, owner), Date.now(), report).funds };
      result = receipt ? { ...account, statement } : { ...statement, account };
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Called inside the shared idempotent command transaction, including the balance snapshot.
export function changeFundEntry(db, owner, action, body, stamp = new Date().toISOString()) {
  const report = supplyReport(db, owner);
  if (!report) problem(409, '请先设置账本的起始余额。');
  let old;
  if (body.id !== undefined || action === 'delete') {
    if (!Number.isSafeInteger(body.id) || body.id < 1) problem(400, '流水编号无效。');
    old = db.prepare('SELECT * FROM fund_entries WHERE owner_id=? AND id=?').get(owner, body.id);
    if (!old) problem(404, '这笔流水已删除或不存在。');
    if (!Object.hasOwn(fundCategories, old.kind)) problem(400, '请通过校准余额调整账本。');
    if (old.version !== body.version) problem(409, '这笔流水已更新，请重新打开后核对。');
  }
  let delta = 0, id = old?.id;
  if (action === 'delete') {
    db.prepare('DELETE FROM fund_entries WHERE owner_id=? AND id=?').run(owner, id);
  } else {
    const kind = choice(body.kind, Object.keys(fundCategories), '收支类型');
    const category = choice(body.category, fundCategories[kind], '收支分类');
    const localDate = date(body.localDate);
    if (!localDate || localDate > localDay(stamp, zoneOf(db, owner))) problem(400, '请选择今天或之前的记账日期。');
    const amount = moneyCents(body.amount);
    if (!amount) problem(400, '记账金额须大于零。');
    delta = kind === 'expense' ? -amount : amount;
    const note = string(body.note, '备注', 200);
    if (old) {
      db.prepare(`UPDATE fund_entries SET version=version+1,kind=?,category=?,delta_cents=?,local_date=?,note=?
        WHERE owner_id=? AND id=?`).run(kind, category, delta, localDate, note, owner, id);
    } else {
      id = Number(db.prepare(`INSERT INTO fund_entries(owner_id,kind,category,delta_cents,local_date,note)
        VALUES(?,?,?,?,?,?)`).run(owner, kind, category, delta, localDate, note).lastInsertRowid);
    }
  }
  const balance = report.availableCents + delta - (old?.delta_cents ?? 0);
  recordFundsBalance(db, owner, report.version, balance, report.dailyCents, stamp);
  return { id };
}
