import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { coachCard, resultSchema } from '../server/coach-protocol.mjs';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { createSpatialCoach } from '../server/spatial-coach.mjs';

test('确认快照、丢回执重放、撤权及跨账号恢复',async t=>{
  const db = openStore(':memory:',{instanceId:'coach-test',demo:false});
  t.after(()=>db.close());
  for (const owner of ['one','two']) ensurePlayer(db,owner,{name:owner});
  const messages = new Map(), calls = [];
  let lose = true, invalidCard = false, invalidDraft = false;
  let delayed, resume;
  const peer = createServer(async(req,res)=>{
    const json = value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    if (req.url === '/.well-known/agent-card.json') {
      assert.equal(req.headers.authorization,undefined);
      const card = coachCard(endpoint);
      if (invalidCard) card.supportedInterfaces[0].url += '/another-receiver';
      return json(card);
    }
    assert.equal(req.headers.authorization,'Bearer test-token');
    assert.equal(req.headers['a2a-version'],'1.0');
    if (req.url === '/a2a/message:send') {
      const chunks=[];for await(const chunk of req) chunks.push(chunk);
      const {message}=JSON.parse(Buffer.concat(chunks));
      calls.push(message);
      if (!messages.has(message.messageId)) messages.set(message.messageId,{message,id:randomUUID()});
      const row=messages.get(message.messageId);
      if (delayed) {delayed();await new Promise(ok=>{resume=ok;});}
      if (lose) {lose=false;res.destroy();return;}
      return json({task:{id:row.id,contextId:message.contextId,status:{state:'TASK_STATE_WORKING'}}});
    }
    const target = [...messages.values()].find(row=>req.url.startsWith('/a2a/tasks/'+row.id));
    if (!target) {res.writeHead(404);res.end();return;}
    const {message,id}=target;
    if (req.url.endsWith(':cancel')) return json({id,contextId:message.contextId,status:{state:'TASK_STATE_CANCELED'}});
    return json({id,contextId:message.contextId,status:{state:'TASK_STATE_COMPLETED'},artifacts:[{artifactId:'draft',parts:[{
      mediaType:'application/json',data:{schema:resultSchema,sourceMessageId:message.messageId,
        evidence:invalidDraft ? '未出现的证据' : message.parts[0].text,issue:'核对交叉点',title:'叠画两类通行线',criterion:'标出一个交叉点。'}
    }]}]});
  });
  await new Promise(ok=>peer.listen(0,'127.0.0.1',ok));
  t.after(()=>new Promise(ok=>{peer.closeAllConnections();peer.close(ok);}));
  const endpoint='http://127.0.0.1:'+peer.address().port+'/a2a';
  const env={SHADOW_COACH_ENDPOINT:endpoint,SHADOW_COACH_TOKEN:'test-token'};
  let coach = createSpatialCoach(db,env);
  const act=(op,body,owner='one',key=randomUUID())=>coach.action(owner,op,body,key,()=>{},()=>{});
  const text='停留与去教室的人流交叉。';
  const body={text,endpoint,consent:true};
  await assert.rejects(act('send',{...body,consent:false}),e=>e.status===409);
  await assert.rejects(act('send',{...body,endpoint:endpoint+'/other'}),e=>e.status===409);
  assert.equal(calls.length,0);
  const key=randomUUID();
  const {job}=await act('send',body,'one',key);
  assert.equal(job.state,'confirmed');
  assert.equal(messages.size,1);
  coach=createSpatialCoach(db,env);
  const retry=await act('send',body,'one',key);
  assert.equal(retry.job.state,'working');
  assert.deepEqual(calls[0],calls[1]);
  assert.deepEqual(calls[0].parts,[{text}]);
  assert.deepEqual(Object.keys(calls[0]).sort(),['contextId','messageId','parts','role']);
  assert.equal(coach.list('two',null,null).jobs.length,0);
  await assert.rejects(act('refresh',{id:job.id},'two'),e=>e.status===404);
  const result=await act('refresh',{id:job.id});
  assert.equal(result.job.state,'ready');
  assert.equal(result.job.draft.evidence,text);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n,0);
  const [a,b]=await Promise.all([act('save',{id:job.id,title:'改成我的标题'}),act('save',{id:job.id,title:'改成我的标题'})]);
  assert.equal(a.job.taskId,b.job.taskId);
  const stopped=await act('withdraw',{id:job.id});
  assert.equal(stopped.job.state,'stopped');assert.equal(stopped.job.text,'');assert.equal(stopped.job.draft,null);
  assert.equal(db.prepare('SELECT title FROM tasks WHERE owner_id=? AND id=?').get('one',stopped.job.taskId).title,'改成我的标题');
  assert.equal(coach.list('one',null,null).jobs[0].text,'');
  lose=true;
  const lost=await act('send',body);
  await act('withdraw',{id:lost.job.id});
  const sent=calls.length;
  await act('refresh',{id:lost.job.id});
  assert.equal(calls.length,sent);
  invalidCard=true;
  const blocked=await act('send',body);
  assert.equal(blocked.job.state,'failed');
  assert.equal(calls.length,sent);
  invalidCard=false;invalidDraft=true;
  const malformed=await act('send',body);
  assert.equal((await act('refresh',{id:malformed.job.id})).job.state,'failed');
  await assert.rejects(act('save',{id:malformed.job.id,title:'不能保存'}),e=>e.status===409);
  invalidDraft=false;
  const arrival=new Promise(ok=>{delayed=ok;});
  const underway=act('send',{...body,text:'撤回中的原文'});
  await arrival;
  const sending=coach.list('one',null,null).jobs.find(row=>row.text==='撤回中的原文');
  await act('withdraw',{id:sending.id});
  resume();
  const canceled=await underway;
  assert.equal(canceled.job.state,'stopped');assert.equal(canceled.job.cancelPending,false);assert.equal(canceled.job.draft,null);
  // Existing tasks are removed separately before a player row can be purged.
  db.prepare('DELETE FROM tasks WHERE owner_id=?').run('one');
  db.prepare('DELETE FROM players WHERE id=?').run('one');
  assert.equal(db.prepare('SELECT count(*) AS n FROM coach_delegations').get().n,0);
});
