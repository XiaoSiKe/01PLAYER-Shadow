import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createSuite} from '../server/api.mjs';
import {serveAssets} from '../server/static.mjs';
import {playerBuild} from '../server/paths.mjs';
import {loadKey} from '../server/secrets.mjs';
import {saveProvider} from '../server/model-providers.mjs';
import {inspirationGroups} from '../src/inspiration.js';
import {launchBrowser} from './browser.mjs';
import {shadowProvider} from './shadow-provider.fixture.mjs';

test('分类导航与灵感发送，续聊保留上下文和草稿', {timeout:60000}, async t => {
  const dir=mkdtempSync(join(tmpdir(),'shadow-inspiration-'));
  const suite=createSuite({env:{PLAYER_DATA_DIR:dir}});
  const assets=serveAssets(playerBuild);
  const server=createServer((req,res)=>suite.handle(req,res,()=>assets(req.url==='/player/'?'/index.html':req.url.slice(7),req,res)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await suite.close();rmSync(dir,{recursive:true,force:true});});
  const provider=await shadowProvider(t);
  saveProvider(suite.db,loadKey(dir),{name:'灵感测试',protocol:'responses',baseURL:provider.url+'/v1',apiKey:'fixture-shadow-token',models:['shadow-fixture']});
  const browser=await launchBrowser();t.after(()=>browser.close());
  for(const width of [320,390,1280]) {
    const context=await browser.newContext({viewport:{width,height:844},reducedMotion:'reduce'});
    const origin='http://127.0.0.1:'+server.address().port;
    const signup=await context.request.post(origin+'/api/community/register',{headers:{origin,'X-Community-Request':'1'},data:{name:'灵感玩家'+width,email:randomUUID()+'@example.test',password:randomUUID()}});
    assert.ok(signup.ok());
    const page=await context.newPage();page.setDefaultTimeout(6000);
    const requests=[];const errors=[];
    page.on('request',req=>{if(req.url().endsWith('/shadow/send'))requests.push({body:req.postDataJSON(),key:req.headers()['idempotency-key']});});
    page.on('pageerror',e=>errors.push(e.message));
    const route=async id=>{await page.evaluate(id=>{location.hash=id;},id);await page.locator('.app[data-page="'+id+'"]').waitFor();};
    const input=page.getByRole('textbox',{name:'给 Shadow 发消息'});
    const sent=async action=>{const response=page.waitForResponse(r=>r.url().endsWith('/shadow/send'));await action();assert.ok((await response).ok());await page.locator('.shadow-processing').waitFor({state:'hidden'});};
    await page.goto(origin+'/player/#today');
    await input.fill('首页还没有发送的草稿');
    await route('inspiration');
    const inspiration=page.getByRole('region',{name:'对话灵感',exact:true});
    assert.deepEqual(await inspiration.getByRole('heading',{level:2}).allTextContents(),inspirationGroups.map(group=>group.title));
    assert.deepEqual(await inspiration.getByRole('button').allTextContents(), [
      '如果不用身份和职业介绍，我是谁？','从最近的几个选择里，我能怎样了解自己？',
      '帮我理清今天的安排，先做哪件事？','帮我读懂近一周的健康变化','这个月的钱主要花在哪里？',
    ]);
    assert.equal(await inspiration.locator('button svg').count(),0);
    assert.equal(await inspiration.locator('h2 > svg:first-child').count(),4);
    assert.ok(await inspiration.locator('.module-name').evaluateAll(labels => labels.every(el =>
      el.scrollWidth <= el.clientWidth && el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)))));
    const categories = page.getByRole('navigation',{name:'灵感分类'});
    assert.deepEqual(await categories.getByRole('button').allTextContents(),['推荐','成长','效率','健康','财务']);
    for(const group of inspirationGroups) {
      await categories.getByRole('button',{name:group.title,exact:true}).click();
      assert.deepEqual(await inspiration.getByRole('heading').allTextContents(),[group.title]);
      assert.equal(await inspiration.getByRole('button').count(),{成长:6,效率:5,健康:2,财务:2}[group.title]);
    }
    assert.equal(requests.length,0,'切换分类不发送消息');
    await categories.getByRole('button',{name:'推荐',exact:true}).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    for(const {title,prompts} of inspirationGroups) for(const prompt of prompts) {
      await route('inspiration');
      await categories.getByRole('button',{name:title,exact:true}).click();
      await sent(()=>inspiration.getByRole('button',{name:prompt,exact:true}).click());
      assert.equal(requests.at(-1).body.text,prompt);
      assert.equal(requests.at(-1).body.conversationId,requests[0].body.conversationId);
      assert.equal(await input.inputValue(),'');
      if (requests.length===2) assert.ok(JSON.stringify(provider.requests.at(-1).body.input).includes(inspirationGroups[0].prompts[0]),'第二条消息实际带上同一会话的上下文');
    }
    const originalId=requests[0].body.conversationId;
    await input.fill('当前聊天仍要保留的草稿');
    await route('today');assert.equal(await input.inputValue(),'首页还没有发送的草稿');
    await sent(()=>page.getByRole('button',{name:'发送',exact:true}).click());
    assert.equal(requests.at(-1).body.conversationId,originalId);
    assert.ok(requests.at(-1).body.after>0);
    assert.equal(await input.inputValue(),'当前聊天仍要保留的草稿');
    await route('inspiration');
    await page.route('**/shadow/send',route=>route.fulfill({status:503,json:{error:'本次连接中断'}}),{times:1});
    await inspiration.getByRole('button').first().click();
    await page.getByRole('alert').filter({hasText:'本次连接中断'}).waitFor();
    const retryKey=requests.at(-1).key;
    assert.equal(await input.inputValue(),'当前聊天仍要保留的草稿');
    await sent(()=>page.getByRole('button',{name:'重试发送',exact:true}).click());
    assert.equal(requests.at(-1).key,retryKey,'灵感重试沿用提交编号，避免重复工作');
    assert.equal(await input.inputValue(),'当前聊天仍要保留的草稿');
    await route('inspiration');
    await page.route('**/shadow/send',route=>route.fulfill({status:503,json:{error:'另一条请求未完成'}}),{times:1});
    await inspiration.getByRole('button').first().click();
    await page.getByRole('alert').filter({hasText:'另一条请求未完成'}).waitFor();
    await route('inspiration');
    await sent(()=>inspiration.getByRole('button').nth(1).click());
    assert.equal(requests.at(-1).body.text,inspirationGroups[0].prompts[1],'上一条失败后，新的明确请求仍能直接开始');
    await page.getByRole('button',{name:'聊天记录',exact:true}).click();
    const history=page.getByRole('dialog',{name:'聊天记录'});
    const create=history.getByRole('button',{name:'新建对话',exact:true});
    assert.equal(await create.innerText(),'');assert.equal(await create.locator('svg').count(),1);
    const [searchBox,newBox]=await Promise.all([history.locator('.history-search').boundingBox(),create.boundingBox()]);
    assert.ok(newBox.width>=44&&newBox.height>=44&&newBox.x>=searchBox.x+searchBox.width&&Math.abs(newBox.y-searchBox.y)<2);
    const before=requests.length;await create.click();
    await history.waitFor({state:'hidden'});
    await page.getByRole('heading',{name:'让一切，从此刻发生！',exact:true}).waitFor();
    assert.notEqual(new URLSearchParams(page.url().split('?')[1]).get('conversation'),originalId);
    assert.equal(await input.inputValue(),'');assert.equal(await page.getByRole('log').count(),0);assert.equal(requests.length,before);
    await input.fill('另一个独立话题');await sent(()=>page.getByRole('button',{name:'发送',exact:true}).click());
    assert.notEqual(requests.at(-1).body.conversationId,originalId);assert.equal(requests.at(-1).body.after,0);
    await page.getByRole('button',{name:'聊天记录',exact:true}).click();
    await history.getByRole('button',{name:inspirationGroups[0].prompts[0],exact:true}).click();
    assert.equal(await input.inputValue(),'当前聊天仍要保留的草稿');
    await page.goto(origin+'/player/#today');
    await input.fill('刷新后继续原来的话题');await sent(()=>page.getByRole('button',{name:'发送',exact:true}).click());
    assert.equal(requests.at(-1).body.conversationId,originalId);
    assert.ok(requests.at(-1).body.after>0);
    assert.deepEqual(errors,[]);
    await context.close();
  }
});
