// Run against a fresh local service. Speech is a WAV played through Web Audio, not a physical microphone.
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installWavMicrophone } from '../tests/voice-wav.mjs';
import { launchBrowser } from '../tests/browser.mjs';
import { createSuite } from '../server/api.mjs';
import { serveAssets } from '../server/static.mjs';
import { playerBuild } from '../server/paths.mjs';

const [, , file, samples = '5'] = process.argv;
if (!file || !Number.isInteger(+samples) || +samples < 1) throw new Error('用法：node scripts/voice-browser-latency.mjs 音频.wav [预热后重复次数]');

const dataDir = await mkdtemp(join(tmpdir(), 'shadow-voice-latency-'));
const suite = createSuite({ env: { ...process.env, PLAYER_DATA_DIR: dataDir } });
const assets = serveAssets(playerBuild);
const server = http.createServer((req, res) => suite.handle(req, res, () =>
  assets(req.url === '/player/' ? '/index.html' : req.url.slice(7), req, res)));
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await suite.prewarmVoice();
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await installWavMicrophone(page, file);
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => {
      new MutationObserver(() => {
        const m = window.measurement;
        if (!m) return;
        const dialog = document.querySelector('.voice-recording');
        const meter = dialog?.querySelector('.voice-levels[role="meter"]');
        if (!m.onset && meter && Number(meter.getAttribute('aria-valuenow')) > -60) m.onset = performance.now();
        if (m.onset && !m.first && dialog?.querySelector('.voice-transcript')?.textContent.trim()) m.first = performance.now();
        if (m.finish && !m.editable && !dialog && document.querySelector('.shadow-compose textarea')?.value) m.editable = performance.now();
      }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      document.addEventListener('click', event => {
        if (event.target.closest('.voice-finish')) window.measurement.finish = performance.now();
      }, true);
    });
  });
  await page.goto('http://127.0.0.1:' + server.address().port + '/player/');
  const button = name => page.getByRole('button', { name, exact: true });
  const field = page.getByLabel('给 Shadow 发消息');
  const loopbackHttpP95Ms = await page.evaluate(async () => {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      const reply = await fetch('/player/brand/icon.svg', { method: 'HEAD', cache: 'no-store' });
      if (!reply.ok) throw Error('本机 HTTP 延迟探测失败：' + reply.status);
      times.push(performance.now() - start);
    }
    return Math.round(Math.max(...times) * 10) / 10;
  });
  const trials = [];
  for (let i = 0; i <= +samples; i++) {
    await field.fill('');
    await button('录音').click();
    await page.getByText('正在听', { exact: true }).waitFor();
    await page.evaluate(() => window.playSpeech());
    await page.waitForFunction(() => window.measurement.played);
    await button('发送').click();
    await page.waitForFunction(() => window.measurement.editable && window.measurement.onset);
    const result = await page.evaluate(() => ({
      firstMs: Math.round(window.measurement.first - window.measurement.onset),
      firstFromPlayMs: Math.round(window.measurement.first - window.measurement.playStarted),
      finalMs: Math.round(window.measurement.editable - window.measurement.finish),
      transcript: document.querySelector('.shadow-compose textarea').value,
    }));
    if (process.env.PLAYER_ASR_TEST_CORRECTION === '1') {
      const suggestion = page.getByRole('button', {name:/^将「.+」改为「.*待办」$/});
      result.correction = await suggestion.count() ? await suggestion.innerText() : null;
      if (result.correction) {
        await suggestion.click();
        result.corrected = await field.inputValue();
      }
    }
    if (!Number.isFinite(result.firstMs)) throw new Error('未观测到实时字幕');
    console.log(JSON.stringify({ trial: i ? i : 'warmup', ...result }));
    if (i) trials.push(result);
  }
  const p95 = key => trials.map(r => r[key]).sort((a,b) => a-b)[Math.ceil(trials.length * .95) - 1];
  console.log(JSON.stringify({ browser: browser.version(), chunkMs: process.env.PLAYER_ASR_CHUNK_MS || 480,
    samples: trials.length, loopbackHttpP95Ms, firstP95Ms: p95('firstMs'), finishP95Ms: p95('finalMs') }));
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  suite.close();
  await rm(dataDir, { recursive: true, force: true });
}
