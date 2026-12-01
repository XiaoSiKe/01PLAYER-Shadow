import { fork } from 'node:child_process';
import { cpus, freemem, totalmem } from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { Gauge, Registry } from '@prometheus-io/client';

const probeFile = new URL('./ops-health-worker.mjs', import.meta.url);
const unavailableBackup = {status:'unknown', latestAt:null, ageSeconds:null};
const pendingCheck = {status:'pending', checkedAt:null, durationMs:null};

function cpuCounters() {
  let total = 0, idle = 0;
  for (const core of cpus()) {
    total += Object.values(core.times).reduce((sum,value) => sum + value, 0);
    idle += core.times.idle;
  }
  return {total, idle, process:process.cpuUsage(), at:performance.now()};
}

const metricDefinitions = [
  ['player_ops_sample_timestamp_seconds', 'Unix time of the last completed sample.', s=>Date.parse(s.sampledAt)/1000],
  ['player_host_cpu_utilization_ratio', 'Fraction of host CPU time spent outside idle during the sample window.', s=>ratio(s.host.cpuPercent,100)],
  ['player_host_memory_total_bytes', 'Total physical memory reported by the operating system.', s=>s.host.memoryTotalBytes],
  ['player_host_memory_available_bytes', 'Available host memory on Linux, OS-reported free memory on other platforms.', s=>s.host.memoryAvailableBytes],
  ['player_disk_total_bytes', 'Total bytes on the volume holding player data.', s=>s.host.diskTotalBytes],
  ['player_disk_available_bytes', 'Bytes available to this process on the volume holding player data.', s=>s.host.diskAvailableBytes],
  ['player_disk_available_ratio', 'Available bytes divided by total bytes on the player data volume.', s=>ratio(s.host.diskAvailableBytes,s.host.diskTotalBytes)],
  ['player_process_cpu_cores', 'Process CPU time per elapsed second. One fully used core is 1.', s=>ratio(s.process.cpuPercent,100)],
  ['player_process_resident_memory_bytes', 'Resident memory of the player service process.', s=>s.process.rssBytes],
  ['player_process_heap_used_bytes', 'V8 heap bytes in use by the player service.', s=>s.process.heapUsedBytes],
  ['player_process_uptime_seconds', 'Seconds since the player service process started.', s=>s.process.uptimeSeconds],
  ['player_event_loop_delay_p95_seconds', '95th percentile of main event-loop delay over the latest sampling window.', s=>ratio(s.process.eventLoopP95Ms,1000)],
  ['player_sqlite_probe_success', '1 if a read-only connection could query migrations and instance metadata, otherwise 0.', s=>Number(s.database.ok)],
  ['player_sqlite_probe_duration_seconds', 'Duration of the latest successful SQLite read probe.', s=>ratio(s.database.readMs,1000)],
  ['player_sqlite_file_bytes', 'Player SQLite main database file size.', s=>s.database.fileBytes],
  ['player_sqlite_wal_bytes', 'Player SQLite write-ahead log file size, zero when absent after a successful probe.', s=>s.database.walBytes],
  ['player_sqlite_wal_enabled', '1 when the SQLite journal mode is WAL, otherwise 0.', s=>s.database.journalMode == null ? null : Number(s.database.journalMode === 'wal')],
  ['player_sqlite_migrations_applied', 'Count of applied SQLite schema migrations.', s=>s.database.appliedMigrations],
  ['player_sqlite_migrations_expected', 'Number of schema migration files shipped with the service.', s=>s.database.expectedMigrations],
  ['player_sqlite_migrations_current', '1 if applied migration versions and names match the running service, otherwise 0.', s=>s.database.migrationsCurrent == null ? null : Number(s.database.migrationsCurrent)],
  ['player_sqlite_quick_check_success', '1 when the last scheduled read-only PRAGMA quick_check(1) returned ok, 0 on failure; absent before a check.', s=>s.database.quickCheck.status === 'pending' ? null : Number(s.database.quickCheck.status === 'ok')],
  ['player_sqlite_quick_check_timestamp_seconds', 'Unix time at which the most recent quick check finished or failed.', s=>s.database.quickCheck.checkedAt && Date.parse(s.database.quickCheck.checkedAt)/1000],
  ['player_sqlite_quick_check_duration_seconds', 'Duration of the latest completed SQLite quick check.', s=>ratio(s.database.quickCheck.durationMs,1000)],
  ['player_backup_age_seconds', 'Age of the latest matching local backup at sample time.', s=>s.backup.ageSeconds],
  ['player_backup_available', '1 if a completed backup manifest and files were found for this instance, 0 if missing; absent when unknown.', s=>s.backup.status === 'unknown' ? null : Number(s.backup.status === 'available')],
  ['player_backup_timestamp_seconds', 'Unix creation time of the latest matching local backup with its required files.', s=>s.backup.latestAt && Date.parse(s.backup.latestAt)/1000],
];

function ratio(value, divisor) {
  return Number.isFinite(value) && divisor > 0 ? value/divisor : null;
}

function failedStorage(code, runCheck) {
  return {database:{ok:false, readMs:null, fileBytes:null, walBytes:null, journalMode:null, appliedMigrations:null,
    expectedMigrations:null, migrationsCurrent:null, errorCode:code},
  quickCheck:runCheck ? {status:'error',checkedAt:new Date().toISOString(),durationMs:null} : null,
  diskTotalBytes:null,diskAvailableBytes:null,backup:unavailableBackup};
}

/**
 * Sampling never writes to the player database. Prometheus scrapes only the last completed snapshot.
 * The host owns scheduling: call start() for the built-in timer or call sample() from its own worker.
 */
export function createOpsHealth({paths, intervalMs=60_000, quickCheckIntervalMs=6*3600_000, probeTimeoutMs=30_000, onSample} = {}) {
  if (!paths?.dir || !paths.database || !paths.backupRoot) throw TypeError('Missing player data paths');
  for (const duration of [intervalMs, quickCheckIntervalMs, probeTimeoutMs])
    if (!Number.isSafeInteger(duration) || duration < 1) throw RangeError('Sampling intervals must be positive milliseconds');
  const registry = new Registry();
  const delay = monitorEventLoopDelay({resolution:20});
  delay.enable();
  let latest = null, previousCpu, pending = null, child = null, timer = null, closed = false;
  let lastCheckAt = -Infinity;
  const gauges = new Map();

  function measureStorage(runCheck) {
    return new Promise(resolve => {
      const proc = fork(probeFile, [], {stdio:['ignore','ignore','ignore','ipc'], execArgv:[]});
      child = proc;
      let finished = false, read = null;
      function failure(code) {
        const failed = failedStorage(code, runCheck);
        return read ? { ...read, quickCheck:{...failed.quickCheck, errorCode:code} } : failed;
      }
      const timeout = setTimeout(() => {
        proc.kill('SIGKILL');
        finish(failure('PROBE_TIMEOUT'));
      }, probeTimeoutMs);
      function finish(result) {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        if (child === proc) child = null;
        resolve(result);
      }
      proc.on('message', message => {
        if (message.phase === 'read') read = message.result;
        else if (message.phase === 'complete') finish(message.result);
      });
      proc.once('error', () => finish(failure('PROBE_FAILED')));
      proc.once('exit', () => finish(failure('PROBE_EXIT')));
      proc.send({paths:{dir:paths.dir,database:paths.database,backupRoot:paths.backupRoot},runCheck},
        error => { if (error) finish(failure('PROBE_FAILED')); });
    });
  }

  async function collect() {
    const previousCheckFailed = latest?.database.quickCheck.status === 'error';
    const nextCheckAfter = previousCheckFailed ? Math.min(60_000, quickCheckIntervalMs) : quickCheckIntervalMs;
    const runCheck = latest?.database.ok === false || performance.now() - lastCheckAt >= nextCheckAfter;
    const probe = await measureStorage(runCheck);
    if (closed) return latest;
    if (probe.quickCheck) lastCheckAt = performance.now();
    const current = cpuCounters(), previous = previousCpu;
    previousCpu = current;
    const cpuDelta = current.total - (previous?.total ?? current.total);
    const hostCpu = previous && cpuDelta > 0 ? 100*(1-(current.idle-previous.idle)/cpuDelta) : null;
    const elapsed = previous ? current.at - previous.at : 0;
    const processCpu = elapsed > 0 ? ((current.process.user - previous.process.user) +
      (current.process.system - previous.process.system)) / (10*elapsed) : null;
    const processMemory = process.memoryUsage();
    latest = {
      sampledAt:new Date().toISOString(),
      host:{cpuPercent:hostCpu == null ? null : Math.max(0, Math.min(100, hostCpu)), memoryTotalBytes:totalmem(),
        memoryAvailableBytes:probe.memoryAvailableBytes ?? freemem(), diskTotalBytes:probe.diskTotalBytes, diskAvailableBytes:probe.diskAvailableBytes},
      process:{cpuPercent:processCpu,rssBytes:processMemory.rss,heapUsedBytes:processMemory.heapUsed,uptimeSeconds:process.uptime(),
        eventLoopP95Ms:delay.count ? delay.percentile(95)/1e6 : null},
      database:{...probe.database,quickCheck:probe.quickCheck || latest?.database.quickCheck || pendingCheck},
      backup:probe.backup,
    };
    delay.reset();
    for (const [name, help, get] of metricDefinitions) {
      const value = get(latest);
      if (Number.isFinite(value)) {
        if (!gauges.has(name)) gauges.set(name, new Gauge({name,help,registers:[registry]}));
        gauges.get(name).set(value);
      } else if (gauges.delete(name)) registry.removeSingleMetric(name);
    }
    await onSample?.(latest);
    return latest;
  }
  function sample() {
    if (closed) return Promise.reject(Error('Health sampler is closed'));
    pending ??= collect().finally(() => { pending = null; });
    return pending;
  }
  return {sample, latest:()=>latest, metrics:()=>registry.metrics(), contentType:registry.contentType,
    start() {
      if (closed || timer) return;
      const tick = () => { void sample().catch(()=>{}); };
      timer = setInterval(tick, intervalMs).unref();
      tick();
    },
    async close() {
      closed = true;
      clearInterval(timer);
      delay.disable();
      child?.kill('SIGKILL');
      await pending?.catch(()=>{});
      registry.clear();
    },
  };
}
