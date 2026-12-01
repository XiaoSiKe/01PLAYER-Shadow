import { lstatSync, readFileSync, readdirSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';

// The parent runs this file in a disposable child process so it can stop even a long native SQLite scan.
const backupDirectory = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[\da-f]{8}$/i;
const requiredBackupFiles = ['player.sqlite', 'community.json', 'keys.bin'];
const unknownBackup = {status:'unknown', latestAt:null, ageSeconds:null};

function fileSize(path, absent = null) {
  try { return lstatSync(path).size; }
  catch (error) { return error.code === 'ENOENT' ? absent : null; }
}

function validArchiveFile(path) {
  const info = lstatSync(path);
  return info.isFile() && info.size > 0;
}

function backupHealth(root, instanceId, demo) {
  if (!instanceId) return unknownBackup;
  let entries;
  try { entries = readdirSync(root, {withFileTypes:true}); }
  catch (error) {
    return error.code === 'ENOENT' ? { ...unknownBackup, status:'missing' } : unknownBackup;
  }
  const candidates = entries.filter(item=>item.isDirectory() && backupDirectory.test(item.name))
    .map(item=>item.name).sort().reverse();
  let uncertain = false;
  for (const name of candidates) {
    const dir = join(root, name), path = join(dir, 'manifest.json');
    try {
      const info = lstatSync(path);
      if (!info.isFile() || info.size > 65536) { uncertain = true; continue; }
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      if (manifest.instanceId !== instanceId || manifest.demo !== demo) continue;
      const time = Date.parse(manifest.created);
      if (manifest.format !== 1 || !Number.isFinite(time) || time > Date.now() ||
          !requiredBackupFiles.every(file => /^[0-9a-f]{64}$/.test(manifest.checksums?.[file]) &&
            validArchiveFile(join(dir, file)))) { uncertain = true; continue; }
      return {status:'available', latestAt:new Date(time).toISOString(), ageSeconds:(Date.now()-time)/1000};
    } catch { uncertain = true; }
  }
  return { ...unknownBackup, status:uncertain ? 'unknown' : 'missing' };
}

function storageProbe(paths) {
  const database = {ok:false, readMs:null, fileBytes:fileSize(paths.database), walBytes:null, journalMode:null,
    appliedMigrations:null, expectedMigrations:null, migrationsCurrent:null, errorCode:null};
  let diskTotalBytes = null, diskAvailableBytes = null, instanceId, demo, db;
  try {
    const disk = statfsSync(paths.dir);
    if (disk.bsize > 0 && disk.blocks > 0 && disk.bavail >= 0) {
      diskTotalBytes = disk.bsize * disk.blocks;
      diskAvailableBytes = disk.bsize * disk.bavail;
    }
  } catch { /* Unsupported or inaccessible volume. */ }
  try {
    const expected = readdirSync(new URL('./migrations/', import.meta.url)).filter(name => /^\d+[-_].*\.sql$/.test(name))
      .sort((a,b)=>parseInt(a)-parseInt(b));
    database.expectedMigrations = expected.length;
    const started = performance.now();
    db = new DatabaseSync(paths.database, {readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=150');
    database.journalMode = db.prepare('PRAGMA journal_mode').get().journal_mode;
    const count = db.prepare('SELECT count(*) AS count FROM schema_migrations').get().count;
    const applied = db.prepare('SELECT version,name FROM schema_migrations ORDER BY version LIMIT ?').all(expected.length + 1);
    database.appliedMigrations = count;
    database.migrationsCurrent = count === expected.length &&
      expected.every((name, i) => applied[i]?.version === parseInt(name) && applied[i]?.name === name);
    const meta = db.prepare('SELECT value FROM store_meta WHERE key=?');
    instanceId = meta.get('instance_id')?.value;
    const flag = meta.get('demo')?.value;
    if (!instanceId || !['0','1'].includes(flag)) throw Error('Invalid instance metadata');
    demo = flag === '1';
    database.readMs = performance.now() - started;
    database.walBytes = fileSize(paths.database + '-wal', 0);
    database.ok = true;
  } catch (error) {
    database.errorCode = error.code === 'ERR_SQLITE_ERROR' && Number.isInteger(error.errcode) ? 'SQLITE_' + error.errcode : 'PROBE_FAILED';
  } finally { db?.close(); }
  let memoryAvailableBytes = null;
  if (process.platform === 'linux') {
    try {
      const match = /^MemAvailable:\s+(\d+) kB$/m.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (match) memoryAvailableBytes = Number(match[1])*1024;
    } catch { /* The parent falls back to os.freemem(). */ }
  }
  return {database, diskTotalBytes, diskAvailableBytes, memoryAvailableBytes, backup:backupHealth(paths.backupRoot, instanceId, demo)};
}

function checkPages(path) {
  let db, status = 'error';
  const started = performance.now();
  try {
    db = new DatabaseSync(path, {readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=150');
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check === 'ok') status = 'ok';
  } catch { /* A malformed page can also make SQLite throw. */ }
  finally { db?.close(); }
  return {status, checkedAt:new Date().toISOString(), durationMs:performance.now()-started};
}

process.once('message', ({paths, runCheck}) => {
  const result = storageProbe(paths);
  const deliver = payload => process.send({phase:'complete', result:payload}, () => process.disconnect());
  if (!runCheck) return deliver(result);
  // Keep a successful read probe if the slower page scan reaches its deadline.
  process.send({phase:'read', result}, error => {
    if (error) return;
    const quickCheck = result.database.ok ? checkPages(paths.database) :
      {status:'error', checkedAt:new Date().toISOString(), durationMs:null};
    deliver({...result, quickCheck});
  });
});
