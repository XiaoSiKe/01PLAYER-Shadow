import { choice, id, now, problem, string } from './domain-common.mjs';
import { visiblePost } from './social-reactions.mjs';
import { recordSocialAttempt } from './social-moderation.mjs';

function validateTarget(body) {
  return {
    kind: choice(body.kind, ['post', 'comment'], '举报对象'),
    target: string(body.id, '内容编号', 100, true),
  };
}
function targetCondition(kind) {
  return kind === 'post' ? 'post_id=? AND comment_id IS NULL' : 'comment_id=?';
}
export function reportSocialContent(db, owner, body) {
  const { kind, target } = validateTarget(body);
  const comment = kind === 'comment' ? db.prepare('SELECT post_id,owner_id FROM square_comments WHERE id=?').get(target) : null;
  if (kind === 'comment' && !comment) problem(404, '这条动态已撤回，或你没有查看权限。');
  const post = visiblePost(db, owner, comment?.post_id || target);
  if ((comment?.owner_id || post.owner_id) === owner) problem(400, '只能举报其他玩家发布的内容。');
  const existing = db.prepare('SELECT id FROM social_reports WHERE reporter_id=? AND ' + targetCondition(kind)).get(owner, target);
  if (existing) return { ok: true };
  recordSocialAttempt(db, owner, 'report', kind + '/' + target);
  db.prepare('INSERT INTO social_reports(id,reporter_id,post_id,comment_id,created_at) VALUES(?,?,?,?,?)')
    .run(id(), owner, post.id, comment ? target : null, now());
  return { ok: true };
}
export function pendingSocialReports(db) {
  // Show only the exact text reported. A report on a private reply does not expose its thread.
  const rows = db.prepare(`WITH pending AS MATERIALIZED (
      SELECT post_id,comment_id,min(created_at) AS oldest,count(*) AS reportCount
      FROM social_reports WHERE reviewed_at IS NULL GROUP BY post_id,comment_id ORDER BY oldest,post_id,comment_id LIMIT 30
    )
    SELECT coalesce(r.comment_id,r.post_id) AS id, CASE WHEN r.comment_id IS NULL THEN 'post' ELSE 'comment' END AS kind,
      p.audience, coalesce(c.body,p.body) AS text,r.reportCount,r.oldest AS reportedAt
    FROM pending r JOIN square_posts p ON p.id=r.post_id LEFT JOIN square_comments c ON c.id=r.comment_id
    ORDER BY r.oldest,r.post_id,r.comment_id`).all();
  return { rows };
}
export function reviewSocialContent(db, moderator, body) {
  const { kind, target } = validateTarget(body);
  const decision = choice(body.decision, ['remove', 'dismiss'], '审核结果');
  const stamp = now();
  const result = db.prepare('UPDATE social_reports SET reviewed_at=? WHERE reviewed_at IS NULL AND ' + targetCondition(kind))
    .run(stamp, target);
  if (!result.changes) problem(409, '这项举报已处理或内容已撤回。');
  if (decision === 'remove') {
    const table = kind === 'post' ? 'square_posts' : 'square_comments';
    db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(target);
  }
  db.prepare('INSERT INTO social_review_actions(id,moderator_id,kind,target_id,decision,reviewed_at) VALUES(?,?,?,?,?,?)')
    .run(id(), moderator, kind, target, decision, stamp);
  return { ok: true };
}
