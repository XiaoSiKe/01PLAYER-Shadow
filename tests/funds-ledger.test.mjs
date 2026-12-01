import assert from 'node:assert/strict';
import test from 'node:test';
import { command, ensurePlayer, openStore } from '../server/db.mjs';
import { changeFundEntry, fundMonth, readFundPage } from '../server/funds-ledger.mjs';
import { attentionSignals, saveSupplies, supplyReport } from '../server/survival.mjs';

const stamp = '2026-03-01T00:30:00.000Z';
function setup(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  for (const id of ['me', 'peer']) ensurePlayer(db, id, { timezone: 'America/Los_Angeles' });
  let seq = 0;
  function send(owner, action, body, key = 'fund-' + ++seq) {
    return command(db, owner, key, { action, body }, () => action === 'balance'
      ? saveSupplies(db, owner, body, stamp) : changeFundEntry(db, owner, action, body, stamp));
  }
  const month = (m = '2026-02', cursor) => fundMonth(db, 'me', m, cursor);
  const balance = () => supplyReport(db, 'me').availableCents;
  return { db, send, month, balance };
}
const expense = { kind: 'expense', category: '餐饮', localDate: '2026-02-28', amount: '13.28', note: '食堂午饭' };
test('旧余额作为起点，收支更正跨月与删除均更新可用余额；并发旧版本和重复回执不会重复扣款', t => {
  const { db, send, month, balance } = setup(t);
  db.prepare('INSERT INTO supply_reports VALUES(?,?,?,?,?)').run('me', 1, 10000, 3000, stamp);
  const first = send('me', 'save', expense, 'receipt');
  assert.equal(send('me', 'save', expense, 'receipt').id, first.id);
  assert.equal(balance(), 8672);
  assert.equal(month().expenseCents, 1328);
  assert.equal(month().incomeCents, 0);
  const income = { kind: 'income', category: '兼职', amount: '20.02', localDate: '2026-01-31', note: '' };
  send('me', 'save', income);
  assert.equal(balance(), 10674);
  send('me', 'save', { ...income, amount: '8.01', id: first.id, version: 1 });
  assert.equal(balance(), 12803);
  assert.equal(month().count, 0);
  assert.equal(month('2026-01').incomeCents, 2803);
  assert.deepEqual(month('2026-01').expenses, []);
  assert.throws(() => send('me', 'delete', { id: first.id, version: 1 }), { status: 409 });
  send('peer', 'balance', { available: 5, daily: 1, version: 0 });
  assert.throws(() => send('peer', 'delete', { id: first.id, version: 2 }), { status: 404 });
  assert.equal(fundMonth(db, 'peer', '2026-01').rows.length, 0);
  send('me', 'delete', { id: first.id, version: 2 }, 'remove');
  send('me', 'delete', { id: first.id, version: 2 }, 'remove');
  assert.equal(balance(), 12002);
  assert.equal(month('2026-01').count, 1);
});
test('余额可为负数，校准单列，分组统计与当前时区日期正确；异常输入或溢出全部回滚', t => {
  const { db, send, month, balance } = setup(t);
  send('me', 'balance', { available: 10, daily: 2, version: 0 });
  send('me', 'save', expense);
  assert.equal(balance(), -328);
  assert.equal(attentionSignals(db, 'me', 'America/Los_Angeles', Date.parse(stamp)).funds.availableCents, -328);
  send('me', 'balance', { available: 20, daily: 2, version: 2 });
  const m = month();
  assert.deepEqual([m.count, m.expenseCents, m.incomeCents], [1, 1328, 0]);
  assert.deepEqual(m.rows.map(r => [r.kind, r.deltaCents]), [['adjustment', 2328], ['expense', -1328], ['opening', 1000]]);
  assert.throws(() => send('me', 'save', { ...expense, id: m.rows[0].id, version: 1 }), { status: 400 });
  for (const invalid of [{ amount: 0 }, { amount: -1 }, { amount: '0.005' }, { category: '兼职' },
    { localDate: '2026-03-01' }, { localDate: '2026-02-30' }, { note: 'a'.repeat(201) },
    { kind: 'income', category: '生活费', amount: 999999999.99 }]) {
    assert.throws(() => send('me', 'save', { ...expense, ...invalid }), { status: 400 });
  }
  assert.equal(balance(), 2000);
  assert.equal(month().rows.length, 3);
  for (let i = 0; i < 41; i++) send('me', 'save', { ...expense, localDate: i % 2 ? '2026-02-27' : '2026-02-28', amount: '0.01' });
  const page1 = month(), page2 = month('2026-02', page1.next);
  assert.deepEqual(page1.expenses, [{ category: '餐饮', cents: 1369 }]);
  assert.equal(page1.rows.length, 40);
  assert.equal(page2.next, null);
  assert.equal(new Set([...page1.rows, ...page2.rows].map(r => r.id)).size, 44);
  const first = readFundPage(db, 'me', '2026-02');
  const stable = readFundPage(db, 'me', '2026-02', { cursor: first.next, version: first.version });
  assert.equal(stable.rows.length, 4);
  send('me', 'delete', { id: first.rows[0].id, version: first.rows[0].version });
  const changed = readFundPage(db, 'me', '2026-02', { cursor: first.next, version: first.version });
  const { account, ...current } = changed;
  assert.deepEqual(current, readFundPage(db, 'me', '2026-02'));
  assert.equal(account.report.version, current.version);
  assert.deepEqual(account.report, supplyReport(db, 'me'));
  assert.equal(changed.version, first.version + 1);
});
