import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { dailyReport } from '../server/daily-report.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { launchBrowser } from './browser.mjs';

test('访客登录、系统权限、后台开关与自动日报', {timeout:45000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'shadow-report-'));
  const instant = ms => new Date(ms).toISOString().replace(/[-:]/g,'').split('.')[0]+'Z';
  const now = Date.now();
  const event = ['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:daily-test','SUMMARY:作品讨论会',
    'LOCATION:三楼会议室','DTSTART:'+instant(now-300000),'DTEND:'+instant(now+3600000),'END:VEVENT','END:VCALENDAR'].join('\r\n');
  const suite = createSuite({env:{PLAYER_DATA_DIR:dir},courseFeedFetch:async()=>new Response(event)});
  const assets = serveAssets(playerBuild);
  const server = createServer((req,res)=>suite.handle(req,res,()=>assets(req.url==='/player/'?'/index.html':req.url.slice(7),req,res)));
  await new Promise(ready=>server.listen(0,'127.0.0.1',ready));
  t.after(async()=>{server.closeAllConnections();await new Promise(done=>server.close(done));await suite.close();await rm(dir,{recursive:true,force:true});});
  const origin = 'http://127.0.0.1:'+server.address().port;
  const browser = await launchBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:320,height:640},reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.promptCount = 0;
    window.testPermission = 'default';
    window.nextPermission = 'granted';
    Object.defineProperty(window,'Notification',{value:class {
      static get permission() { return window.testPermission; }
      static async requestPermission() { window.promptCount++;return window.testPermission=window.nextPermission; }
    }});
  });
  const button = name => page.getByRole('button',{name,exact:true});
  const control = name => page.getByRole('switch',{name,exact:true});
  const dialog = page.getByRole('dialog',{name:'登录「零一玩家 Shadow」'});
  await page.goto(origin+'/player/#settings');
  for (const action of [button('邀请玩家'),control('接收通知'),control('后台服务')]) {
    await action.click();
    await dialog.waitFor();
    assert.equal(new URL(page.url()).hash,'#settings');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  }
  assert.equal(await page.evaluate(()=>window.promptCount),0);
  for (const [name,route] of [['应用外观','appearance'],['关于 Shadow','about'],['联系零一','support']]) {
    await button(name).click();
    await page.waitForURL('**/#settings-'+route);
    assert.equal(await dialog.count(),0);
    await button('返回设置').click();
  }
  await page.goto(origin+'/player/#settings-invite');
  await dialog.waitFor();
  assert.equal(await button('复制链接').count(),0);
  const guest = await page.request.get(origin+'/api/player/v1/daily-report');
  assert.equal(guest.status(),401);

  const headers = {Origin:origin,'X-Community-Request':'1','X-Player-Request':'1','X-Player-Timezone':'Asia/Shanghai'};
  const reg = await page.request.post(origin+'/api/community/register',{headers,data:{name:'日报玩家',email:randomUUID()+'@example.test',password:randomUUID()}});
  assert.ok(reg.ok(),await reg.text());
  const post = async(route,data) => {
    const response = await page.request.post(origin+'/api/player/v1/'+route,{headers:{...headers,'Idempotency-Key':randomUUID()},data});
    assert.ok(response.ok(),await response.text());
    return response.json();
  };
  const state = async()=>(await page.request.get(origin+'/api/player/v1/state')).json();
  const preview = await post('course-feeds/preview',{url:'https://calendar.feishu.cn/calendar/test.ics'});
  await post('course-feeds/subscribe',{previewId:preview.previewId});
  await page.goto(origin+'/player/#settings');
  await page.reload();
  await page.locator('.app[data-session-name="日报玩家"]').waitFor();
  await control('后台服务').waitFor();
  const switchAndSave = async name => {
    await Promise.all([page.waitForResponse(response=>response.url().endsWith('/profile/save') && response.ok()),control(name).click()]);
    await page.waitForFunction(label=>!document.querySelector('[role="switch"][aria-label="'+label+'"]').disabled,name);
  };
  for (const name of ['接收通知','后台服务']) assert.equal(await control(name).getAttribute('aria-checked'),'true');
  await switchAndSave('后台服务');
  assert.equal((await state()).player.preferences.background,false);
  await page.reload();
  await page.locator('[role=switch][aria-label="后台服务"][aria-checked=false]').waitFor();
  await switchAndSave('后台服务');
  await switchAndSave('接收通知');
  await page.evaluate(()=>window.nextPermission='denied');
  await control('接收通知').click();
  await page.getByText(/系统已关闭通知/).waitFor();
  assert.equal(await control('接收通知').getAttribute('aria-checked'),'false');
  await page.evaluate(()=>window.nextPermission='granted');
  await switchAndSave('接收通知');
  assert.equal(await page.evaluate(()=>window.promptCount),2);
  assert.equal((await state()).player.preferences.notifications,true);
  assert.equal(new URL(page.url()).hash,'#settings');

  await post('profile/save',{preferences:{reportTime:'00:00'}});
  const [updated] = await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/daily-report') && response.ok()),
    page.evaluate(()=>window.dispatchEvent(new Event('focus'))),
  ]);
  const { message } = await updated.json();
  assert.match(message.body,/作品讨论会.*三楼会议室/);
  assert.ok(!message.readAt);
  const arrival = page.getByRole('complementary',{name:'Shadow 主动发来的日报'});
  assert.equal(await arrival.count(),0);
  assert.equal(new URL(page.url()).hash,'#settings');
  if (browser.browserType().name() === 'chromium') {
    await page.context().grantPermissions(['notifications'],{origin});
    await page.evaluate(() => {
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(async()=> {
      const registration = await navigator.serviceWorker.getRegistration('/player/');
      return registration && (await registration.getNotifications()).some(notice=>notice.title === 'Shadow 日报');
    });
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
  }
  await page.goto(origin+'/player/#inspiration');
  await page.getByRole('region',{name:'对话灵感'}).waitFor();
  assert.equal(await page.locator('.page-feedback').innerText(),'');
  assert.ok(!(await (await page.request.get(origin+'/api/player/v1/daily-report')).json()).message.readAt);
  await page.goto(origin+'/player/#today');
  await button('日报').waitFor();
  assert.equal(await arrival.count(),0);
  await button('日报').click();
  await page.waitForURL('**/#today?tab=report');
  const card = page.locator('.daily-report-card').filter({hasText:'作品讨论会'});
  await card.waitFor();
  assert.match(await card.innerText(),/飞书日历/);
  assert.match(await card.innerText(),/三楼会议室/);
  assert.deepEqual(await card.getByRole('button').allTextContents(),['梳理要点']);
  await page.waitForFunction(async () => (await (await fetch('/api/player/v1/daily-report')).json()).message?.readAt);
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:width===320?640:844});
    assert.equal(await button('日报').innerText(),'日报');
    assert.ok(await card.evaluate(el=>{
      const text = el.querySelector('p').getBoundingClientRect();
      const action = el.querySelector('footer button').getBoundingClientRect();
      return action.top >= text.bottom && action.top - text.bottom <= 10 && el.offsetWidth <= innerWidth;
    }));
  }
  const settings = page.getByRole('dialog',{name:'日报设置'});
  const player = (await state()).player;
  const before = dailyReport(suite.db,{...player, timezone:'Asia/Shanghai', preferences:{reportTime:'08:00'}},Date.parse('2026-12-05T07:59:00+08:00'));
  assert.equal(before.ready,false); assert.deepEqual(before.cards,[]);
  assert.equal(dailyReport(suite.db,{...player,timezone:'Asia/Shanghai'},Date.parse('2026-12-05T08:00:00+08:00')).ready,true);
  await button('日程').click();
  assert.equal(new URL(page.url()).hash,'#today');
  assert.equal(await arrival.count(),0);
  await button('日报').click();
  await page.getByLabel('给 Shadow 发消息').fill('保留我的草稿');
  await page.route('**/shadow/send',route=>route.fulfill({status:503,json:{error:'日报测试回执'}}));
  const [sent] = await Promise.all([page.waitForRequest(req=>req.url().endsWith('/shadow/send')),card.getByRole('button',{name:'梳理要点'}).click()]);
  assert.match(sent.postDataJSON().text,/^日报（[\s\S]*飞书日历[\s\S]*作品讨论会[\s\S]*三楼会议室[\s\S]*要点/);
  await page.goto(origin+'/player/#today?tab=report');
  await card.waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true);

  const reportDay = (await state()).dailyReport.day;
  await post('domains/task.save',{title:'核对会议材料',dueDate:reportDay});
  await post('domains/goal.save',{title:'完成作品集',nextStep:'挑选近期作品'});
  await page.reload();
  const tasksCard = page.locator('.daily-report-card').filter({hasText:'核对会议材料'});
  await tasksCard.waitFor();
  assert.equal(await tasksCard.locator('small').innerText(),'计划');
  assert.deepEqual(await tasksCard.getByRole('button').allTextContents(),['查看计划']);
  await tasksCard.getByRole('button',{name:'查看计划'}).click();
  await page.waitForURL(url=>url.hash === '#tasks?date='+reportDay);
  await post('domains/task.save',{title:'准备会议笔记',dueDate:reportDay});
  await page.goto(origin+'/player/#today?tab=report');
  await page.reload();
  await tasksCard.getByRole('button',{name:'排个先后'}).waitFor();
  const goalCard = page.locator('.daily-report-card').filter({hasText:'完成作品集'});
  assert.deepEqual(await goalCard.getByRole('button').allTextContents(),['查看主线','问 Shadow']);

  await button('日报设置').click();
  assert.equal(await settings.getByLabel('早报推送时间').inputValue(),'00:00');
  await settings.getByLabel('早报提示词').fill('先说明今天最早的安排');
  await settings.getByRole('button',{name:'晚报',exact:true}).click();
  await settings.getByLabel('晚报推送时间').fill('21:45');
  await settings.getByLabel('晚报提示词').fill('总结今天完成的计划');
  await settings.getByRole('button',{name:'保存设置'}).click();
  await page.locator('.report-edition').nth(1).waitFor();
  await page.reload();
  await button('日报设置').click();
  assert.equal(await settings.getByLabel('早报提示词').inputValue(),'先说明今天最早的安排');
  await settings.getByRole('button',{name:'晚报',exact:true}).click();
  assert.equal(await settings.getByLabel('晚报推送时间').inputValue(),'21:45');
  assert.equal(await settings.getByLabel('晚报提示词').inputValue(),'总结今天完成的计划');
  assert.equal(await settings.getByRole('checkbox').count(),0);
  assert.equal(await settings.getByText(/按档案时区/).count(),0);
  await settings.getByRole('button',{name:'关闭',exact:true}).click();

  if (browser.browserType().name() === 'chromium') {
    // A second account receives the browser's push event with no Shadow page open.
    const context = await browser.newContext();
    await context.grantPermissions(['notifications'],{origin});
    const registration = await context.request.post(origin+'/api/community/register',{headers,data:{
      name:'后台日报玩家',email:randomUUID()+'@example.test',password:randomUUID()}});
    assert.ok(registration.ok());
    const profile = await (await context.request.get(origin+'/api/player/v1/state',{headers})).json();
    for (const [route,data] of [['profile/save',{preferences:{reportTime:'00:00'}}],
      ['domains/task.save',{title:'准备演讲',dueDate:profile.dailyReport.day}]]) {
      assert.ok((await context.request.post(origin+'/api/player/v1/'+route,{headers:{...headers,'Idempotency-Key':randomUUID()},data})).ok());
    }
    const app = await context.newPage();
    await app.goto(origin+'/player/report-worker.js');
    await app.evaluate(async()=>{await navigator.serviceWorker.register('/player/report-worker.js',{scope:'/player/'});await navigator.serviceWorker.ready;});
    const probe = await context.newPage();
    await probe.goto(origin+'/api/player/v1/daily-report');
    const cdp = await context.newCDPSession(probe);
    const registered = new Promise(resolve=>cdp.on('ServiceWorker.workerRegistrationUpdated',({registrations})=>{
      const found = registrations.find(r=>r.scopeURL === origin+'/player/' && !r.isDeleted);
      if (found) resolve(found.registrationId);
    }));
    await cdp.send('ServiceWorker.enable');
    const registrationId = await registered;
    await app.close();
    assert.equal(context.pages().filter(tab=>tab.url().startsWith(origin+'/player/')).length,0);
    await cdp.send('ServiceWorker.deliverPushMessage',{origin,registrationId,data:JSON.stringify({owner:profile.player.id,day:profile.dailyReport.day})});
    await probe.waitForFunction(async()=> (await (await navigator.serviceWorker.getRegistration('/player/')).getNotifications())
      .some(notice=>notice.title==='Shadow 日报' && notice.body.includes('准备演讲')));
    await context.close();
  }
});
