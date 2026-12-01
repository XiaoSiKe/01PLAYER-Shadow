import { waitForPlayer } from './player-ui.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// A generated tone exercises the real browser capture, AudioWorklet, resampler and HTTP transport.
// Captions below are controlled gateway responses; this measures UI behavior, not recognition quality.
export async function checkVoiceInput(browser, origin, post) {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  try {
    await page.addInitScript(() => {
      const devices = navigator.mediaDevices;
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
      devices.getUserMedia = async () => {
        if (window.denyMicrophone) throw new DOMException('麦克风被拒绝', 'NotAllowedError');
        const context = new AudioContext();
        const source = context.createOscillator();
        const audio = context.createMediaStreamDestination();
        source.connect(audio);
        source.start();
        await context.resume();
        window.voiceTrack = audio.stream.getAudioTracks()[0];
        const original = window.voiceTrack.stop.bind(window.voiceTrack);
        window.voiceTrack.stop = () => { original(); if (context.state !== 'closed') void context.close(); };
        return audio.stream;
      };
    });
    let sends = 0, saves = 0, starts = 0, chunks = 0;
    let scenario = 'normal', fullText = '把录音留在输入框', delayedFinish, allowResponse;
    const requests = [];
    page.on('request', request => {
      if (request.url().endsWith('/shadow/send')) sends++;
      if (request.url().match(/\/(?:shadow\/confirm|task\/save|domains\/task\.save)$/)) saves++;
    });
    await page.route('**/voice/*', async route => {
      const body = route.request().postDataJSON();
      const action = route.request().url().split('/').at(-1);
      const base = { sessionId: body.sessionId, ack: body.seq || 0, model: 'test-acoustic-model', events: [] };
      const subtitle = (revision, text, final = false) => ({ segment: 0, revision, text, final });
      if (action === 'start') starts++;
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
    for (const route of ['today', 'chat', 'growth']) {
      await page.goto(origin + '/player/#' + route);
      if (route !== 'growth') await input.fill('先写一句');
      const before = starts;
      await button('说话').press('Space');
      await dial.getByText('正在校对尾句').waitFor();
      assert.equal(await dial.getByText('旧修订').count(), 0);
      assert.equal(starts, before + 1);
      assert.ok(await dial.evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1));
      await button('完成').click();
      await dial.waitFor({ state: 'hidden' });
      await button('再说一句').waitFor();
      if (route === 'growth') await page.waitForURL(/#today$/);
      assert.equal(await input.inputValue(), (route === 'growth' ? '' : '先写一句\n') + fullText);
      assert.equal(await page.evaluate(() => window.voiceTrack.readyState), 'ended');
      await input.focus();
      await input.press('End');
      await input.press('Backspace');
      const edited = await input.inputValue();
      await button('再说一句').click();
      await dial.getByText('正在校对尾句').waitFor();
      await button('取消').click();
      assert.equal(await input.inputValue(), edited);
      if (route !== 'growth') await input.fill('');
    }
    for (const word of ['代办', '带办', '带版', '带板']) {
      await input.fill('');
      fullText = '明天也许去跑步，先别给我建' + word + '。';
      await button('说话').click();
      await dial.getByText('正在校对尾句').waitFor();
      await button('完成').click();
      const correction = button('将「' + word + '」改为「待办」');
      await correction.waitFor();
      assert.equal(await input.inputValue(), fullText);
      await correction.click();
      assert.equal(await input.inputValue(), '明天也许去跑步，先别给我建待办。');
      assert.equal(await correction.count(), 0);
      assert.equal(sends, 0);
      assert.equal(saves, 0);
    }
    const beforeDelay = await input.inputValue();
    scenario = 'delay';
    const waiting = new Promise(resolve => { delayedFinish = resolve; });
    await button('再说一句').click();
    await dial.getByText('正在校对尾句').waitFor();
    await button('完成').click();
    await waiting;
    await button('取消').click();
    allowResponse();
    await button('再说一句').waitFor();
    assert.equal(await input.inputValue(), beforeDelay);
    scenario = 'offline';
    await button('再说一句').click();
    await page.getByText(/待补说的尾段/).waitFor();
    assert.equal(await input.inputValue(), beforeDelay + '\n已定稿');
    assert.equal(await page.evaluate(() => window.voiceTrack.readyState), 'ended');
    scenario = 'normal';
    fullText = '开头。' + '音'.repeat(4010) + '结束';
    await input.fill('原文');
    await button('说话').click();
    await dial.getByText('正在校对尾句').waitFor();
    await button('完成').click();
    await button('按句分段校对').waitFor();
    assert.equal(await input.inputValue(), '原文\n' + fullText);
    assert.equal(await button('发送').count(), 0);
    await button('按句分段校对').click();
    assert.equal(await input.inputValue(), '原文\n开头。');
    await button('合并回全文').click();
    assert.equal(await input.inputValue(), '原文\n' + fullText);
    await input.fill('');
    await page.evaluate(() => { window.denyMicrophone = true; });
    await button('说话').click();
    await page.getByRole('alert').getByText(/麦克风权限未开启/).waitFor();
    await input.fill('仍可键入');
    const register = name => post(page.context(), 'community/register', {
      name, email: randomUUID() + '@example.test', password: randomUUID(),
    });
    const refreshSession = () => page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: '01player-account-change' })));
    await register('录音甲');
    await refreshSession();
    await waitForPlayer(page, '录音甲');
    await page.evaluate(() => { window.denyMicrophone = false; });
    await input.fill('甲的私人原稿');
    await button('说话').click();
    await dial.getByText('正在校对尾句').waitFor();
    await register('录音乙');
    await refreshSession();
    await waitForPlayer(page, '录音乙');
    assert.equal(await dial.count(), 0);
    assert.equal(await page.evaluate(() => window.voiceTrack.readyState), 'ended');
    assert.equal(await input.inputValue(), '');
    assert.ok(chunks > 0 && requests.every(r => Number.isInteger(r.seq) && r.seq >= 1));
    assert.equal(sends, 0);
    assert.equal(saves, 0);
    const first = '今天先整理笔记。';
    const rest = '画'.repeat(3998);
    await input.fill(first + rest);
    await button('按句分段校对').click();
    assert.equal(await input.inputValue(), first);
    await button('发送').click();
    await page.waitForFunction(next => document.querySelector('.shadow-compose textarea')?.value === next, rest);
    assert.equal(sends, 1);
    assert.equal(saves, 0);
    const pendingRest = page.waitForResponse(r => r.url().endsWith('/shadow/send'));
    await button('发送').click();
    const result = await pendingRest;
    assert.equal(result.status(), 200);
    await page.waitForFunction(() => document.querySelector('.shadow-compose textarea')?.value === '');
    assert.equal(sends, 2);
  } finally { await page.close(); }
}
