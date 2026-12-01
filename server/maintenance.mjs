import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, lstatSync, readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkDatabase, controlPath, lockDirectory, restore, snapshot, snapshotOnline } from './storage.mjs';
import { paths } from './paths.mjs';

function backupRequest(dir) {
  // Unix uses mode 0600. Windows named pipes have no filesystem mode.
  if (process.platform !== 'win32') return 'backup\n';
  const key = readFileSync(join(dir, 'keys.bin'));
  return 'backup ' + createHmac('sha256', key).update('01player/maintenance/backup').digest('hex') + '\n';
}

export async function serveMaintenance(p, db) {
  const path = controlPath(p.dir);
  const request = Buffer.from(backupRequest(p.dir));
  const fileSocket = process.platform !== 'win32';
  const previous = fileSocket && lstatSync(path, { throwIfNoEntry: false });
  if (previous) {
    if (!previous.isSocket() || (process.getuid && previous.uid !== process.getuid()))
      throw Error('维护套接字的位置已被其他文件占用。');
    unlinkSync(path);
  }
  let lastBackup = Promise.resolve();
  const server = net.createServer((client) => {
    client.setEncoding('utf8');
    let input = '';
    client.setTimeout(3000, () => client.destroy());
    client.on('error', () => {});
    client.on('data', (part) => {
      input += part;
      if (Buffer.byteLength(input) > request.length) {
        client.destroy();
        return;
      }
      if (input.endsWith('\n')) {
        const received = Buffer.from(input);
        if (received.length !== request.length || !timingSafeEqual(received, request)) {
          client.destroy();
          return;
        }
        client.setTimeout(0);
        const backup = lastBackup.then(() => snapshotOnline(p, db));
        lastBackup = backup.then(
          path => { client.end(JSON.stringify({ path }) + '\n'); },
          () => { client.end(JSON.stringify({ error: '备份失败，原数据库可继续使用。' }) + '\n'); },
        );
      }
    });
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(path, done);
  });
  if (fileSocket) {
    try {
      chmodSync(path, 0o600);
    } catch (error) {
      await new Promise(done => server.close(done));
      throw error;
    }
  }
  return async () => {
    await new Promise(done => server.close(done));
    await lastBackup;
  };
}
async function onlineBackup(p) {
  const request = backupRequest(p.dir);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(controlPath(p.dir));
    let reply = '';
    socket.setEncoding('utf8');
    socket.on('error', reject);
    socket.setTimeout(120000, () => socket.destroy(Error('备份等待超时。')));
    socket.on('connect', () => socket.write(request));
    socket.on('data', (part) => (reply += part));
    socket.on('end', () => {
      try {
        const result = JSON.parse(reply);
        if (result.error) throw Error(result.error);
        resolve(result.path);
      } catch (e) {
        reject(e);
      }
    });
  });
}
async function main() {
  const [mode, from, to] = process.argv.slice(2);
  if (mode === 'check') {
    console.log(JSON.stringify(checkDatabase(from ? resolve(from) : paths().database), null, 2));
    return;
  }
  if (mode === 'restore') {
    if (!from || !to) throw Error('用法：npm run restore -- <备份目录> <新数据目录>');
    console.log(restore(resolve(from), resolve(to)));
    return;
  }
  if (mode !== 'backup') throw Error('请选择 check、backup 或 restore。');
  const p = paths();
  if (!existsSync(p.database)) throw Error('还没有玩家数据库。');
  let release;
  try {
    release = lockDirectory(p.dir);
  } catch (error) {
    if (error.code !== 'PLAYER_STORE_BUSY') throw error;
    console.log(await onlineBackup(p));
    return;
  }
  try {
    const db = new DatabaseSync(p.database, { readOnly: true });
    try {
      console.log(snapshot(p, db));
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}
if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
