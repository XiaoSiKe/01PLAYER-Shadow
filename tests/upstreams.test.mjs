import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { check, differences, dshDifference, inventory, markdown, npmSources, status } from '../scripts/upstreams.mjs';
import { planDsh } from '../scripts/dsh-release.mjs';
import { applyKnownMigration, candidatePatch } from '../scripts/dsh-upgrade.mjs';

test('从各模块锁文件定位直接和传递依赖，别名按真实注册名查询，非公开来源留作人工核对', () => {
  const items = npmSources({dependencies:{ tool:'^1.0.0' }}, {packages:{
    '': {},
    'node_modules/tool':{version:'1.2.0', resolved:'https://registry.npmjs.org/tool/-/tool.tgz'},
    'node_modules/tool/node_modules/other':{name:'alias-target',version:'1.0.0',resolved:'https://registry.npmmirror.com/alias-target/a.tgz'},
    'node_modules/local':{link:true},
    'node_modules/internal':{version:'1.0.0',resolved:'file:../internal'}
  }}, 'web');
  assert.deepEqual(items.map(s=>[s.name,s.type,s.uses[0].direct]), [['tool','npm',true],['alias-target','npm',false],['internal','manual',false]]);
  assert.equal(status(items[0], '1.0.0'), '本地领先');
  const all = inventory();
  assert.ok(all.some(s=>s.name==='DeepSeek Harness' && s.uses[0].local));
  assert.ok(all.some(s=>s.name==='sherpa-onnx' && s.type==='python'));
  assert.ok(all.some(s=>s.name==='react' && new Set(s.uses.map(u=>u.module)).size>=2));
});

test('候选补丁可校验和还原中文路径中的原始文件', t => {
  const stage=mkdtempSync(join(tmpdir(),'shadow-patch-fixture-'));
  t.after(()=>rmSync(stage,{recursive:true,force:true}));
  const path='package.json';
  writeFileSync(join(stage,path),'candidate\n');
  const patch=candidatePatch({['01PLAYER/'+path]:Buffer.from('locked\n')},stage,[path]);
  if (!patch) { t.skip('需要本机 Git 验证可选补丁'); return; }
  writeFileSync(join(stage,path),'locked\n');
  const check=spawnSync('git',['apply','--check','-'],{cwd:stage,input:patch,encoding:'utf8'});
  assert.equal(check.status,0,check.stderr);
  assert.equal(readFileSync(join(stage,path),'utf8'),'locked\n');
});

test('发布元数据查询失败保留上次结果，恢复、首次出现和删除均可分辨', async () => {
  const s = {id:'x',name:'x',type:'npm',uses:[{module:'web',local:'1.0.0',direct:true}]};
  const old = [{...s, latest:'2.0.0', status:'待评估',url:'https://www.npmjs.com/package/x'}];
  const map = rows=>new Map(rows.map(r=>[r.id,r]));
  const fail = await check([s],map(old),async()=>{throw Error('HTTP 503');});
  assert.equal(fail[0].lastKnown,true);
  assert.equal(fail[0].latest,'2.0.0');
  assert.equal(differences(old,fail)[0].reason,'查询失败');
  const renewed = await check([s],map(fail),async()=>({latest:'2.1.0'}));
  assert.equal(differences(fail,renewed)[0].reason,'查询恢复');
  assert.equal(renewed[0].changed,true);
  assert.deepEqual(differences(old,[{...s,id:'y'}]).map(c=>c.reason),['新增来源','移出监测']);
  assert.match(markdown('test',fail),/上次成功值/);
});

test('DSH 整组预检报告缺少的包并协调所有 Cordis 版本范围，不混装不同预发行版', async () => {
  const version='0.2.3-alpha.3';
  const a='@deepseek-ai/dsh-agent', b='@deepseek-ai/dsh-tools', c='@deepseek-ai/cordis';
  const deps={[a]:'0.2.2-rc.5',[b]:'0.2.2-rc.5',[c]:'4.1.0'};
  const read=async n=> n===a ? {name:a,version,peerDependencies:{[c]:'~4.2.0-alpha.2'}} :
    n===c ? {versions:{'4.1.0':{},'4.2.0-alpha.2':{},'4.3.0':{}}} : null;
  const plan=await planDsh(deps,version,read);
  assert.deepEqual(plan.missing,[b]);
  assert.equal(plan.cordis,'4.2.0-alpha.2');
  assert.match(markdown('test',[],[],plan),/缺少对应版本/);
  assert.equal(dshDifference({...plan,missing:[]},plan).length,1);
  assert.equal(dshDifference(plan,{...plan,missing:[]}).length,1);
  assert.equal(dshDifference(plan,{...plan,attempt:{status:'failed'}}).length,1);
  assert.equal(dshDifference(plan,plan).length,0);
  await assert.rejects(planDsh(deps,'latest',read),/准确版本/);
});

test('已核验的 alpha.3 迁移在候选中替换注册器、前端导入和过期同伴依赖，其他项目锁定项保留', async t => {
  const dest = mkdtempSync(join(tmpdir(), 'shadow-migrate-release-'));
  t.after(()=>rmSync(dest,{recursive:true,force:true}));
  for (const path of ['src','server']) mkdirSync(join(dest,path));
  for (const path of ['package.json','package-lock.json','server/shadow-harness.mjs','src/ShadowAnswer.jsx'])
    cpSync(new URL('../'+path,import.meta.url),join(dest,path));
  const pkg = file=>JSON.parse(readFileSync(join(dest,file)));
  const retired='@deepseek-ai/dsh-tool-executor-native', successor='@deepseek-ai/dsh-tool-registry-native';
  const deps = pkg('package.json').dependencies;
  if (!deps[retired]) {
    // This check also runs in the already migrated candidate.
    assert.ok(deps[successor]);
    assert.match(readFileSync(join(dest,'src/ShadowAnswer.jsx'),'utf8'),/src\/client\/markdown/);
    return;
  }
  const target='0.2.3-alpha.3';
  const plan=await planDsh(deps,target,async name=>({name,version:target}));
  const before=pkg('package-lock.json').packages['node_modules/react'];
  assert.ok(plan.names.includes(successor));
  assert.deepEqual(applyKnownMigration(dest,plan),['server/shadow-harness.mjs','src/ShadowAnswer.jsx']);
  assert.ok(!Object.hasOwn(pkg('package.json').dependencies,retired));
  assert.equal(pkg('package.json').dependencies[successor],target);
  assert.ok(!Object.hasOwn(pkg('package-lock.json').packages,'node_modules/'+retired));
  assert.deepEqual(pkg('package-lock.json').packages['node_modules/react'],before);
});
