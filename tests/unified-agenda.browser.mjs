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
  const home = page.getByRole('region',{name:'计划',exact:true});
  const notice = page.getByRole('complementary',{name:'今日提醒'});
  assert.equal(await notice.getByText(/已坚持打卡/).count(),0);
  await button(notice,'今日打卡').locator('svg').click();
  await notice.getByRole('status').getByText('已坚持打卡 1 天',{exact:true}).waitFor();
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
  await button(home,'计划').click();
  await page.waitForURL('**/#tasks');
  const tabs=page.getByRole('navigation',{name:'计划视图'});
  for (const [label,view] of [['待处理','pending'],['已完成','completed']]) {
    const read=page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.pathname.endsWith('/tasks') && url.searchParams.get('view')===view && response.ok();
    });
    await button(tabs,label).click();
    await read;
    const groups=page.locator('.task-groups');
    await groups.getByRole('status').waitFor({state:'hidden'});
    assert.equal(await groups.locator('.task-group').count(),0);
    assert.equal((await groups.innerText()).trim(),'');
  }
  await button(tabs,'时间线').click();
  const add = button(banner,'新建计划');
  assert.equal(await add.innerText(),'');
  const dock = page.getByRole('group',{name:'页面操作'});
  assert.equal(await button(dock,'新建计划').count(),0);
  await button(dock,'录音').waitFor();
  assert.equal(await button(banner,'设置').count(),0);
  await add.click();
  const form = page.getByRole('dialog',{name:'新建计划',exact:true});
  assert.equal(await form.getByRole('group',{name:'时间安排'}).count(),0);
  assert.deepEqual(await form.locator('legend, label > span').allTextContents(),['优先级','计划内容','截止日期']);
  assert.equal(await form.getByText('关联',{exact:true}).count(),0);
  assert.equal(await form.locator('input[type=date]').count(),0);
  await form.getByLabel('计划内容').fill('打印周报');
  await button(form,'重要').click();
  const cross = button(form,'关闭');
  const frame = await cross.boundingBox(), glyph = await cross.locator('svg').boundingBox();
  assert.ok(Math.abs(frame.x+frame.width/2-glyph.x-glyph.width/2)<1 && Math.abs(frame.y+frame.height/2-glyph.y-glyph.height/2)<1);
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(new Date());
  const scheduled = await page.request.post(origin+'/api/player/v1/domains/course.save',{
    headers:{Origin:origin,'X-Player-Request':'1','Idempotency-Key':randomUUID()},
    data:{title:'课程讨论',important:1,startsAt:today+'T10:00:00+08:00',endsAt:today+'T11:00:00+08:00'},
  });
  assert.ok(scheduled.ok(),await scheduled.text());
  const send = page.waitForRequest(r=>r.url().endsWith('/domains/task.save'));
  await button(form,'保存').click();
  const saved = (await send).postDataJSON();
  for (const key of ['goalId','courseId','practiceId','projectId']) assert.ok(!(key in saved));
  assert.equal(saved.priority,0);
  await form.waitFor({state:'hidden'});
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
  await page.locator('.agenda-detail .task-open').filter({hasText:'课程讨论'}).click();
  const important = button(page.getByRole('dialog'),'重要');
  await important.waitFor();
  assert.equal(await important.getAttribute('aria-pressed'),'true');
  await button(page.getByRole('dialog'),'关闭').click();
  const detail=page.locator('.agenda-detail');
  assert.equal(await detail.locator('.agenda-day-head svg').count(),0);
  await button(detail,'按时间查看').click();
  await detail.locator('.plan-hours .task-open').filter({hasText:'课程讨论'}).waitFor();
  await button(detail,'完成课程讨论').click();
  await button(detail,'恢复课程讨论').waitFor();
  assert.equal(await page.locator('.toast').count(),0);
  await button(page,'返回时间线').click();
  await button(page,'已完成').click();
  await button(page,'恢复课程讨论').click();
  await button(page,'恢复课程讨论').waitFor({state:'hidden'});
  assert.equal(await page.locator('.toast').count(),0);
  await button(page,'时间线').click();
  const stream=page.getByRole('region',{name:'按日期滚动浏览'});
  await stream.waitFor();
  await stream.evaluate(el=>el.scrollBy(0,31*92+35));
  await page.locator('.agenda-scroll-date[data-moving]').waitFor();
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
  await rail.evaluate(el=>el.scrollBy(0,-3*92));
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
