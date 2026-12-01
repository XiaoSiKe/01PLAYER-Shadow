import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, ensurePlayer, command, committedCommand } from '../server/db.mjs';
import { healthAction, healthView } from '../server/health.mjs';
import { owned, save } from '../server/domain-common.mjs';
import { domainAction } from '../server/domains.mjs';

test('共用更新在 SQL 写入时校验所读版本，陈旧快照不能覆盖另一连接的结果', t => {
  const dir = mkdtempSync(join(tmpdir(), 'player-record-version-'));
  const path = join(dir, 'data.sqlite');
  const a = openStore(path), b = openStore(path);
  t.after(() => { a.close(); b.close(); rmSync(dir, { recursive: true, force: true }); });
  ensurePlayer(a, 'player');
  const { id } = domainAction(a, 'player', 'book.save', { title: '初稿' });
  const stale = owned(a, 'player', 'books', id);
  domainAction(b, 'player', 'book.save', { id, expectedUpdatedAt: stale.updated_at, title: '已修订' });
  assert.throws(() => save(a, 'player', 'books', stale, { title: '旧窗口' }), { status: 409 });
  assert.equal(owned(b, 'player', 'books', id).title, '已修订');
});

const date = '2026-11-22';
const head =
  'title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,duration_seconds,rpe';
const csvRow = (set, weight = 40, title = '背部训练') =>
  [
    title,
    '"22 Nov 2026, 15:00"',
    '"22 Nov 2026, 15:40"',
    '"周末,补记"',
    '划船',
    '',
    '背部',
    set,
    'normal',
    weight,
    12,
    '',
    7,
  ].join(',');
const csv = [head, csvRow(0), csvRow(1)].join('\r\n');
const api = {
  id: 'hevy-id',
  title: '背部训练',
  start_time: '2026-11-22T07:00:00Z',
  end_time: '2026-11-22T07:40:00Z',
  exercises: [{ title: '划船', sets: [{ index: 0, type: 'normal', reps: 12, weight_kg: 40 }] }],
};
function setup(t) {
  const db = openStore(':memory:');
  t.after(() => db.close());
  ensurePlayer(db, 'a', { timezone: 'Asia/Shanghai' });
  ensurePlayer(db, 'b');
  return {
    db,
    act: (op, data) => healthAction(db, 'a', op, data),
    view: (params) => healthView(db, 'a', params),
  };
}
test('migrations, identity binding, durable commit and idempotency across two connections', (t) => {
  const dir = mkdtempSync(join(tmpdir(), '01player-core-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'player.db'),
    a = openStore(path, { instanceId: 'same' }),
    b = openStore(path, { instanceId: 'same' });
  try {
    assert.throws(() => openStore(path, { instanceId: 'other' }), /不匹配/);
    assert.throws(() => openStore(path, { instanceId: 'same', demo: true }), /不匹配/);
    ensurePlayer(a, 'player');
    const body = { notes: '私人正文', kind: 'journal', title: '日记' };
    assert.equal(committedCommand(b, 'player', 'request', body), null);
    const first = command(a, 'player', 'request', body, () =>
      healthAction(a, 'player', 'log', body),
    );
    const repeat = command(b, 'player', 'request', { ...body }, () =>
      assert.fail('must not run twice'),
    );
    assert.equal(first.id, repeat.id);
    assert.equal(repeat.replayed, true);
    assert.deepEqual(committedCommand(b, 'player', 'request', body), repeat);
    assert.equal(committedCommand(b, 'other-player', 'request', body), null);
    assert.throws(
      () => committedCommand(b, 'player', 'request', { ...body, title: '不同请求' }),
      (e) => e.status === 409,
    );
    assert.ok(
      !JSON.stringify(b.prepare('SELECT * FROM command_receipts').all()).includes('私人正文'),
    );
    assert.throws(
      () => command(b, 'player', 'request', { ...body, title: 'changed' }, () => {}),
      (e) => e.status === 409,
    );
    assert.throws(() =>
      command(b, 'player', 'rollback', body, () => {
        healthAction(b, 'player', 'log', body);
        throw Error('abort');
      }),
    );
    assert.equal(healthView(a, 'player').records.length, 1);
    healthAction(a, 'player', 'update', {
      id: first.id,
      version: first.version,
      title: '一号编辑',
    });
    assert.throws(
      () =>
        healthAction(b, 'player', 'update', {
          id: first.id,
          version: first.version,
          title: '二号编辑',
        }),
      (e) => e.status === 409,
    );
    assert.deepEqual(a.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(a.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally {
    b.close();
    a.close();
  }
  const reopened = openStore(path, { instanceId: 'same' });
  assert.equal(healthView(reopened, 'player').records[0].title, '一号编辑');
  reopened.close();
});
test('CSV preview and explicitly merge vague manual entry with import; undo keeps both separate on replay', (t) => {
  const { act, view } = setup(t);
  const quick = act('log', {
    kind: 'workout',
    title: '练了背',
    period: '下午',
    localDate: date,
    notes: '自己的感受',
  });
  const pre = act('preview', { csv }).workouts[0];
  assert.equal(pre.status, 'candidate');
  assert.equal(pre.candidates[0].id, quick.id);
  assert.equal(pre.durationMinutes, 40);
  assert.equal(pre.setCount, 2);
  assert.equal(view().records.length, 1);
  const merged = act('import', {
    csv,
    matches: [{ externalId: pre.externalId, keepId: quick.id, keepVersion: quick.version }],
  });
  assert.equal(merged.merged, 1);
  const reversed = [head, csvRow(1), csvRow(0)].join('\n');
  assert.equal(act('import', { csv: reversed }).skipped, 1);
  const record = view().records[0];
  assert.equal(view().records.length, 1);
  assert.equal(record.durationMinutes, 40);
  assert.equal(record.notes, '自己的感受');
  assert.equal(record.details.exercises[0].sets.length, 2);
  const changed = [head, csvRow(0, 45), csvRow(1, 45)].join('\n');
  assert.equal(act('preview', { csv: changed }).workouts[0].status, 'updated');
  act('import', { csv: changed });
  assert.equal(view().records[0].details.exercises[0].sets[0].weightKg, 45);
  act('unmerge', { mergeId: record.mergedIds[0] });
  assert.equal(view().records.length, 2);
  assert.equal(view().candidates.length, 0);
  assert.equal(view().records.find((r) => r.id === quick.id).durationMinutes, null);
  act('import', { csv });
  assert.equal(view().records.length, 2);
  assert.equal(view().candidates.length, 0);
});
test('late sync, source withdrawal and user corrections retain the manual contribution', (t) => {
  const { act, view } = setup(t);
  const manual = act('log', {
    kind: 'workout',
    title: '背部训练',
    startedAt: api.start_time,
    notes: '私人心得',
  });
  const run = (workouts) => act('sync-import', { workouts, sourceAccount: 'hevy-account' });
  assert.equal(run([api]).merged, 1);
  const merged = view().records[0];
  assert.equal(merged.id, manual.id);
  assert.equal(merged.durationMinutes, 40);
  act('update', { id: manual.id, version: merged.version, notes: '修正心得' });
  run([{ ...api, end_time: '2026-11-22T07:50:00Z' }]);
  assert.equal(view().records[0].durationMinutes, 50);
  act('sync-import', { workouts: [], sourceAccount: 'hevy-account', deletedIds: [api.id] });
  const r = view().records[0];
  assert.equal(r.notes, '修正心得');
  assert.equal(r.durationMinutes, null);
  assert.equal(r.sources.length, 1);
  run([api]);
  assert.equal(view().records.length, 1);
  assert.equal(view().records[0].durationMinutes, 40);
});
test('cross-provider exact matches count once; ambiguous distinct same-day workouts stay separate', (t) => {
  const { act, view } = setup(t);
  act('import', { csv });
  assert.equal(act('sync-import', { workouts: [api], sourceAccount: 'hevy-account' }).merged, 1);
  assert.equal(view().records[0].sources.length, 2);
  act('sync-import', {
    workouts: [{ ...api, id: 'second-session', start_time: '2026-11-22T07:10:00Z' }],
    sourceAccount: 'hevy-account',
  });
  assert.equal(view().records.length, 2);
  assert.equal(view().candidates.length, 0);
});

test('API 主来源撤回后仍可更正归并记录，重新同步与拆分保留正确归属', (t) => {
  const { act, view } = setup(t);
  const sync = (workouts, deletedIds = []) =>
    act('sync-import', { workouts, deletedIds, sourceAccount: 'account' });
  sync([api]);
  const rootId = view().records[0].id;
  act('import', { csv });
  const [childId] = view().records[0].mergedIds;
  sync([], [api.id]);
  const record = view().records[0];
  assert.equal(record.id, rootId);
  assert.deepEqual(
    record.sources.map((s) => s.provider),
    ['hevy-csv'],
  );
  const edited = act('update', {
    id: rootId,
    version: record.version,
    title: '自定义名称',
    notes: '',
    durationMinutes: 25,
    details: { energy: 0 },
  });
  assert.equal(edited.title, '自定义名称');
  assert.equal(edited.notes, '');
  assert.equal(edited.durationMinutes, 25);
  assert.equal(edited.endedAt, null);
  assert.equal(view().states.find((s) => s.metric === 'energy').value, 0);
  sync([{ ...api, description: '上游修订', end_time: '2026-11-22T08:00:00Z' }]);
  assert.equal(view().records.length, 1);
  assert.equal(view().records[0].notes, '');
  assert.equal(view().records[0].durationMinutes, 25);
  act('unmerge', { mergeId: childId });
  const split = view().records;
  assert.equal(split.find((r) => r.id === rootId).title, '自定义名称');
  assert.equal(split.find((r) => r.id === childId).durationMinutes, 40);
  assert.equal(split.find((r) => r.id === childId).details.energy, undefined);
});

test('手记校验保留请求原值，组次损坏的同步返回可处理的格式错误', (t) => {
  const { db, act, view } = setup(t);
  const body = { title: '上午自评', kind: 'health', details: Object.freeze({ energy: '0' }) };
  const record = command(db, 'a', 'same-form', body, () => act('log', body));
  assert.equal(record.details.energy, 0);
  assert.equal(body.details.energy, '0');
  assert.equal(committedCommand(db, 'a', 'same-form', body).id, record.id);
  const bad = { ...api, id: 'unreadable-set', exercises: [{ title: '划船', sets: [null] }] };
  assert.throws(
    () => act('sync-import', { workouts: [api, bad], sourceAccount: 'account' }),
    (e) => e.status === 400,
  );
  assert.equal(view().records.length, 1);
});

test('CSV 保留训练的动作顺序，缺少发生时间的同步整批回滚后可重新提交', (t) => {
  const { act, view } = setup(t);
  const rows = [csvRow(0).replace('划船', 'Z press'), csvRow(0).replace('划船', 'A row')];
  act('import', { csv: [head, ...rows].join('\n') });
  const titles = () => view().records[0].details.exercises.map((e) => e.title);
  assert.deepEqual(titles(), ['Z press', 'A row']);
  const indexed = [head + ',exercise_index', rows[0] + ',10', rows[1] + ',2'].join('\n');
  assert.equal(act('import', { csv: indexed }).updated, 1);
  assert.deepEqual(titles(), ['A row', 'Z press']);
  const run = (workouts) => act('sync-import', { workouts, sourceAccount: 'account' });
  assert.throws(
    () => run([api, { id: 'later', title: '缺开始时间' }]),
    (e) => e.status === 400,
  );
  assert.equal(view().records[0].sources.length, 1);
  assert.equal(view().records.length, 1);
  assert.equal(run([api]).merged, 1);
});
test('source IDs and internal references cannot cross owners; reimport after delete or purge does not resurrect private notes', (t) => {
  const { db, act, view } = setup(t);
  act('import', { csv });
  const root = view().records[0];
  assert.throws(
    () => healthAction(db, 'b', 'delete', { id: root.id, version: root.version }),
    (e) => e.status === 404,
  );
  assert.throws(
    () =>
      db.prepare("INSERT INTO activity_sources VALUES('b',?,'x','a','external','h')").run(root.id),
    /FOREIGN KEY/,
  );
  const trash = act('delete', { id: root.id, version: root.version });
  assert.equal(view().records.length, 0);
  assert.equal(view().trash.length, 1);
  assert.equal(act('import', { csv }).skipped, 1);
  act('restore', trash);
  const restored = view().records[0];
  assert.equal(restored.id, root.id);
  const again = act('delete', { id: root.id, version: restored.version });
  act('purge', again);
  assert.equal(view().trash.length, 0);
  assert.equal(act('preview', { csv }).workouts[0].status, 'deleted');
  assert.equal(act('import', { csv }).skipped, 1);
  assert.equal(act('sync-import', { workouts: [api], sourceAccount: 'x' }).skipped, 1);
  for (const table of [
    'activities',
    'activity_inputs',
    'activity_sources',
    'workout_exercises',
    'workout_sets',
  ])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0);
  assert.equal(healthAction(db, 'b', 'import', { csv }).created, 1);
});
test('训练在回收站时另一渠道首次同步保持隐藏，恢复、上游撤回与永久删除贯通', (t) => {
  const { act, view } = setup(t);
  const sync = (workouts, deletedIds = []) =>
    act('sync-import', { workouts, deletedIds, sourceAccount: 'account' });
  sync([api]);
  const first = view().records[0];
  act('delete', first);
  assert.equal(act('preview', { csv }).workouts[0].status, 'deleted');
  act('import', { csv });
  assert.equal(view().records.length, 0);
  assert.equal(view().trash.length, 1);
  act('restore', view().trash[0]);
  const restored = view().records[0];
  assert.equal(restored.id, first.id);
  assert.equal(restored.sources.length, 2);
  act('delete', restored);
  sync([], [api.id]);
  assert.equal(sync([{ ...api, end_time: '2026-11-22T08:00:00Z' }]).updated, 1);
  assert.equal(view().records.length, 0);
  act('restore', view().trash[0]);
  assert.equal(view().records[0].durationMinutes, 60);
  act('purge', act('delete', view().records[0]));
  assert.equal(act('import', { csv }).skipped, 1);
  assert.equal(sync([api]).skipped, 1);
  assert.equal(view().records.length, 0);
});

test('回收站里同名同时的来源遇到两个新编号时保留两场独立训练', (t) => {
  const { act, view } = setup(t);
  act('import', { csv });
  act('delete', view().records[0]);
  const result = act('sync-import', {
    workouts: [api, { ...api, id: 'different' }],
    sourceAccount: 'account',
  });
  assert.equal(result.merged, 0);
  assert.equal(view().records.length, 2);
  assert.equal(view().trash.length, 1);
});

test('imperial export, quoted description, DST interval and malformed mixed batch', (t) => {
  const { act, view } = setup(t);
  const h = head.replace('weight_kg', 'weight_lbs,distance_miles');
  const line = [
    'Gym',
    '"Oct 1, 2026, 8:28 PM"',
    '"Oct 1, 2026, 9:08 PM"',
    '"a, b"',
    'Bench',
    '',
    '',
    0,
    'normal',
    100,
    1,
    10,
    '',
    8,
  ].join(',');
  act('import', { csv: h + '\n' + line, timezone: 'America/New_York' });
  const row = view().records[0];
  assert.equal(row.startedAt, '2026-10-02T00:28:00.000Z');
  assert.equal(row.localDate, '2026-10-01');
  const set = row.details.exercises[0].sets[0];
  assert.ok(Math.abs(set.weightKg - 45.359237) < 1e-7);
  assert.equal(set.distanceMeters, 1609.344);
  assert.throws(
    () => act('import', { csv: csv + '\n' + csvRow(0).replaceAll('22 Nov 2026', '32 Nov 2026') }),
    (e) => e.status === 400,
  );
  assert.equal(view().records.length, 1);
  assert.throws(
    () =>
      act('preview', {
        csv: csv.replaceAll('22 Nov 2026, 15:00', '01 Nov 2026, 01:30'),
        timezone: 'America/New_York',
      }),
    (e) => e.status === 400,
  );
});
test('timeline keysets, precision, overlapping durations, evidence-only health stats and partial coverage', (t) => {
  const { db, act, view } = setup(t);
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  act('log', {
    kind: 'health',
    title: '自评',
    startedAt: today + 'T09:00:00+08:00',
    details: { energy: 80, life: 88 },
  });
  act('log', {
    kind: 'workout',
    title: '健身',
    startedAt: today + 'T11:00:00+08:00',
    endedAt: today + 'T11:30:00+08:00',
  });
  act('log', {
    kind: 'reading',
    title: '阅读',
    startedAt: today + 'T11:10:00+08:00',
    endedAt: today + 'T11:40:00+08:00',
  });
  const vague = act('log', { kind: 'journal', title: '书评', localDate: today, period: '下午' });
  assert.equal(vague.startedAt, null);
  const snap = view({ limit: 2 });
  assert.equal(snap.weekly.durationMinutes, 40);
  assert.equal(snap.weekly.unknownDuration, 2);
  assert.equal(snap.states.find((s) => s.metric === 'energy').value, 74);
  assert.equal(snap.states.find((s) => s.metric === 'life').source, 'self');
  const next = view({ cursor: snap.nextCursor, limit: 2 });
  assert.equal(next.nextCursor, null);
  assert.equal(new Set([...snap.records, ...next.records].map((r) => r.id)).size, 4);
  assert.deepEqual(healthView(db, 'guest').states, []);
  assert.throws(
    () => view({ cursor: 'bad' }),
    (e) => e.status === 400,
  );
});
test('相同时间标题的不同来源编号保留两场，跨时区重试保持原发生日，冲突批次回滚', (t) => {
  const { act, db, view } = setup(t);
  const quick = act('log', { kind: 'workout', title: api.title, startedAt: api.start_time });
  const duplicate = { ...api, id: 'other-workout' };
  let result = act('sync-import', { sourceAccount: 'acct', workouts: [api, duplicate] });
  assert.equal(result.created, 2);
  assert.equal(result.merged, 0);
  assert.equal(view().records.length, 3);
  ensurePlayer(db, 'a', { timezone: 'America/Los_Angeles' });
  result = act('sync-import', { sourceAccount: 'acct', workouts: [api, api] });
  assert.equal(result.updated, 0);
  assert.equal(result.skipped, 1);
  assert.equal(view().records.find((r) => r.id !== quick.id).timezone, 'Asia/Shanghai');
  assert.throws(
    () =>
      act('sync-import', { sourceAccount: 'acct', workouts: [api, { ...api, title: '不同版本' }] }),
    (e) => e.status === 409,
  );
  assert.throws(
    () => act('sync-import', { sourceAccount: 'acct', workouts: [api], deletedIds: [api.id] }),
    (e) => e.status === 409,
  );
  assert.equal(view().records.length, 3);
  const external = view().records.find((r) => r.sources.some((s) => s.externalId === api.id));
  act('purge', act('delete', { id: external.id, version: external.version }));
  result = act('sync-import', {
    sourceAccount: 'acct',
    workouts: [{ ...api, id: 'third-workout' }],
  });
  assert.equal(result.created, 1);
});
test('并行预览和提交时，已导入的候选仍能合并，旧版本匹配则整批回滚', (t) => {
  const { act, view } = setup(t);
  const quick = act('log', { kind: 'workout', title: '随手记', localDate: date, period: '下午' });
  const preview = act('preview', { csv }).workouts[0];
  const matches = [
    { externalId: preview.externalId, keepId: quick.id, keepVersion: quick.version },
  ];
  act('import', { csv });
  assert.equal(act('import', { csv, matches }).merged, 1);
  assert.equal(view().records.length, 1);
  const merged = view().records[0];
  act('unmerge', { mergeId: merged.mergedIds[0] });
  act('update', {
    id: quick.id,
    version: view().records.find((r) => r.id === quick.id).version,
    title: '新版本',
  });
  assert.throws(
    () => act('import', { csv, matches }),
    (e) => e.status === 409,
  );
  assert.equal(view().records.length, 2);
  assert.equal(view().records.find((r) => r.id === quick.id).title, '新版本');
});
