import { dateLabel } from '../src/calendar-labels.js';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createSuite} from '../server/api.mjs';
import {serveAssets} from '../server/static.mjs';
import {playerBuild} from '../server/paths.mjs';
import {launchBrowser} from './browser.mjs';
import {adjacentDay} from '../shared/calendar-week.js';
import {openNewPlan} from './player-ui.mjs';

const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
test('无模型的手机与桌面共用一条待办，跨页查回执、改期、完成和撤销', {timeout:85_000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'shadow-task-workspace-'));
  const suite=createSuite({env:{PLAYER_DATA_DIR:dir}});
  const assets=serveAssets(playerBuild);
  const server=createServer((req,res)=>suite.handle(req,res,()=>assets(req.url==='/player/'?'/index.html':req.url.slice(7),req,res)));
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const origin='http://127.0.0.1:'+server.address().port;
  t.after(async()=>{server.closeAllConnections();await new Promise(ok=>server.close(ok));suite.close();await rm(dir,{recursive:true,force:true});});
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const phone=await browser.newContext({viewport:{width:360,height:640},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  const pc=await browser.newContext({viewport:{width:1280,height:800},timezoneId:'America/Los_Angeles'});
  const account={name:'待办验收',email:randomUUID()+'@example.test',password:randomUUID()};
  async function post(device,path,data) {
    const res=await device.request.post(origin+'/api/'+path,{data,headers:{origin,'X-Community-Request':'1','X-Player-Request':'1',
      'Idempotency-Key':randomUUID(),'X-Player-Timezone':'Asia/Shanghai'}});
    assert.ok(res.ok(),await res.text());
    return res.json();
  }
  const {user}=await post(phone,'community/register',account);
  await post(pc,'community/login',account);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
  const tomorrow=adjacentDay(today,1);
  const make=body=>post(phone,'player/v1/domains/task.save',body);
  await make({title:'今天第一件',dueDate:today});
  await make({title:'今天第二件',dueDate:today});
  await make({title:'逾期事项',dueDate:adjacentDay(today,-1)});
  const page=await phone.newPage(), desktop=await pc.newPage();
  for(const p of [page,desktop]) p.setDefaultTimeout(8000);
  const pageErrors=[];
  page.on('pageerror',e=>pageErrors.push(e.message));
  desktop.on('pageerror',e=>pageErrors.push(e.message));
  const startup=[];
  page.on('request',req=>{if(req.url().includes('/api/player/v1/')) startup.push(new URL(req.url()).pathname);});
  const homeStart=performance.now();
  await page.goto(origin+'/player/');
  const calendar=button(page.getByRole('banner'),'日历');
  const feed=page.getByRole('group',{name:'首页内容'});
  await button(feed,'日程').waitFor();
  assert.equal(await button(feed,'日程').getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#home-task-overdue').count(),0);
  await button(feed,'待办').click();
  await page.locator('.home-tabs').getByText('今天逾期 1 件').waitFor();
  const firstHomeMs=Math.round(performance.now()-homeStart);
  for (const width of [360,390]) {
    await page.setViewportSize({width,height:width===360?640:844});
    const height=await page.evaluate(()=>innerHeight);
    for (const [label,target] of [['新建待办',button(page,'新建待办')],['日历',calendar]]) {
      const box=await target.boundingBox();
      assert.ok(box && box.y>=0 && box.y+box.height<=height,label+' 应在首屏 '+JSON.stringify(box));
    }
  }
  assert.equal(startup.filter(path=>path.endsWith('/state')).length,1);
  assert.equal(startup.filter(path=>path.endsWith('/tasks')).length,0);
  await page.locator('#home-task-overdue').click();
  await page.waitForFunction(()=>document.activeElement?.id==='task-group-overdue');
  await page.goBack();
  await page.waitForURL('**/#today?tab=todo');
  await button(feed,'待办').waitFor();
  assert.equal(await button(feed,'待办').getAttribute('aria-pressed'),'true');
  await openNewPlan(page);
  const form=page.getByRole('dialog',{name:'新建待办',exact:true});
  const title='打印答辩图纸';
  await form.getByLabel('待办内容').fill(title);
  assert.equal(await button(form,'今天').getAttribute('aria-pressed'),'true');
  const committed=Promise.withResolvers(), release=Promise.withResolvers();
  let writes=0;
  page.on('request',req=>{if(req.url().endsWith('domains/task.save')) writes++;});
  await page.route('**/domains/task.save',async route=>{
    await route.fetch();committed.resolve();await release.promise;await route.abort().catch(()=>{});
  },{times:1});
  try {
    await button(form,'保存').click();
    await committed.promise;
    const metadata=await page.evaluate(()=>sessionStorage.getItem('01player-task-receipts-v1'));
    assert.ok(metadata && !metadata.includes(title));
    const recovering=page.waitForResponse(r=>r.url().endsWith('tasks/receipt') && r.ok());
    await page.reload();
    const {receipt}=await (await recovering).json();
    assert.ok(receipt?.id && receipt.updatedAt && receipt.traceId);
  } finally {release.resolve();}
  await page.locator('.home-tabs').getByText('今天逾期 1 件').waitFor();
  await button(page,'查看已找回的计划 · '+title).click();
  const recoveredEditor=page.getByRole('dialog',{name:'修改待办'});
  assert.equal(await recoveredEditor.getByLabel('待办内容').inputValue(),title);
  await button(recoveredEditor,'关闭').click();
  assert.equal(writes,1);
  const createRequests=writes;
  const dbRow=()=>suite.db.prepare('SELECT id,status,due_date AS dueDate FROM tasks WHERE owner_id=? AND title=?').all(user.id,title);
  assert.equal(dbRow().length,1);
  const id=dbRow()[0].id;

  await desktop.goto(origin+'/player/');
  const input=desktop.getByLabel('给 Shadow 发消息');
  await input.fill('今天还有什么没做？');
  await input.press('Control+Enter');
  await desktop.getByText(/今天待做 3 件，逾期 1 件/).waitFor();
  await input.fill('把打印答辩图纸改到明天');
  await button(desktop,'发送').click();
  await button(desktop,'确认改期').waitFor();
  assert.equal(dbRow()[0].dueDate,today);
  await button(desktop,'确认改期').click();
  await desktop.getByText(/计划已更新|已改期/).waitFor();
  assert.equal(dbRow()[0].dueDate,tomorrow);
  await desktop.goto(origin+'/player/#tasks');
  await desktop.locator('#agenda-day-'+today).waitFor();
  const nextWeek=adjacentDay(today,7);
  await button(desktop,'计划菜单').click();
  const menu=desktop.getByRole('dialog',{name:'计划菜单'});
  await menu.getByLabel('选择月份').fill(nextWeek.slice(0,7));
  await button(menu.locator('.agenda-month-grid'),nextWeek).click();
  await button(menu,'查看'+nextWeek+'的计划').click();
  await button(desktop.getByRole('banner'),'新建日程').click();
  const nextWeekForm=desktop.getByRole('dialog',{name:'新建日程',exact:true});
  assert.equal((await nextWeekForm.getByLabel('开始时间').inputValue()).slice(0,10),nextWeek);
  await button(nextWeekForm,'关闭').click();
  for (const title of ['今天第三件','今天第四件','今天第五件']) await make({title,dueDate:today});
  await calendar.click();
  const tabs=page.getByRole('navigation',{name:'日程待办视图'});
  assert.equal(await button(tabs,'日程').getAttribute('aria-current'),'page');
  const timeline=page.getByRole('region',{name:'计划时间线'});
  assert.equal(await page.getByRole('heading',{name:'日程待办',exact:true}).count(),1);
  const overviewBack=await page.locator('.page-dock .page-back:visible').boundingBox();
  const todayDetail=page.getByRole('region',{name:'今天',exact:true});
  const todayRead='**/tasks/day?date='+today;
  await timeline.locator('#agenda-day-'+today).getByLabel('还有1项计划').waitFor();
  const releaseDay=Promise.withResolvers();
  await page.route(todayRead,async route=>{await releaseDay.promise;await route.continue();},{times:1});
  try {
    await Promise.all([page.waitForRequest(todayRead),timeline.locator('#agenda-day-'+today).click()]);
    assert.equal(await todayDetail.locator('.agenda-day-sheet:not([inert]) .task-list-row').count(),4);
    await button(todayDetail,'完成今天第一件').waitFor();
    await button(todayDetail,'完成今天第二件').waitFor();
    await button(todayDetail,'完成今天第三件').waitFor();
    await button(todayDetail,'完成今天第四件').waitFor();
  } finally { releaseDay.resolve(); }
  await button(todayDetail,'完成今天第五件').waitFor();
  assert.equal(await todayDetail.locator('.agenda-day-sheet:not([inert]) .task-list-row').count(),5);
  const detailBack=await button(page,'返回时间线').boundingBox();
  assert.ok(overviewBack && detailBack && detailBack.x === overviewBack.x && detailBack.y === overviewBack.y);
  await button(page,'返回时间线').click();

  let smallDayReads=0;
  page.on('request',req=>{
    const url=new URL(req.url());
    if(url.pathname.endsWith('/tasks/day') && url.searchParams.get('date')===tomorrow) smallDayReads++;
  });
  await timeline.locator('#agenda-day-'+tomorrow).click();
  assert.equal(new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('date'),tomorrow);
  const detail=page.getByRole('region',{name:'明天',exact:true});
  await button(detail,'完成'+title).click();
  await button(detail,'恢复'+title).waitFor();
  assert.equal(smallDayReads,0,'完整的周预览应直接呈现单日详情');
  assert.equal(dbRow()[0].status,'done');
  await page.reload();
  await button(detail,'恢复'+title).click();
  await button(detail,'完成'+title).waitFor();
  assert.equal(dbRow()[0].status,'open');
  await button(page,'返回时间线').click();
  await timeline.locator('#agenda-day-'+tomorrow).waitFor();
  assert.equal(new URL(page.url()).hash,'#tasks');
  await button(tabs,'待办').click();
  const pendingSections=page.locator('.task-groups');
  const todayPlans=pendingSections.getByRole('region',{name:'今天',exact:true});
  const overduePlans=pendingSections.getByRole('region',{name:'已逾期',exact:true});
  await overduePlans.getByText('逾期事项',{exact:true}).waitFor();
  assert.equal(await todayPlans.getByText('逾期事项',{exact:true}).count(),0);
  assert.equal(await overduePlans.locator('.task-group-count').innerText(),'1 件');
  assert.deepEqual(await pendingSections.getByRole('heading',{level:2}).allTextContents(), ['已逾期','今天','之后']);
  assert.ok(await overduePlans.getByText(dateLabel(adjacentDay(today,-1),true)+'之前',{exact:true}).isVisible());
  await button(page,'完成'+title).click();
  await pendingSections.getByRole('heading',{name:'之后',exact:true}).waitFor({state:'hidden'});
  assert.equal(await pendingSections.getByText('暂无计划。',{exact:true}).count(),0);
  await button(tabs,'日程').click();
  await timeline.locator('#agenda-day-'+tomorrow).click();
  await button(detail,'恢复'+title).click();
  await button(detail,'完成'+title).waitFor();
  await button(page,'返回时间线').click();
  await button(tabs,'待办').click();
  await button(page,'完成'+title).waitFor();
  assert.deepEqual(dbRow().map(r=>({...r})),[{id,status:'open',dueDate:tomorrow}]);
  await page.setViewportSize({width:360,height:640});
  async function checkNarrowLayout(target) {
    const box=await target.boundingBox();
    assert.ok(box && box.x>=0 && box.x+box.width<=361 && box.width>=44 && box.height>=44,'360px 屏幕上的操作目标');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'窄屏没有横向滚动');
  }
  assert.deepEqual(await tabs.getByRole('button').allTextContents(),['日程','待办']);
  await checkNarrowLayout(button(tabs,'待办'));
  const match=page.locator('.task-open').filter({hasText:title});
  await match.click();
  const edit=page.getByRole('dialog',{name:'修改待办'});
  const deleted=()=>suite.db.prepare('SELECT deleted_at AS stamp FROM tasks WHERE id=?').get(id).stamp;
  // The delete commits, but the first response is lost. The client must read its original receipt.
  await page.route('**/domains/task.delete',async route=>{
    assert.ok((await route.fetch()).ok());await route.abort();
  },{times:1});
  await button(edit,'删除').click();
  await match.waitFor({state:'hidden'});
  assert.ok(deleted());
  assert.equal(await page.locator('main .task-undo').count(),1,'删除撤销位于页面正文');
  assert.equal(await page.locator('.task-undo').evaluate(node=>getComputedStyle(node).position),'static');
  await button(page,'撤销').click();
  await match.waitFor();
  assert.equal(deleted(),null);
  await match.click();
  await button(edit,'删除').click();
  await match.waitFor({state:'hidden'});
  await button(page,'撤销').click();
  await match.waitFor();
  assert.equal(deleted(),null);
  for (const removed of ['search','schedule','today','deleted','completed']) {
    await desktop.goto(origin+'/player/#tasks?view='+removed);
    await desktop.waitForURL(url=>url.hash==='#tasks');
    await desktop.getByRole('region',{name:'计划时间线'}).waitFor();
  }
  await button(desktop.getByRole('navigation',{name:'日程待办视图'}),'待办').click();
  await desktop.locator('.task-open').filter({hasText:title}).click();
  assert.equal(await button(desktop.getByRole('dialog',{name:'修改待办'}),'明天').getAttribute('aria-pressed'),'true');
  await button(desktop.getByRole('dialog'),'关闭').click();
  assert.equal(await button(tabs,'待办').getAttribute('aria-current'),'page');
  await page.getByRole('heading',{name:'日程待办',exact:true}).waitFor();
  // Lose the first request before execution. The editor must preserve the submitted body and key.
  await openNewPlan(page);
  const offlineTitle='待手动重试的测试事项';
  await form.getByLabel('待办内容').fill(offlineTitle);
  await button(form,'今天').click();
  const keys=[];
  page.on('request',req=>{if(req.url().endsWith('domains/task.save') && req.postDataJSON()?.title===offlineTitle)
    keys.push(req.headers()['idempotency-key']);});
  await page.route('**/domains/task.save',route=>route.abort('internetdisconnected'),{times:1});
  await button(form,'保存').click();
  await form.getByRole('alert').waitFor();
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks WHERE owner_id=? AND title=?').get(user.id,offlineTitle).n,0);
  await form.getByRole('button',{name:'复制诊断信息'}).waitFor();
  await button(form,'取消').click();
  // A receipt read made before a retry can arrive after the retry has succeeded.
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      if (!String(args[0]).endsWith('/tasks/receipt')) return fetch(...args);
      window.fetch = fetch;
      const response = await fetch(...args);
      await new Promise(resolve => { window.releaseReceiptRead = resolve; });
      return response;
    };
  });
  await button(page,'再次核对').click();
  await page.waitForFunction(() => Boolean(window.releaseReceiptRead));
  await openNewPlan(page);
  assert.equal(await form.getByLabel('待办内容').inputValue(),'','关闭表单后重新新建，从空白开始');
  assert.equal(await form.locator('.draft-restore').count(),0);
  await form.getByLabel('待办内容').fill(offlineTitle);
  await button(form,'今天').click();
  await page.route('**/api/player/v1/state',route=>route.abort('internetdisconnected'),{times:1});
  const retryStart=performance.now();
  await button(form,'保存').click();
  await page.getByText('已保存，暂时无法刷新计划。',{exact:true}).waitFor();
  assert.equal(await page.locator('main .page-error').count(),1,'刷新异常在页面内显示');
  await button(page,'重新加载').click();
  await page.getByText('已保存，暂时无法刷新计划。',{exact:true}).waitFor({state:'hidden'});
  assert.equal(await page.locator('.toast,.player-notices').count(),0,'刷新完成不显示浮层提示');
  await page.evaluate(async () => {
    window.releaseReceiptRead();
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  assert.equal(await button(page,'再次核对').count(), 0, '过期的核对结果不能重新显示已解决的操作');
  const writeToReadMs=Math.round(performance.now()-retryStart);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks WHERE owner_id=? AND title=?').get(user.id,offlineTitle).n,1);
  assert.equal(keys.length,2);
  assert.equal(keys[0],keys[1]);
  // The copied report uses stable reason codes and omits private server messages and form text.
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,
    value:{writeText:async text=>{window.copiedTaskDiagnostic=text;}}}));
  await openNewPlan(page);
  await form.getByLabel('待办内容').fill('不应进入诊断的文字');
  await button(form,'今天').click();
  await page.route('**/domains/task.save',route=>route.fulfill({status:400,contentType:'application/json',
    headers:{'X-Player-Request-Id':randomUUID()},body:JSON.stringify({reason:'invalid_request',error:'仅给玩家看的原因'})}),{times:1});
  await button(form,'保存').click();
  await button(form,'复制诊断信息').click();
  const diagnostic=await page.evaluate(()=>JSON.parse(window.copiedTaskDiagnostic));
  assert.equal(diagnostic.reason,'invalid_request');
  assert.equal(diagnostic.httpStatus,400);
  assert.ok(diagnostic.requestId);
  assert.ok(diagnostic.events.some(event=>event.stage==='submit' && event.result==='started'));
  assert.doesNotMatch(JSON.stringify(diagnostic),/不应进入诊断|仅给玩家看的原因/);
  assert.deepEqual(pageErrors,[]);
  t.diagnostic(JSON.stringify({firstHomeMs,writeToReadWithFaultMs:writeToReadMs,stateRequests:1,homeListRequests:0,createRequests,manualRequests:writes,taskId:id,afterUndo:dbRow()[0],browser:browser.version()}));
});
