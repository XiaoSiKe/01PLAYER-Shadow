import { displayName, pairMatch, parseCursor } from './social-query.mjs';
import { postReaction } from './social-reactions.mjs';
import { choice, id, now, problem, string } from './domain-common.mjs';
import { headwear, outfits } from '../shared/wardrobe.js';
import { friendSearchProof, validFriendSearch, socialSiteSettings } from './social-privacy.mjs';
import { reportSocialContent } from './social-reports.mjs';
import { checkSocialSubmission, safeSocialField, safeSocialName } from './social-moderation.mjs';

export const socialActions = new Set([
  'square.publish', 'square.withdraw', 'square.like', 'square.comment', 'square.report',
  'relationship.request', 'relationship.respond', 'relationship.remove',
  'shared.create', 'shared.respond', 'shared.advance', 'shared.link', 'shared.unlink', 'shared.revoke',
  'share.offer', 'share.respond', 'share.revoke', 'share.ai-consent',
]);

function relationship(db, owner, peer, kind) {
  return db
    .prepare(`SELECT id,status FROM relationships WHERE ${pairMatch} AND kind=$kind`)
    .get({ owner, peer, kind });
}
function friend(db, owner, peer) {
  const row = relationship(db, owner, peer, 'friend');
  return row?.status === 'accepted' ? row : null;
}
function peerId(db, owner, b) {
  const peer = string(b.playerId, '玩家编号', 100, true);
  if (peer === owner) problem(400, '请选择另一位玩家。');
  if (!db.prepare('SELECT 1 FROM players WHERE id=?').get(peer))
    problem(404, '这位玩家还没有建立档案。');
  return peer;
}
function pairItem(db, owner, table, key) {
  const row = db
    .prepare('SELECT * FROM ' + table + ' WHERE id=? AND (requester=? OR recipient=?)')
    .get(string(key, '编号', 100, true), owner, owner);
  if (!row) problem(404, '没有找到这项共享。');
  return row;
}
function acceptance(row, owner, value) {
  if (row.recipient !== owner || row.status !== 'pending') problem(409, '邀请已处理或不属于你。');
  if (typeof value !== 'boolean') problem(400, '请明确接受或拒绝。');
}
function visibleActivity(db, owner, activityId) {
  const activity = db
    .prepare(
      'SELECT id FROM activities WHERE owner_id=? AND id=? AND deleted_at IS NULL AND merged_into IS NULL',
    )
    .get(owner, string(activityId, '活动编号', 100, true));
  if (!activity) problem(404, '没有找到可关联的活动。');
  return activity.id;
}
function acceptedGoal(db, owner, goalId) {
  const row = pairItem(db, owner, 'shared_items', goalId);
  if (row.kind !== 'goal' || row.status !== 'accepted')
    problem(409, '只能关联双方已确认的共同目标。');
  return row;
}
export function linkSharedActivity(db, owner, goalId, activityId) {
  const goal = acceptedGoal(db, owner, goalId),
    key = visibleActivity(db, owner, activityId);
  db.prepare(
    'INSERT INTO shared_contributions(goal_id,owner_id,activity_id,created_at) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',
  ).run(goal.id, owner, key, now());
  return { id: goal.id };
}
export function socialAction(db, owner, a, b) {
  if (a === 'square.publish') {
    if (typeof b.text !== 'string' || b.text.includes('\0')) problem(400, '请写下有效的动态文字。');
    const body = string(b.text, '动态文字', 500, true);
    const audience = b.audience === undefined ? 'square' : choice(b.audience, ['square', 'friends'], '发布范围');
    checkSocialSubmission(db, owner, 'post', body);
    const key = id();
    db.prepare('INSERT INTO square_posts(id,owner_id,body,created_at,audience) VALUES(?,?,?,?,?)')
      .run(key, owner, body, now(), audience);
    return { id: key };
  }
  if (a === 'square.report') return reportSocialContent(db, owner, b);
  if (a === 'square.like' || a === 'square.comment') return postReaction(db, owner, a, b);
  if (a === 'square.withdraw') {
    const key = string(b.id, '动态编号', 100, true);
    const { changes } = db.prepare('DELETE FROM square_posts WHERE id=? AND owner_id=?').run(key, owner);
    if (!changes) problem(404, '这条动态已撤回，或不属于你。');
    return { id: key };
  }
  if (a === 'relationship.request') {
    const peer = peerId(db, owner, b),
      kind = choice(b.kind || 'friend', ['friend', 'partner'], '关系类型');
    if (kind === 'partner' && !friend(db, owner, peer))
      problem(409, '先互加好友，再邀请建立关系。');
    const old = relationship(db, owner, peer, kind);
    if (old) return { id: old.id };
    if (kind === 'friend') {
      const prefs = db.prepare("SELECT json_extract(preferences,'$.allowSquareRequests') AS allowed FROM player_settings WHERE owner_id=?").get(peer);
      if ((!socialSiteSettings(db).allowSquareRequests || prefs?.allowed === 0) && !validFriendSearch(db, owner, peer, b.searchProof))
        problem(403, '广场好友申请已关闭。可在「好友」中搜索对方，再发送邀请。');
    }
    const key = id();
    db.prepare("INSERT INTO relationships VALUES (?,?,?,?,'pending',?)").run(
      key,
      owner,
      peer,
      kind,
      now(),
    );
    return { id: key };
  }
  if (a === 'relationship.respond' || a === 'relationship.remove') {
    const row = pairItem(db, owner, 'relationships', b.id);
    if (a === 'relationship.respond') {
      acceptance(row, owner, b.accept);
      if (b.accept) {
        db.prepare("UPDATE relationships SET status='accepted' WHERE id=?").run(row.id);
        return { id: row.id };
      }
    }
    if (row.kind === 'friend')
      db.prepare(`DELETE FROM relationships WHERE kind='partner' AND ${pairMatch}`).run({
        owner: row.requester,
        peer: row.recipient,
      });
    db.prepare('DELETE FROM relationships WHERE id=?').run(row.id);
    return { id: row.id };
  }
  if (a === 'shared.create' || a === 'share.offer') {
    const peer = peerId(db, owner, b),
      relation = friend(db, owner, peer);
    if (!relation) problem(409, '只能邀请已确认的好友。');
    const kind =
      a === 'shared.create'
        ? 'goal'
        : choice(b.kind, ['availability', 'walk', 'anniversary'], '共享类型');
    const title = string(b.title, '共享内容', 500, true),
      key = id(),
      stamp = now();
    db.prepare(
      "INSERT INTO shared_items(id,requester,recipient,friendship_id,kind,title,status,created_at,updated_at) VALUES(?,?,?,?,?,?,'pending',?,?)",
    ).run(key, owner, peer, relation.id, kind, title, stamp, stamp);
    return { id: key };
  }
  if (a === 'share.ai-consent') {
    const item = pairItem(db, owner, 'shared_items', b.id);
    if (typeof b.allow !== 'boolean') problem(400, '请明确选择是否允许本项用于外部模型分析。');
    if (item.status !== 'accepted') problem(409, '双方确认共享这件事后才能授予分析权限。');
    if (b.allow) {
      db.prepare(
        'INSERT INTO shared_ai_consents(item_id,owner_id,revision,granted_at) VALUES(?,?,?,?) ON CONFLICT(item_id,owner_id) DO NOTHING',
      ).run(item.id, owner, id(), now());
    } else
      db.prepare('DELETE FROM shared_ai_consents WHERE item_id=? AND owner_id=?').run(
        item.id,
        owner,
      );
    return { id: item.id };
  }
  if (a === 'shared.link') return linkSharedActivity(db, owner, b.id, b.activityId);
  if (a === 'shared.unlink') {
    const goal = acceptedGoal(db, owner, b.id),
      key = visibleActivity(db, owner, b.activityId);
    db.prepare(
      `DELETE FROM shared_contributions WHERE goal_id=? AND owner_id=? AND activity_id IN
      (SELECT id FROM activities WHERE owner_id=? AND (id=? OR merged_into=?))`,
    ).run(goal.id, owner, owner, key, key);
    return { id: goal.id };
  }
  const row = pairItem(db, owner, 'shared_items', b.id);
  if (
    (a.startsWith('shared.') && row.kind !== 'goal') ||
    (a.startsWith('share.') && row.kind === 'goal' && a !== 'share.revoke')
  )
    problem(404, '没有找到这项共享。');
  if (a === 'shared.respond' || a === 'share.respond') {
    acceptance(row, owner, b.accept);
    if (!b.accept) db.prepare('DELETE FROM shared_items WHERE id=?').run(row.id);
    else
      db.prepare("UPDATE shared_items SET status='accepted',updated_at=? WHERE id=?").run(
        now(),
        row.id,
      );
  } else if (a === 'shared.advance') {
    if (row.status !== 'accepted') problem(409, '双方接受后才能推进共同目标。');
    db.prepare('UPDATE shared_items SET progress=progress+1,updated_at=? WHERE id=?').run(
      now(),
      row.id,
    );
  } else if (a === 'share.revoke' || a === 'shared.revoke') {
    db.prepare('DELETE FROM shared_items WHERE id=?').run(row.id);
  } else problem(404, '没有这个关系操作。');
  return { id: row.id };
}
function socialRows(db, owner, table, kind, limit, after, playerId, status) {
  const extras =
    table === 'shared_items'
      ? `,s.title,s.updated_at AS updatedAt,
    COALESCE((SELECT g.progress FROM accepted_goal_progress g WHERE g.id=s.id),s.progress) AS progress,
    EXISTS(SELECT 1 FROM shared_ai_consents consent WHERE consent.item_id=s.id AND consent.owner_id=$owner) AS aiMyConsent,
    EXISTS(SELECT 1 FROM shared_ai_authorized allowed WHERE allowed.id=s.id) AS aiMutualConsent`
      : '';
  const avatar =
    table === 'relationships'
      ? `,ps.avatar AS appearance, CASE WHEN s.status='accepted'
    AND json_extract(ps.avatar,'$.color') GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'
    THEN json_extract(ps.avatar,'$.color') END AS playerAvatarColor`
      : '';
  const joinAvatar =
    table === 'relationships' ? ' LEFT JOIN player_settings ps ON ps.owner_id=p.id' : '';
  const predicate =
    kind === 'goal' ? " AND s.kind='goal'" : kind === 'other' ? " AND s.kind<>'goal'" : '';
  const offset = after
    ? ' AND s.created_at<=$created AND (s.created_at<$created OR s.id>$id)'
    : '';
  const stateFilter = status ? ' AND s.status=$status' : '';
  const args = {
    owner,
    ...(playerId ? { playerId } : {}),
    ...(status ? { status } : {}),
    ...(after ? { created: after[0], id: after[1] } : {}),
    ...(limit ? { limit } : {}),
  };
  // Bound the expensive progress/consent joins to the selected page. Each
  // directional branch can locate this player's rows using its existing index.
  const rows = db
    .prepare(
      `
    WITH page AS MATERIALIZED (
      SELECT s.* FROM ${table} s WHERE s.requester=$owner${playerId ? ' AND s.recipient=$playerId' : ''}${predicate}${stateFilter}${offset}
      UNION ALL
      SELECT s.* FROM ${table} s WHERE s.recipient=$owner${playerId ? ' AND s.requester=$playerId' : ''}${predicate}${stateFilter}${offset}
      ORDER BY created_at DESC,id ASC${limit ? ' LIMIT $limit' : ''}
    )
    SELECT s.id,s.kind,s.status,s.created_at AS createdAt,
      CASE WHEN s.requester=$owner THEN 'outgoing' ELSE 'incoming' END AS direction,
      p.id AS playerId,p.name AS playerName${extras}${avatar}
    FROM page s JOIN players p ON p.id=CASE WHEN s.requester=$owner THEN s.recipient ELSE s.requester END${joinAvatar}
    ORDER BY s.created_at DESC,s.id
    `,
    )
    .all(args);
  if (table === 'relationships')
    return rows.map(({ appearance, ...row }) => ({ ...row, playerName: safeSocialName(row.playerName), playerAvatar: displayAvatar(appearance) }));
  return rows.map(row => ({
    ...row, playerName: safeSocialName(row.playerName), aiMyConsent: !!row.aiMyConsent, aiMutualConsent: !!row.aiMutualConsent,
  }));
}

export function socialView(db, owner, table, full = false, kind) {
  return socialRows(db, owner, table, kind, full ? null : 60);
}

const sections = new Map([
  ['relationships', ['relationships', null]],
  ['sharedGoals', ['shared_items', 'goal']],
  ['shares', ['shared_items', 'other']],
]);

// Recent signed-in activity is transient; multiple tabs and devices count as one player.
export function createPlayerPresence(clock = () => performance.now()) {
  const lastSeen = new Map();
  const recent = 120_000;
  function expire(now) {
    for (const [id, stamp] of lastSeen) {
      if (now - stamp < recent) break;
      lastSeen.delete(id);
    }
  }
  return {
    touch(id) {
      const now = clock();
      expire(now);
      lastSeen.delete(id);
      lastSeen.set(id, now);
    },
    count() {
      expire(clock());
      return lastSeen.size;
    },
  };
}

export function squarePopulation(db) {
  return db.prepare('SELECT count(*) AS playerCount FROM players').get();
}

// Project academic fields for this viewer before they cross the account boundary.
function academicColumn(field) {
  return `CASE WHEN json_type(ps.preferences,'$.${field}')='text' AND
    (p.id=$owner OR json_extract(ps.preferences,'$.${field}Visibility')='players'
      OR (f.status='accepted' AND json_extract(ps.preferences,'$.${field}Visibility')='friends'))
    THEN json_extract(ps.preferences,'$.${field}') ELSE '' END AS ${field}`;
}
const socialIdentity = `SELECT p.id, ${displayName} AS name, ps.avatar AS appearance, ${academicColumn('school')}, ${academicColumn('major')},
  ((SELECT allow_square_requests FROM social_site_settings WHERE singleton=1) AND
    coalesce(json_extract(ps.preferences,'$.allowSquareRequests'),1)) AS allowSquareRequests,
  f.id AS relationshipId,
  CASE WHEN p.id=$owner THEN 'self' WHEN f.status='accepted' THEN 'friend'
    WHEN f.requester=$owner THEN 'outgoing' WHEN f.recipient=$owner THEN 'incoming' ELSE 'none' END AS relationship`;
const identityJoins = `FROM players p LEFT JOIN player_settings ps ON ps.owner_id=p.id
  LEFT JOIN relationships f ON f.kind='friend' AND ${pairMatch.replaceAll('$peer','p.id')}`;

function displayAvatar(appearance) {
  const source = JSON.parse(appearance || '{}') || {};
  const avatar = {};
  for (const key of ['color','skin','hair']) {
    if (typeof source[key] === 'string' && /^#[0-9a-f]{6}$/i.test(source[key])) avatar[key] = source[key];
  }
  if (['short','long','crop'].includes(source.hairstyle)) avatar.hairstyle = source.hairstyle;
  if (typeof source.outfit === 'string' && Object.hasOwn(outfits, source.outfit)) avatar.outfit = source.outfit;
  if (typeof source.headwear === 'string' && Object.hasOwn(headwear, source.headwear)) avatar.headwear = source.headwear;
  return avatar;
}

function playerCard({ appearance, ...row }) {
  return { ...row, name: safeSocialName(row.name), school: safeSocialField(row.school), major: safeSocialField(row.major),
    ...('bio' in row && { bio: safeSocialField(row.bio) }), allowSquareRequests: !!row.allowSquareRequests, avatar: displayAvatar(appearance) };
}

export function searchPlayers(db, owner, query) {
  const term = string(query, '玩家昵称或编号', 100);
  if (!term) return { rows: [] };
  const lookup = socialIdentity + ' ' + identityJoins;
  const exact = db.prepare(lookup + ' WHERE p.id=$term').get({ owner, term });
  const rows = exact ? [exact] : db.prepare(`${lookup}
    WHERE instr(lower(p.name),lower($term)) OR instr(lower(${displayName}),lower($term))
    ORDER BY ${displayName}=$term COLLATE NOCASE DESC, name COLLATE NOCASE, p.id LIMIT 20`
  ).all({ owner, term });
  return { rows: rows.map(row => ({
    ...playerCard(row), ...(row.relationship === 'none' && !row.allowSquareRequests && { searchProof: friendSearchProof(db, owner, row.id) }),
  })) };
}

function postPage(db, owner, cursor, { audience, author }) {
  const scope = author ? JSON.stringify(['profile',owner,author])
    : audience === 'friends' ? JSON.stringify(['friends',owner]) : 'square';
  const after = parseCursor(cursor, scope, '动态');
  const args = { owner, ...(author && { author }), ...(after && { stamp: after[0], id: after[1] }) };
  const offset = after ? ' AND s.created_at <= $stamp AND (s.created_at < $stamp OR s.id > $id)' : '';
  let select;
  if (author) {
    // Seek both audiences independently. For a stranger the second author key
    // is NULL, so even a profile with years of private posts can open directly.
    select = `SELECT s.* FROM square_posts s WHERE s.owner_id=$author AND s.audience='square'${offset}
      UNION ALL SELECT s.* FROM square_posts s WHERE s.audience='friends' AND s.owner_id=(
        CASE WHEN $author=$owner OR EXISTS (SELECT 1 FROM relationships
          WHERE kind='friend' AND status='accepted' AND ${pairMatch.replaceAll('$peer','$author')})
        THEN $author END)${offset}`;
  } else if (audience === 'friends') {
    select = `SELECT s.* FROM square_posts s INDEXED BY square_author WHERE s.audience='friends'
      AND s.owner_id IN (SELECT $owner
        UNION ALL SELECT recipient FROM relationships WHERE requester=$owner AND kind='friend' AND status='accepted'
        UNION ALL SELECT requester FROM relationships WHERE recipient=$owner AND kind='friend' AND status='accepted')${offset}`;
  } else {
    select = `SELECT s.* FROM square_posts s WHERE s.audience='square'${offset}`;
  }
  const rows = db.prepare(`
    WITH page AS MATERIALIZED (${select} ORDER BY created_at DESC,id LIMIT 21)
    SELECT s.id, s.body AS text, s.created_at AS createdAt, s.owner_id = $owner AS mine,
      s.owner_id AS authorId, s.audience, s.like_count AS likeCount, s.comment_count AS commentCount,
      EXISTS (SELECT 1 FROM square_likes l WHERE l.post_id=s.id AND l.owner_id=$owner) AS liked,
      ${displayName} AS authorName, ps.avatar AS appearance
    FROM page s JOIN players p ON p.id=s.owner_id LEFT JOIN player_settings ps ON ps.owner_id=s.owner_id
    ORDER BY s.created_at DESC,s.id
  `).all(args);
  const more = rows.length > 20;
  if (more) rows.pop();
  const last = rows.at(-1);
  return {
    rows: rows.map(({ appearance, ...row }) => ({ ...row, authorName: safeSocialName(row.authorName), mine: !!row.mine, liked: !!row.liked, authorAvatar: displayAvatar(appearance) })),
    nextCursor: more ? Buffer.from(JSON.stringify([scope, last.createdAt, last.id])).toString('base64url') : null,
  };
}

export function squarePage(db, owner, cursor = null, audience = 'square') {
  choice(audience, ['friends','square'], '动态频道');
  return { ...squarePopulation(db), ...postPage(db, owner, cursor, { audience }) };
}

export function socialProfile(db, owner, id, cursor = null) {
  const author = string(id, '玩家编号', 100, true);
  const row = db.prepare(`${socialIdentity},
    CASE WHEN json_type(ps.preferences,'$.bio')='text' THEN json_extract(ps.preferences,'$.bio') ELSE '' END AS bio
    ${identityJoins} WHERE p.id=$author`).get({ owner, author });
  if (!row) problem(404, '没有找到这位玩家。');
  return { profile: playerCard(row), ...postPage(db, owner, cursor, { author }) };
}

export function friendDirectory(
  db,
  owner,
  { section = 'relationships', cursor = null, playerId = null, status = null } = {},
) {
  const query = sections.get(section);
  if (!query) problem(400, '请选择好友、共同目标或约定分享。');
  const peer = playerId == null ? null : string(playerId, '玩家编号', 100, true);
  if (status !== null && !['accepted', 'pending'].includes(status))
    problem(400, '请选择有效的关系或邀请状态。');
  const scope = JSON.stringify([owner, section, peer, status]);
  const [table, kind] = query;
  const rows = socialRows(db, owner, table, kind, 61, parseCursor(cursor, scope), peer, status);
  if (rows.length <= 60) return { rows, nextCursor: null };
  rows.pop();
  const last = rows.at(-1);
  return {
    rows,
    nextCursor: Buffer.from(JSON.stringify([scope, last.createdAt, last.id])).toString('base64url'),
  };
}
