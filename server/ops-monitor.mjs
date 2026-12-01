import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lockDirectory } from './directory-lock.mjs';
import { badInput, openOpsStore } from './ops-store.mjs';
import { upstreamPaths } from '../scripts/upstream-paths.mjs';
import { readScanReport, runUpstreamScan, seedScanOutput } from './ops-scanner.mjs';

const day=86400000, hour=3600000;
function numberSetting(value,fallback,min,max,name) {
  if (value==null || value==='') return fallback;
  const n=Number(value);
  if (!Number.isInteger(n) || n<min || n>max) badInput(name+' 数值超出允许范围。');
  return n;
}
function scanResult(report,code) {
  const dsh=report.dsh ?? {};
  if (code===2 || dsh.error || report.rows.some(row=>row.error)) return ['partial','扫描完成，部分来源或整组预检查询失败。'];
  if (code===3 || dsh.missing?.length || dsh.incompatible?.length || dsh.attempt?.status==='failed')
    return ['blocked','扫描完成，DSH 候选存在缺包、兼容性阻塞或最近一次验证失败。'];
  return ['completed','扫描完成。'];
}
function assessHealth(health) {
  const issues=[];
  const db=health.database, host=health.host, backup=health.backup;
  if (db?.ok!==true) issues.push('数据库只读探针未成功');
  else if (db.migrationsCurrent!==true) issues.push('数据库迁移记录与程序版本不一致');
  if (db?.quickCheck?.status==='error') issues.push('SQLite 页结构检查失败');
  else if (db?.quickCheck?.status!=='ok') issues.push('尚无已通过的 SQLite 页结构检查');
  if (backup?.status==='missing') issues.push('没有找到本实例的完整备份');
  else if (backup?.status!=='available') issues.push('暂时无法核对本实例备份');
  else if (backup.ageSeconds>86400) issues.push('本实例的最新本地备份已超过 24 小时');
  if (host?.diskTotalBytes>0 && Number.isFinite(host.diskAvailableBytes) &&
      host.diskAvailableBytes/host.diskTotalBytes<0.1) issues.push('玩家数据盘可用空间低于 10%');
  const severe=db?.ok===false || db?.quickCheck?.status==='error';
  return {issues,status:severe ? 'error' : issues.length ? 'warning' : 'ok'};
}

export function createOpsMonitor({directory,sampleHealth,env=process.env,now=Date.now,runScan=runUpstreamScan,seedReportPath}={}) {
  if (!directory || typeof sampleHealth!=='function') throw TypeError('运维监测需要实例目录和健康采样器。');
  const sampleSeconds=numberSetting(env.PLAYER_OPS_SAMPLE_SECONDS,60,1,86400,'PLAYER_OPS_SAMPLE_SECONDS');
  const timeoutSeconds=numberSetting(env.PLAYER_OPS_SCAN_TIMEOUT_SECONDS,900,1,86400,'PLAYER_OPS_SCAN_TIMEOUT_SECONDS');
  const retentionDays=numberSetting(env.PLAYER_OPS_RETENTION_DAYS,30,1,365,'PLAYER_OPS_RETENTION_DAYS');
  const defaultHours=numberSetting(env.PLAYER_OPS_SCAN_HOURS,24,1,168,'PLAYER_OPS_SCAN_HOURS');
  if (env.PLAYER_OPS_SCAN_ENABLED!==undefined && !['0','1'].includes(env.PLAYER_OPS_SCAN_ENABLED))
    badInput('PLAYER_OPS_SCAN_ENABLED 只接受 0 或 1。');
  const { sourceRoot, output: cliDir } = upstreamPaths(env);
  const outputDir=join(directory,'upstreams'), snapshot=join(outputDir,'report.json');
  const seed=seedReportPath===false ? null : seedReportPath ?? join(cliDir,'report.json');
  const release=lockDirectory(directory);
  let store,previous;
  try {
    store=openOpsStore(directory);
    previous=store.settings();
    if (previous && (![0,1].includes(previous.enabled) || !Number.isInteger(previous.hours) || previous.hours<1 || previous.hours>168))
      throw Error('运维库中的历史配置无效。');
  } catch (error) {
    try { store?.close(); } finally { release(); }
    throw error;
  }
  let started=false, closing=false, closePromise, sampleTimer, scanTimer, scanWork, sampleWork, lastPrune;
  let active=null;
  let enabled=previous ? Boolean(previous.enabled) : env.PLAYER_OPS_SCAN_ENABLED!=='0';
  let interval=previous?.hours ?? defaultHours;
  const config=()=>({scanEnabled:enabled,scanIntervalHours:interval,sampleIntervalSeconds:sampleSeconds,retentionDays,scanTimeoutSeconds:timeoutSeconds});

  function log({level='info',category='service',message}) {
    if (!['info','warn','error'].includes(level) || typeof category!=='string' || !/^[\w.-]{1,64}$/u.test(category) ||
        typeof message!=='string' || !message.trim()) badInput('运维日志格式无效。');
    store.log(now(),level,category,message.trim().replace(/[\u0000-\u001f]/gu,' ').slice(0,500));
  }
  function due() {
    if (!enabled || closing) return null;
    const last=store.lastRun();
    if (!last || last.status==='interrupted') return now();
    return Date.parse(last.finishedAt ?? last.startedAt)+interval*hour;
  }
  function rearm() {
    clearTimeout(scanTimer);
    if (!started || closing || active || !enabled) return;
    function scheduled() {
      if (closing || !enabled) return;
      try { launch('scheduled'); }
      catch {
        console.error('[ops] 无法受理定时扫描，将重试运维数据库。');
        scanTimer=setTimeout(scheduled,60000).unref();
      }
    }
    scanTimer=setTimeout(scheduled,Math.max(0,due()-now())).unref();
  }
  function prune() {
    if (lastPrune===undefined || now()-lastPrune>=hour) { store.prune(now()-retentionDays*day); lastPrune=now(); }
  }
  function triggerSample() {
    if (closing) throw Object.assign(new Error('运维监测正在停止。'),{status:503});
    if (sampleWork) return sampleWork;
    sampleWork=Promise.resolve().then(async()=>{
      let health,status;
      try {
        health=await sampleHealth();
        if (!health || typeof health!=='object') throw Error();
        const assessment=assessHealth(health);
        status=assessment.status;
        health={...health,issues:assessment.issues};
      } catch { health={error:'sample_failed',issues:['本次服务器与数据库采样失败']}; status='error'; }
      const previous=store.lastSample();
      const record=store.recordSample(now(),status,health);
      if (!previous || previous.status!==status || JSON.stringify(previous.health.issues)!==JSON.stringify(health.issues))
        log({category:'health',level:status==='ok'?'info':status==='warning'?'warn':'error',message:
          status==='ok'?'服务与数据库健康检查正常。':health.issues.join('；')+'。'});
      prune();
      return record;
    }).finally(()=>{sampleWork=undefined;});
    return sampleWork;
  }
  function persist(run,report,code) {
    const [status,message]=scanResult(report,code);
    store.finish(run.id,run.trigger==='import' ? Date.parse(report.checkedAt) : now(),status,message,report);
  }
  function recover() {
    const stale=store.running();
    if (stale) {
      let recovered=false;
      try {
        const ready=readScanReport(snapshot,stale.runKey);
        if (ready) { persist(stale,ready); recovered=true; }
      } catch { /* The last scan did not publish a usable complete snapshot. */ }
      if (!recovered) { store.interrupt(now()); log({category:'updates',level:'warn',message:'上次扫描因服务退出而中断。'}); }
    }
    if (seed && !store.lastScan()) {
      try {
        const prior=readScanReport(seed);
        if (prior && Date.parse(prior.checkedAt)>=now()-retentionDays*day) {
          const run=store.begin(Date.parse(prior.checkedAt),'import',randomUUID());
          try { seedScanOutput(outputDir,prior); persist(run,prior); }
          catch (error) { store.finish(run.id,now(),'failed','已有快照内容无效。'); throw error; }
        }
      } catch { log({category:'updates',level:'warn',message:'已有维护快照不可读取，等待本实例扫描。'}); }
    }
    prune();
  }
  function launch(trigger,receipt) {
    if (closing) throw Object.assign(new Error('运维监测正在停止。'),{status:503});
    let digest;
    if (receipt!==undefined) {
      const {actorId,requestKey}=receipt ?? {};
      if (typeof actorId!=='string' || !actorId.trim() || actorId.length>256 ||
          typeof requestKey!=='string' || !requestKey.trim() || requestKey.length>160) badInput('手动扫描需要稳定的管理员标识和操作编号。');
      digest=createHash('sha256').update(JSON.stringify([actorId,requestKey])).digest('hex');
      const saved=store.receipt(digest);
      if (saved) return {accepted:true,coalesced:true,replayed:true,run:saved};
    }
    if (active) {
      if (digest) store.linkReceipt(digest,active.run.id);
      if (trigger==='manual') log({category:'updates',message:'手动请求已合并到正在运行的扫描 #'+active.run.id+'。'});
      return {accepted:true,coalesced:true,replayed:false,run:active.run};
    }
    if (store.running()) recover();
    clearTimeout(scanTimer);
    const runKey=randomUUID(), controller=new AbortController();
    const run=store.begin(now(),trigger,runKey,digest);
    active={run,controller};
    const timeout=setTimeout(()=>controller.abort(new Error('timeout')),timeoutSeconds*1000).unref();
    scanWork=Promise.resolve().then(async()=>{
      try {
        controller.signal.throwIfAborted();
        const {report,code}=await runScan({env,sourceRoot,outputDir,runKey,signal:controller.signal});
        controller.signal.throwIfAborted();
        persist(run,report,code);
      } catch (error) {
        const status=controller.signal.aborted ? (closing?'interrupted':'timed_out') : 'failed';
        const message=closing?'服务停止，扫描中断。':status==='timed_out'?'上游扫描超时，子进程已停止。':error.opsMessage || '扫描失败，未取得可用快照。';
        store.finish(run.id,now(),status,message);
      } finally { clearTimeout(timeout); active=null; scanWork=undefined; rearm(); }
    }).catch(()=>{ console.error('[ops] 扫描结果未能写入运维数据库。'); });
    return {accepted:true,coalesced:false,replayed:false,run};
  }
  function backgroundSample() {
    void triggerSample().catch(()=>{ console.error('[ops] 健康采样无法写入运维数据库。'); });
  }
  try { recover(); } catch (error) {
    try { store.close(); } finally { release(); }
    throw error;
  }
  return {
    start() {
      if (started || closing) return;
      log({category:'service',message:'运维监测已启动。'});
      started=true;
      try {
        rearm();
        sampleTimer=setInterval(backgroundSample,sampleSeconds*1000).unref();
        backgroundSample();
      } catch (error) {
        started=false;
        clearTimeout(scanTimer); clearInterval(sampleTimer);
        throw error;
      }
    },
    configure(patch) {
      if (!patch || typeof patch.scanEnabled!=='boolean' || !Number.isInteger(patch.scanIntervalHours) ||
          patch.scanIntervalHours<1 || patch.scanIntervalHours>168) badInput('请选择是否自动扫描及 1 至 168 小时的间隔。');
      store.configure(patch.scanEnabled,patch.scanIntervalHours);
      enabled=patch.scanEnabled; interval=patch.scanIntervalHours;
      log({category:'settings',message:enabled ? '已启用自动扫描，间隔 '+interval+' 小时。' : '已关闭自动扫描。'});
      rearm(); return config();
    },
    overview() {
      const next=due();
      return {sample:store.lastSample(),latestScan:store.lastScan(),activeScan:active?.run ?? null,
        nextScanAt:next==null ? null : new Date(next).toISOString(),config:config()};
    },
    triggerSample,triggerScan:receipt=>launch('manual',receipt),log,
    logs:q=>store.logs(q,now()),scans:q=>store.scans(q,now()),samples:q=>store.samples(q,now()),sources:q=>store.sources(q),
    close() {
      if (closePromise) return closePromise;
      closing=true; clearTimeout(scanTimer); clearInterval(sampleTimer);
      active?.controller.abort(new Error('shutdown'));
      closePromise=Promise.allSettled([scanWork,sampleWork]).then(()=>{
        try { if (started) log({category:'service',message:'运维监测已停止。'}); }
        finally { try { store.close(); } finally { release(); } }
      });
      return closePromise;
    },
  };
}
