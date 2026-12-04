import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fail, text } from './community-input.mjs';
import { isPublished, mediaUrl } from './player-events.mjs';
import { reconcileEventArchives } from './event-links.mjs';
import { historicalArchiveAlbums, historicalArchivePhotos, matchingArchiveEvents } from '../src/time-machine/photos.js';
import imageAssets from '../src/data/image-assets.json' with { type: 'json' };

const historicalById = new Map(historicalArchivePhotos.map(photo => [photo.id, photo]));
const archivesById = new Map(historicalArchiveAlbums.map(album => [album.id, album]));

function albumEvent(db, id) {
  const archive = archivesById.get(id);
  if (!archive) return db.events.find(event => event.id === id);
  if (!id.startsWith('history:other:')) {
    const matches = matchingArchiveEvents(archive, db.events);
    if (matches.length === 1) return matches[0];
  }
  return null;
}

function writableAlbum(db, id) {
  const event = albumEvent(db, id);
  if (!event && archivesById.has(id)) return id;
  if (!event) fail(404, '活动不存在。');
  if (!isPublished(event) || !db.albums.some(album => album.eventId === event.id))
    fail(409, '请在已发布的活动专题中添加或修改照片。');
  return event.id;
}

// Historical photos keep their archive IDs even after linking the album to a calendar event.
function albumContainsImage(db, albumId, image, exceptId) {
  const original = src => imageAssets[src]?.canonicalSrc || src;
  const source = original(image);
  const matches = photo => photo.id !== exceptId &&
    (original(photo.image) === source || original(photo.fullImage) === source) &&
    (photo.eventId === albumId || (archivesById.has(photo.eventId) && albumEvent(db, photo.eventId)?.id === albumId));
  if (db.photos.some(matches)) return true;
  const edited = new Set(db.photos.map(photo => photo.id));
  return historicalArchivePhotos.some(photo => !edited.has(photo.id) && matches(photo));
}

export function photoView(photo) {
  return { ...photo, imageUrl: photo.image };
}

export function savePhoto(db, input, id, publicRoot) {
  const saved = id ? db.photos.find(item => item.id === id) : null;
  const historical = historicalById.get(id);
  const current = saved || historical;
  if (id && !current) fail(404, '照片不存在。');
  reconcileEventArchives(db);
  const requestedId = input.eventId ?? current?.eventId;
  const targetId = writableAlbum(db, requestedId);
  const previousId = current && requestedId !== current.eventId ? writableAlbum(db, current.eventId) : targetId;
  const eventId = current && requestedId === current.eventId ? current.eventId : targetId;
  const cleanImage = mediaUrl(input.imageUrl ?? current?.image ?? '');
  if (!cleanImage) fail(400, '请选择活动照片。');
  // The community service can run separately from the site's static image host.
  if (cleanImage.startsWith('/images/') && cleanImage !== current?.image && !Object.hasOwn(imageAssets, cleanImage)
    && !existsSync(resolve(publicRoot, '.' + decodeURIComponent(cleanImage)))) fail(400, '本地照片不存在。');
  if ((!current || cleanImage !== current.image || previousId !== targetId) && albumContainsImage(db, targetId, cleanImage, id))
    fail(409, '这张照片已在本场专题中。');
  const category = input.category ?? current?.category;
  if (!['activity', 'competition', 'salon', 'team-building', 'certificate'].includes(category)) fail(400, '请选择照片分类。');
  const fullImage = cleanImage === current?.image ? current.fullImage || cleanImage : cleanImage;
  const record = { ...saved, id: current?.id || 'event-photo-' + randomUUID(), eventId, image: cleanImage, fullImage, category,
    title: text(input.title ?? current?.title,'照片标题',250),
    description: text(input.description ?? current?.description ?? '', '照片简介', 1000, false),
    credit: text(input.credit ?? current?.credit ?? '', '摄影署名',100,false),
    createdAt: current?.createdAt || new Date().toISOString() };
  if (id) record.updatedAt = new Date().toISOString();
  if (saved) {
    db.photos[db.photos.indexOf(saved)] = record;
  } else db.photos.push(record);
  return photoView(record);
}

export function historicalPhotoEdits(db) {
  return db.photos.filter(photo => historicalById.has(photo.id))
    .map(({ id, eventId, image, fullImage, title, description, category, credit }) => ({ id, image, fullImage, title, description, credit,
      ...(eventId !== historicalById.get(id).eventId && { eventId }),
      ...(category !== historicalById.get(id).category && { category }) }));
}
export function publicArchiveChanges(db) {
  const additions = db.photos.filter(photo => archivesById.has(photo.eventId) && !historicalById.has(photo.id));
  return [...historicalPhotoEdits(db), ...additions].flatMap(photo => {
    if (photo.eventId) {
      const event = albumEvent(db, photo.eventId);
      if (event && !isPublished(event)) return historicalById.has(photo.id) ? [{ id: photo.id, hidden: true }] : [];
    }
    return [photo];
  });
}
export function historicalPhotoSources(db) {
  return Object.fromEntries(publicArchiveChanges(db).flatMap(photo => {
    const original = historicalById.get(photo.id);
    if (!original || photo.hidden) return [];
    const source = photo.fullImage || photo.image;
    return [...new Set([original.image, original.fullImage])]
      .filter(path => path && path !== source)
      .map(path => [path, source]);
  }));
}
export function archivePhotoLibrary(db) {
  const edits = new Map(publicArchiveChanges(db).map(photo => [photo.id, photo]));
  return historicalArchivePhotos.filter(photo => !edits.get(photo.id)?.hidden).map(photo => {
    const edit = edits.get(photo.id);
    let src = edit?.fullImage || photo.fullImage || photo.image;
    src = imageAssets[src]?.canonicalSrc || src;
    const asset = imageAssets[src];
    return { id: photo.id, src, title: edit?.title ?? photo.title,
      width: asset?.width, height: asset?.height, variants: asset?.variants || [] };
  });
}
export function removePhoto(db, id) {
  const index = db.photos.findIndex(photo => photo.id === id);
  if (index < 0) fail(404, '照片不存在。');
  db.photos.splice(index,1);
  return { ok: true };
}
