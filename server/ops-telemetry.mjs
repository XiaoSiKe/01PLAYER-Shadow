import { Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import { performance } from 'node:perf_hooks';

export function createOpsTelemetry() {
  const registry=new Registry();
  const requests=new Counter({name:'player_http_requests_total',help:'Completed API requests by service and outcome.',labelNames:['scope','outcome'],registers:[registry]});
  const duration=new Histogram({name:'player_http_request_duration_seconds',help:'Time to finish an API request.',labelNames:['scope'],
    buckets:[0.01,0.05,0.1,0.25,0.5,1,2,5,15,60],registers:[registry]});
  const gauges=new Map();
  return {
    measure(path,res) {
      if (path==='/api/player/v1/ops/metrics') return;
      const scope=path.startsWith('/api/community/') ? 'community' : path.startsWith('/api/lamp/') ? 'device' :
        path.startsWith('/api/player/') ? 'player' : 'other';
      const start=performance.now();
      const finish=()=>{
        res.off('finish',finish); res.off('close',finish);
        const outcome=res.writableFinished ? Math.floor(res.statusCode/100)+'xx' : 'aborted';
        requests.inc({scope,outcome}); duration.observe({scope},(performance.now()-start)/1000);
      };
      res.once('finish',finish); res.once('close',finish);
    },
    metrics(scan) {
      if (!scan?.finishedAt) {
        for (const name of gauges.keys()) registry.removeSingleMetric(name);
        gauges.clear();
      } else {
        for (const [name,help,value] of [
          ['player_ops_last_scan_errors','Failed upstream queries from the latest finished scan.', scan.errors],
          ['player_ops_last_scan_timestamp_seconds','Last finished upstream scan in Unix seconds.',Date.parse(scan.finishedAt)/1000],
          ['player_ops_last_scan_success','1 if the latest finished upstream scan completed without errors or incompatibility blocks.',Number(scan.status==='completed')],
        ]) {
          if (!Number.isFinite(value)) continue;
          if (!gauges.has(name)) gauges.set(name,new Gauge({name,help,registers:[registry]}));
          gauges.get(name).set(value);
        }
      }
      return registry.metrics();
    },
  };
}
