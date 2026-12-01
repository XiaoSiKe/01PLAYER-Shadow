import { createHash, randomUUID } from 'node:crypto';

export const contractVersion = 'shadow/source-governance/v1';

// Synthetic third-party fixture. The source is an imported study session, the
// derived observation suggests a review topic, and the user already saved a task.
export async function openFixture() {
  const sources = new Map(), facts = new Map(), suggestions = new Map(), receipts = new Map();
  const grants = new Set();
  function reject(status) { throw Object.assign(new Error('学习记录操作被拒绝'), { status }); }
  function owned(table, owner, id) {
    const row = table.get(id);
    if (!row || row.owner !== owner) reject(404);
    return row;
  }
  function invalidate(owner, sourceId) {
    for (const suggestion of suggestions.values()) {
      if (suggestion.owner === owner && (sourceId === undefined || suggestion.sourceId === sourceId)) suggestions.delete(suggestion.id);
    }
  }
  return {
    async seed(owner) {
      const row = { owner, id: randomUUID(), version: 1, values: ['复习第一章', '复习第二章'], factId: randomUUID() };
      sources.set(row.id, row);
      facts.set(row.factId, { owner, id: row.factId, value: '已确认的学习待办' });
      return { id: row.id, version: row.version, values: [...row.values], factId: row.factId };
    },
    async fact(owner, id) {
      const row = owned(facts, owner, id);
      return { id: row.id, value: row.value };
    },
    async setGrant(owner, enabled) {
      if (enabled) grants.add(owner);
      else { grants.delete(owner); invalidate(owner); }
    },
    async derive(owner, source, value, key) {
      if (!grants.has(owner)) reject(403);
      const row = owned(sources, owner, source.id);
      if (row.withdrawn) reject(410);
      if (row.version !== source.version) reject(409);
      if (!row.values.includes(value)) reject(400);
      const receiptKey = JSON.stringify([owner, key]);
      const signature = createHash('sha256').update(JSON.stringify([source.id, source.version, value])).digest('hex');
      const previous = receipts.get(receiptKey);
      if (previous) {
        if (previous.signature !== signature) reject(409);
        return { ...previous.result };
      }
      const result = { id: randomUUID(), version: 1 };
      suggestions.set(result.id, { ...result, owner, sourceId: source.id, sourceVersion: source.version, value, status: 'candidate' });
      receipts.set(receiptKey, { signature, result });
      return { ...result };
    },
    async confirm(owner, record) {
      if (!grants.has(owner)) reject(403);
      const row = owned(suggestions, owner, record.id);
      if (row.version !== record.version) reject(409);
      row.status = 'confirmed';
      row.version++;
    },
    async view(owner) {
      const records = [...suggestions.values()].filter(r => grants.has(owner) && r.owner === owner)
        .map(({ id, sourceId, sourceVersion, value, status }) => ({ id, sourceId, sourceVersion, value, status }));
      return { records, applied: records.some(r => r.status === 'confirmed') };
    },
    async changeSource(owner, source, action) {
      const row = owned(sources, owner, source.id);
      if (row.version !== source.version) reject(409);
      row.version++;
      row.withdrawn = action === 'withdraw';
      row.values = row.withdrawn ? [] : ['更正后的学习主题'];
      invalidate(owner, row.id);
    },
    async close() { /* Each fixture uses its own in-memory records. */ },
  };
}
