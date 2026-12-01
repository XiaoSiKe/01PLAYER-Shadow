import { spawn } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { upstreamPaths } from '../scripts/upstream-paths.mjs';

export { projectRoot } from '../scripts/upstream-paths.mjs';
const scanner = fileURLToPath(new URL('../scripts/upstreams.mjs',import.meta.url));
function issue(message) { return Object.assign(new Error(message),{opsMessage:message}); }

export function readScanReport(path, runKey) {
  if (!existsSync(path)) return null;
  if (statSync(path).size > 32*1024*1024) throw issue('扫描快照超过 32 MiB，未导入。');
  const report = JSON.parse(readFileSync(path,'utf8'));
  if (runKey && report.runId!==runKey) return null;
  if (report.schemaVersion!==1 || !Number.isFinite(Date.parse(report.checkedAt)) ||
      !Array.isArray(report.rows) || !report.rows.length || !Array.isArray(report.changes)) throw issue('扫描快照格式无效。');
  return report;
}

export function seedScanOutput(dir,report) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file=join(dir,'report.json'),temp=join(dir,'.baseline-'+randomUUID());
  if (existsSync(file)) return;
  try {
    writeFileSync(temp,JSON.stringify(report),{flag:'wx',mode:0o600});
    try {linkSync(temp,file);} catch(error) {if (error.code!=='EEXIST') throw error;}
  } finally {rmSync(temp,{force:true});}
}

export async function runUpstreamScan({env,sourceRoot,outputDir,runKey,signal,script=scanner}) {
  signal.throwIfAborted();
  if (!existsSync(join(sourceRoot,'scripts/upstream-sources.json')))
    throw issue('部署中缺少上游来源清单，请挂载完整源码并配置 PLAYER_UPSTREAM_SOURCE_ROOT。');
  if (!existsSync(script)) throw issue('部署中缺少上游检查脚本。');
  const childEnv={PLAYER_UPSTREAM_SOURCE_ROOT:sourceRoot,PLAYER_UPSTREAM_OUTPUT_DIR:outputDir,PLAYER_UPSTREAM_RUN_ID:runKey};
  if (env.PLAYER_UPSTREAM_RECEIPTS_DIR || env.PLAYER_UPSTREAM_OUTPUT_DIR)
    childEnv.PLAYER_UPSTREAM_RECEIPTS_DIR = upstreamPaths(env, sourceRoot).receipts;
  for (const key of ['PATH','Path','HOME','USERPROFILE','SystemRoot','TEMP','TMP','TMPDIR','APPDATA','XDG_CONFIG_HOME','GH_CONFIG_DIR',
    'UPSTREAM_GITHUB_TOKEN','GH_TOKEN','GITHUB_TOKEN','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','NODE_USE_ENV_PROXY','NODE_EXTRA_CA_CERTS','SSL_CERT_FILE']) {
    if (typeof env[key]==='string') childEnv[key]=env[key];
  }
  const code=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[script],{cwd:sourceRoot,env:childEnv,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
    // Diagnostics stay local. Do not put raw stderr, credentials or filesystem paths into the admin log.
    let diagnostics='';
    child.stderr.on('data',chunk=>{ diagnostics=(diagnostics+chunk.toString()).slice(-8192); });
    let killTimer;
    const stop=()=>{ child.kill(); killTimer=setTimeout(()=>child.kill('SIGKILL'),2000).unref(); };
    signal.addEventListener('abort',stop,{once:true});
    child.once('error',()=>reject(issue('无法启动上游扫描子进程。')));
    child.once('close',exit=>{
      clearTimeout(killTimer);
      signal.removeEventListener('abort',stop);
      if (signal.aborted) return reject(signal.reason);
      if (![0,2,3].includes(exit)) {
        const message=diagnostics.includes('PLAYER_STORE_BUSY') ? '扫描输出目录正由另一进程写入。' :
          /ENOENT|ERR_MODULE_NOT_FOUND/.test(diagnostics) ? '部署缺少扫描依赖或基线文件，请核对源码挂载和运行时依赖。' : '上游检查子进程未正常完成。';
        return reject(issue(message));
      }
      resolve(exit);
    });
  });
  const report=readScanReport(join(outputDir,'report.json'),runKey);
  if (!report) throw issue('本次扫描未发布匹配的快照。');
  return { report, code };
}
