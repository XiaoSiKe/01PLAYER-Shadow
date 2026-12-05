// Run against a local OpenAI-compatible model. Only the microphone is replaced by an audio file.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSuite} from '../server/api.mjs';
import {saveProvider} from '../server/model-providers.mjs';
import {loadKey} from '../server/secrets.mjs';
import {serveAssets} from '../server/static.mjs';
import {playerBuild} from '../server/paths.mjs';
import {adjacentDay} from '../shared/calendar-week.js';
import {parseTaskCommand} from '../shared/shadow-task.js';
import {installWavMicrophone} from '../tests/voice-wav.mjs';
import {launchBrowser} from '../tests/browser.mjs';

const [wav, modelPort, model] = process.argv.slice(2);
if (!wav || !/^\d+$/.test(modelPort) || Number(modelPort) > 65535 || !model)
  throw Error('用法：node scripts/voice-task-receipt.mjs 口述.wav 本机模型端口 模型名称');
const spoken = '帮我记个待办，明天下午三点前把方案发给小林。';
const expectedTitle = '下午三点前把方案发给小林';
const dir = await mkdtemp(join(tmpdir(), 'shadow-spoken-receipt-'));
const suite = createSuite({env:{
  PLAYER_DATA_DIR: dir,
  PLAYER_ASR_HOME: process.env.PLAYER_ASR_HOME,
  PLAYER_ASR_CHUNK_MS: process.env.PLAYER_ASR_CHUNK_MS,
}});
const assets = serveAssets(playerBuild);
const server = createServer((req,res)=>suite.handle(req,res,()=>assets(
  req.url === '/player/' ? '/index.html' : req.url.slice(7),req,res)));
let browser;
try {
  saveProvider(suite.db, loadKey(dir), {name:'本机实测模型', protocol:'chat',
    baseURL:'http://127.0.0.1:' + modelPort + '/v1', models:[model]});
  await new Promise((resolve,reject)=>{server.once('error',reject); server.listen(0,'127.0.0.1',resolve);});
  assert.ok(await suite.prewarmVoice(), '语音识别模型未就绪，请检查 PLAYER_ASR_HOME 或运行 npm run setup:voice');
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await launchBrowser();
  const ctx = await browser.newContext({viewport:{width:390,height:780},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
  const registered = await ctx.request.post(origin+'/api/community/register',{headers:{origin,'X-Community-Request':'1'},
    data:{name:'语音待办验收',email:randomUUID()+'@example.test',password:randomUUID()}});
  assert.ok(registered.ok());
  const owner = (await registered.json()).user.id;
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  await installWavMicrophone(page,wav);
  await page.addInitScript(()=>{
    function startTiming() {
      const result = window.receiptTiming = {};
      const start = performance.now();
      function sample() {
        const now = performance.now();
        const visible = selector => {
          const box = document.querySelector(selector)?.getBoundingClientRect();
          return box && box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0;
        };
        const receipt = visible('.shadow-committed');
        if (result.feedbackMs === undefined && (receipt || visible('.shadow-processing-label')))
          result.feedbackMs = Math.round(now-start);
        if (receipt) result.receiptMs = Math.round(now-start);
        else if (now-start < 120000) requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }
    document.addEventListener('submit', event => {
      if (event.target.matches('form.shadow-form')) startTiming();
    }, true);
    document.addEventListener('click', event => {
      if (event.target.closest('.voice-finish')) startTiming();
    }, true);
  });
  const rows = suite.db.prepare('SELECT id,title,due_date AS dueDate FROM tasks WHERE owner_id=?');
  const trials = [];
  let transcript, recognizer, reviewed, spellingAction, editedByKeyboard = false;
  const button = (scope,name)=>scope.getByRole('button',{name,exact:true});
  for (let index=0; index<5; index++) {
    await page.goto(origin+'/player/#chat');
    if (index) await page.reload();
    const field = page.getByLabel('给 Shadow 发消息');
    const response = page.waitForResponse(r=>r.url().endsWith('/shadow/send'),{timeout:125000});
    void response.catch(() => {});
    if (!index) {
      await button(page,'对话设置').click();
      const permissions = page.getByRole('dialog', { name:'对话设置' });
      await permissions.getByLabel('主线、计划与课表', { exact:true }).check();
      await button(permissions,'关闭').click();
      await button(page,'录音').click();
      await page.getByText('正在听',{exact:true}).waitFor();
      await page.evaluate(()=>window.playSpeech());
      await page.waitForFunction(()=>window.measurement.played);
      assert.equal(rows.all(owner).length,index);
      await button(page.getByRole('dialog', { name:'语音输入' }),'发送').click();
      const correction = button(page,/^将「.+」改为「.*计划」$/);
      const confirmation = button(page,'确认保存');
      await page.locator('.shadow-committed').or(confirmation).or(correction).first().waitFor({timeout:125000});
      if (await correction.isVisible()) {
        transcript = await field.inputValue();
        spellingAction = await correction.innerText();
        await correction.click();
        const raw = await field.inputValue();
        const command = parseTaskCommand(raw);
        if (command?.title !== expectedTitle || command.days !== 1) {
          let start=0, tail=0;
          while (start < raw.length && raw[start] === spoken[start]) start++;
          while (tail < raw.length-start && tail < spoken.length-start && raw.at(-1-tail) === spoken.at(-1-tail)) tail++;
          assert.ok(start || tail,'识别结果需要重新录音');
          await field.evaluate((el,[a,b])=>{el.focus();el.setSelectionRange(a,b);},[start,raw.length-tail]);
          await page.keyboard.insertText(spoken.slice(start,spoken.length-tail));
          editedByKeyboard = true;
        }
        reviewed = await field.inputValue();
        await button(page,'发送并保存计划').click();
      }
    } else {
      await field.fill(reviewed);
      const grantAgenda = button(page,'允许查阅主线、计划与课表');
      if (await grantAgenda.isVisible()) await grantAgenda.click();
      assert.equal(rows.all(owner).length,index);
      await button(page,'发送并保存计划').click();
    }
    const sent = await response;
    assert.ok(sent.ok());
    const current = await sent.text();
    const events = current.trim().split('\n').map(line=>JSON.parse(line));
    const turn = events.at(-1)?.result?.turn;
    assert.ok(turn?.attachments?.providerRevision,'必须经真实模型处理');
    assert.ok(events.some(event=>event.tool === 'prepare_task'),'必须调用待办工具');
    if (turn.attachments.proposal) {
      transcript = turn.prompt;
      reviewed = spoken;
      assert.equal(rows.all(owner).length,index);
      await button(page,'确认保存').click();
    }
    await page.waitForFunction(()=>Number.isFinite(window.receiptTiming?.receiptMs),null,{timeout:125000});
    const timing = await page.evaluate(()=>window.receiptTiming);
    assert.ok(Number.isFinite(timing.feedbackMs) && timing.feedbackMs <= timing.receiptMs);
    const read = rows.all(owner);
    assert.equal(read.length,index+1);
    const task = read.at(-1);
    const state = await (await ctx.request.get(origin+'/api/player/v1/state')).json();
    assert.equal(task?.title,expectedTitle);
    assert.equal(task.dueDate,adjacentDay(state.taskSummary.today,1));
    if (!index) {
      transcript ??= turn.prompt;
      reviewed ??= turn.prompt;
      recognizer=turn.attachments.voiceSource?.model;
      assert.match(recognizer || '',/^X-ASR/);
    }
    trials.push({input:index ? '同一句指令的文字输入' : '文件麦克风与真实识别',...timing,
      tools:events.flatMap(event=>event.tool ? [event.tool] : []), rows:read.length});
    console.error('通过 '+(index+1)+'/5');
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({model,recognizer,transcript,spellingAction,editedByKeyboard,reviewed,expectedTitle,browser:browser.version(),
    viewport:'390x780',clock:'点击发送至首个可见反馈帧和真实回执帧，语音提案包含确认保存时间',trials},null,2));
} finally {
  await browser?.close();
  server.closeAllConnections();
  if (server.listening) await new Promise(resolve=>server.close(resolve));
  await suite.close();
  await rm(dir,{recursive:true,force:true});
}
