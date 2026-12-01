import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSourceGovernance, governanceVersion } from '../scripts/check-source-governance.mjs';
import * as rhythm from '../examples/governance/rhythm.mjs';
import * as study from '../examples/governance/study-session.mjs';

test('来源治理 v1 检查真实的语音委托、作息观察与已确认待办', () => checkSourceGovernance(rhythm));
test('同一套来源治理 v1 检查独立的合成学习记录适配器', () => checkSourceGovernance(study));
test('版本不兼容，以及撤回后仍启用旧观察的适配器都会失败', async () => {
  await assert.rejects(checkSourceGovernance({ contractVersion: 'v0' }), /契约版本/);
  await assert.rejects(checkSourceGovernance({
    contractVersion: governanceVersion,
    async openFixture() {
      const broken = await study.openFixture();
      const authorized = broken.setGrant;
      broken.setGrant = (owner, enabled) => enabled && authorized(owner, enabled);
      return broken;
    },
  }), /已失效或属于别人的观察/);
});
