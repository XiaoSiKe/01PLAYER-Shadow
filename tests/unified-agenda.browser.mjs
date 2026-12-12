import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { launchBrowser } from './browser.mjs';
import { openNewPlan } from './player-ui.mjs';
import { adjacentDay } from '../shared/calendar-week.js';

async function checkDateSwitch(dialog, date) {
  const choices = dialog.locator('.task-date-choices');
  const custom = choices.locator('button[aria-expanded]');
  const selected = choices.locator('button[aria-pressed=true]');
  for (const label of ['今天','明天']) {
    await choices.getByRole('button',{name:label,exact:true}).click();
    assert.deepEqual(await selected.allTextContents(),[label]);
    await custom.click();
    assert.equal(await custom.getAttribute('aria-expanded'),'true');
    assert.equal(await custom.getAttribute('aria-pressed'),'true');
    assert.equal(await selected.count(),1);
    assert.ok(await dialog.getByLabel('选择日期',{exact:true}).isVisible());
  }
  await dialog.getByLabel('选择日期',{exact:true}).fill(date);
  assert.equal(await custom.getAttribute('aria-expanded'),'false');
  assert.equal(await custom.getAttribute('aria-pressed'),'true');
  assert.equal(await selected.count(),1);
}

test('首页计划与日历共用时间线，统一表单保存新计划并回看已有日程',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'shadow-unified-agenda-'));
  const suite = createSuite({env:{PLAYER_DATA_DIR:dir,PLAYER_OPS_SCAN_ENABLED:'0'}});
  const assets = serveAssets(playerBuild);
  const server = createServer((req,res)=>suite.handle(req,res,()=>
    assets(req.url==='/player/'?'/index.html':req.url.slice(7),req,res)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await suite.close();await rm(dir,{recursive:true,force:true});});
  const origin = 'http://127.0.0.1:'+server.address().port;
  const browser = await launchBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:320,height:700},timezoneId:'Asia/Shanghai',reducedMotion:'reduce'});
  page.setDefaultTimeout(7000);
  const reg = await page.request.post(origin+'/api/community/register',{headers:{Origin:origin,'X-Community-Request':'1'},
    data:{name:'时间线玩家',email:randomUUID()+'@example.test',password:randomUUID()}});
  assert.ok(reg.ok());
  const button = (scope,name)=>scope.getByRole('button',{name,exact:true});
  const banner = page.getByRole('banner');
  await page.goto(origin+'/player/');
  const home = page.getByRole('region',{name:'日程待办',exact:true});
  const notice = page.getByRole('complementary',{name:'今日提醒'});
  assert.equal(await notice.getByText(/已坚持打卡/).count(),0);
  const checkin=button(notice,'今日打卡').locator('svg');
  await checkin.waitFor();
  // Observe the short-lived receipt before clicking, even on a busy browser.
  const [receipt] = await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/personal/checkin')),
    notice.getByRole('status').getByText('已坚持打卡 1 天',{exact:true}).waitFor(),
    checkin.click(),
  ]);
  assert.ok(receipt.ok(),await receipt.text());
  await notice.getByText('已坚持打卡 1 天',{exact:true}).waitFor({state:'hidden'});
  const input = page.getByLabel('给 Shadow 发消息');
  const inputHeight = async () => (await input.boundingBox()).height;
  const emptyHeight = await inputHeight();
  await input.fill('明天');
  assert.equal(await inputHeight(),emptyHeight);
  await input.fill('明天的计划'.repeat(30));
  assert.ok(await inputHeight() > emptyHeight);
  await input.fill('');
  assert.equal(await inputHeight(),emptyHeight);
  assert.equal(await button(home,'查看所有').count(),0);
  await button(banner,'日历').click();
  await page.waitForURL('**/#tasks');
  const tabs=page.getByRole('navigation',{name:'日程待办视图'});
  await tabs.waitFor();
  assert.deepEqual(await tabs.getByRole('button').allTextContents(),['日程','待办']);
  assert.equal(await button(tabs,'日程').getAttribute('aria-current'),'page');
  {
    const read=page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.pathname.endsWith('/tasks') && url.searchParams.get('view')==='pending' && response.ok();
    });
    await button(tabs,'待办').click();
    await read;
    const groups=page.locator('.task-groups');
    await groups.getByRole('status').waitFor({state:'hidden'});
    assert.equal(await groups.locator('.task-group').count(),0);
    assert.equal((await groups.innerText()).trim(),'');
  }
  const add = button(banner,'新建待办');
  assert.equal(await add.innerText(),'');
  const dock = page.getByRole('group',{name:'页面操作'});
  assert.equal(await button(dock,'新建待办').count(),0);
  await button(dock,'录音').waitFor();
  assert.equal(await button(banner,'设置').count(),0);
  await openNewPlan(page);
  const form = page.getByRole('dialog',{name:'新建待办',exact:true});
  assert.equal(await form.getByRole('group',{name:'时间安排'}).count(),0);
  assert.deepEqual(await form.locator('legend, label > span').allTextContents(),['优先级','待办内容','截止日期']);
  assert.equal(await form.getByText('关联',{exact:true}).count(),0);
  assert.equal(await form.locator('input[type=date]').count(),0);
  assert.deepEqual(await form.locator('.task-form-footer button').allTextContents(),['取消','保存']);
  await form.getByLabel('待办内容').fill('这次新建不保存');
  await button(form,'选择日期').click();
  await form.getByLabel('选择日期',{exact:true}).fill('');
  await button(form,'保存').click();
  await form.getByRole('alert').filter({hasText:'请选择待办截止日期。'}).waitFor();
  await button(form,'取消').click();
  await openNewPlan(page);
  assert.equal(await form.getByLabel('待办内容').inputValue(),'');
  assert.equal(await form.locator('.draft-restore').count(),0);
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
  await checkDateSwitch(form,today);
  await form.getByLabel('待办内容').fill('打印周报');
  await button(form,'重要').click();
  const cross = button(form,'关闭');
  const frame = await cross.boundingBox(), glyph = await cross.locator('svg').boundingBox();
  assert.ok(Math.abs(frame.x+frame.width/2-glyph.x-glyph.width/2)<1 && Math.abs(frame.y+frame.height/2-glyph.y-glyph.height/2)<1);
  const undated = await page.request.post(origin+'/api/player/v1/domains/task.save',{
    headers:{Origin:origin,'X-Player-Request':'1','Idempotency-Key':randomUUID()},
    data:{title:'未定日期的旧任务'},
  });
  assert.ok(undated.ok(),await undated.text());
  const scheduled = await page.request.post(origin+'/api/player/v1/domains/course.save',{
    headers:{Origin:origin,'X-Player-Request':'1','Idempotency-Key':randomUUID()},
    data:{title:'课程讨论',important:1,startsAt:today+'T10:00:00+08:00',endsAt:today+'T12:00:00+08:00'},
  });
  assert.ok(scheduled.ok(),await scheduled.text());
  const send = page.waitForRequest(r=>r.url().endsWith('/domains/task.save'));
  await button(form,'保存').click();
  const saved = (await send).postDataJSON();
  for (const key of ['goalId','courseId','practiceId','projectId']) assert.ok(!(key in saved));
  assert.equal(saved.dueDate,today);
  assert.equal(saved.priority,0);
  await form.waitFor({state:'hidden'});
  const edit = page.getByRole('dialog',{name:'修改待办',exact:true});
  const undatedGroup = page.getByRole('region',{name:'未定',exact:true});
  await undatedGroup.locator('.task-open').filter({hasText:'未定日期的旧任务'}).click();
  await edit.getByLabel('待办内容').fill('旧任务改名');
  const renamed = page.waitForResponse(r=>r.url().endsWith('/domains/task.save') && r.ok());
  await button(edit,'保存').click();
  const renameBody=(await renamed).request().postDataJSON();
  assert.deepEqual(Object.keys(renameBody).sort(),['expectedUpdatedAt','id','title']);
  await undatedGroup.getByText('旧任务改名',{exact:true}).waitFor();
  assert.equal(suite.db.prepare('SELECT due_date FROM tasks WHERE id=?').get(renameBody.id).due_date,null);
  await button(tabs,'日程').click();
  const day = page.locator('#agenda-day-'+saved.dueDate);
  await day.getByText('打印周报',{exact:true}).waitFor();
  const centers = await day.evaluate(row => ['.agenda-date-cell','.agenda-date-badge small','.agenda-date-badge strong'].map(selector => {
    const box = row.querySelector(selector).getBoundingClientRect();
    return box.x + box.width / 2;
  }));
  assert.ok(Math.max(...centers) - Math.min(...centers) < 1, '星期与日号在日期列中共用中轴线');
  const dayBands = await page.locator('.agenda-date-list .agenda-day-entries').evaluateAll(entries =>
    entries.slice(1).every((next,index) => {
      const prev = entries[index];
      return next.getBoundingClientRect().top === prev.getBoundingClientRect().bottom &&
        getComputedStyle(prev).backgroundColor !== getComputedStyle(next).backgroundColor &&
        getComputedStyle(next).borderRadius === '0px';
    }));
  assert.ok(dayBands,'相邻日期色块无缝衔接并保持不同底色');
  await day.getByText('课程讨论',{exact:true}).waitFor();
  await day.click();
  const task = page.locator('.agenda-detail:not([inert]) .task-open').filter({hasText:'打印周报'});
  await task.click();
  await edit.getByLabel('待办内容').fill('这次修改不保存');
  await button(edit,'明天').click();
  await button(edit,'关闭').click();
  await task.click();
  assert.equal(await edit.getByLabel('待办内容').inputValue(),'打印周报');
  assert.equal(await button(edit,'今天').getAttribute('aria-pressed'),'true');
  assert.deepEqual(await edit.locator('.task-form-footer button').allTextContents(),['删除','保存']);
  const [remove,save] = await Promise.all(['删除','保存'].map(label=>button(edit,label).boundingBox()));
  assert.ok(remove.x+remove.width<=save.x && Math.abs(remove.y-save.y)<1);
  assert.doesNotMatch(await edit.innerText(),/关联|查看计划来源|待处理|恢复为计划|舍弃草稿|已恢复刚才填写|和 Shadow 聊这件事/);
  const later = adjacentDay(today,2);
  await checkDateSwitch(edit,later);
  const changed = page.waitForResponse(r=>r.url().endsWith('/domains/task.save') && r.ok());
  await button(edit,'保存').click();
  const editBody = (await changed).request().postDataJSON();
  assert.equal(editBody.dueDate,later);
  assert.deepEqual(Object.keys(editBody).sort(),['dueDate','expectedUpdatedAt','id']);
  await edit.waitFor({state:'hidden'});
  await page.locator('.agenda-detail .task-open').filter({hasText:'课程讨论'}).click();
  const important = button(page.getByRole('dialog'),'重要');
  await important.waitFor();
  assert.equal(await important.getAttribute('aria-pressed'),'true');
  const course = page.getByRole('dialog',{name:'修改日程',exact:true});
  await course.getByLabel('日程名称').fill('课程的未保存修改');
  await button(page.getByRole('dialog'),'关闭').click();
  await page.locator('.agenda-detail .task-open').filter({hasText:'课程讨论'}).click();
  assert.equal(await course.getByLabel('日程名称').inputValue(),'课程讨论');
  assert.equal(await course.locator('.draft-restore').count(),0);
  const endTime = course.getByLabel('结束时间');
  assert.equal((await endTime.inputValue()).slice(0,16),today+'T12:00');
  await endTime.fill('');
  const reset = page.waitForResponse(r=>r.url().endsWith('/domains/course.save') && r.ok());
  await button(course,'保存').click();
  const resetBody=(await reset).request().postDataJSON();
  assert.equal(resetBody.endsAt,null);
  await course.waitFor({state:'hidden'});
  const row=suite.db.prepare('SELECT starts_at, ends_at FROM courses WHERE id=?').get(resetBody.id);
  assert.equal(Date.parse(row.ends_at)-Date.parse(row.starts_at),3600000);
  const detail=page.locator('.agenda-detail');
  assert.equal(await detail.locator('.agenda-day-head svg').count(),0);
  await button(detail,'按时间查看').click();
  await detail.locator('.plan-hours .task-open').filter({hasText:'课程讨论'}).waitFor();
  await button(detail,'完成课程讨论').click();
  await button(detail,'恢复课程讨论').waitFor();
  assert.equal(await page.locator('.toast').count(),0);
  await button(page,'返回时间线').click();
  await day.click();
  await button(detail,'恢复课程讨论').click();
  await button(detail,'完成课程讨论').waitFor();
  assert.equal(await page.locator('.toast').count(),0);
  await button(page,'返回时间线').click();
  const stream=page.getByRole('region',{name:'按日期滚动浏览'});
  await stream.waitFor();
  // The date indicator lasts only 150ms. Observe it in the page before scrolling.
  await stream.evaluate(el=>new Promise((resolve,reject)=>{
    const indicator=el.closest('.agenda-timeline').querySelector('.agenda-scroll-date');
    const observer=new MutationObserver(()=>{
      if (!indicator.hasAttribute('data-moving') || !indicator.checkVisibility({checkOpacity:true})) return;
      clearTimeout(timeout);
      observer.disconnect();
      resolve();
    });
    const timeout=setTimeout(()=>{observer.disconnect();reject(Error('滚动时未显示日期'));},7000);
    observer.observe(indicator,{attributes:true,attributeFilter:['data-moving']});
    el.scrollBy(0,31*176+35);
  }));
  await page.locator('.agenda-scroll-date[data-moving]').waitFor({state:'hidden'});
  assert.ok(await stream.locator('.agenda-day').count()<=28);
  assert.equal(await button(page,'回到今天').getAttribute('data-direction'),'up');
  const position=await stream.evaluate(el=>el.scrollTop);
  await stream.locator('.agenda-day[tabindex="0"]').click();
  await button(page,'返回时间线').click();await stream.waitFor();
  assert.ok(Math.abs(await stream.evaluate(el=>el.scrollTop)-position)<2);
  assert.equal(await button(page,'跳转到日期').count(),0);
  assert.equal(await button(page,'下七天').count(),0);
  await button(banner,'计划菜单').click();
  const picker=page.getByRole('dialog',{name:'计划菜单'});
  const month=picker.getByLabel('选择月份');
  await month.fill('2023-02');
  await button(picker.locator('.agenda-month-grid'),'2023-02-03').click();
  const rail=picker.getByRole('region',{name:'滚动选择日期'});
  await rail.evaluate(el=>el.scrollBy(0,-3*176));
  await picker.locator('.agenda-month-grid [aria-label="2023-01-31"][aria-pressed=true]').waitFor();
  assert.equal(await button(picker,'关闭').count(),0);
  await picker.locator('.rail-day[aria-pressed=true]').click();
  await page.waitForFunction(()=>document.querySelector('.agenda-day[tabindex="0"]')?.id==='agenda-day-2023-01-31');
  await button(page,'回到今天').click();
  assert.equal(await stream.locator('.agenda-day[tabindex="0"]').getAttribute('aria-current'),'date');
  await button(page,'录音').click();
  const voice = page.getByRole('dialog',{name:'语音输入'});
  await button(voice,'取消').click();
  assert.equal(new URL(page.url()).hash,'#tasks');
});
