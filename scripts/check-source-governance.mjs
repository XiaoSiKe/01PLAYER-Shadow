import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const governanceVersion = 'shadow/source-governance/v1';
const denied = error => error?.status === 403 || error?.status === 404;

export async function checkSourceGovernance(adapter) {
  assert.equal(adapter.contractVersion, governanceVersion, '适配器须声明兼容的来源治理契约版本');
  const fixture = await adapter.openFixture();
  const owner = 'owner', other = 'other';
  async function empty(actor) {
    const state = await fixture.view(actor);
    assert.deepEqual(state.records, [], '已失效或属于别人的观察不应出现在读取结果');
    assert.equal(state.applied, false, '下游决定仍在使用无效观察');
  }
  try {
    const source = await fixture.seed(owner);
    const [first, second] = source.values;
    assert.ok(typeof first === 'string' && typeof second === 'string' && first !== second);
    const fact = await fixture.fact(owner, source.factId);
    assert.equal(fact.id, source.factId);
    await assert.rejects(() => fixture.derive(owner, source, first, randomUUID()), denied);
    await fixture.setGrant(other, true);
    await assert.rejects(() => fixture.derive(other, source, first, randomUUID()), denied);
    await assert.rejects(() => fixture.fact(other, source.factId), denied);
    await empty(other);

    await fixture.setGrant(owner, true);
    const key = randomUUID();
    const [candidate, duplicate] = await Promise.all([
      fixture.derive(owner, source, first, key), fixture.derive(owner, source, first, key),
    ]);
    assert.equal(duplicate.id, candidate.id, '同时重试同一操作应取回同一个编号');
    await assert.rejects(() => fixture.derive(owner, source, second, key), { status: 409 });
    await assert.rejects(() => fixture.derive(owner, { ...source, version: source.version + 1 }, first, randomUUID()), { status: 409 });
    const pending = await fixture.view(owner);
    assert.deepEqual(pending.records, [
      { id: candidate.id, sourceId: source.id, sourceVersion: source.version, value: first, status: 'candidate' },
    ]);
    assert.equal(pending.applied, false, '待确认的资料不得改变下游结果');
    await assert.rejects(() => fixture.confirm(other, candidate), denied);
    await assert.rejects(() => fixture.changeSource(other, source, 'withdraw'), denied);
    await fixture.confirm(owner, candidate);
    const confirmed = await fixture.view(owner);
    assert.equal(confirmed.records[0].status, 'confirmed');
    assert.equal(confirmed.applied, true, '确认后的观察应实际用于下游结果');
    await empty(other);

    await fixture.setGrant(owner, false);
    await empty(owner);
    await assert.rejects(() => fixture.derive(owner, source, first, randomUUID()), denied);
    await fixture.setGrant(owner, true);
    await empty(owner);
    assert.deepEqual(await fixture.fact(owner, source.factId), fact, '撤回后续用途授权不会撤销独立确认过的事实');
    for (const action of ['correct', 'withdraw']) {
      const input = action === 'correct' ? source : await fixture.seed(owner);
      const savedFact = await fixture.fact(owner, input.factId);
      const operation = randomUUID();
      const record = await fixture.derive(owner, input, input.values[0], operation);
      await fixture.confirm(owner, record);
      assert.equal((await fixture.view(owner)).applied, true);
      await fixture.changeSource(owner, input, action);
      await empty(owner);
      // An old receipt may still exist. Replaying it must never restore the observation.
      try { await fixture.derive(owner, input, input.values[0], operation); }
      catch (error) { if (!denied(error) && error?.status !== 409 && error?.status !== 410) throw error; }
      await empty(owner);
      await assert.rejects(() => fixture.derive(owner, input, input.values[0], randomUUID()),
        error => denied(error) || error?.status === 409 || error?.status === 410);
      assert.deepEqual(await fixture.fact(owner, input.factId), savedFact);
    }
  } finally {
    await fixture.close();
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) {
  const url = process.argv[2] ? pathToFileURL(resolve(process.argv[2]))
    : new URL('../examples/governance/rhythm.mjs', import.meta.url);
  try {
    await checkSourceGovernance(await import(url));
    console.log(governanceVersion + ' 通过。已核对账号隔离、用途授权、重复提交、来源更正、撤回与已确认事实。');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
