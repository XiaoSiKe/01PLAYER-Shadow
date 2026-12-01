import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadKey(dir) {
  const file = resolve(dir, 'keys.bin');
  if (!existsSync(file))
    writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
  const key = readFileSync(file);
  if (key.length !== 32) throw Error('服务端密钥文件损坏，请从对应备份恢复。');
  return key;
}
export function seal(key, value, scope) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(scope));
  const ciphertext = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), ciphertext]
    .map((buffer) => buffer.toString('base64'))
    .join('.');
}
export function unseal(key, value, scope) {
  const [iv, tag, data] = value.split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    'utf8',
  );
}
