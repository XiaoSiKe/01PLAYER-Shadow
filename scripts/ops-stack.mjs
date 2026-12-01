import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { instanceSecret } from '../server/ops-external.mjs';
import { remoteScrapeTarget, renderScrapeConfig, pairedScrapeToken } from './ops-stack-target.mjs';
import { paths } from '../server/paths.mjs';

const action = process.argv[2];
if (!['up','down','status'].includes(action)) {
  console.log('使用 node scripts/ops-stack.mjs up|down|status。目录与端口可通过 PLAYER_DATA_DIR、PLAYER_OPS_PROM_PORT、PLAYER_OPS_GRAFANA_PORT、PLAYER_OPS_TARGET_PORT 设置。异机使用 PLAYER_OPS_SCRAPE_URL。');
  process.exit(action === '--help' ? 0 : 2);
}
const directory=join(paths().dir,'operations');
const privateDir=join(directory,'monitoring-stack');
const source=fileURLToPath(new URL('../deploy/monitoring/',import.meta.url));
const statePath=join(privateDir,'deployment.json');
const endpointsPath=join(directory,'external-monitor.json');
const project='shadow-ops-'+createHash('sha256').update(directory).digest('hex').slice(0,16);

function port(value, fallback) {
  const selected=String(value ?? fallback);
  if (!/^\d+$/.test(selected) || Number(selected)<1 || Number(selected)>65535) throw Error('端口必须为 1 至 65535 的整数。');
  return Number(selected);
}
function readJson(path) {
  try { return JSON.parse(readFileSync(path,'utf8')); }
  catch(error) { if(error.code==='ENOENT') return null; throw error; }
}
function save(path, value, mode=0o600) {
  const temp=path+'.'+randomUUID()+'.tmp';
  writeFileSync(temp,value,{flag:'wx',mode});
  chmodSync(temp,mode);
  renameSync(temp,path);
}
function configVersion(files) {
  const hash=createHash('sha256');
  for (const file of files) hash.update(readFileSync(join(source,file)));
  return hash.digest('hex').slice(0,16);
}
function docker(args, env, capture=false) {
  const res=spawnSync('docker',args,{env,stdio:capture ? ['ignore','pipe','inherit'] : 'inherit',encoding:'utf8'});
  if (res.error) throw Error('无法启动 Docker CLI：'+res.error.message);
  if (res.status!==0) throw Error('Docker 命令未完成，退出码 '+res.status+'。');
  return res.stdout?.trim();
}

try {
  const previous=readJson(statePath);
  if (action!=='up' && !previous) {
    console.log('此 Shadow 实例尚未配置本地监控栈。');
    process.exit(0);
  }
  const env={...process.env};
  delete env.PLAYER_OPS_METRICS_TOKEN;
  const remote=remoteScrapeTarget(action==='up' ? process.env.PLAYER_OPS_SCRAPE_URL ?? previous?.remoteUrl : previous?.remoteUrl);
  // Docker Desktop bridges to loopback on the host. Native Linux must use the host namespace.
  const network=action==='up' ?
    (!remote && process.platform==='linux' && !/Docker Desktop/i.test(docker(['info','--format','{{.OperatingSystem}}'],env,true)) ? 'linux-host' : 'bridge')
    : previous.network;
  const targetPort=port(action==='up'?process.env.PLAYER_OPS_TARGET_PORT ?? process.env.PORT:previous.targetPort,previous?.targetPort ?? 4186);
  const promPort=port(action==='up'?process.env.PLAYER_OPS_PROM_PORT:previous.promPort,previous?.promPort ?? 19090);
  const grafanaPort=port(action==='up'?process.env.PLAYER_OPS_GRAFANA_PORT:previous.grafanaPort,previous?.grafanaPort ?? 13000);
  if (promPort===grafanaPort || (!remote && [promPort,grafanaPort].includes(targetPort))) throw Error('Shadow、Prometheus 与 Grafana 需要不同的本机端口。');
  const onHost=network==='linux-host';
  const target=remote ?? {scheme:'http',address:(onHost?'127.0.0.1':'host.docker.internal')+':'+targetPort};
  const displayTarget=remote?.url ?? 'http://127.0.0.1:'+targetPort+'/api/player/v1/ops/metrics';
  // A running collector must never pick up the next target's token while it still scrapes the previous URL.
  const targetKey=createHash('sha256').update(displayTarget).digest('hex').slice(0,24);
  const promConfig=join(privateDir,'prometheus-'+targetKey), grafanaConfig=join(privateDir,'grafana');
  Object.assign(env,{
    PROM_CONFIG_DIR:promConfig,GRAFANA_CONFIG_DIR:grafanaConfig,SCRAPE_TARGET:displayTarget,
    PROM_CONFIG_VERSION:configVersion(['alerts.yml','prometheus.yml.in']),
    GRAFANA_CONFIG_VERSION:configVersion(['grafana/provisioning/datasources/shadow.yml','grafana/provisioning/dashboards/shadow.yml','grafana/dashboards/shadow-health.json']),
    PROM_LISTEN:onHost?'127.0.0.1:'+promPort:'0.0.0.0:9090',PROM_INTERNAL_PORT:onHost?String(promPort):'9090',
    GRAFANA_BIND:onHost?'127.0.0.1':'0.0.0.0',GRAFANA_INTERNAL_PORT:onHost?String(grafanaPort):'3000',
    PROM_HOST_PORT:String(promPort),GRAFANA_HOST_PORT:String(grafanaPort),
    DATASOURCE_URL:onHost?'http://127.0.0.1:'+promPort:'http://prometheus:9090',
  });
  const compose=['compose','--project-name',project,'--project-directory',source,
    '-f',join(source,'compose.yaml'),'-f',join(source,network+'.yaml')];
  const endpoints={prometheusUrl:'http://127.0.0.1:'+promPort+'/',grafanaUrl:'http://127.0.0.1:'+grafanaPort+'/d/shadow-health',
    prometheusInstance:target.address};
  if (action==='up') {
    mkdirSync(privateDir,{recursive:true,mode:0o700});
    chmodSync(privateDir,0o700);
    for(const dir of [promConfig,grafanaConfig]) {mkdirSync(dir,{recursive:true});chmodSync(dir,0o755);}
    const token=remote ? pairedScrapeToken(remote,process.env.PLAYER_OPS_METRICS_TOKEN,previous?.remoteUrl,
      ()=>readFileSync(join(promConfig,'metrics-token'),'utf8')) : process.env.PLAYER_OPS_METRICS_TOKEN ?? instanceSecret(directory,'metrics-token');
    if (token.length<24 || /[\r\n]/.test(token)) throw Error('指标抓取令牌必须至少 24 个字符且不能有换行。');
    const password=instanceSecret(directory,'grafana-admin-password');
    // Each non-root container sees only its own read-only subtree. The host parent remains private.
    save(join(promConfig,'metrics-token'),token+'\n',0o444);
    save(join(grafanaConfig,'admin-password'),password+'\n',0o444);
    const base=readFileSync(join(source,'prometheus.yml.in'),'utf8');
    save(join(promConfig,'prometheus.yml'),renderScrapeConfig(base,target),0o444);
    // Persist ownership before launching, so a partial up can always be stopped on the same project.
    save(statePath,JSON.stringify({network,targetPort,promPort,grafanaPort,remoteUrl:remote?.url ?? null},null,2)+'\n');
    docker([...compose,'up','--detach','--wait','--wait-timeout','180'],env);
    save(endpointsPath,JSON.stringify(endpoints,null,2)+'\n');
    console.log('Prometheus '+endpoints.prometheusUrl+'\nGrafana '+endpoints.grafanaUrl+
      '\n管理员账号 admin。密码保存在此实例 operations/grafana-admin-password。');
  } else if(action==='down') {
    docker([...compose,'down'],env);
    const live=readJson(endpointsPath);
    if(live?.prometheusUrl===endpoints.prometheusUrl && live?.grafanaUrl===endpoints.grafanaUrl) unlinkSync(endpointsPath);
    console.log('已停止此实例的监控栈，时序与看板数据卷已保留。');
  } else {
    docker([...compose,'ps','--all'],env);
    console.log('抓取目标 '+displayTarget+'\nPrometheus '+endpoints.prometheusUrl+'\nGrafana '+endpoints.grafanaUrl);
  }
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
