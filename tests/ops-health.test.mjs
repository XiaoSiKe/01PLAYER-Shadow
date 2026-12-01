import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, openSync, readSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { openStore } from '../server/db.mjs';
import { paths as dataPaths } from '../server/paths.mjs';
import { createOpsHealth } from '../server/ops-health.mjs';

function fixture(t, options = {}) {
  const temp = mkdtempSync(join(tmpdir(),'shadow-ops-health-'));
  const paths = dataPaths({PLAYER_DATA_DIR:join(temp,'account-data')});
  mkdirSync(paths.dir);
  const monitor = createOpsHealth({paths,...options});
  t.after(async()=>{await monitor.close();rmSync(temp,{force:true,recursive:true});});
  return {paths, monitor};
}

function archive(paths, instanceId, ago, {partial = false, temporary = false} = {}) {
  const time = new Date(Date.now()-ago).toISOString();
  const folder = join(paths.backupRoot,time.replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8)+(temporary?'.tmp':''));
  mkdirSync(folder,{recursive:true});
  const checksums = {};
  for (const name of ['player.sqlite','community.json','keys.bin']) {
    checksums[name] = '0'.repeat(64);
    if (!partial || name !== 'keys.bin') writeFileSync(join(folder,name), 'fixture');
  }
  writeFileSync(join(folder,'manifest.json'),JSON.stringify({format:1,created:time,checksums,instanceId,demo:false}));
  return time;
}

test('单次采样可合并，连接只读，Prometheus 暴露真实数据库、磁盘和进程读数', async t=>{
  const {paths,monitor} = fixture(t);
  const db=openStore(paths.database,{instanceId:'PRIVATE-INSTANCE'});
  t.after(()=>db.close());
  db.exec("CREATE TABLE private_notes(note TEXT); INSERT INTO private_notes VALUES('PRIVATE-TEXT')");
  const version=()=>db.prepare('PRAGMA data_version').get().data_version;
  const before=version();
  assert.equal(monitor.latest(),null);
  assert.doesNotMatch(await monitor.metrics(),/player_sqlite_probe_success/);
  const first=monitor.sample(), concurrent=monitor.sample();
  assert.equal(first,concurrent);
  const s=await first;
  assert.equal(s.database.ok,true);assert.equal(s.database.journalMode,'wal');
  assert.equal(s.database.migrationsCurrent,true);assert.ok(s.database.appliedMigrations>0);
  assert.equal(s.database.quickCheck.status,'ok');assert.ok(s.database.quickCheck.durationMs>=0);
  assert.equal(s.backup.status,'missing');assert.ok(s.database.fileBytes>0);
  assert.ok(s.database.readMs>=0);assert.ok(s.database.walBytes>=0);
  assert.ok(s.host.diskAvailableBytes>0 && s.host.diskTotalBytes>=s.host.diskAvailableBytes);
  assert.ok(s.process.rssBytes>0 && s.host.memoryTotalBytes>=s.host.memoryAvailableBytes);
  assert.equal(s.host.cpuPercent,null);
  const next=await monitor.sample();
  assert.ok(Number.isFinite(next.host.cpuPercent) && Number.isFinite(next.process.cpuPercent));
  assert.equal(next.database.quickCheck.checkedAt,s.database.quickCheck.checkedAt);
  assert.equal(version(),before);
  const exposition=await monitor.metrics();
  assert.match(exposition,/^player_sqlite_probe_success 1$/m);
  assert.match(exposition,/^player_sqlite_quick_check_success 1$/m);
  assert.match(exposition,/^player_disk_available_ratio [\d.]+$/m);
  assert.match(exposition,/^player_ops_sample_timestamp_seconds \d+/m);
  assert.match(monitor.contentType,/text\/plain/);
  assert.doesNotMatch(exposition+JSON.stringify(next),/PRIVATE-INSTANCE|PRIVATE-TEXT|account-data|shadow-ops-health/);
});

test('真实数据页损坏和迁移偏差可分开报警，恢复后周期复查成功',async t=>{
  const {paths,monitor}=fixture(t,{quickCheckIntervalMs:1});
  const db=openStore(paths.database);
  db.exec("CREATE TABLE sample_page(val INTEGER); INSERT INTO sample_page VALUES(42)");
  db.exec("UPDATE schema_migrations SET name='unexpected.sql' WHERE version=1");
  const {rootpage}=db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='sample_page'").get();
  const {page_size}=db.prepare('PRAGMA page_size').get();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();
  // Only the deliberately unused table's root page in this new temporary DB is damaged.
  const pos=(rootpage-1)*page_size, original=Buffer.alloc(1);
  const fd=openSync(paths.database,'r+');
  try {
    readSync(fd,original,0,1,pos);
    writeSync(fd,Buffer.from([255]),0,1,pos);
    const bad=await monitor.sample();
    assert.equal(bad.database.ok,true);assert.equal(bad.database.quickCheck.status,'error');assert.equal(bad.database.migrationsCurrent,false);
    assert.match(await monitor.metrics(),/^player_sqlite_quick_check_success 0$/m);
  } finally {writeSync(fd,original,0,1,pos);closeSync(fd);}
  const {DatabaseSync}=await import('node:sqlite');
  const restored = new DatabaseSync(paths.database);
  restored.exec("UPDATE schema_migrations SET name='001-core.sql' WHERE version=1");
  restored.close();
  const good=await monitor.sample();assert.equal(good.database.migrationsCurrent,true);assert.equal(good.database.quickCheck.status,'ok');
});

test('备份新鲜度按实例匹配，其他实例、临时目录、缺件均不能作为有效备份',async t=>{
  const {paths,monitor}=fixture(t);
  const db=openStore(paths.database,{instanceId:'self'});t.after(()=>db.close());
  archive(paths,'other',10000);
  archive(paths,'self',8000,{temporary:true});
  assert.equal((await monitor.sample()).backup.status,'missing');
  archive(paths,'self',6000,{partial:true});
  assert.equal((await monitor.sample()).backup.status,'unknown');
  const time=archive(paths,'self',3600000);
  const backup=(await monitor.sample()).backup;
  assert.equal(backup.status,'available');assert.equal(backup.latestAt,time);assert.ok(backup.ageSeconds>=3600);
});

test('未创建数据库不会被探针建库，恢复数据后再次取样可看到成功，关闭后停止',async t=>{
  const {paths,monitor}=fixture(t);
  const first=await monitor.sample();
  assert.equal(first.database.ok,false);assert.equal(first.database.quickCheck.status,'error');assert.equal(first.backup.status,'unknown');
  assert.equal(existsSync(paths.database),false);
  assert.match(await monitor.metrics(),/^player_sqlite_probe_success 0$/m);
  const db=openStore(paths.database);t.after(()=>db.close());
  assert.equal((await monitor.sample()).database.quickCheck.status,'ok');
  await monitor.close();
  await assert.rejects(monitor.sample(),/closed/);
});

test('定时采样、并发刷新和超时不会阻塞调用线程或写入数据库',async t=>{
  const second = Promise.withResolvers();
  let delivered = 0;
  const {paths,monitor}=fixture(t,{intervalMs:25,onSample(){if (++delivered === 2) second.resolve();}});
  const db=openStore(paths.database);t.after(()=>db.close());
  const deadline = setTimeout(() => second.reject(Error('Timed sampler did not publish')), 5000);
  try {
    monitor.start();
    monitor.start();
    await second.promise;
  } finally { clearTimeout(deadline); }
  await monitor.close();
  const stalled=createOpsHealth({paths,probeTimeoutMs:1});
  t.after(()=>stalled.close());
  const snapshot=await stalled.sample();
  assert.equal(snapshot.database.errorCode,'PROBE_TIMEOUT');
  assert.equal(snapshot.database.quickCheck.status,'error');
  assert.ok(snapshot.process.rssBytes>0);
});
