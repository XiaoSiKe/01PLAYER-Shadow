import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { playerBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { launchBrowser } from './browser.mjs';

test('慢授权与静音不结束录音，较慢的分段应答可追上采集，真实中断后由玩家处理', { timeout: 30000 }, async t => {
  const assets = serveAssets(playerBuild);
  const server = createServer((req, res) => assets(req.url === '/player/' ? '/index.html' : req.url.slice(7), req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    // Mobile WebViews can expose AudioWorklet without the newer AbortSignal combinators.
    Object.defineProperty(AbortSignal, 'any', { configurable: true, value: undefined });
    const tracks = window.testTracks = [];
    let grant;
    window.holdPermission = () => { grant = new Promise(resolve => { window.grantPermission = resolve; }); };
    window.holdPermission();
    window.changeVisibility = hidden => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const devices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
    devices.getUserMedia = async () => {
      await grant;
      const context = new AudioContext();
      const source = context.createConstantSource();
      source.offset.value = 0;
      if (tracks.length === 1) {
        source.offset.value = 0.375;
        source.offset.setValueAtTime(0, context.currentTime + 0.55);
      }
      const dest = context.createMediaStreamDestination();
      source.connect(dest);
      source.start();
      await context.resume();
      const [track] = dest.stream.getAudioTracks();
      tracks.push(track);
      const stop = track.stop.bind(track);
      track.stop = () => { stop(); if (context.state !== 'closed') void context.close(); };
      return dest.stream;
    };
  });
  let starts = 0, finishes = 0, remoteSession = null;
  const chunks = [];
  await page.route('**/api/**', async route => {
    const action = route.request().url().split('/').at(-1);
    if (!route.request().url().includes('/voice/')) return route.fulfill({ json: { user: null } });
    const { sessionId, seq = 0, pcm } = route.request().postDataJSON();
    const events = [];
    if (action === 'start') {
      if (remoteSession && remoteSession !== sessionId)
        return route.fulfill({ status: 429, json: { error: '已有录音正在识别，请先结束再重试。' } });
      remoteSession = sessionId;
      if (++starts === 1) await delay(5600);
    }
    if (action === 'cancel') {
      await delay(700);
      if (remoteSession === sessionId) remoteSession = null;
    }
    if (action === 'chunk') {
      const bytes = Buffer.from(pcm, 'base64');
      chunks.push({ seq, samples: bytes.length / 2, silent: bytes.every(n => n === 0) });
      if (starts === 1 && seq === 1) events.push({ segment: 0, revision: 1, final: true, text: '第一段' });
      await delay(310);
    }
    if (action === 'finish') {
      remoteSession = null;
      finishes++;
      events.push({ segment: 0, revision: 1, final: true, text: '第二段' });
    }
    await route.fulfill({ json: { sessionId, ack: seq, model: 'test', events } }).catch(() => {});
  });

  await page.goto('http://127.0.0.1:' + server.address().port + '/player/#today');
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: '语音输入' });
  const input = page.getByRole('textbox', { name: '给 Shadow 发消息' });
  await button('录音').tap();
  await dialog.getByText('正在打开麦克风', { exact: true }).waitFor();
  await page.evaluate(() => { window.changeVisibility(true); window.grantPermission(); });
  await page.waitForFunction(() => window.testTracks[0]?.readyState === 'ended');
  assert.equal(starts, 0, '授权提示覆盖网页期间不占用识别会话或保留麦克风');
  await page.evaluate(() => window.changeVisibility(false));
  await dialog.getByText('正在听', { exact: true }).waitFor({ timeout: 10000 });
  await dialog.getByText('第一段', { exact: true }).waitFor();
  await page.waitForRequest(req => req.url().endsWith('/voice/chunk') && req.postDataJSON().seq >= 6);
  assert.ok(chunks.some(chunk => chunk.samples > 2560 && chunk.samples <= 8000), '积压的 PCM 合并在网关允许的单批大小内');
  assert.equal(chunks[0].silent, false, '识别冷启动超五秒仍保留麦克风开头的声音');
  assert.ok(chunks.slice(3).every(chunk => chunk.silent), '开头之后的正常停顿继续采样');
  assert.equal(starts, 1);
  assert.equal(finishes, 0, '静音和字幕分段均不会提交完成');
  await page.evaluate(() => window.changeVisibility(true));
  await dialog.getByRole('alert').waitFor();
  assert.equal(await page.evaluate(() => window.testTracks.at(-1).readyState), 'ended');
  await page.evaluate(() => window.changeVisibility(false));
  await button('重试').tap();
  await dialog.getByText('正在听', { exact: true }).waitFor();
  await button('发送').tap();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), '第一段\n第二段');
  assert.equal(finishes, 1);

  await input.fill('改写这段录音');
  assert.equal(await input.inputValue(), '改写这段录音');
  await page.reload();
  await page.evaluate(() => window.holdPermission());
  await button('录音').tap();
  await dialog.getByText('正在打开麦克风', { exact: true }).waitFor();
  const trackCount = await page.evaluate(() => window.testTracks.length);
  const cancel = button('取消');
  assert.equal(await cancel.innerText(), '');
  assert.equal(await cancel.locator('svg').count(), 1);
  for (const key of [cancel, button('发送')]) {
    assert.equal(await key.evaluate(node=>getComputedStyle(node).borderRadius), '8px');
    const box = await key.boundingBox();
    assert.ok(box.width === box.height && box.width >= 44);
  }
  await cancel.tap();
  await page.evaluate(() => window.grantPermission());
  await page.waitForFunction(n => window.testTracks.length > n && window.testTracks.at(-1).readyState === 'ended', trackCount);
  assert.equal(starts, 2, '已取消的迟到授权不会另建识别会话');
  assert.equal(await input.inputValue(), '');

  await page.evaluate(() => { location.hash = 'me'; });
  await page.waitForURL('**/#me');
  await button('录音').tap();
  await dialog.getByText('正在听', {exact:true}).waitFor();
  await button('发送').tap();
  await page.waitForURL(/#chat\?conversation=/);
  await page.waitForFunction(() => document.querySelector('.shadow-compose textarea')?.value === '第二段');
  await button('返回我的').click();
  await page.waitForURL('**/#me');
});
