import { waitForPlayer, waitForSession } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

async function checkHomeRecordingSheet(page, dialog) {
  const meter = dialog.getByRole('meter');
  await meter.waitFor();
  const geometry = await dialog.evaluate(el => {
    const sheet = el.getBoundingClientRect();
    const mic = el.querySelector('[role="meter"] svg').getBoundingClientRect();
    const fade = getComputedStyle(el, '::before');
    return {
      top: sheet.top, bottom: sheet.bottom, viewport: innerHeight,
      homeEnd: document.querySelector('.home-profile').getBoundingClientRect().bottom,
      centerOffset: mic.left + mic.width / 2 - (sheet.left + sheet.width / 2),
      micPosition: (mic.top + mic.height / 2 - sheet.top) / sheet.height,
      blend: [fade.maskImage, fade.webkitMaskImage, fade.backgroundImage].join(' '),
      blur: fade.backdropFilter || fade.webkitBackdropFilter,
    };
  });
  assert.ok(geometry.top > geometry.viewport * .32 && geometry.top < geometry.viewport * .64 &&
    Math.abs(geometry.bottom - geometry.viewport) <= 1 && geometry.homeEnd <= geometry.top,
    '录音面板贴住屏幕底端，上半屏仍可看到首页资料');
  assert.ok(Math.abs(geometry.centerOffset) <= 2 && geometry.micPosition > .15 && geometry.micPosition < .85,
    '音量反馈围绕面板中央的麦克风');
  assert.match(geometry.blend, /gradient/);
  assert.match(geometry.blur, /blur\(/);
  await dialog.getByText(/dBFS/).waitFor();
  const levels = meter.locator('i');
  await levels.first().waitFor();
  assert.ok(await levels.evaluateAll(bars => bars.every(bar => bar.getBoundingClientRect().height <= 2.1)),
    '麦克风静音时波形保持在底线');
  assert.equal(await meter.getAttribute('aria-valuenow'), await meter.getAttribute('aria-valuemin'));
  await page.evaluate(() => window.setMicVolume(0.5));
  // A sine wave at half amplitude measures about -9 dBFS RMS.
  await page.waitForFunction(() => {
    const meter = document.querySelector('.voice-levels');
    const db = Number(meter.getAttribute('aria-valuenow'));
    return db >= -10 && db <= -8 && Array.from(meter.querySelectorAll('i')).some(bar => bar.getBoundingClientRect().height > 6);
  });
  assert.equal(await page.evaluate(() => window.voiceTrack.readyState), 'live');
  if (process.env.SHADOW_SCREENSHOTS) await page.screenshot({
    path: join(process.env.SHADOW_SCREENSHOTS, '首页半屏语音.png'),
  });
}

// A generated tone exercises the real browser capture, AudioWorklet, resampler and HTTP transport.
// Captions below are controlled gateway responses; this measures UI behavior, not recognition quality.
export async function checkVoiceInput(browser, origin, post) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true });
  try {
    await page.addInitScript(() => {
      const devices = navigator.mediaDevices;
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
      devices.getUserMedia = async () => {
        if (window.denyMicrophone) throw new DOMException('麦克风被拒绝', 'NotAllowedError');
        const context = new AudioContext();
        const source = context.createOscillator();
        const audio = context.createMediaStreamDestination();
        const gain = context.createGain();
        gain.gain.value = window.testVolume ?? 0.5;
        window.setMicVolume = volume => { gain.gain.value = volume; };
        source.connect(gain).connect(audio);
        source.start();
        await context.resume();
        window.voiceTrack = audio.stream.getAudioTracks()[0];
        const original = window.voiceTrack.stop.bind(window.voiceTrack);
        window.voiceTrack.stop = () => { original(); if (context.state !== 'closed') void context.close(); };
        return audio.stream;
      };
    });
    let saves = 0, chunks = 0;
    let scenario = 'normal', fullText = '查找笔记：今天的记录', delayedFinish, allowResponse;
    const sends = [], requests = [];
    const model = 'X-ASR-160ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3';
    page.on('request', request => {
      if (request.url().endsWith('/shadow/send')) sends.push(request.postDataJSON());
      if (request.url().match(/\/(?:shadow\/accept|task\/save|domains\/task\.save)$/)) saves++;
    });
    await page.route('**/voice/*', async route => {
      const body = route.request().postDataJSON();
      const action = route.request().url().split('/').at(-1);
      const base = { sessionId: body.sessionId, ack: body.seq || 0, model, events: [] };
      const subtitle = (revision, text, final = false) => ({ segment: 0, revision, text, final });
      if (action === 'chunk') {
        chunks++;
        requests.push(body);
        assert.ok(Buffer.from(body.pcm, 'base64').length > 0);
        if (scenario === 'offline' && body.seq > 1) return route.abort('internetdisconnected');
        base.events = scenario === 'offline'
          ? [subtitle(1, '已定稿', true), { ...subtitle(1, '还在听'), segment: 1 }]
          : [subtitle(2, '正在校对尾句'), subtitle(1, '旧修订')];
      }
      if (action === 'finish') {
        if (scenario === 'delay') {
          delayedFinish?.();
          await new Promise(resolve => { allowResponse = resolve; });
        }
        base.events = [subtitle(3, fullText, true), subtitle(3, fullText, true)];
      }
      await route.fulfill({ json: base }).catch(() => {});
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const input = page.getByRole('textbox', { name: '给 Shadow 发消息' });
    const dial = page.getByRole('dialog', { name: '语音输入' });
    const register = name => post(page.context(), 'community/register', {
      name, email: randomUUID() + '@example.test', password: randomUUID(),
    });
    const refreshSession = () => page.evaluate(() =>
      window.dispatchEvent(new StorageEvent('storage', { key: '01player-account-change' })));
    const mic = button('录音');
    const recording = page.locator('.voice-recording--hold');
    const originPage = origin + '/player/';
    const cdp = browser.browserType().name() === 'chromium' ? await page.context().newCDPSession(page) : null;
    async function touch(type, point) {
      if (cdp) {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
      } else if (type === 'touchStart') {
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
      } else if (type === 'touchMove') await page.mouse.move(point.x, point.y);
      else await page.mouse.up();
    }
    async function holdField() {
      const box = await input.boundingBox();
      const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      await touch('touchStart', point);
      await recording.getByText('松手发送', { exact: true }).waitFor();
      await recording.getByText('上滑取消', { exact: true }).waitFor();
      await recording.getByText('正在校对尾句').waitFor();
      return point;
    }
    async function waitForVoiceTurn(action, expected, createsTask = false) {
      const pending = page.waitForResponse(r => r.url().endsWith('/shadow/send') && r.ok());
      await action();
      await pending;
      await page.getByRole('log').locator('article[data-seq]').getByText(expected, { exact: true }).waitFor();
      await mic.and(page.locator(':enabled')).waitFor();
      assert.equal(await input.inputValue(), '');
      assert.equal(await page.evaluate(() => window.voiceTrack.readyState), 'ended');
      assert.equal(sends.at(-1).text, expected);
      assert.equal(sends.at(-1).voiceSource.model, model);
      assert.equal(sends.at(-1).allowWrite, createsTask);
    }

    await register('录音甲');
    await page.goto(originPage);
    await waitForPlayer(page, '录音甲');
    await waitForSession(page, 'ready');
    await page.evaluate(() => { window.testVolume = 0; });
    await input.tap();
    assert.equal(await input.evaluate(el => document.activeElement === el), true);
    await input.fill('先键入，再换成录音');
    assert.equal(await mic.count(), 0);
    assert.equal(await button('发送').innerText(), '');
    await input.fill('');
    await mic.press('Space');
    await dial.getByText('正在校对尾句').waitFor();
    assert.equal(await dial.getByText('旧修订').count(), 0);
    const sendRecording = dial.getByRole('button', { name: '发送', exact: true });
    assert.equal(await sendRecording.innerText(), '');
    assert.equal(await sendRecording.locator('svg').count(), 1);
    const sendSize = await sendRecording.boundingBox();
    assert.ok(sendSize.width >= 44 && sendSize.width === sendSize.height);
    await checkHomeRecordingSheet(page, dial);
    await page.keyboard.press('Tab');
    assert.ok(await dial.evaluate(el => el.contains(document.activeElement)));
    await waitForVoiceTurn(() => dial.getByRole('button', { name: '发送', exact: true }).click(), fullText);
    assert.equal(sends.length, 1);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await holdField();
    assert.equal(await recording.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    fullText = '帮我记个待办，明天画一张动线图';
    await waitForVoiceTurn(() => touch('touchEnd'), fullText, true);
    assert.equal(sends.length, 2);
    assert.equal(saves, 0);
    await page.getByRole('log').locator('.shadow-committed').getByText('画一张动线图', {exact:true}).waitFor();
    assert.equal(await page.getByRole('button', { name: '确认保存', exact: true }).count(), 0);

    const point = await holdField();
    await touch('touchMove', { x: point.x, y: point.y - 75 });
    await recording.getByText('松手取消', { exact: true }).waitFor();
    const cancelled = page.waitForRequest(r => r.url().endsWith('/voice/cancel'));
    await touch('touchEnd');
    await cancelled;
    await recording.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '');
    assert.equal(await page.evaluate(() => window.voiceTrack.readyState), 'ended');
    assert.equal(sends.length, 2);

    scenario = 'delay';
    const waiting = new Promise(resolve => { delayedFinish = resolve; });
    await mic.click();
    await dial.getByText('正在校对尾句').waitFor();
    await dial.getByRole('button', { name: '发送', exact: true }).click();
    await waiting;
    await button('取消').click();
    allowResponse();
    await dial.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '');

    scenario = 'offline';
    await mic.click();
    await dial.getByText(/待补说的尾段/).waitFor();
    await button('保留已识别文字').click();
    await dial.waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), '已定稿');
    assert.equal(sends.length, 2);

    scenario = 'normal';
    fullText = '开头。' + '音'.repeat(4010) + '结束';
    await input.fill('');
    await mic.click();
    await dial.getByText('正在校对尾句').waitFor();
    await dial.getByRole('button', { name: '发送', exact: true }).click();
    await button('按句分段校对').waitFor();
    assert.equal(await input.inputValue(), fullText);
    assert.equal(await button('发送').isDisabled(), true);
    await button('按句分段校对').click();
    assert.equal(await input.inputValue(), '开头。');

    await page.goto(originPage);
    await page.evaluate(() => { window.denyMicrophone = true; });
    await mic.click();
    await dial.getByText(/麦克风权限未开启/).waitFor();
    await button('取消').click();
    await dial.waitFor({ state: 'hidden' });
    assert.ok(await mic.evaluate(el => document.activeElement === el));
    await page.evaluate(() => { window.denyMicrophone = false; });
    await mic.click();
    await dial.getByText('正在校对尾句').waitFor();
    await register('录音乙');
    await refreshSession();
    await waitForPlayer(page, '录音乙');
    assert.equal(await dial.count(), 0);
    assert.equal(await page.evaluate(() => window.voiceTrack.readyState), 'ended');
    assert.equal(await input.inputValue(), '');
    assert.equal(sends.length, 2);
    assert.ok(chunks > 0 && requests.every(r => Number.isInteger(r.seq) && r.seq >= 1));

    fullText = '我想做一个专注，专注二十分钟的一个阅读，阅读的事情。';
    await mic.click();
    await dial.getByText('正在校对尾句').waitFor();
    await waitForVoiceTurn(() => dial.getByRole('button', { name: '发送', exact: true }).click(), fullText);
    await page.getByRole('log').locator('.shadow-answer').last().getByText('已开始「阅读」，专注 20 分钟。', { exact: true }).waitFor();
    const conversationId = sends.at(-1).conversationId;
    assert.ok(conversationId);
    const history = await page.request.get(origin + '/api/player/v1/shadow/history?' + new URLSearchParams({ conversationId }));
    assert.equal(history.status(), 200);
    const { turns } = await history.json();
    const focus = turns.at(-1).attachments.focus;
    assert.ok(focus?.id);
    assert.equal(focus.title, '阅读');
    assert.equal(focus.minutes, 20);
    assert.equal(sends.length, 3, '一次发送直接启动专注');
    const state = await (await page.request.get(origin + '/api/player/v1/state')).json();
    assert.equal(state.focus.active.id, focus.id);
    assert.equal(state.focus.active.endsAt - state.focus.active.startedAt, 20 * 60_000);
    const chatTimer = page.getByRole('log').getByRole('timer', { name: '剩余专注时间' });
    await chatTimer.waitFor();
    assert.equal(await page.getByRole('log').getByText('Shadow', {exact:true}).count(), 0);
    assert.equal(await page.getByRole('log').getByText('选取作息观察', {exact:true}).count(), 0);
    const focusRow = page.getByRole('log').getByRole('region', {name:'进行中的专注'});
    const [label, title, clock] = await Promise.all([focusRow.getByText('专注中', {exact:true}),
      focusRow.getByText('阅读', {exact:true}), chatTimer].map(item => item.boundingBox()));
    assert.ok([label, title].every(box => Math.abs((box.y + box.height / 2) - (clock.y + clock.height / 2)) < 2));
    const started = await chatTimer.innerText();
    assert.match(started, /^(20:00|19:\d\d)$/);
    await page.waitForFunction(before => {
      const timer = document.querySelector('.shadow-log .pinned-focus [role=timer]');
      return timer && timer.textContent.trim() !== before;
    }, started);
    await page.reload();
    await chatTimer.waitFor();
    await button('返回首页').click();
    const taskPanel = page.getByRole('region', {name:'日程待办',exact:true});
    const pinned = taskPanel.getByRole('link', { name: '打开专注闹钟：阅读', exact:true });
    await pinned.getByText('阅读', {exact:true}).waitFor();
    await pinned.getByRole('timer', {name:'剩余专注时间'}).waitFor();
    assert.ok(await pinned.evaluate(node => node.parentElement.firstElementChild === node), '专注排在所有待办与逾期提示之前');
    assert.equal(await taskPanel.locator('.home-schedule .pinned-focus').count(),0);
    await pinned.getByRole('timer').waitFor();
    await page.reload();
    await pinned.getByRole('timer', {name:'剩余专注时间'}).waitFor();
    await page.getByRole('banner').getByRole('button',{name:'日历',exact:true}).click();
    await page.getByRole('main').getByRole('region', {name:'进行中的专注'}).getByRole('timer').waitFor();
    await page.getByRole('button',{name:'返回今天',exact:true}).click();
    await pinned.click();
    await page.waitForURL(/#focus$/);
    const activeState = await (await page.request.get(origin + '/api/player/v1/state')).json();
    assert.equal(activeState.focus.active.id,focus.id);
    assert.equal(activeState.focus.active.endsAt,state.focus.active.endsAt);
    const archive = page.getByRole('region', { name: '专注记录' });
    await archive.getByRole('heading', { name: '阅读', exact: true }).waitFor();
    await archive.getByRole('timer', { name: '剩余专注时间' }).waitFor();
    await archive.getByRole('button', {name:'提前结束并保存'}).click();
    await archive.getByRole('timer').waitFor({state:'hidden'});
    await page.getByRole('button',{name:'返回今天',exact:true}).click();
    await taskPanel.waitFor();
    assert.equal(await pinned.count(), 0);

    await page.goto(originPage);
    const unsent = '留给下一次的草稿，不随页面录音发送';
    await input.fill(unsent);
    const visit = async route => {
      await page.evaluate(value => { location.hash = value; },route);
      await page.locator('.app[data-page="' + route + '"]').waitFor();
    };
    const conversationIds = new Set();
    for (const route of ['me','inspiration','settings','tasks','growth','interconnect','providers','settings-about','reflection','connections']) {
      await visit(route);
      await mic.and(page.locator(':enabled')).waitFor();
      fullText = '查找笔记：来自' + route + '的录音';
      await mic.click();
      await dial.getByText('正在校对尾句').waitFor();
      const before = sends.length;
      await waitForVoiceTurn(() => dial.getByRole('button', {name:'发送',exact:true}).click(), fullText);
      await page.waitForURL(/#chat\?conversation=/);
      assert.equal(sends.length,before+1,route + ' 的录音一次点击直接发送一次');
      conversationIds.add(sends.at(-1).conversationId);
      assert.equal(conversationIds.size,1,'未新建对话时，各页面录音继续当前会话');
      await visit('today');
      assert.equal(await input.inputValue(),unsent,'保留未发送的原草稿');
    }
    for (const spoken of ['微软文档：React 状态','明天也许去跑步，先别给我建代办。']) {
      await visit('me');
      fullText = spoken;
      await mic.click();
      await dial.getByText('正在校对尾句').waitFor();
      const before = sends.length;
      const submitted = page.waitForResponse(response => response.url().endsWith('/shadow/send'));
      await dial.getByRole('button', {name:'发送',exact:true}).click();
      await submitted;
      await page.waitForURL(/#chat\?conversation=/);
      assert.equal(sends.length,before+1,'检索或同音词不再拦截发送');
      assert.equal(sends.at(-1).text,spoken);
      assert.equal(sends.at(-1).allowWrite,false,'提交原话不扩大业务写入授权');
      await page.locator('.shadow-processing').waitFor({state:'hidden'});
      await visit('today');
      assert.equal(await input.inputValue(),unsent);
    }
  } finally { await page.close(); }
}
