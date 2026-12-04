import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSuite } from '../server/api.mjs';
import { checkDatabase, controlPath, restore, snapshot, snapshotOnline } from '../server/storage.mjs';
import { paths, root } from '../server/paths.mjs';
import { serveMaintenance } from '../server/maintenance.mjs';
import { rewardPulse } from '../server/rewards.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { modelService, providerList } from '../server/model-providers.mjs';
import { command, ensurePlayer, openStore, taskReceipt } from '../server/db.mjs';
import { taskRow } from '../server/planning.mjs';
import { saveModel, seal } from '../server/settings.mjs';
import { domainAction, domainView } from '../server/domains.mjs';
import { decisionEvidence } from '../server/decision-evidence.mjs';

const execute = promisify(execFile);
test('在线快照核验期间可继续还原待办，备份恢复后保留当时的回收站、原关联和操作回执', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-task-snapshot-'));
  const service = createSuite({ env: { PLAYER_DATA_DIR: join(dir, 'live') } });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const owner = JSON.parse(readFileSync(service.paths.identity)).users[0].id;
  ensurePlayer(service.db, owner);
  const act = (action, body) => domainAction(service.db, owner, action, body);
  const goal = act('goal.save', { title: '临时主线' });
  const { id } = act('task.save', { title: '准备评图', goalId: goal.id, dueDate: '2026-12-01' });
  const body = { id, expectedUpdatedAt: taskRow(service.db, owner, id).updatedAt };
  const deleted = command(service.db, owner, 'delete-once', { route: 'domains/task.delete', body }, () => act('task.delete', body));
  const pending = snapshotOnline(service.paths, service.db);
  act('task.restore', { id, expectedUpdatedAt: deleted.updatedAt });
  assert.equal(taskRow(service.db, owner, id).goalId, goal.id);

  const restored = restore(await pending, join(dir, 'restored'));
  const copy = createSuite({ env: { PLAYER_DATA_DIR: restored } });
  try {
    assert.ok(!taskRow(copy.db, owner, id));
    assert.equal(taskReceipt(copy.db, owner, 'delete-once', 'domains/task.delete').updatedAt, deleted.updatedAt);
    domainAction(copy.db, owner, 'task.restore', { id, expectedUpdatedAt: deleted.updatedAt });
    assert.equal(taskRow(copy.db, owner, id).goalId, goal.id);
    assert.equal(taskRow(copy.db, owner, id).dueDate, '2026-12-01');
    assert.deepEqual(copy.db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { copy.close(); }
});

test('只读体检能查出断开的外键，备份拒绝发布缺少社区身份或外键不完整的副本', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'shadow-store-check-'));
  const service = createSuite({ env: { PLAYER_DATA_DIR: join(temp, 'store') } });
  t.after(() => { service.close(); rmSync(temp, { recursive: true, force: true }); });
  const archive = snapshot(service.paths, service.db);
  const { stdout } = await execute(process.execPath, [join(root, 'server/maintenance.mjs'), 'check', service.paths.database]);
  assert.deepEqual(JSON.parse(stdout), checkDatabase(join(archive, 'player.sqlite')));
  assert.equal(JSON.parse(stdout).integrity, 'ok');
  assert.deepEqual(JSON.parse(stdout).pendingMigrations, []);

  const alias = join(temp, 'maintenance.mjs');
  symlinkSync(join(root, 'server/maintenance.mjs'), alias, 'file');
  const linked = await execute(process.execPath, [alias, 'check', service.paths.database]);
  assert.deepEqual(JSON.parse(linked.stdout), JSON.parse(stdout), '发布软链接入口也必须实际执行维护命令');

  service.db.exec("INSERT INTO players(id,name,timezone) VALUES('unlinked','test','UTC')");
  assert.throws(() => snapshot(service.paths, service.db), /缺少对应社区身份/);
  service.db.exec("PRAGMA foreign_keys=OFF; INSERT INTO tasks(id,owner_id,title,status,created_at,updated_at) VALUES('orphan','missing','test','open','2026','2026'); PRAGMA foreign_keys=ON");
  assert.throws(() => checkDatabase(service.paths.database), /外键检查/);
  assert.throws(() => snapshot(service.paths, service.db), /外键检查/);
  assert.equal(readdirSync(service.paths.backupRoot).length, 1);
});

test('已删除社区账号的个人档案可以备份恢复，该账号仍不能登录', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-archived-account-'));
  const service = createSuite({ env: { PLAYER_DATA_DIR: join(dir, 'live') } });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  ensurePlayer(service.db, 'retired');
  domainAction(service.db, 'retired', 'goal.save', { title: '保留的原主线' });
  const community = JSON.parse(readFileSync(service.paths.identity, 'utf8'));
  community.deletedUserIds = ['retired'];
  writeFileSync(service.paths.identity, JSON.stringify(community), { mode: 0o600 });
  const dest = restore(snapshot(service.paths, service.db), join(dir, 'restored'));
  const restored = JSON.parse(readFileSync(join(dest, 'community.json'), 'utf8'));
  assert.ok(!restored.users.some(user => user.id === 'retired'));
  assert.deepEqual(restored.deletedUserIds, ['retired']);
  const db = new DatabaseSync(join(dest, 'player.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT title FROM goals WHERE owner_id='retired'").get().title, '保留的原主线');
  } finally { db.close(); }
});

test('换机恢复遇到较新版本的备份时，在交付目标目录前报错', t => {
  const temp = mkdtempSync(join(tmpdir(), 'shadow-newer-backup-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const service = createSuite({ env: { PLAYER_DATA_DIR: join(temp, 'instance') } });
  let archive;
  try {
    service.db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)')
      .run(999, '999-future.sql', new Date().toISOString());
    archive = snapshot(service.paths, service.db);
  } finally {
    service.close();
  }
  const target = join(temp, 'recovered');
  assert.throws(() => restore(archive, target), /迁移.*版本/);
  assert.equal(existsSync(target), false);
  assert.ok(!readdirSync(temp).some(name => name.startsWith('recovered.restore-')));
});

test('维护端点兼容当前操作系统和较长的中文临时路径', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-maint-path-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (process.platform === 'win32') {
    assert.match(controlPath(dir), /^\\\\\.\\pipe\\01p-[a-f0-9]{20}$/);
    return;
  }
  const longTemp = join(dir, '开发环境临时文件夹'.repeat(5));
  mkdirSync(longTemp);
  const alias = join(dir, 'alias');
  symlinkSync(longTemp, alias);
  assert.equal(controlPath(alias), controlPath(longTemp));
  const { stdout } = await execute(process.execPath, ['--input-type=module', '-e',
    "import { controlPath } from './server/storage.mjs'; console.log(controlPath(process.argv[1]));", dir],
    { cwd: root, env: { ...process.env, TMPDIR: longTemp } });
  assert.ok(Buffer.byteLength(stdout.trim()) <= 103);
});

function historicalDatabase(file, identity, version, stamp) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE store_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL) STRICT;
      BEGIN`);
    for (const { key, value } of identity)
      db.prepare('INSERT INTO store_meta VALUES(?,?)').run(key, value);
    const files = readdirSync(new URL('../server/migrations/', import.meta.url))
      .filter(name => /^\d+-.*\.sql$/.test(name) && parseInt(name) <= version)
      .sort();
    assert.equal(files.length, version);
    for (const name of files) {
      db.exec(readFileSync(new URL('../server/migrations/' + name, import.meta.url), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(parseInt(name), name, stamp);
    }
    db.exec('COMMIT');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

test('v35 旧待办升级为活跃行，删除与恢复保留指导委托的原任务外键', t => {
  const dir=mkdtempSync(join(tmpdir(),'player-task-trash-upgrade-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'player.sqlite'), stamp='2026-11-22T10:00:00.000Z';
  const legacy=historicalDatabase(file,[],35,stamp);
  try {
    legacy.prepare("INSERT INTO players(id,name,timezone) VALUES('old-player','旧玩家','UTC')").run();
    legacy.prepare("INSERT INTO tasks(id,owner_id,title,status,priority,created_at,updated_at) VALUES('task','old-player','旧待办','done',0,?,?)").run(stamp,stamp);
    legacy.prepare(`INSERT INTO coach_delegations(id,owner_id,endpoint,source_text,message_id,context_id,state,task_id,created_at)
      VALUES('coach','old-player','fixture','个人笔记','message','context','saved','task',?)`).run(stamp);
  } finally { legacy.close(); }
  const db=openStore(file);
  t.after(()=>db.close());
  assert.equal(db.prepare('SELECT updated_at FROM active_tasks WHERE id=?').get('task').updated_at,stamp);
  const removed=domainAction(db,'old-player','task.delete',{id:'task',expectedUpdatedAt:stamp});
  assert.equal(db.prepare('SELECT count(*) AS n FROM active_tasks').get().n,0);
  assert.equal(db.prepare('SELECT task_id FROM coach_delegations').get().task_id,'task');
  domainAction(db,'old-player','task.restore',{id:'task',expectedUpdatedAt:removed.updatedAt});
  assert.equal(db.prepare('SELECT status,priority FROM active_tasks JOIN coach_delegations ON task_id=active_tasks.id').get().priority,0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('v15 升级后保留历史动态原文与作者', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'player-social-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'player.sqlite');
  const stamp = '2026-11-22T10:00:00.000Z';
  const legacy = historicalDatabase(file, [], 15, stamp);
  try {
    legacy.prepare("INSERT INTO players VALUES('old-player','旧玩家','UTC')").run();
    legacy.prepare("INSERT INTO square_posts VALUES('old-post','old-player','校园旧动态',?)").run(stamp);
  } finally {
    legacy.close();
  }
  const db = openStore(file);
  t.after(() => db.close());
  const post = db.prepare('SELECT id,owner_id,body AS text,created_at,audience FROM square_posts').get();
  assert.deepEqual({ ...post }, { id: 'old-post', owner_id: 'old-player', text: '校园旧动态', created_at: stamp, audience: 'square' });
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('在线、离线备份命令和旧库升级前快照，旧版档案可恢复到新目录', async () => {
  const temp = mkdtempSync(join(tmpdir(), '01player-maintenance-'));
  const env = { ...process.env, PLAYER_DATA_DIR: join(temp, 'private'), PLAYER_DEMO: '0' };
  const cli = (...args) =>
    execute(process.execPath, ['server/maintenance.mjs', ...args], { cwd: root, env });
  let service, stop;
  try {
    service = createSuite({ env });
    assert.throws(() => createSuite({ env }), /另一个本地服务/);
    stop = await serveMaintenance(service.paths, service.db);
    const online = (await cli('backup')).stdout.trim();
    assert.equal(JSON.parse(readFileSync(join(online, 'manifest.json'))).reason, 'manual');
    const identity = service.db.prepare('SELECT key,value FROM store_meta').all();
    await stop();
    stop = null;
    service.close();
    service = null;
    const offline = (await cli('backup')).stdout.trim();
    assert.notEqual(online, offline);
    const target = join(temp, 'restored');
    await cli('restore', offline, target);
    const restored = createSuite({ env: { ...env, PLAYER_DATA_DIR: target } });
    restored.close();
    const p = paths(env);
    const oldFile = join(temp, 'v3.sqlite');
    const legacy = historicalDatabase(oldFile, identity, 3, '2020-01-01T00:00:00.000Z');
    legacy.exec(
      `INSERT INTO players(id,name,timezone) VALUES('admin','旧玩家','Asia/Shanghai');
       INSERT INTO achievements(id,owner_id,title,trigger,threshold,created_at) VALUES('old','admin','私下的旧勋章','manual',1,'2020');
       INSERT INTO vehicles(id,owner_id,name,kind,parking,created_at,updated_at) VALUES('v','admin','小绿','自行车','','2020','2020')`,
    );
    legacy.close();
    renameSync(oldFile, p.database);
    service = createSuite({ env });
    assert.ok(service.db.prepare('SELECT version FROM schema_migrations WHERE version=4').get());
    assert.equal(
      service.db.prepare("SELECT title FROM achievements WHERE id='old'").get().title,
      '私下的旧勋章',
    );
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM reward_unlocks WHERE notify=1').get().n, 0);
    assert.equal(
      rewardPulse(service.db, 'admin', 'after-upgrade', { interactive: false }).notice,
      null,
    );
    const pre = readdirSync(p.backupRoot).find(
      (n) =>
        JSON.parse(readFileSync(join(p.backupRoot, n, 'manifest.json'))).reason ===
        'before-migration',
    );
    assert.ok(pre);
    const old = new DatabaseSync(join(p.backupRoot, pre, 'player.sqlite'), { readOnly: true });
    assert.equal(
      old.prepare('SELECT max(version) AS version FROM schema_migrations').get().version,
      3,
    );
    old.close();
    const previousTarget = join(temp, 'restored-v3');
    await cli('restore', join(p.backupRoot, pre), previousTarget);
    const oldRestored = createSuite({ env: { ...env, PLAYER_DATA_DIR: previousTarget } });
    try {
      assert.equal(
        oldRestored.db.prepare("SELECT title FROM achievements WHERE id='old'").get().title,
        '私下的旧勋章',
      );
      assert.equal(oldRestored.db.prepare('SELECT COUNT(*) AS n FROM reward_unlocks WHERE notify=1').get().n, 0);
      assert.equal(rewardPulse(oldRestored.db, 'admin', 'restored', {}).notice, null);
      assert.deepEqual(oldRestored.db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      oldRestored.close();
    }
  } finally {
    if (stop) await stop();
    service?.close();
    rmSync(temp, { force: true, recursive: true });
  }
});

test('带模型配置的档案备份恢复时校验密钥配对，失败不发布半成品', (t) => {
  const temp = mkdtempSync(join(tmpdir(), '01player-paired-key-'));
  const dir = join(temp, 'private');
  const suite = createSuite({ env: { PLAYER_DATA_DIR: dir } });
  t.after(() => {
    suite.close();
    rmSync(temp, { force: true, recursive: true });
  });
  const keyFile = join(dir, 'keys.bin');
  const original = readFileSync(keyFile);
  saveModel(suite.db, original, {
    baseURL: 'http://localhost:8000', model: 'test-model', apiKey: 'fixture-only',
  });
  const archive = snapshot(suite.paths, suite.db);
  const target = join(temp, 'restored');
  const otherKey = randomBytes(32);
  writeFileSync(keyFile, otherKey);
  assert.throws(() => snapshot(suite.paths, suite.db), /密钥与已保存的连接不匹配/);
  assert.equal(readdirSync(suite.paths.backupRoot).length, 1);
  // Simulate an otherwise valid repack created from two different local backups.
  const manifestFile = join(archive, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  writeFileSync(join(archive, 'keys.bin'), otherKey);
  manifest.checksums['keys.bin'] = createHash('sha256').update(otherKey).digest('hex');
  writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.throws(() => restore(archive, target), /密钥与已保存的连接不匹配/);
  assert.equal(existsSync(target), false);
  assert.ok(readdirSync(temp).every(name => !name.startsWith('restored.restore-')));
});

test('含已选决定与未定草稿的 v4 档案原地升级、旧备份恢复后，历史字段和活动编号保持一致', (t) => {
  const temp = mkdtempSync(join(tmpdir(), '01player-decisions-v4-'));
  t.after(() => rmSync(temp, { force: true, recursive: true }));
  const env = { PLAYER_DATA_DIR: join(temp, 'private') };
  const pathsForFixture = paths(env);
  // Use this disposable installation's real community identity and encryption key.
  const initial = createSuite({ env });
  const identity = initial.db.prepare('SELECT key,value FROM store_meta').all();
  initial.close();

  const fixture = join(temp, 'v4.sqlite');
  const at = '2024-08-12T09:40:00.000Z';
  const old = historicalDatabase(fixture, identity, 4, at);
  let previous;
  try {
    old.exec('BEGIN');
    old.prepare("INSERT INTO players VALUES('admin','历史玩家','UTC')").run();
    old
      .prepare(
        `INSERT INTO activities (id,owner_id,kind,title,local_date,timezone,notes,created_at,updated_at,sort_time)
      VALUES('decision-fact','admin','decision','选哪本书','2024-08-12','UTC','选择 · 纸书',?,?,'09:40:00')`,
      )
      .run(at, at);
    old
      .prepare(
        `INSERT INTO activity_inputs(owner_id,activity_id,title,local_date,timezone,notes,details,tags)
      VALUES('admin','decision-fact','选哪本书','2024-08-12','UTC','选择 · 纸书','{}','[]')`,
      )
      .run();
    const write =
      old.prepare(`INSERT INTO decisions(id,owner_id,title,options,reason,choice,result,review_date,activity_id,created_at,updated_at)
      VALUES(?,'admin',?,?,?,?,?,?,?,?,?)`);
    write.run(
      'old-selection',
      '选哪本书',
      '["纸书","电子书"]',
      '可以批注',
      '纸书',
      '后来读完了',
      '2024-09-01',
      'decision-fact',
      at,
      at,
    );
    write.run('old-draft', '下周看什么', '["书","论文"]', '', '', '', null, null, at, at);
    old.exec('COMMIT');
    previous = old
      .prepare('SELECT * FROM decisions ORDER BY id')
      .all()
      .map((row) => ({ ...row }));
  } finally {
    old.close();
  }
  renameSync(fixture, pathsForFixture.database);

  function verifyUpgrade(suite) {
    const db = suite.db;
    assert.equal(
      db.prepare('SELECT name FROM schema_migrations WHERE version=5').get().name,
      '005-decision-evidence.sql',
    );
    const after = db.prepare('SELECT * FROM decisions ORDER BY id').all();
    assert.deepEqual(
      after.map(({ next_step, ...fields }) => fields),
      previous,
    );
    assert.ok(after.every((row) => row.next_step === ''));
    assert.deepEqual(decisionEvidence(db, 'admin', 'old-selection'), []);
    assert.deepEqual(decisionEvidence(db, 'admin', 'old-draft'), []);
    assert.equal(
      domainView(db, 'admin').decisions.find((d) => d.id === 'old-selection').activityId,
      'decision-fact',
    );
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  }

  const upgraded = createSuite({ env });
  try {
    verifyUpgrade(upgraded);
    domainAction(upgraded.db, 'admin', 'decision.save', {
      id: 'old-selection',
      expectedUpdatedAt: at,
      nextStep: '去还书',
    });
    assert.equal(
      upgraded.db.prepare("SELECT next_step FROM decisions WHERE id='old-selection'").get()
        .next_step,
      '去还书',
    );
  } finally {
    upgraded.close();
  }
  const auto = readdirSync(pathsForFixture.backupRoot).find(
    (n) =>
      JSON.parse(readFileSync(join(pathsForFixture.backupRoot, n, 'manifest.json'))).reason ===
      'before-migration',
  );
  assert.ok(auto);
  const archive = join(pathsForFixture.backupRoot, auto);
  const untouched = new DatabaseSync(join(archive, 'player.sqlite'), { readOnly: true });
  try {
    assert.equal(untouched.prepare('SELECT max(version) AS v FROM schema_migrations').get().v, 4);
    assert.deepEqual(
      untouched
        .prepare('SELECT * FROM decisions ORDER BY id')
        .all()
        .map((r) => ({ ...r })),
      previous,
    );
  } finally {
    untouched.close();
  }
  const target = join(temp, 'restored-v4');
  restore(archive, target);
  const recovered = createSuite({ env: { PLAYER_DATA_DIR: target } });
  try {
    verifyUpgrade(recovered);
  } finally {
    recovered.close();
  }
});

test('第九次迁移保留旧模型地址、默认选择和密钥作用域', (t) => {
  const dir = mkdtempSync(join(tmpdir(), '01player-shadow-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'player.sqlite'),
    key = randomBytes(32);
  const legacy = historicalDatabase(
    file,
    [
      { key: 'instance_id', value: 'local' },
      { key: 'demo', value: '0' },
    ],
    8,
    new Date().toISOString(),
  );
  try {
    legacy
      .prepare('INSERT INTO model_settings VALUES(1,?,?,?)')
      .run(
        'https://example.test/v1',
        'old-model',
        seal(key, 'fixture-key', 'model'),
      );
  } finally {
    legacy.close();
  }
  const db = openStore(file);
  try {
    const list = providerList(db);
    assert.deepEqual(
      { ...list.selected },
      { providerId: 'legacy', model: 'old-model' },
    );
    assert.equal(
      modelService(db, key).endpoint,
      'https://example.test/v1/chat/completions',
    );
    assert.equal(modelService(db, key).token, 'fixture-key');
    assert.equal(list.providers[0].name, '原有模型服务');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});
