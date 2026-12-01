import { join } from 'node:path';
import { openSync, closeSync, constants, fstatSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { upstreamPaths } from '../scripts/upstream-paths.mjs';
import { createOpsHealth } from './ops-health.mjs';
import { createOpsMonitor } from './ops-monitor.mjs';
import { activeAlerts, externalConfig } from './ops-external.mjs';
import { countOpenTasks } from './planning.mjs';
import { problem } from './domain-common.mjs';
import { createOpsTelemetry } from './ops-telemetry.mjs';

export function createOperations(paths,env,db,options={}) {
  const directory=join(paths.dir,'operations');
  const health=createOpsHealth({paths});
  const telemetry=createOpsTelemetry();
  let monitor;
  try {
    monitor=createOpsMonitor({ ...options, directory,env,sampleHealth:() => health.sample() });
  } catch (error) {
    void health.close();
    throw error;
  }
  let business, lastRead=0, closing;
  const errorWindows=new Map();
  function businessCounts() {
    // All visitors to this operations instance see the same aggregate counts.
    // Limit repeated scans of business tables during monitoring refreshes.
    if (business && Date.now()-lastRead<15000) return business;
    business=db.prepare(`SELECT (SELECT count(*) FROM players) AS players,
      (SELECT count(*) FROM square_posts WHERE audience='square') AS publishedPosts,
      (SELECT count(*) FROM social_reports WHERE reviewed_at IS NULL) AS pendingReports,
      (SELECT count(*) FROM shadow_jobs WHERE state='queued') AS queuedJobs,
      (SELECT count(*) FROM shadow_jobs WHERE state='running') AS runningJobs`).get();
    business.openTasks=countOpenTasks(db);
    lastRead=Date.now();
    return business;
  }
  return {
    start:()=>monitor.start(),
    measure(path,res,method) {
      telemetry.measure(path,res);
      if (method!=='POST') return;
      const project=/^\/api\/community\/(?:review\/[^/]+|staff\/projects\/[^/]+\/review)$/.test(path);
      const registration=/^\/api\/community\/staff\/registrations\/[^/]+\/review$/.test(path);
      const report=path==='/api/player/v1/social/review';
      if (project || registration || report) res.once('finish',()=>{
        if (res.statusCode<200 || res.statusCode>=300) return;
        try {
          monitor.log({category:'business',level:'info',message:project ? '完成了一次作品审核。' : registration ? '完成了一次报名审核。' : '完成了一次举报处理。'});
        } catch { /* The business receipt is already committed. */ }
      });
    },
    downloadPatch(name) {
      const match=typeof name==='string' && /^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)-([a-f0-9]{16})\.patch$/u.exec(name);
      if (!match || name.length>160) problem(400,'候选补丁名称无效。');
      const directories = upstreamPaths(env).receiptDirectories(join(directory, 'upstreams'));
      for (const dir of directories) {
        let fd;
        try { fd=openSync(join(dir,name),constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); }
        catch (error) { if (error.code==='ENOENT') continue; problem(409,'补丁文件暂时无法核对。'); }
        try {
          const stat=fstatSync(fd);
          if (!stat.isFile() || stat.size>16*1024*1024) problem(409,'补丁大小或类型不符合候选回执。');
          const bytes=readFileSync(fd);
          if (createHash('sha256').update(bytes).digest('hex').slice(0,16)!==match[2]) problem(409,'补丁内容与验证指纹不一致。');
          return bytes;
        } finally { closeSync(fd); }
      }
      problem(404,'此服务器没有挂载对应的候选补丁。');
    },
    close() {
      closing ??= Promise.all([monitor.close(),health.close()]);
      return closing;
    },
    async scrape(req,res) {
      if (req.method!=='GET') problem(405,'指标只支持 GET。');
      const overview=monitor.overview();
      const latest=overview.latestScan?.finishedAt ? overview.latestScan : monitor.scans({limit:2}).items.find(run=>run.finishedAt);
      const [healthMetrics, serviceMetrics]=await Promise.all([health.metrics(),telemetry.metrics(latest)]);
      res.writeHead(200,{'Content-Type':health.contentType,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(healthMetrics.trimEnd()+'\n'+serviceMetrics);
    },
    async read(action,search) {
      const params=Object.fromEntries(search);
      if (action==='overview') {
        const external=externalConfig(directory,env);
        let counts=null;
        try { counts=businessCounts(); } catch { /* Monitoring records remain available when the managed DB fails. */ }
        return {...monitor.overview(),business:counts,external:{enabled:!!external.prometheusUrl,grafanaUrl:external.grafanaUrl}};
      }
      if (['logs','samples','scans','sources'].includes(action)) return monitor[action](params);
      if (action==='alerts') {
        const {prometheusUrl,instance}=externalConfig(directory,env);
        return activeAlerts(prometheusUrl,instance,env.PLAYER_OPS_PROMETHEUS_READ_TOKEN);
      }
      problem(404,'运营接口不存在。');
    },
    async write(action,body,receipt) {
      if (action==='scan') return monitor.triggerScan(receipt);
      if (action==='sample') return monitor.triggerSample();
      if (action==='config') return monitor.configure(body);
      problem(404,'运营操作不存在。');
    },
    errorStatus(status) {
      if (status < 500) return;
      const now=Date.now(), prior=errorWindows.get(status);
      if (prior && now-prior.at<60000) { prior.count++; return; }
      errorWindows.set(status,{at:now,count:0});
      monitor.log({category:'api',level:'error',message:'玩家服务返回 HTTP '+status+'。'+
        (prior?.count ? '此前同状态另有 '+prior.count+' 次。' : '')});
    },
  };
}
