import { citation } from './ai.mjs';
import { problem } from './domain-common.mjs';

// Resolve saved pointers with the same current-account permissions as an AI citation.
export function replaceDecisionEvidence(db, owner, decisionId, ids) {
  if (!Array.isArray(ids) || ids.length > 48 || ids.some(id =>
    typeof id !== 'string' || id.length > 180 || !/^[a-z_]+:\S/.test(id)))
    problem(400, '决定最多可以关联 48 条有效依据。');
  const distinct = [...new Set(ids)];
  const decision = db.prepare('SELECT activity_id FROM decisions WHERE owner_id=? AND id=?').get(owner, decisionId);
  if (distinct.includes('decisions:' + decisionId) || (decision?.activity_id && distinct.includes('activity:' + decision.activity_id)))
    problem(400, '请选择这项决定之外的原始记录作为依据。');
  for (const id of distinct) {
    try {
      citation(db, owner, id);
    } catch (error) {
      if (error.status !== 404) throw error;
      problem(409, '有依据已删除或不再共享，请重新核对后保存。');
    }
  }
  db.prepare('DELETE FROM decision_evidence WHERE owner_id=? AND decision_id=?').run(owner, decisionId);
  const insert = db.prepare('INSERT INTO decision_evidence(owner_id,decision_id,reference,position) VALUES(?,?,?,?)');
  distinct.forEach((id, i) => insert.run(owner, decisionId, id, i));
}

export function decisionEvidence(db, owner, decisionId) {
  const visible = db.prepare(`SELECT d.id FROM decisions d LEFT JOIN activities a ON a.id=d.activity_id
    WHERE d.owner_id=? AND d.id=? AND (d.activity_id IS NULL OR (a.deleted_at IS NULL AND a.merged_into IS NULL))`).get(owner, decisionId);
  if (!visible) problem(404, '没有找到这项决定。');
  const links = db.prepare('SELECT reference FROM decision_evidence WHERE owner_id=? AND decision_id=? ORDER BY position');
  const records = [];
  for (const {reference} of links.iterate(owner, decisionId)) {
    try {
      records.push(citation(db, owner, reference));
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
  return records;
}
