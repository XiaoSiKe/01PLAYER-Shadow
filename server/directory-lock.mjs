import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function lockDirectory(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, '.writer.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (![5, 6].includes(error.errcode)) throw error;
    throw Object.assign(Error('这份档案已由另一个本地服务打开。', { cause: error }), { code: 'PLAYER_STORE_BUSY' });
  }
  return () => db.close();
}
