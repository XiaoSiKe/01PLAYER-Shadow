import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./voice/worker.py', import.meta.url));
const unavailable = () => Object.assign(Error('语音识别服务未就绪，请稍后重试或使用键盘。'), { status: 503 });

export function createVoiceEngine(env, onLost) {
  let processHandle;
  let nextKey = 0;
  const pending = new Map();
  const home = env.PLAYER_ASR_HOME || join(homedir(), '.cache', '01player-shadow', 'asr');

  const python = join(home, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const chunkSize = env.PLAYER_ASR_CHUNK_MS || '480';
  const modelFolder = 'sherpa-onnx-x-asr-' + chunkSize + 'ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05';

  function reset(child) {
    if (!child || processHandle !== child) return;
    processHandle = undefined;
    child.kill('SIGKILL');
    for (const { reject } of pending.values()) reject(unavailable());
    pending.clear();
    onLost();
  }
  function open() {
    const child = spawn(python, ['-Bu', worker], {
      env: {
        PATH: process.env.PATH,
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        PYTHONUTF8: '1',
        PLAYER_ASR_HOME: home,
        PLAYER_ASR_CHUNK_MS: chunkSize,
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    processHandle = child;
    child.once('error', () => reset(child));
    child.once('exit', () => reset(child));
    child.stdin.on('error', () => reset(child));
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (processHandle !== child) return;
      let message;
      try { message = JSON.parse(line); } catch { return reset(child); }
      const entry = pending.get(message.key);
      if (!entry) return;
      pending.delete(message.key);
      if (message.error) entry.reject(unavailable());
      else entry.resolve(message.events);
    });
    return child;
  }
  return {
    installed() {
      return existsSync(python) && ['tokens.txt', 'encoder.int8.onnx', 'decoder.onnx', 'joiner.int8.onnx']
        .every(file => existsSync(join(home, modelFolder, file)));
    },
    async run(action, sessionId, pcm) {
      const child = processHandle || open();
      const key = ++nextKey;
      const timer = setTimeout(() => reset(child), action === 'warmup' || action === 'start' ? 45000 : 15000);
      try {
        return await new Promise((resolve, reject) => {
          pending.set(key, { resolve, reject });
          child.stdin.write(JSON.stringify({ key, action, sessionId, pcm }) + '\n');
        });
      } finally { clearTimeout(timer); }
    },
    close() { reset(processHandle); },
  };
}
