import { createHash, randomBytes, timingSafeEqual, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function instanceSecret(directory, name) {
  mkdirSync(directory, {recursive:true,mode:0o700});
  const file = join(directory,name);
  try { return readFileSync(file,'utf8').trim(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temp = join(directory,randomUUID()+'.tmp');
  writeFileSync(temp,randomBytes(32).toString('base64url')+'\n',{mode:0o600,flag:'wx'});
  try { linkSync(temp,file); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { unlinkSync(temp); }
  return readFileSync(file,'utf8').trim();
}

export function mayScrape(directory, env, header) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  let token = env.PLAYER_OPS_METRICS_TOKEN;
  if (token === undefined) {
    try { token = readFileSync(join(directory,'metrics-token'),'utf8').trim(); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  if (token.length < 24) return false;
  const digest = s => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(token),digest(header.slice(7)));
}

function serviceUrl(raw) {
  if (!raw) return null;
  try {
    const url=new URL(raw);
    if (['https:','http:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch { /* Treat a malformed deployment URL as unconfigured. */ }
  return null;
}

export function externalConfig(directory,env) {
  let file={};
  try { file=JSON.parse(readFileSync(join(directory,'external-monitor.json'),'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') file={}; }
  const prometheusUrl=serviceUrl(env.PLAYER_OPS_PROMETHEUS_URL ?? file.prometheusUrl);
  const grafanaUrl=serviceUrl(env.PLAYER_OPS_GRAFANA_URL ?? file.grafanaUrl);
  const instance=env.PLAYER_OPS_PROMETHEUS_INSTANCE ?? file.prometheusInstance;
  return {prometheusUrl, grafanaUrl,instance};
}

export async function activeAlerts(prometheusUrl,instance,readToken) {
  const checkedAt=new Date().toISOString();
  if (!prometheusUrl) return {enabled:false,available:false,items:[],checkedAt};
  if (!instance) return {enabled:true,available:false,items:[],checkedAt,error:'请配置此服务器的 Prometheus instance 标签。'};
  try {
    const url=new URL('api/v1/alerts',prometheusUrl.replace(/\/?$/,'/'));
    const headers={accept:'application/json'};
    if (readToken) {
      if (url.protocol!=='https:' && !['127.0.0.1','[::1]','localhost'].includes(url.hostname))
        return {enabled:true,available:false,items:[],checkedAt,error:'远程告警读取令牌需要 HTTPS。'};
      headers.authorization='Bearer '+readToken;
    }
    const response=await fetch(url,{signal:AbortSignal.timeout(3500),redirect:'error',headers});
    if (!response.ok) { await response.body?.cancel(); throw Error(); }
    const chunks=[];
    let length=0;
    for await (const chunk of response.body) {
      length+=chunk.length;
      if (length>512*1024) throw Error();
      chunks.push(chunk);
    }
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (data.status!=='success' || !Array.isArray(data.data?.alerts)) throw Error();
    const items=data.data.alerts.filter(a=>a.labels?.suite==='01player' && a.labels.instance===instance).slice(0,100).map(a=>({
      name:String(a.labels.alertname ?? '').slice(0,100),severity:String(a.labels.severity ?? '').slice(0,24),
      state:a.state==='firing'?'firing':'pending',summary:String(a.annotations?.summary ?? '').slice(0,250),activeAt:a.activeAt,
    }));
    return {enabled:true,available:true,items,checkedAt};
  } catch {
    return {enabled:true,available:false,items:[],checkedAt,error:'独立监控暂未响应，请核对 Prometheus 服务。'};
  }
}
