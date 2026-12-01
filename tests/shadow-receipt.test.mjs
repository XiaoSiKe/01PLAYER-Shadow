import assert from 'node:assert/strict';
import test from 'node:test';
import {changeSession, submitPlayerWrite} from '../src/api.js';

test('确认回执丢失后沿用原编号；切换玩家或收到明确冲突时停止重试', async t => {
  const route = 'shadow/accept', body = {seq:1, conversationId:'receipt-test'};
  changeSession('receipt-owner');
  const keys = [];
  const send = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    keys.push(options.headers['Idempotency-Key']);
    if (keys.length === 1) throw new TypeError('连接中断');
    return Response.json({id:'saved',replayed:true});
  });
  assert.deepEqual(await submitPlayerWrite(route, body), {id:'saved',replayed:true});
  assert.equal(keys.length,2);
  assert.ok(keys[0] && keys[0] === keys[1]);
  send.mock.mockImplementation(async () => {
    changeSession('different-owner');
    throw new TypeError('连接中断');
  });
  await assert.rejects(submitPlayerWrite(route,body), /连接中断/);
  assert.equal(send.mock.callCount(),3);
  send.mock.mockImplementation(async () => Response.json({error:'来源变更'}, {status:409}));
  await assert.rejects(submitPlayerWrite(route,body), {status:409});
  assert.equal(send.mock.callCount(),4);
});
