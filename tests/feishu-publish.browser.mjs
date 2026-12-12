import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSuite } from '../server/api.mjs';
import { feishuScopes, feishuWriteScopes } from '../server/feishu-provider.mjs';
import { playerBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { launchBrowser } from './browser.mjs';

test('从零一互联授权并返回本人飞书知识库，预览取消后零外写，确认后可打开原笔记', {timeout:60000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'shadow-wiki-'));
  let suite;
  const assets = serveAssets(playerBuild);
  const server = createServer((req,res) => suite.handle(req,res,() => {
    const path = new URL(req.url,'http://localhost').pathname;
    return assets(path === '/player/' ? '/index.html' : path.slice('/player'.length),req,res);
  }));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let scope, node, writes=0;
  suite = createSuite({env:{
    PLAYER_DATA_DIR:dir, FEISHU_APP_ID:'cli_fixture', FEISHU_APP_SECRET:'fixture',
    FEISHU_CLI_PATH:process.execPath,FEISHU_REDIRECT_URI:origin+'/api/player/v1/feishu/callback',
  },feishuAdapters:{
    fetchOAuth:async () => Response.json({access_token:'local-user-token',token_type:'bearer',scope,expires_in:3600}),
    async runCli(_exe,args,{cwd}) {
      const [,method,path] = args;
      let data;
      if (path.endsWith('/my_library')) data={space:{name:'个人文档库',space_type:'my_library',space_id:'abc',visibility:'private',open_sharing:'closed'}};
      else if (path.endsWith('/get_node')) data={node};
      else if (path.endsWith('/abc/nodes') && method==='GET') data={items:node?[node]:[],has_more:false};
      else if (path.endsWith('/abc/nodes')) {
        writes++; node={...JSON.parse(await readFile(join(cwd,'body.json'),'utf8')),space_id:'abc',obj_token:'doc',node_token:'wikiPage'}; data={node};
      } else if (path.endsWith('/documents/doc')) data={document:{document_id:'doc',revision_id:1}};
      else if (path.endsWith('/blocks/doc/children') && method==='POST') {
        writes++;
        const {children} = JSON.parse(await readFile(join(cwd,'body.json'),'utf8'));
        assert.equal(children[1].text.elements[0].text_run.content,'明天讨论图纸。');
        data={children:[{block_id:'titleBlock'},{block_id:'textBlock'}]};
      } else assert.fail(path);
      return {stdout:JSON.stringify({ok:true,data})};
    }
  }});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await suite.close();await rm(dir,{recursive:true,force:true});});
  const browser = await launchBrowser();
  t.after(()=>browser.close());
  const ctx = await browser.newContext({ viewport:{width:360,height:780},isMobile:true,hasTouch:true });
  const post = (path,data) => ctx.request.post(origin+'/api/'+path,{headers:{origin,'X-Player-Request':'1','X-Community-Request':'1','Idempotency-Key':randomUUID()},data});
  assert.ok((await post('community/register',{name:'飞书笔记',email:randomUUID()+'@example.test',password:randomUUID()})).ok());
  assert.ok((await post('player/v1/personal/import',{documents:[{title:'会议笔记',text:'明天讨论图纸。'}]})).ok());
  const page = await ctx.newPage();
  await page.route('https://accounts.feishu.cn/**',async route=>{
    const auth = new URL(route.request().url());
    scope=auth.searchParams.get('scope');
    assert.deepEqual(scope.split(' '), [...feishuScopes,...feishuWriteScopes]);
    const back = new URL(auth.searchParams.get('redirect_uri'));
    back.search=new URLSearchParams({state:auth.searchParams.get('state'),code:'test'});
    await route.fulfill({status:302,headers:{location:back.href},body:''});
  });
  async function checkConnectionCount(label) {
    await page.goto(origin+'/player/#me');
    const entry = page.locator('#me-connection-interconnect');
    const count = entry.getByText(label,{exact:true});
    await count.waitFor();
    assert.ok(await count.evaluate(node => node.nextElementSibling?.tagName.toLowerCase() === 'svg' &&
      node.getBoundingClientRect().right <= node.nextElementSibling.getBoundingClientRect().left + 1));
    await entry.click();
    await page.waitForURL('**/#interconnect');
  }
  await checkConnectionCount('待接入');
  await page.getByRole('button',{name:'搜索零一互联'}).click();
  const entries = page.locator('.connect-copy');
  await entries.first().waitFor();
  for (const width of [320,390]) {
    await page.setViewportSize({width,height:780});
    const aligned = await entries.evaluateAll(nodes => nodes.every(node => {
      const [title,summary] = node.children;
      const text = document.createRange();
      text.selectNodeContents(summary);
      const lines = Array.from(text.getClientRects());
      return lines.length === 1 && Math.abs(lines[0].left-title.getBoundingClientRect().left) <= 1 &&
        summary.scrollWidth <= summary.clientWidth + 1;
    }));
    assert.ok(aligned, width+'px 下服务标题与单行简介对齐');
  }
  await page.getByRole('searchbox',{name:'搜索零一互联'}).fill('飞书个人知识库');
  const feishu = page.getByRole('button',{name:/^飞书 /});
  assert.doesNotMatch(await entries.allTextContents().then(rows=>rows.join(' ')), /等待配置|未配置/);
  await feishu.locator('[data-connected=false]').click();
  await page.getByRole('banner').getByRole('heading',{name:'飞书',exact:true}).waitFor();
  const opt = page.getByLabel('同时授权写入飞书个人知识库');
  assert.equal(await opt.isChecked(),false);
  await opt.check();
  await page.getByRole('button',{name:'前往飞书授权'}).click();
  await page.getByRole('button',{name:'写入个人知识库',exact:true}).click();
  assert.equal(new URL(page.url()).hash,'#interconnect-feishu');
  await page.getByLabel('Shadow 资料').selectOption({label:'会议笔记'});
  const preview = page.getByRole('button',{name:'预览写入'}), modal = page.getByRole('dialog',{name:'核对飞书写入'});
  await preview.click();
  await modal.getByText('明天讨论图纸。').waitFor();
  await modal.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(writes,0);
  await preview.click();
  await modal.getByRole('button',{name:'确认写入飞书'}).click();
  const link=page.getByRole('link',{name:'在飞书打开',exact:true});
  await link.waitFor();
  assert.equal(await link.getAttribute('href'),'https://feishu.cn/wiki/wikiPage#titleBlock');
  assert.equal(writes,2);
  await checkConnectionCount('已连接 1 个');
  await feishu.locator('[data-connected=true]').waitFor();
  assert.equal(await feishu.getAttribute('aria-description'),'已连接，管理连接');
  await feishu.click();
  await page.getByRole('button',{name:'撤销授权并断开'}).click();
  await page.getByRole('button',{name:'前往飞书授权'}).waitFor();
  await checkConnectionCount('待接入');
  await feishu.locator('[data-connected=false]').waitFor();
  for (const width of [320,1280]) {
    await page.setViewportSize({width,height:780});
    await page.goto(origin+'/player/#settings-notices');
    await page.locator('.app[data-page="settings"]').waitFor();
    assert.equal(await page.getByText('首页提醒偏好',{exact:true}).count(),0);
    for (const [route,title] of [['interconnect-mcp','MCP'],['settings-mcp','MCP'],['providers','模型接入']]) {
      await page.goto(origin+'/player/#'+route);
      await page.getByRole('banner').getByRole('heading',{name:title,exact:true}).waitFor();
    }
  }
});
