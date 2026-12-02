import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {devices} from 'playwright-core';
import {createSuite} from '../server/api.mjs';
import {playerBuild} from '../server/paths.mjs';
import {DatabaseSync} from 'node:sqlite';
import {loadKey} from '../server/secrets.mjs';
import {saveProvider} from '../server/model-providers.mjs';
import {serveAssets} from '../server/static.mjs';
import {shadowProvider} from './shadow-provider.fixture.mjs';
import {installWavMicrophone} from './voice-wav.mjs';
import {launchBrowser} from './browser.mjs';

const instruction = '看看我明天的课表，找段时间画动线图，帮我拟一条明天到期的待办。';
const button = (scope,name) => scope.getByRole('button',{name,exact:true});
// The default uses the protocol fixture. A field run targets an explicitly selected, isolated HTTPS deployment.
async function deployment(t) {
  if (process.env.SHADOW_PLAN_TEST_ORIGIN) {
    const url = new URL(process.env.SHADOW_PLAN_TEST_ORIGIN);
    assert.equal(url.protocol, 'https:');
    const db = new DatabaseSync(process.env.SHADOW_PLAN_TEST_DB, {readOnly:true});
    t.after(() => db.close());
    return {origin:url.origin, db, deployed:true};
  }
  const dir = mkdtempSync(join(tmpdir(),'shadow-plan-browser-'));
  const suite = createSuite({env:{PLAYER_DATA_DIR:dir, PLAYER_ASR_HOME:process.env.PLAYER_ASR_HOME}});
  const assets = serveAssets(playerBuild);
  const server = createServer((req,res)=>suite.handle(req,res,()=>assets(req.url === '/player/' ? '/index.html' : req.url.slice(7),req,res)));
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
    await suite.close();
    rmSync(dir, {recursive:true, force:true});
  });
  const fixture = await shadowProvider(t);
  saveProvider(suite.db,loadKey(dir),{name:'验收模型',baseURL:fixture.url+'/v1',apiKey:'fixture-shadow-token',protocol:'chat',models:['shadow-fixture']});
  return {origin:'http://127.0.0.1:'+server.address().port, db:suite.db, prewarm:suite.prewarmVoice};
}

test('手机校对课表待办、编辑并确认，电脑查回；后台接单后关页、丢回执后查到同一条', {timeout:360_000}, async t => {
  const {origin, db, prewarm, deployed} = await deployment(t);
  const wav = process.env.SHADOW_PLAN_WAV;
  const browser = await launchBrowser({trustedSpki:deployed && process.env.SHADOW_PLAN_TEST_SPKI});
  t.after(()=>browser.close());
  const phone = await browser.newContext({...devices['iPhone 13'], timezoneId:'Asia/Shanghai'});
  const desktop = await browser.newContext({timezoneId:'Asia/Shanghai'});
  const credentials = {name:'验收玩家',email:randomUUID()+'@example.test',password:randomUUID()};
  let owner;
  for (const [device,action] of [[phone,'register'],[desktop,'login']]) {
    const resp = await device.request.post(origin+'/api/community/'+action,{data:credentials,headers:{origin,'X-Community-Request':'1'}});
    assert.ok(resp.ok(),await resp.text());
    const account = (await resp.json()).user.id;
    if (owner) assert.equal(account,owner);
    owner = account;
  }
  const page = await phone.newPage(), pc = await desktop.newPage();
  const errors = [];
  for (const p of [page,pc]) {p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));}
  const tasks = () => db.prepare('SELECT id,title FROM tasks WHERE owner_id=? ORDER BY created_at,id').all(owner);
  if (wav) {
    await prewarm?.();
    await installWavMicrophone(page,wav);
    page.on('response', async r => {
      if (/voice\/(start|cancel)$/.test(r.url()) || (r.url().includes('/voice/') && !r.ok()))
        t.diagnostic('录音接口 '+r.url().split('/').at(-1)+' '+r.status()+' '+(await r.text().catch(()=>'')));
    });
  }
  await page.goto(origin+'/player/');
  if (deployed) {
    assert.equal(await page.evaluate(()=>window.isSecureContext),true);
    const cookies = await phone.cookies(origin);
    assert.ok(cookies.some(c=>c.httpOnly && c.secure),'登录应使用安全会话 cookie');
  }
  const draft = page.getByLabel('给 Shadow 发消息');
  if (wav) {
    await button(page,'说话').click();
    await page.getByText('正在听',{exact:true}).waitFor().catch(async e => {
      throw new Error('录音启动未完成。' + await page.locator('body').innerText(),{cause:e});
    });
    await page.evaluate(()=>window.playSpeech());
    await page.waitForFunction(()=>window.measurement.played,null,{timeout:25_000});
    assert.ok((await page.locator('.voice-transcript').innerText()).length >= 18);
    await button(page,'完成').click();
    await page.waitForFunction(()=>document.querySelector('[aria-label="给 Shadow 发消息"]')?.value.length >= 18);
    t.diagnostic('真实 X-ASR 草稿（文件麦克风）：'+await draft.inputValue());
    assert.equal(db.prepare('SELECT count(*) AS n FROM shadow_turns WHERE owner_id=?').get(owner).n,0);
  }
  if (wav) {
    const suggestion = button(page,/^将「.+」改为「.*待办」$/);
    if (await suggestion.count()) {
      await suggestion.click();
      assert.match(await draft.inputValue(),/待办/);
      assert.equal(tasks().length,0);
      assert.equal(db.prepare('SELECT count(*) AS n FROM shadow_turns WHERE owner_id=?').get(owner).n,0);
      t.diagnostic('玩家点选同音词校对，未发送。');
    }
    const raw = await draft.inputValue();
    let shared = 0;
    while (shared < raw.length && raw[shared] === instruction[shared]) shared++;
    assert.ok(shared > 0);
    await draft.evaluate((el,start)=>{el.focus();el.setSelectionRange(start,el.value.length);},shared);
    await page.keyboard.insertText(instruction.slice(shared));
  } else await draft.fill(instruction);
  await button(page,'允许查阅主线、待办与课表').click();
  await button(page,'发送').click();
  const card = page.locator('.shadow-scheduled-result');
  await card.getByText('查看课表依据').click({timeout:deployed ? 130_000 : 12_000});
  await card.getByText(/没有已登记的课程/).waitFor();
  assert.equal(tasks().length,0);
  await card.getByLabel('待办标题').fill('画一层动线图');
  const frontKeys = [];
  page.on('request',req=>{if (new URL(req.url()).pathname.endsWith('/shadow/accept')) frontKeys.push(req.headers()['idempotency-key']);});
  await page.route('**/shadow/accept',async route=>{await route.fetch();await route.abort('failed');},{times:1});
  await button(card,'确认保存').click();
  await page.getByText(/已创建待办/).waitFor();
  assert.equal(frontKeys.length,2);
  assert.ok(frontKeys[0] && frontKeys[0] === frontKeys[1]);
  const turn = db.prepare('SELECT prompt,attachments FROM shadow_turns WHERE owner_id=?').get(owner);
  assert.equal(turn.prompt, instruction);
  const attachments = JSON.parse(turn.attachments);
  if (wav) assert.match(attachments.voiceSource.model,/^X-ASR-(160|480)/);
  assert.deepEqual(attachments.schedule.runs.map(run=>run.role),['schedule','planning']);
  const day = attachments.schedule.evidenceDate;
  const [first] = tasks();
  assert.equal(first.title,'画一层动线图');
  await pc.goto(page.url());
  await button(pc,'查看 / 修改').click();
  assert.equal(await pc.getByLabel('待办内容').inputValue(),first.title);
  await button(pc.getByRole('dialog'),'关闭').click();

  // Change the timetable through the same account on the second device, after the first proposal.
  const course = await desktop.request.post(origin+'/api/player/v1/domains/course.save',{
    headers:{origin, 'X-Player-Request':'1', 'Idempotency-Key':randomUUID(), 'X-Player-Timezone':'Asia/Shanghai'},
    data:{title:'验收排课', startsAt:day+'T09:00:00+08:00', endsAt:day+'T10:00:00+08:00'},
  });
  assert.ok(course.ok(),await course.text());
  await button(page,'返回首页').click();
  await draft.fill(instruction);
  assert.equal(await button(page,'交给后台拟待办').count(), 0);
  await button(page.locator('header'),'设置').click();
  await page.getByRole('button',{name:/^Agent 与记忆/}).click();
  await button(page,'后台委托').click();
  await button(page,'确认委托').click();
  await page.locator('.shadow-job strong').filter({hasText:/已接单|正在核对|待确认/}).first().waitFor();
  await page.close();
  await button(pc,'返回首页').click();
  await button(pc.locator('header'),'设置').click();
  await pc.getByRole('button',{name:/^Agent 与记忆/}).click();
  await button(pc,'后台委托').click();
  const dialog = pc.getByRole('dialog',{name:'后台委托'});
  await dialog.getByText('待确认',{exact:true}).waitFor({timeout:deployed ? 130_000 : 12_000});
  await dialog.getByText('查看课表依据').click();
  await dialog.getByText(/09:00–10:00 验收排课/).waitFor();
  await dialog.getByLabel('待办标题').fill('核对二层动线图');
  assert.equal(tasks().length,1);
  const backKeys = [];
  pc.on('request',req=>{if (new URL(req.url()).pathname.endsWith('/shadow/job-confirm')) backKeys.push(req.headers()['idempotency-key']);});
  await pc.route('**/shadow/job-confirm',async route=>{await route.fetch();await route.abort('failed');},{times:1});
  await button(dialog,'确认保存').click();
  await button(dialog,'查看已保存待办').waitFor();
  assert.equal(backKeys.length,2);
  assert.ok(backKeys[0] && backKeys[0] === backKeys[1]);
  assert.equal(await dialog.getByRole('alert').count(),0);
  assert.equal(tasks().length,2);
  const jobs = (await (await desktop.request.get(origin+'/api/player/v1/shadow/jobs')).json()).jobs;
  assert.equal(jobs[0].taskId,tasks()[1].id);
  assert.equal(jobs[0].proposal.runs.length,2);
  assert.equal(attachments.schedule.slot,'09:00–09:30');
  assert.equal(jobs[0].proposal.slot,'10:00–10:30');
  t.diagnostic(JSON.stringify({transport:new URL(origin).protocol, owner, firstTask:first.id, secondTask:jobs[0].taskId,
    slots:[attachments.schedule.slot,jobs[0].proposal.slot], rowCounts:[0,1,tasks().length],
    confirmedRuns:jobs[0].proposal.runs, browser:browser.version()}));
  await button(dialog,'查看已保存待办').click();
  assert.equal(await pc.getByLabel('待办内容').inputValue(),'核对二层动线图');
  assert.deepEqual(errors,[]);
});
