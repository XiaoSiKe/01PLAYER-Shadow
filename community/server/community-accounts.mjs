import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { fail, positiveInteger, text } from './community-input.mjs';
import { parseAccountAvatar } from './account-avatar.mjs';
import { projectReactionsByUser, projectsByOwner, rowsById } from './community-indexes.mjs';
import { pageBounds } from './community-registrations.mjs';
import { isPublished } from './event-state.mjs';
import { playerIdentityForAccount, playerIdentityLabels } from '../src/community/account/identity.js';
import { PLAYER_BIO_MAX_LENGTH } from '../src/community/account/profile.js';

export function updateAccountProfile(user, body) {
  const profile = {
    ...user,
    name: text(body.name, '昵称', 40),
    university: text(body.university ?? '', '大学', 100, false),
    bio: text(body.bio ?? user.bio ?? '', '玩家简介', PLAYER_BIO_MAX_LENGTH, false),
  };
  if (body.avatar === '') {
    delete profile.avatar;
  } else if (body.avatar !== undefined) {
    profile.avatar = parseAccountAvatar(body.avatar);
  }
  return profile;
}

export function accountStatus(user) {
  return user.status == null || user.status === 'active' ? 'active' : 'disabled';
}

// Other processes can publish a new identity snapshot while an authorized job is running.
export function createAccountRevisionReader(dataFile) {
  let version, revisions;
  return function activeAccountRevision(id) {
    const { dev, ino, ctimeNs, mtimeNs, size } = statSync(dataFile, { bigint: true });
    const current = [dev, ino, ctimeNs, mtimeNs, size].join('/');
    if (current !== version) {
      const { users } = JSON.parse(readFileSync(dataFile, 'utf8'));
      revisions = new Map(users.filter(user => accountStatus(user) === 'active')
        .map(user => [user.id, user.accountRevision ?? 0]));
      version = current;
    }
    return revisions.get(id);
  };
}

function sessionCounts(db) {
  const counts = new Map();
  const now = Date.now();
  for (const session of db.sessions) {
    if (session.expires > now) counts.set(session.userId, (counts.get(session.userId) || 0) + 1);
  }
  return counts;
}

function accountRow(user, counts) {
  const status = accountStatus(user);
  return {
    id: user.id, name: user.name, email: user.email, role: user.role, identity: playerIdentityForAccount(user), status,
    createdAt: user.createdAt || null, lastLoginAt: user.lastLoginAt || null,
    disabledAt: status === 'disabled' ? user.disabledAt || null : null,
    activeSessions: status === 'active' ? counts.get(user.id) || 0 : 0,
  };
}

function searchText(value) {
  return value.normalize('NFKC').toLowerCase();
}

function listAccounts(db, search) {
  const q = searchText(text(search.get('q') || '', '搜索关键词', 250, false));
  const status = search.get('status') || 'all';
  if (!['all', 'active', 'disabled'].includes(status)) fail(400, '账号状态无效。');
  const role = search.get('role') || 'all';
  if (!['all', 'admin', 'player'].includes(role)) fail(400, '账号角色无效。');
  const identity = search.get('identity') || 'all';
  if (identity !== 'all' && !Object.hasOwn(playerIdentityLabels, identity)) fail(400, '玩家级别无效。');
  const pageSize = positiveInteger(search, 'pageSize', 20, 100);
  const requestedPage = positiveInteger(search, 'page', 1);
  const start = search.get('offset');
  if (start !== null && (!/^\d+$/.test(start) || !Number.isSafeInteger(Number(start)))) {
    fail(400, '分页参数无效。');
  }
  const matched = db.users.filter(user => (status === 'all' || accountStatus(user) === status) &&
    (role === 'all' || user.role === role) &&
    (identity === 'all' || playerIdentityForAccount(user) === identity) &&
    (!q || [user.name, user.email, user.id].some(field => typeof field === 'string' && searchText(field).includes(q))));
  matched.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || a.id.localeCompare(b.id));
  const total = matched.length;
  const totalPages = Math.ceil(total / pageSize);
  const page = Math.min(requestedPage, totalPages || 1);
  const offset = start === null ? (page - 1) * pageSize : Number(start);
  const counts = sessionCounts(db);
  return { items: matched.slice(offset, offset + pageSize).map(user => accountRow(user, counts)), total, page, pageSize, totalPages };
}

function accountDetail(db, user, registrations) {
  const reactions = projectReactionsByUser(db.reactions).get(user.id);
  return {
    ...accountRow(user, sessionCounts(db)),
    university: user.university || '',
    bio: user.bio || '',
    ...(user.avatar && { avatar: 'data:image/jpeg;base64,' + user.avatar.data }),
    profileRevision: profileRevision(user),
    accountRevision: user.accountRevision ?? 0,
    projectCount: projectsByOwner(db.projects).get(user.id)?.length ?? 0,
    registrationCount: registrations.countForUser(user.id),
    savedCount: reactions?.save.size ?? 0,
    likedCount: reactions?.like.size ?? 0,
    accountHistory: (user.accountHistory || []).slice(0, 30).map(({ kind, at, actorId }) => ({ kind, at, actorId })),
  };
}

function accountActivity(db, user, registrations, search) {
  const kind = search.get('kind') || 'registrations';
  if (!['registrations', 'projects', 'saved', 'liked'].includes(kind)) fail(400, '记录类型无效。');
  const requested = { page: positiveInteger(search, 'page', 1), pageSize: 12 };
  const events = rowsById(db.events);
  if (kind === 'registrations') {
    const result = registrations.pageForUser(user.id, requested);
    return { ...result, items: result.items.map(row => {
      const event = events.get(row.eventId);
      return {
        id: row.id, eventId: row.eventId, title: event?.name ?? '', status: row.status || 'approved',
        date: row.createdAt, public: Boolean(event && isPublished(event)),
      };
    }) };
  }

  const own = kind === 'projects';
  const reactions = own ? null : projectReactionsByUser(db.reactions).get(user.id);
  const matches = own ? projectsByOwner(db.projects).get(user.id) || []
    : Array.from(reactions?.[kind === 'saved' ? 'save' : 'like'] ?? []).reverse();
  const result = pageBounds(matches.length, requested);
  const offset = (result.page - 1) * result.pageSize;
  const projects = rowsById(db.projects);
  return { ...result, items: matches.slice(offset, offset + result.pageSize).map(item => {
    const project = own ? item : projects.get(item);
    return {
      id: project?.id ?? item, title: project?.name ?? '', status: project?.status ?? '',
      eventName: events.get(project?.eventId)?.name ?? '', summary: project?.summary ?? '',
      date: own ? project.createdAt : null, public: project?.status === 'approved',
    };
  }) };
}

export function revokeAccountSessions(db, id) {
  const before = db.sessions.length;
  db.sessions = db.sessions.filter(session => session.userId !== id);
  return db.sessions.length !== before;
}
export function advanceAccountRevision(user) {
  user.accountRevision = (user.accountRevision ?? 0) + 1;
}

function profileRevision(user) {
  return createHash('sha256').update(JSON.stringify([
    user.name, user.university || '', user.bio || '', user.avatar?.version || '',
  ])).digest('hex');
}

function recordAccountAction(user, kind, actorId, at = new Date().toISOString()) {
  user.accountHistory = [{ kind, at, actorId }, ...(user.accountHistory || []).slice(0, 29)];
}

function manageAccount(db, user, kind, actorId) {
  const at = new Date().toISOString();
  if (kind === 'revoke-sessions') {
    if (!revokeAccountSessions(db, user.id)) return false;
  } else {
    const status = kind === 'disable' ? 'disabled' : 'active';
    if (accountStatus(user) === status) return false;
    revokeAccountSessions(db, user.id);
    user.status = status;
    user.disabledAt = status === 'disabled' ? at : null;
  }
  recordAccountAction(user, kind, actorId, at);
  advanceAccountRevision(user);
  return true;
}

export function handleStaffAccounts({ db, registrations, staff, get, id, action, body, search, persist, send }) {
  if (staff.role !== 'operator' && staff.role !== 'owner') fail(403, '请使用运营后台账号查看官网用户。');
  if (get && !id && !action) { send(listAccounts(db, search)); return true; }
  if (!get && id === 'bulk-delete' && !action) {
    if (staff.role !== 'owner') fail(403, '仅头号玩家可以删除账号。');
    const ids = body?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.some(value => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(value)))
      fail(400, '待删除的账号无效。');
    const selected = new Set(ids);
    if (staff.id.startsWith('community:') && selected.has(staff.id.slice('community:'.length)))
      fail(400, '不能删除当前账号。');
    const users = db.users.filter(user => !selected.has(user.id));
    if (users.length !== db.users.length) {
      // Authorship and submitted registrations remain part of the activity history.
      const deletedUserIds = new Set(db.deletedUserIds || []);
      for (const user of db.users) if (selected.has(user.id)) deletedUserIds.add(user.id);
      persist({
        ...db, users, deletedUserIds: [...deletedUserIds],
        sessions: db.sessions.filter(session => !selected.has(session.userId)),
        reactions: db.reactions.filter(reaction => !selected.has(reaction.userId)),
      });
    }
    send({ ok: true });
    return true;
  }
  if (!id || (get ? Boolean(action && action !== 'activity') : !['profile', 'level', 'disable', 'restore', 'revoke-sessions'].includes(action))) {
    fail(404, '账号管理接口不存在。');
  }
  if (!get && action === 'profile' && staff.role !== 'owner') fail(403, '仅头号玩家可以编辑玩家资料。');
  if (!get && staff.role !== 'owner') fail(403, '仅头号玩家可以管理用户状态与会话。');
  const index = db.users.findIndex(item => item.id === id);
  let user = db.users[index];
  if (!user) fail(404, '用户不存在。');
  if (get && action === 'activity') { send(accountActivity(db, user, registrations, search)); return true; }
  if (!get && action === 'profile') {
    const expected = body.expectedProfileRevision;
    if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) fail(400, '玩家资料版本无效。');
    const updated = updateAccountProfile(user, body);
    const current = profileRevision(user);
    if (profileRevision(updated) !== current) {
      if (expected !== current) fail(409, '玩家资料已更新，请读取最新资料后再保存。');
      recordAccountAction(updated, 'profile', staff.id);
      db = { ...db, users: db.users.slice() };
      db.users[index] = user = updated;
      persist(db);
    }
    send(accountDetail(db, user, registrations));
    return true;
  }
  if (!get) {
    const expected = body.expectedRevision;
    if (expected !== undefined) {
      if (!Number.isSafeInteger(expected) || expected < 0) fail(400, '账号版本必须是非负整数。');
      if (expected !== (user.accountRevision ?? 0)) fail(409, '账号状态或会话已变更，请刷新用户详情，核对后再操作。');
    }
    user = structuredClone(user);
    db = { ...db, users: db.users.slice() };
    db.users[index] = user;
    if (staff.id === 'community:' + user.id &&
        (action === 'disable' || (action === 'level' && body.identity !== 'head')))
      fail(400, '不能停用当前账号或撤销自己的头号玩家权限。');
    if (action === 'level') {
      if (typeof body.identity !== 'string' || !Object.hasOwn(playerIdentityLabels, body.identity)) fail(400, '玩家级别无效。');
      if (user.identity !== body.identity) {
        user.identity = body.identity;
        recordAccountAction(user, 'level', staff.id);
        advanceAccountRevision(user);
        persist(db);
      }
    } else if (manageAccount(db, user, action, staff.id)) persist(db);
  }
  send(accountDetail(db, user, registrations));
  return true;
}
