import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSuite } from '../server/api.mjs';
import { playerBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { loadKey } from '../server/secrets.mjs';
import { saveProvider } from '../server/model-providers.mjs';
import { launchBrowser } from './browser.mjs';
import { shadowProvider } from './shadow-provider.fixture.mjs';

test('口述一次会议后，聊天回执、计划和小时视图指向同一条记录', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shadow-spoken-plan-'));
  const suite = createSuite({env:{ PLAYER_DATA_DIR:dir, PLAYER_OPS_SCAN_ENABLED:'0' }});
  const fixture = await shadowProvider(t);
  saveProvider(suite.db, loadKey(dir), {name:'测试模型',protocol:'responses',baseURL:fixture.url+'/v1',apiKey:'fixture-shadow-token',models:['shadow-fixture']});
  const files = serveAssets(playerBuild);
  const server = createServer((req,res) => suite.handle(req,res,() => files(req.url === '/player/' ? '/index.html' : req.url.slice(7),req,res)));
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); await suite.close(); await rm(dir,{recursive:true,force:true}); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await launchBrowser(); t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844},timezoneId:'Asia/Shanghai',reducedMotion:'no-preference'});
  page.setDefaultTimeout(7000);
  assert.ok((await page.request.post(origin+'/api/community/register',{headers:{Origin:origin,'X-Community-Request':'1'},data:{
    name:'计划玩家',email:randomUUID()+'@example.test',password:randomUUID()
  }})).ok());
  await page.goto(origin+'/player/');
  await page.locator('.app[data-session-name="计划玩家"]').waitFor();
  const input = page.getByLabel('给 Shadow 发消息');
  await input.fill('呃，我今天呃晚上八点半要开个会');
  await page.evaluate(() => {
    const timing = window.planCardTiming = {};
    let pendingCard;
    document.addEventListener('transitionrun',event=>{
      if (event.target.matches('.shadow-plan-check') && event.propertyName === 'opacity') timing.checkAppeared = true;
      if (event.target.matches('.shadow-plan-check svg') && event.propertyName === 'clip-path') timing.checkDrawn = true;
    });
    function sample(now) {
      const card = document.querySelector('.shadow-plan-card');
      if (card?.dataset.state === 'creating' && !pendingCard) {
        pendingCard = card;
        timing.creating = now;
      }
      if (card?.dataset.state === 'saved') {
        timing.saved = now;
        timing.sameCard = card === pendingCard;
      } else requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  const response = page.waitForResponse(r => r.url().endsWith('/shadow/send'));
  await page.getByRole('button',{name:'发送并创建计划',exact:true}).click();
  const sent = await response;
  assert.ok(sent.ok());
  await sent.finished();
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
  assert.deepEqual(sent.request().postDataJSON().scopes, [], '新建本人的计划不要求额外的资料读取权限');
  const card = page.getByRole('log').locator('.shadow-committed');
  const receipt = (status, time) => card.filter({has:page.getByText(status,{exact:true})}).filter({has:page.locator('time',{hasText:time})});
  const meeting = receipt('已创建计划','20:30');
  await meeting.waitFor();
  await page.waitForFunction(()=>window.planCardTiming.saved && window.planCardTiming.checkAppeared && window.planCardTiming.checkDrawn);
  const {creating,saved,sameCard,networkEnd,networkStart} = await page.evaluate(() => {
    const send = performance.getEntriesByName(location.origin+'/api/player/v1/shadow/send').at(-1);
    return {...window.planCardTiming,networkEnd:send.responseEnd,networkStart:send.startTime};
  });
  assert.ok(sameCard,'创建状态与成功状态复用屏幕上的同一张卡片');
  assert.ok(saved - creating >= 700,'首次可见后有足够时间读完创建状态');
  assert.ok(networkStart < creating + 150,'请求在卡片阅读时间内立即发出');
  assert.equal(await meeting.locator('strong').innerText(),'会议');
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:844});
    const layout = await meeting.evaluate(el=>{
      const rect = selector => el.querySelector(selector).getBoundingClientRect();
      const label = rect('.shadow-plan-label'), time = rect('time'), title = rect('strong');
      return {aligned:Math.abs(label.top-time.top)<1 && time.left>=label.right,
        titleBelow:title.top>=time.bottom, fits:time.right<=el.getBoundingClientRect().right};
    });
    assert.ok(layout.aligned && layout.titleBelow && layout.fits,'状态与时间同一行、标题在下方 @'+width+' '+JSON.stringify(layout));
  }
  await page.setViewportSize({width:390,height:844});
  t.diagnostic('真实响应 '+Math.round(networkEnd-networkStart)+' ms，创建状态可读 '+Math.round(saved-creating)+' ms，同卡切换。');
  await meeting.getByRole('button',{name:'查看 / 修改'}).click();
  const editor = page.getByRole('dialog');
  assert.equal(await editor.getByLabel('计划时间').inputValue(),'20:30');
  await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await page.emulateMedia({reducedMotion:'reduce'});
  await input.fill('我今天八点半有一个会啊，让你帮我弄到计划里');
  await page.getByRole('button',{name:'发送并核对时间',exact:true}).click();
  await receipt('已在计划中','20:30').waitFor();
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
  await input.fill('你是谁？');
  assert.doesNotMatch(await page.locator('.shadow-composer').innerText(), /可按需查[阅询]|查阅本段对话/);
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.getByRole('log').getByText(/我是 Shadow，你的数字分身/).waitFor();
  assert.equal(fixture.requests.length,0,'明确计划和产品身份不依赖供应商文案');
  await input.fill('明天七点去健身');
  const held = Promise.withResolvers();
  await page.route('**/shadow/send',async route=>{await held.promise;await route.continue();},{times:1});
  try {
    await input.press('Control+Enter');
    await page.getByRole('status').getByText('正在创建',{exact:true}).waitFor();
  } finally { held.resolve(); }
  const question = page.getByRole('region',{name:'确认计划'}).last();
  await question.getByRole('button',{name:'19:00'}).waitFor();
  const headingType = header => header.evaluate(el=>{
    const styles = selector => { const s=getComputedStyle(el.querySelector(selector));return [s.fontSize,s.fontWeight,s.lineHeight]; };
    return [styles('.shadow-plan-label'), styles('time')];
  });
  const receiptType = await headingType(meeting);
  assert.deepEqual(receiptType[0],receiptType[1]);
  assert.deepEqual(await headingType(question),receiptType);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
  await page.reload();
  await input.fill('保留我的草稿');
  await question.getByRole('button',{name:'19:00'}).click();
  await receipt('已创建计划','19:00').waitFor();
  assert.equal(await input.inputValue(),'保留我的草稿');
  await input.fill('我跟小周约好了明天下午三点碰头看展');
  await input.press('Control+Enter');
  await receipt('已创建计划','15:00').waitFor();
  assert.ok(fixture.requests.some(r=>r.body.tools.some(tool=>(tool.name || tool.function?.name)==='capture_plan')));
  assert.deepEqual({...suite.db.prepare("SELECT title,planned_time FROM tasks WHERE title='与小周看展'").get()},{title:'与小周看展',planned_time:'15:00'});
  const calls = fixture.requests.length;
  await input.fill('我明天下午四点要跟设计同事把新版首页里面每个按钮的对齐和字号都仔细检查一下');
  await input.press('Control+Enter');
  await receipt('已创建计划','16:00').getByText('与设计同事检查新版首页按钮对齐和字号',{exact:true}).waitFor();
  assert.equal(fixture.requests.length,calls+1,'已解析时间的长口述仅需一次模型概括');
  await input.fill('呃，我今天早上要上语文课');
  await input.press('Control+Enter');
  await card.getByText('早上 上语文课',{exact:true}).waitFor();
  await input.fill('嗯，语文课是在八点半');
  await input.press('Control+Enter');
  await receipt('计划已更新','08:30').waitFor();
  assert.equal(suite.db.prepare("SELECT count(*) AS n FROM tasks WHERE title LIKE '%语文课%'").get().n,1);
  await page.reload();
  await meeting.waitFor();
  assert.equal(await page.locator('.shadow-plan-card[data-state="creating"]').count(),0);
  await page.goto(origin+'/player/#today');
  await page.getByRole('region',{name:'日程待办',exact:true}).getByRole('button',{name:/20:30.*会议/}).waitFor();
  await page.getByRole('region',{name:'日程待办',exact:true}).getByRole('button',{name:/08:30.*上语文课/}).waitFor();
  await page.getByRole('banner').getByRole('button',{name:'日历',exact:true}).click();
  await page.locator('.agenda-day[aria-current="date"]').click();
  const active = page.locator('.agenda-detail:not([inert])');
  await active.getByRole('button',{name:'按时间查看'}).click();
  await active.locator('.plan-hours .task-open').filter({hasText:'会议'}).getByText('20:30',{exact:true}).waitFor();
});
