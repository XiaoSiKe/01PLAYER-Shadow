import { id, now, problem, string } from './domain-common.mjs';
import { checkSocialSubmission, safeSocialName } from './social-moderation.mjs';
import { displayName, pairMatch, parseCursor } from './social-query.mjs';

export function visiblePost(db, owner, postId) {
  const key = string(postId, '动态编号', 100, true);
  const post = db.prepare(`SELECT s.id,s.owner_id,s.audience,s.like_count,s.comment_count FROM square_posts s
    WHERE s.id=$key AND (s.audience='square' OR s.owner_id=$owner OR EXISTS (
      SELECT 1 FROM relationships WHERE kind='friend' AND status='accepted'
        AND ${pairMatch.replaceAll('$peer', 's.owner_id')}))`).get({ key, owner });
  if (!post) problem(404, '这条动态已撤回，或你没有查看权限。');
  return post;
}

const commentSelect = `SELECT c.id,c.body AS text,c.created_at AS createdAt,c.owner_id AS authorId,
  ${displayName} AS authorName,c.owner_id=$owner AS mine
  FROM square_comments c JOIN players p ON p.id=c.owner_id LEFT JOIN player_settings ps ON ps.owner_id=p.id`;

function commentRow(row) {
  return { ...row, mine: !!row.mine, authorName: safeSocialName(row.authorName) };
}

export function postReaction(db, owner, action, body) {
  const post = visiblePost(db, owner, body.id);
  if (action === 'square.like') {
    if (typeof body.liked !== 'boolean') problem(400, '请选择点赞或取消点赞。');
    const { changes } = body.liked
      ? db.prepare('INSERT INTO square_likes(post_id,owner_id,created_at) VALUES(?,?,?) ON CONFLICT(post_id,owner_id) DO NOTHING')
        .run(post.id, owner, now())
      : db.prepare('DELETE FROM square_likes WHERE post_id=? AND owner_id=?').run(post.id, owner);
    return { id: post.id, liked: body.liked, likeCount: post.like_count + (body.liked ? changes : -changes) };
  }
  if (typeof body.text !== 'string' || body.text.includes('\0')) problem(400, '请写下有效的评论。');
  const text = string(body.text, '评论', 300, true);
  checkSocialSubmission(db, owner, 'comment', text, post.id);
  const key = id();
  db.prepare('INSERT INTO square_comments(id,post_id,owner_id,body,created_at) VALUES(?,?,?,?,?)')
    .run(key, post.id, owner, text, now());
  const row = db.prepare(commentSelect + ' WHERE c.id=$key').get({ key, owner });
  return { id: key, comment: commentRow(row), commentCount: post.comment_count + 1 };
}

export function postComments(db, owner, id, cursor = null) {
  const post = visiblePost(db, owner, id);
  const scope = JSON.stringify(['comments', owner, post.id]);
  const after = parseCursor(cursor, scope, '评论');
  const seek = after ? ' AND c.created_at <= $stamp AND (c.created_at < $stamp OR c.id > $id)' : '';
  const rows = db.prepare(commentSelect + ' WHERE c.post_id=$postId' + seek +
    ' ORDER BY c.created_at DESC,c.id LIMIT 21').all({
    postId: post.id, owner, ...(after && { stamp: after[0], id: after[1] }),
  });
  const more = rows.length > 20;
  if (more) rows.pop();
  const last = rows.at(-1);
  return {
    rows: rows.map(commentRow),
    nextCursor: more ? Buffer.from(JSON.stringify([scope, last.createdAt, last.id])).toString('base64url') : null,
    commentCount: post.comment_count,
  };
}
