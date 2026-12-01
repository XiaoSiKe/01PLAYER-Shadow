import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { deviceRunner, pair, serverOrigin } from './lamp-simulator-client.mjs';
import { claimRunner, openActuator, validLight } from './lamp-simulator-store.mjs';

const help = `零一玩家 Shadow · 独立模拟灯
node scripts/lamp-simulator.mjs <操作> [--state 设备目录]

  pair --server http://127.0.0.1:4186   从标准输入读取一次性配对码
  run [--interval-ms 250] [--once]      启动设备或只同步一次，断线后自动重连
  status                               查看本地实际灯值与待回报状态
  manual <亮度 0–100> <色温 2700–6500>  立即转动本地旋钮，断网也可用
  resume                               请求恢复场景，设备收到服务端确认后解除接管

默认设备目录为 ~/.01player/lamp-simulator。每台灯使用独立目录。
运行中的模拟灯会同步手动调节与恢复请求。停止进程可模拟设备断电。`;

function json(value) {
  process.stdout.write(JSON.stringify(value) + '\n');
}

async function readPairCode() {
  if (process.stdin.isTTY) process.stderr.write('输入配对码并回车（输入隐藏）：');
  const input = createInterface({
    input:process.stdin, output:new Writable({ write(chunk, enc, done) { done(); } }),
    terminal:!!process.stdin.isTTY, historySize:0,
  });
  try {
    for await (const line of input) return line.trim().toUpperCase();
    throw new Error('标准输入缺少配对码。');
  } finally {
    input.close();
    if (process.stdin.isTTY) process.stderr.write('\n');
  }
}

async function run(store, once, interval) {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const runner = deviceRunner(store, stop.signal, json);
    let lastFailure;
    let waitMs = interval;
    while (!stop.signal.aborted) {
      try {
        await runner.cycle();
        lastFailure = null;
        waitMs = interval;
      } catch (error) {
        runner.disconnect();
        if (stop.signal.aborted) break;
        const reason = error.status ? 'HTTP ' + error.status : '连接或协议未确认';
        if (reason !== lastFailure) json({event:'disconnected',reason});
        if (error.status === 401) throw new Error('设备凭据已失效，请停止旧连接并重新配对。');
        if (once) throw new Error('本次同步未完成。');
        lastFailure = reason;
        waitMs = Math.min(Math.max(2000,interval),Math.max(250,waitMs*2));
      }
      if (once) break;
      await delay(waitMs, undefined, {signal:stop.signal}).catch(error => {
        if (!stop.signal.aborted) throw error;
      });
    }
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

async function main() {
  let args;
  try {
    args = parseArgs({ allowPositionals:true, options:{
      state:{type:'string'}, server:{type:'string'}, 'interval-ms':{type:'string'},
      once:{type:'boolean'}, help:{type:'boolean'},
    }});
  } catch {
    throw new Error('参数无效，请运行 --help 查看用法。');
  }
  const [action, ...values] = args.positionals;
  const opts = args.values;
  if (opts.help || !action) { console.log(help); return; }
  const commands = ['pair','run','status','manual','resume'];
  if (!commands.includes(action) || values.length !== (action === 'manual' ? 2 : 0) ||
      (action !== 'run' && (opts.once || opts['interval-ms'])) || (action !== 'pair' && opts.server)) {
    throw new Error('操作或参数无效，请运行 --help 查看用法。');
  }
  const interval = Number(opts['interval-ms'] ?? 250);
  if (!Number.isInteger(interval) || interval < 50 || interval > 5000) throw new Error('轮询间隔范围为 50–5000 毫秒。');
  const light = values.map(Number);
  if (action === 'manual' && (!values.every(v => /^\d+$/.test(v)) || !validLight(...light))) {
    throw new Error('亮度应为 0–100 的整数，色温应为 2700–6500 K 的整数。');
  }
  const origin = action === 'pair' ? serverOrigin(opts.server ?? 'http://127.0.0.1:4186') : null;
  const dir = resolve(opts.state ?? join(homedir(), '.01player', 'lamp-simulator'));
  const lock = action === 'run' || action === 'pair' ? claimRunner(dir) : null;
  try {
    const store = openActuator(dir);
    try {
      switch (action) {
        case 'pair': await pair(store, origin, await readPairCode()); break;
        case 'run': await run(store, !!opts.once, interval); return;
        case 'manual': store.manual(...light); break;
        case 'resume': store.requestResume(); break;
      }
      json(store.status());
    } finally {
      store.close();
    }
  } finally {
    lock?.close();
  }
}

main().catch(error => {
  // Errors from the transport can contain URL/headers; only print our controlled messages.
  const message = /^[\u3400-\u9FFF]/.test(error.message) ? error.message : '模拟灯操作未完成，请检查设备目录和网络连接。';
  process.stderr.write(message + '\n');
  process.exitCode = 1;
});
