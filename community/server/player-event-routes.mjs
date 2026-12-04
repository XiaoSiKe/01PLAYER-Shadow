import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { clientAddress } from './community-rate-limits.mjs';
import { photoView, savePhoto, removePhoto } from './event-photos.mjs';
import { fail, optionalPage, text } from './community-input.mjs';
import { accountStatus, handleStaffAccounts } from './community-accounts.mjs';
import { communityStaffRole } from '../src/community/account/identity.js';
import { rowsById } from './community-indexes.mjs';
import { projectFields } from './project-fields.mjs';
import { homePinKinds, homePinSlots, homePinTag, updateHomePins } from './home-pins.mjs';
import { createEvent, digest, editEvent, editRegistration, eventCard, eventView, isPublished, receiptToken, receiptView,
  registerAnonymous, registrationView, reviewRegistration, sameSecret } from './player-events.mjs';

export function staffIdentity(req, user, secret) {
  if (user?.role === 'admin') return { role: 'admin', id: user.id };
  if (!sameSecret(req.headers['x-01-staff-secret'], secret)) return null;
  const role = req.headers['x-01-staff-role'] || 'operator';
  if (!['admin', 'operator', 'owner'].includes(role)) return null;
  const id = text(req.headers['x-01-staff-id'] || role, '后台操作人', 160);
  return { role, id };
}
export function trustedStaffRequest(req, secret) {
  return sameSecret(req.headers['x-01-staff-secret'], secret) && !req.headers.origin;
}
export const isAnonymousRoute = route => route === 'registration-status' || /^events\/[A-Za-z0-9_-]+\/registrations$/.test(route);

export function initializeRegistrationState(db) {
  db.registrationSecret ||= randomBytes(32).toString('hex');
}

export function createEventRoutes({ staffSecret, secure, publicRoot, imageDirectory, registrations, admitEnrollment, checkExpectedAccount }) {
  const requestCounts = new Map();
  let nextSweep = 0;
  function throttle(req, scope) {
    const key = clientAddress(req, secure) + '/' + scope;
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [key, entry] of requestCounts) if (entry.until <= now) requestCounts.delete(key);
      nextSweep = now + 60000;
    }
    let entry = requestCounts.get(key);
    if (!entry || entry.until <= now) {
      entry = { until: now + 60000, count: 0 };
      requestCounts.set(key, entry);
    }
    if (++entry.count > 35) fail(429, '请求过于频繁，请稍后再试。');
  }
  // Keep mutations synchronous. A second request must never commit an older snapshot
  // while a provider fetch is waiting. Reads and writes use the same committed snapshot.
  return function handle({ route, req, res, db, body, user, search, persist, send }) {
    const [area, id, action, subAction, ...extra] = route.split('/');
    const get = req.method === 'GET';
    const events = db.events;
    function publicEvent(item) {
      if (!item || !isPublished(item)) fail(404, '活动不存在或尚未公开。');
      return item;
    }
    if (area === 'events' && !extra.length && !subAction) {
      if (!id && get) {
        const format = search.get('view');
        const view = format === 'card' || format === 'listing' ? eventCard : eventView;
        send(events.filter(isPublished).map(event => format === 'listing'
          ? { ...view(event, db), description: event.description } : view(event, db)));
        return true;
      }
      if (!id) return false;
      const event = rowsById(events).get(id);
      if (!get && action === 'registrations') {
        checkExpectedAccount(req, user);
        admitEnrollment(clientAddress(req, secure));
        if (!event) fail(404, '活动不存在。');
        // Permit a retry of the very same committed request after the organizer closes the event.
        const row = registrations.write(() => registerAnonymous(registrations, event, body, user?.id));
        send({ ...receiptView(row, event), receiptToken: receiptToken(db, row) });
        return true;
      }
      if (!get) return false;
      publicEvent(event);
      if (!action) { send(eventView(event, db)); return true; }
      return false;
    }
    if (route === 'registration-status' && !get) {
      const row = registrations.byId(body.id);
      const verified = row?.keyDigest && sameSecret(body.receiptToken, receiptToken(db, row));
      // A venue can have many players behind one IP. Verified receipts have
      // separate read limits. Unknown credentials share a single IP bucket.
      throttle(req, verified ? 'receipt/' + row.id : 'unknown-receipts');
      if (!verified) fail(404, '未找到该报名回执。');
      send({ ...receiptView(row, rowsById(events).get(row.eventId)), name: row.name }); return true;
    }
    if (area !== 'staff') return false;
    const staff = staffIdentity(req, user, staffSecret);
    if (!staff) fail(user ? 403 : 401, '需要运营后台权限。');
    if (!get && user?.role === 'admin') checkExpectedAccount(req,user);
    if (staff.id.startsWith('community:')) {
      const account = rowsById(db.users).get(staff.id.slice('community:'.length));
      const role = account && accountStatus(account) === 'active' && communityStaffRole(account.identity);
      if (!role || (staff.role !== role && !(role === 'owner' && staff.role === 'operator')))
        fail(403, '玩家级别或账号状态已变更，请刷新后台。');
    }
    if (extra.length) fail(404, '后台接口不存在。');
    if (id === 'users') return handleStaffAccounts({ db, registrations, staff, get, id: action, action: subAction, body, search, persist, send });
    if (id === 'home-pins' && homePinKinds.includes(action) && !subAction) {
      const next = get ? db : updateHomePins(db, action, body);
      if (next !== db) persist(next);
      send({ slots: homePinSlots(next, action) });
      return true;
    }

    if (!get && id === 'projects' && action && subAction === 'remove') {
      const project = rowsById(db.projects).get(action);
      if (!project) fail(404, '作品不存在。');
      if (!project.createdByStaff && staff.role !== 'owner') fail(403, '仅头号玩家可以修改玩家记录。');
      checkProjectRevision(project, body);
      persist({ ...db, projects: db.projects.filter(row => row.id !== action),
        reactions: db.reactions.filter(row => row.projectId !== action),
        recruitments: db.recruitments.filter(row => row.projectId !== action) });
      send({ id: action });
      return true;
    }

    if (action && subAction === 'edit' && (id === 'registrations' || id === 'projects')) {
      if (staff.role !== 'owner') fail(403, '仅头号玩家可以修改玩家记录。');
      const revision = row => digest(JSON.stringify(row));
      function checkRevision(row) {
        if (body.expectedRevision !== revision(row)) fail(409, '记录已更新，请重新打开后再保存。');
      }
      if (id === 'registrations') {
        function read() {
          const row = registrations.byId(action);
          if (!row) fail(404, '报名不存在。');
          return row;
        }
        const row = get ? read() : registrations.write(() => {
          const current = read();
          checkRevision(current);
          if (editRegistration(current, body, registrations)) registrations.update(current);
          return current;
        });
        send({ ...registrationView(row), accountId: row.userId ?? null, eventName: rowsById(events).get(row.eventId)?.name,
          revision: revision(row) });
      } else {
        const project = rowsById(db.projects).get(action);
        if (!project) fail(404, '作品不存在。');
        let record = project;
        if (!get) {
          checkRevision(project);
          const input = { ...project, ...body, externalSource: '', recruitment: null };
          const { recruitment, eventId, externalSource, ...fields } = projectFields(input, project.eventId ?? null, imageDirectory, project);
          if (!project.showcaseImages && !fields.showcaseImages.length) delete fields.showcaseImages;
          record = { ...project, ...fields };
          if (!isDeepStrictEqual(project, record)) persist({ ...db, projects: db.projects.map(row => row.id === project.id ? record : row) });
        }
        send({ ...record, accountId: record.ownerId, eventName: rowsById(events).get(record.eventId)?.name,
          revision: revision(record) });
      }
      return true;
    }

    if (get) {
      if (route === 'staff/work-queue') {
        let unpublished = 0;
        for (const event of events) {
          if (event.publicationStatus === 'draft' || event.draft) unpublished++;
        }
        const projects = db.projects.reduce((count, project) => count + (project.status === 'pending' ? 1 : 0), 0);
        send({ events: unpublished, registrations: registrations.countStatus('pending'), projects });
        return true;
      }
      if (route === 'staff/events') {
        if (search.get('view') === 'roster') {
          // Older registrations may need the event's question labels to display their answers.
          send(events.map(event => ({
            id: event.id,
            name: event.draft?.name ?? event.name,
            formFields: (event.draft?.formFields ?? event.formFields ?? []).map(({ id, label }) => ({ id, label })),
          })));
        } else if (search.get('view') === 'albums') {
          const existing = new Set(db.albums.map(album => album.eventId));
          send(events.filter(event => existing.has(event.id) || isPublished(event)).map(event => ({
            id: event.id, name: event.name, category: event.category, type: event.type,
            historicalEventId: event.historicalEventId, publicationStatus: event.publicationStatus || 'published', hasAlbum: true,
          })));
        } else if (search.get('view') === 'editor') {
          send({ events: events.map(event => eventView(event, db, true)), series: db.eventSeries });
        } else {
          send(events.map(event => eventView(event, db, true)));
        }
        return true;
      }
      if (id === 'events' && action && !subAction) {
        const event = rowsById(events).get(action);
        if (!event) fail(404, '活动不存在。');
        send(eventView(event, db, true)); return true;
      }
      if (id === 'registrations' && action && !subAction && search.get('view') === 'review') {
        const row=registrations.byId(action);
        if (!row) fail(404,'报名不存在。');
        const event=rowsById(events).get(row.eventId);
        const fields=new Map((row.formFields ?? event?.formFields ?? []).map(field=>[field.id,field.label]));
        send({ id:row.id,name:row.name,eventName:event?.name || '历史活动',status:row.status || 'approved',
          createdAt:row.createdAt,note:row.note,reviewRevision:digest(JSON.stringify(row)),
          answers:Object.entries(row.answers ?? {}).map(([id,value])=>({label:fields.get(id) || id,value})) });
        return true;
      }
      if (route === 'staff/registrations') {
        const eventId = search.get('event'), status = search.get('status');
        if (search.get('view')==='review') {
          const page=registrations.page(eventId,status,optionalPage(search) || {page:1,pageSize:20});
          send({...page,items:page.items.map(row=>({id:row.id,name:row.name,createdAt:row.createdAt,
            status:row.status || 'approved',eventName:rowsById(events).get(row.eventId)?.name || '历史活动'}))});
          return true;
        }
        const accounts = rowsById(db.users);
        const view = row => ({ ...registrationView(row), accountId: accounts.has(row.userId) ? row.userId : null });
        const requested = optionalPage(search);
        if (requested) {
          const result = registrations.page(eventId, status, requested, search.get('summary') === '1');
          send({ ...result, items: result.items.map(view) });
        } else send(registrations.list(eventId, status).map(view));
        return true;
      }
      if (route === 'staff/photos') {
        const eventId = search.get('event');
        send(db.photos.filter(photo => !eventId || photo.eventId === eventId).map(photoView)); return true;
      }
      if (route === 'staff/projects') {
        const status = search.get('status');
        const accountIds = new Set(db.users.map(account => account.id));
        send(db.projects.filter(project => !status || project.status === status)
          .map(project => ({ ...project, ...homePinTag(db, 'projects', project.id),reviewRevision:digest(JSON.stringify(project)),
            accountId: accountIds.has(project.ownerId) ? project.ownerId : null }))); return true;
      }
      fail(404, '后台接口不存在。');
    }

    if (id === 'registrations' && action && subAction === 'review') {
      const record = registrations.write(() => {
        const row = registrations.byId(action);
        if (!row) fail(404, '报名不存在。');
        if (body.reviewRevision !== undefined && body.reviewRevision !== digest(JSON.stringify(row)))
          fail(409,'报名内容或状态已变化，请重新核对。');
        if (reviewRegistration(row, body, staff.id)) registrations.update(row);
        return row;
      });
      send(search.get('view')==='review' ? {id:record.id,status:record.status} : registrationView(record));
      return true;
    }
    if (!['events', 'photos', 'projects'].includes(id)) fail(404, '后台接口不存在。');
    db = { ...db, [id]: structuredClone(db[id]) };
    let result, changedEvent;
    if (route === 'staff/events') {
      const { event, created } = createEvent(db, body);
      if (!created) { send(eventView(event, db, true)); return true; }
      changedEvent = event;
    } else if (id === 'events' && action && (!subAction || ['publish', 'archive'].includes(subAction))) {
      const event = db.events.find(item => item.id === action);
      if (!event) fail(404, '活动不存在。');
      changedEvent = editEvent(event, body, subAction, db.eventSeries);
    } else if (id === 'photos' && !subAction) {
      result = savePhoto(db, body, action, publicRoot);
    } else if (id === 'photos' && action && subAction === 'remove') {
      result = removePhoto(db, action);
    } else if (id === 'projects' && !subAction) {
      const { project, changed } = saveStaffProject(db, body, action, staff.id, imageDirectory);
      result = { ...project, reviewRevision: digest(JSON.stringify(project)) };
      if (!changed) { send(result); return true; }
    } else if (id === 'projects' && action && subAction === 'review') {
      const project = db.projects.find(item => item.id === action);
      if (!project) fail(404, '项目不存在。');
      result = reviewProject(project, body, staff.id, db);
    } else fail(404, '后台接口不存在。');
    persist(db);
    send(changedEvent ? eventView(changedEvent, db, true) : result);
    return true;
  };
}

function checkProjectRevision(project, body) {
  if (body.expectedRevision !== digest(JSON.stringify(project))) fail(409, '记录已更新，请重新打开后再保存。');
}

function saveStaffProject(db, body, existingId, staffId, imageDirectory) {
  const id = existingId || body.id;
  if (!existingId && (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))) fail(400, '作品编号无效。');
  const project = db.projects.find(item => item.id === id);
  if (existingId && !project?.createdByStaff) fail(404, '找不到这条后台创建的作品。');
  if (existingId) checkProjectRevision(project, body);
  const eventId = body.eventId || null;
  if (eventId && eventId !== project?.eventId && !db.events.some(event => event.id === eventId && isPublished(event))) {
    fail(404, '关联的活动不存在或尚未发布。');
  }
  const ownerId = text(body.ownerId, '用户', 120);
  const owner = db.users.find(user => user.id === ownerId);
  if (!owner) fail(400, '所选用户不存在，请重新选择用户。');
  const data = { ...projectFields({ ...body, recruitment: existingId ? project.recruitment : body.recruitment }, eventId, imageDirectory, existingId ? project : undefined), ownerId: owner.id, author: owner.name };
  if (project) {
    const unchanged = Object.entries(data).every(([key, value]) => isDeepStrictEqual(project[key], value));
    if (!existingId) {
      if (project.createdByStaff === staffId && unchanged) return { project, changed: false };
      fail(409, '作品已有更新，请重新打开列表。');
    }
    if (project.status === 'returned') {
      Object.assign(project, { status: 'approved', reviewNote: '', reviewedAt: new Date().toISOString(), reviewedBy: staffId });
    } else if (unchanged) return { project, changed: false };
    Object.assign(project, data);
    return { project, changed: true };
  }
  const created = {
    ...data, id, createdByStaff: staffId, status: 'approved', reviewNote: '',
    example: db.demo, createdAt: new Date().toISOString(),
  };
  db.projects.unshift(created);
  return { project: created, changed: true };
}

export function reviewProject(project, body, actorId, db) {
  if (body.reviewRevision !== undefined && body.reviewRevision !== digest(JSON.stringify(project))) fail(409,'作品内容或状态已变化，请重新核对。');
  if (project.status !== 'pending') fail(409, '该项目已处理，请刷新列表。');
  if (!['approved', 'returned'].includes(body.status)) fail(400, '请选择审核结果。');
  if (body.status === 'approved' && project.createdByStaff && !db.users.some(user => user.id === project.ownerId))
    fail(400, '作品必须关联用户账号，请退回并选择用户后重新提交。');
  project.reviewNote = body.status === 'returned' ? text(body.note, '修改建议', 1500) : '';
  project.status = body.status; project.reviewedBy = actorId; project.reviewedAt = new Date().toISOString();
  return project;
}
