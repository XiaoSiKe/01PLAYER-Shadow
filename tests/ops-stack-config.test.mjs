import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { remoteScrapeTarget, renderScrapeConfig, pairedScrapeToken } from '../scripts/ops-stack-target.mjs';

const template=readFileSync(new URL('../deploy/monitoring/prometheus.yml.in',import.meta.url),'utf8');
const path='/api/player/v1/ops/metrics';

test('异机使用受信 HTTPS 去抓固定路径，不接受 URL 凭据、参数、片段或 HTTP',()=>{
  const target=remoteScrapeTarget('https://app.example.org:8443'+path);
  assert.equal(target.address,'app.example.org:8443');
  assert.equal(remoteScrapeTarget(''),null);
  for (const value of ['http://app.test'+path,'https://user:pw@app.test'+path,'https://@app.test'+path,
    'https://app.test'+path+'?token=x','https://app.test'+path+'#','https://app.test/elsewhere','https://app.test'+path+'?'])
    assert.throws(()=>remoteScrapeTarget(value),/HTTPS/);
  const config=renderScrapeConfig(template,target);
  assert.match(config,/scheme: https/);
  assert.match(config,/follow_redirects: false/);
  assert.ok(config.includes('["app.example.org:8443"]'));
  assert.ok(config.includes('credentials_file: /run/player-prometheus/metrics-token'));
  assert.doesNotMatch(config,/insecure_skip_verify|__TARGET__|__SCHEME__/);
  const local=renderScrapeConfig(template,{scheme:'http',address:'host.docker.internal:4186'});
  assert.match(local,/scheme: http/);
  assert.ok(local.includes('["host.docker.internal:4186"]'));
});

test('目标发生变化时不能复用旧令牌，同一异机可凭本地私有文件重新启动',()=>{
  const current=remoteScrapeTarget('https://app.test'+path), saved='x'.repeat(32);
  assert.throws(()=>pairedScrapeToken(current,undefined,undefined,()=>saved),/首次/);
  assert.throws(()=>pairedScrapeToken(current,undefined,'https://other.test'+path,()=>saved),/更换/);
  assert.throws(()=>pairedScrapeToken(current,'too-short',current.url,()=>saved),/令牌/);
  assert.equal(pairedScrapeToken(current,saved,undefined,()=>undefined),saved);
  assert.equal(pairedScrapeToken(current,undefined,current.url,()=>saved+'\n'),saved);
});
