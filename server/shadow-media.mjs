import { problem } from './domain-common.mjs';
import { seal, unseal } from './secrets.mjs';

const imageScope = (owner, seq) => JSON.stringify(['shadow-image', owner, seq]);

export function checkedMedia(input) {
  if (input === undefined) return null;
  if (!input || typeof input.name !== 'string' || input.name.length > 140) problem(400,'附件名称无效。');
  if (input.kind === 'document' && typeof input.text === 'string' && input.text.trim() && input.text.length <= 4000)
    return { kind:'document', name:input.name, text:input.text.trim() };
  if (input.kind !== 'image' || typeof input.save !== 'boolean' || typeof input.data !== 'string' ||
      input.data.length > 1400000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/u.test(input.data))
    problem(400,'请选择有效的图片或不超过 4000 字的文件选段。');
  const bytes = Buffer.from(input.data.slice(23), 'base64');
  if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 ||
      bytes.at(-2) !== 255 || bytes.at(-1) !== 217) problem(400,'图片格式无效。');
  return { kind:'image', name:input.name, save:input.save, data:input.data };
}

export function saveTurnImage(db, key, owner, seq, data) {
  db.prepare('INSERT INTO shadow_saved_images(owner_id,seq,image_cipher) VALUES(?,?,?)')
    .run(owner, seq, seal(key,data,imageScope(owner,seq)));
}

function decodeImage(key, row) {
  return { seq:row.seq, data:unseal(key,row.image_cipher,imageScope(row.owner_id,row.seq)) };
}

export function readTurnImage(db, key, owner, seq) {
  const row = db.prepare('SELECT * FROM shadow_saved_images WHERE owner_id=? AND seq=?').get(owner, Number(seq));
  if (!row) problem(404,'这张图片没有保存在对话中。');
  return decodeImage(key, row);
}

export function removeTurnImage(db, owner, seq) {
  if (!Number.isSafeInteger(seq) || seq < 1) problem(400,'图片编号无效。');
  if (!db.prepare('DELETE FROM shadow_saved_images WHERE owner_id=? AND seq=?').run(owner,seq).changes)
    problem(404,'这张图片没有保存在对话中。');
  db.prepare("UPDATE shadow_turns SET attachments=json_set(attachments,'$.media.saved',json('false')) WHERE owner_id=? AND seq=?")
    .run(owner,seq);
  return {ok:true};
}

export function exportTurnImages(db, key, owner) {
  return db.prepare('SELECT * FROM shadow_saved_images WHERE owner_id=? ORDER BY seq').all(owner).map(row => decodeImage(key,row));
}

export function verifyImageKey(db, key, sample) {
  for (const row of db.prepare('SELECT * FROM shadow_saved_images' + (sample ? ' LIMIT 1' : '')).iterate()) decodeImage(key,row);
}
