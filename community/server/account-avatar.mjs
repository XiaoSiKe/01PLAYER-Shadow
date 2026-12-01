import { createHash } from 'node:crypto';
import { AVATAR_DATA_LIMIT, AVATAR_EDGE } from '../src/community/account/profile.js';
import { fail, text } from './community-input.mjs';

function isAvatarJpeg(bytes) {
  if (bytes.length < 8 || bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  for (let offset = 2; offset + 4 <= bytes.length && bytes[offset] === 0xff;) {
    const marker = bytes[offset + 1];
    const length = bytes.readUInt16BE(offset + 2);
    if (marker === 0xda || marker === 0xd9 || length < 2 || offset + 2 + length > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      return length >= 8 && bytes.readUInt16BE(offset + 5) === AVATAR_EDGE &&
        bytes.readUInt16BE(offset + 7) === AVATAR_EDGE;
    }
    offset += 2 + length;
  }
  return false;
}

export function parseAccountAvatar(value) {
  const input = text(value, '头像', AVATAR_DATA_LIMIT);
  const data = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(input)?.[1];
  const bytes = data && Buffer.from(data, 'base64');
  if (!bytes || bytes.toString('base64') !== data || !isAvatarJpeg(bytes))
    fail(400, '头像格式无效，请重新选择图片。');
  return { data, version: createHash('sha256').update(bytes).digest('hex').slice(0, 20) };
}
