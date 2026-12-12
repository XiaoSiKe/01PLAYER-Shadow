import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSuite } from '../server/api.mjs';
import { createCourseSubscriptions } from '../server/course-subscriptions.mjs';
import { loadKey } from '../server/secrets.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';
import { launchBrowser } from './browser.mjs';

test('手机从链接预览并订阅，课程按来源同步，失败保留数据，取消后停止更新', async t => {
  const dir = await mkdtemp(join(tmpdir(),'course-feed-test-'));
  const url = 'https://calendar.example.test/calendar?token=fixture-only';
  const calendar = titles => ['BEGIN:VCALENDAR','VERSION:2.0',
    ...titles.flatMap((title,i)=>['BEGIN:VEVENT','UID:event-'+i,'SUMMARY:'+title,
      'DTSTART:20261207T090000','DTEND:20261207T100000','END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
  let content = calendar(['数学','英语']);
  const fetchFeed = async address => {
    assert.equal(address.href,url);
    return new Response(content);
  };
  const suite = createSuite({env:{PLAYER_DATA_DIR:dir},courseFeedFetch:fetchFeed});
  const assets = serveAssets(playerBuild);
  const server = createServer((req,res)=>suite.handle(req,res,()=>assets(req.url==='/player/'?'/index.html':req.url.slice(7),req,res)));
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections(); await new Promise(done=>server.close(done)); await suite.close(); await rm(dir,{recursive:true,force:true});});
  const origin = 'http://127.0.0.1:'+server.address().port;
  const browser = await launchBrowser();
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(5000);
  const reg = await page.request.post(origin+'/api/community/register',{headers:{Origin:origin,'X-Community-Request':'1'},
    data:{name:'订阅玩家',email:randomUUID()+'@example.test',password:randomUUID()}});
  assert.ok(reg.ok());
  const {user} = await reg.json();
  const button = name=>page.getByRole('button',{name,exact:true});
  const rows = ()=>suite.db.prepare('SELECT id,title FROM courses WHERE owner_id=? AND cancelled=0 ORDER BY source_uid').all(user.id);
  await page.goto(origin+'/player/#focus');
  await page.getByPlaceholder('例如，阅读《毛选》').waitFor();
  await page.goto(origin+'/player/#today');
  await button('互联').click();
  await button('学习').click();
  await page.getByRole('button',{name:/^校园课表/}).click();
  await page.waitForURL('**/#schedule');
  await button('订阅链接').click();
  const input = page.getByLabel('日历订阅地址');
  await input.fill(url.replace('https:','webcal:'));
  await button('预览链接').click();
  await page.getByText('预览 · 2 节课',{exact:true}).waitFor();
  assert.equal(rows().length,0);
  await button('确认订阅').click();
  await button('立即同步').waitFor();
  assert.equal(await input.inputValue(),'');
  const initial = rows();
  assert.equal(initial.length,2);
  const feed = suite.db.prepare('SELECT * FROM course_subscriptions').get();
  assert.ok(!JSON.stringify(feed).includes('fixture-only'));
  await page.goto(origin+'/player/#schedule');
  await button('订阅链接').click();
  content = calendar(['数学调课']);
  const [refreshed] = await Promise.all([
    page.waitForResponse(response=>response.url().endsWith('/course-feeds/refresh') && response.ok()),
    button('立即同步').click(),
  ]);
  assert.equal((await refreshed.json()).count,1);
  assert.deepEqual(rows().map(r=>[r.id,r.title]),[[initial[0].id,'数学调课']]);
  const service = createCourseSubscriptions({db:suite.db,key:loadKey(dir),accountRevision:()=>0,fetchFeed});
  t.after(()=>service.close());
  const due = ()=>suite.db.prepare('UPDATE course_subscriptions SET next_sync=0').run();
  content = '课表服务暂不可用';
  due(); await service.syncDue();
  assert.equal(rows().length,1);
  assert.equal(service.list(user.id)[0].failed,1);
  content = calendar(['物理']);
  due(); await service.syncDue();
  assert.equal(rows()[0].title,'物理');
  await button('取消订阅').click();
  await button('立即同步').waitFor({state:'hidden'});
  assert.equal(service.list(user.id).length,0);
  assert.equal(rows().length,1);
});
