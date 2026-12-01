import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function startBenchmarkService(dataDir, { secure = false } = {}) {
  const child = spawn(process.execPath, ['server/start.mjs'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      TMPDIR: tmpdir(),
      HOST: '127.0.0.1',
      PORT: '0',
      PLAYER_DEMO: '0',
      PLAYER_OPS_SCAN_ENABLED: '0',
      PLAYER_HTTPS: secure ? '1' : '0',
      PLAYER_DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  const ready = new Promise((resolve, reject) => {
    let output = '',
      errors = '';
    child.once('error', reject);
    child.once('exit', (code) =>
      reject(Error('服务未就绪，退出码 ' + code + ' ' + errors.slice(-500))),
    );
    child.stderr.on('data', (part) => {
      errors = (errors + part).slice(-1000);
    });
    child.stdout.on('data', (part) => {
      output = (output + part).slice(-1000);
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)\/player\//);
      if (match) resolve('http://127.0.0.1:' + Number(match[1]));
    });
  });
  const timeout = setTimeout(() => child.kill(), 12000);
  try {
    return { child, exited, origin: await ready };
  } finally {
    clearTimeout(timeout);
  }
}
