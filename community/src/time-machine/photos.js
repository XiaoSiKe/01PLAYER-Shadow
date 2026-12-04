import { activityPhotos } from '../data/activity-photos.js';
import { competitionItems } from '../data/competition.js';
import { sharedBusinessPhotos } from './shared-business-photos.js';
import { eventDisplayCategory } from '../../server/event-categories.mjs';
// Reuse verified local assets and captions; do not invent event dates.
const archiveActivities = [...new Map([...activityPhotos, ...sharedBusinessPhotos].map(photo => [photo.id, photo])).values()];
const siteActivityPhotos = archiveActivities.map(item => ({ ...item, category: 'activity', image: item.src, fullImage: item.fullImage || item.src, aspectRatio: item.width / item.height }));

export const historicalTimeMachineAlbums = [
  { eventId: 'history:kaiwu', playerEventId: 'archive-kaiwu-20261107', category: 'competition', name: '开物·福州高校黑客松',
    photos: siteActivityPhotos.filter(photo => photo.title === '开物·福州高校黑客松' && photo.organization?.startsWith('零一黑客松｜')) },
  { eventId: 'history:first-team-dinner', playerEventId: 'archive-first-team-dinner', category: 'team-building', name: '「零一」首次聚餐耍起',
    photos: siteActivityPhotos.filter(photo => photo.organization === '日常活动｜「零一」首次“聚餐耍起”') },
  ...[...new Set(siteActivityPhotos.filter(photo => photo.organization?.startsWith('零一团建｜')).map(photo => photo.organization))].map(organization => ({
    eventId: 'history:team:' + organization.slice('零一团建｜'.length), category: 'team-building', name: organization.slice('零一团建｜'.length),
    photos: siteActivityPhotos.filter(photo => photo.organization === organization),
  })),
  ...[
    ['business-review', 'archive-ai-review-01', 'AI 商业锐评会', 'AI 锐评会第1期'],
    ['research-review', 'archive-ai-review-02', 'AI 科研锐评会', 'AI 锐评会第2期'],
    ['first-ai-salon', 'archive-first-ai-salon', '梦开始的地方'],
    ['campus-club-fair', 'archive-campus-club-fair', '福州大学社团巡礼'],
  ].map(([id, playerEventId, name, episode]) => ({
    eventId: 'history:' + id, playerEventId, category: 'salon', name: episode || name,
    ...(episode && { series: 'AI 锐评会', originalName: name }),
    photos: siteActivityPhotos.filter(photo => photo.organization === `零一沙龙｜${name}`),
  })),
].filter(album => album.photos.length).map(album => ({ ...album, historical: true }));

export const timeMachinePhotos = [
  ...siteActivityPhotos,
  ...competitionItems.filter(item => item.kind === 'photo').map(item => ({ ...item, category: 'competition', organization: '比赛现场' })),
];

export const historicalPhotoId = photo => 'history-photo-' + photo.id;
const assignedPhotos = new Set(historicalTimeMachineAlbums.flatMap(album => album.photos.map(historicalPhotoId)));
export const historicalArchiveAlbums = [
  ...historicalTimeMachineAlbums,
  ...['activity', 'competition'].map(category => ({
    eventId: 'history:other:' + category, category,
    name: category === 'competition' ? '比赛现场' : '历史影像',
    photos: timeMachinePhotos.filter(photo => photo.category === category && !assignedPhotos.has(historicalPhotoId(photo))),
  })).filter(album => album.photos.length),
].map(album => ({ ...album, id: album.eventId, historical: true }));
export const historicalArchivePhotos = historicalArchiveAlbums.flatMap(album => album.photos.map(photo => ({
  ...photo, id: historicalPhotoId(photo), eventId: album.id, imageUrl: photo.image,
})));
const originalPhotos = new Map(timeMachinePhotos.map(photo => [photo.id, photo]));

const titleKey = title => title.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

export function matchingArchiveEvents(archive, events) {
  const identified = events.filter(event => event.historicalEventId === archive.eventId ||
    (archive.playerEventId && (event.eventId || event.id) === archive.playerEventId));
  if (identified.length) return identified;
  const names = [archive.name, archive.originalName].filter(Boolean).map(titleKey);
  return events.filter(event => eventDisplayCategory(event) === archive.category
    && names.includes(titleKey(event.name)));
}

export function combineArchiveAlbums(published, historical = historicalArchiveAlbums, changes = []) {
  const linked = new Map();
  for (const archive of historical) {
    if (archive.eventId.startsWith('history:other:')) continue;
    const matches = matchingArchiveEvents(archive, published);
    if (matches.length === 1 && !linked.has(matches[0].eventId)) linked.set(matches[0].eventId, archive);
  }
  const absorbed = new Set(linked.values());
  const albums = [
    ...published.map(album => {
      const archive = linked.get(album.eventId);
      return archive ? {
        ...album,
        category: archive.category === 'team-building' ? archive.category : album.category,
        historicalEventId: archive.eventId,
        originalName: archive.originalName || archive.name,
        series: album.series ?? archive.series,
        photos: [...archive.photos, ...album.photos],
      } : album;
    }),
    ...historical.filter(album => !absorbed.has(album)),
  ];
  if (!changes.length) return albums;

  const edited = new Map(changes.map(photo => [photo.id, photo]));
  const photosByAlbum = new Map(albums.map(album => [album.eventId, []]));
  for (const album of albums) {
    if (album.historicalEventId) photosByAlbum.set(album.historicalEventId, photosByAlbum.get(album.eventId));
  }
  const applied = new Set();
  for (const album of albums) {
    for (const photo of album.photos) {
      const change = edited.get(historicalPhotoId(photo));
      if (change) {
        applied.add(change.id);
        if (change.hidden) continue;
        const merged = { ...photo, ...change, id: photo.id };
        if (change.fullImage && change.fullImage !== (photo.fullImage || photo.image)) {
          delete merged.width;
          delete merged.height;
          delete merged.aspectRatio;
          delete merged.fullAspectRatio;
        }
        photosByAlbum.get(change.eventId || album.eventId)?.push(merged);
      } else if (!edited.has(photo.id)) {
        photosByAlbum.get(album.eventId).push(photo);
      }
    }
  }
  // Standalone archive uploads have no player event row to carry them.
  for (const photo of changes) {
    if (!applied.has(photo.id) && !photo.hidden) photosByAlbum.get(photo.eventId)?.push(photo);
  }
  return albums.map(album => ({ ...album, photos: photosByAlbum.get(album.eventId) }));
}

export function archivePhotoCaption(photo, album) {
  const original = originalPhotos.get(photo.id);
  if (original && photo.title !== original.title) return photo.title;
  if (photo.id === 'activity-15' && photo.organization === '零一黑客松｜社长「零一扬」演讲') return '社长零一扬上台演讲';
  if (photo.src && album && [album.name, album.originalName].includes(photo.title)) {
    return photo.organization?.split('｜')[1] || photo.alt || '';
  }
  return photo.title;
}
