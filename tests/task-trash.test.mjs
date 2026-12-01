import test from 'node:test';
import assert from 'node:assert/strict';
import { ensurePlayer, openStore } from '../server/db.mjs';
import { goalProgress, openTasks, recentTasks, taskDay, taskPage, taskRow, taskSummary, taskTimeline } from '../server/planning.mjs';
import { domainAction, practiceDetail } from '../server/domains.mjs';
import { citation } from '../server/ai.mjs';

const today = '2026-11-30';
const clock = {zone:'UTC',stamp:Date.parse(today+'T12:00:00Z')};
function setup(t) {
  const db = openStore(':memory:');
  t.after(()=>db.close());
  for (const owner of ['a','b']) ensurePlayer(db,owner,{timezone:'UTC'});
  const act = (action,body) => domainAction(db,'a',action,body);
  const page = (query,owner='a') => taskPage(db,owner,query,clock).groups[0];
  return {db,act,page};
}

test('回收站保留原任务和关联；所有活跃视图排除，恢复重查练习完成依据', t => {
  const {db,act,page} = setup(t);
  const goalId = act('goal.save',{title:'主线'}).id;
  const practiceId = act('practice.add',{title:'练习'}).id;
  const task = act('task.save',{title:'口述待办',dueDate:today,goalId,practiceId,priority:0});
  const target = taskRow(db,'a',task.id);
  const command = {id:task.id,expectedUpdatedAt:task.updatedAt};
  const summary = () => taskSummary(db,'a',today,'UTC');
  assert.equal(summary().todayCount,1);
  const removed = act('task.delete',command);
  assert.ok(removed.updatedAt > task.updatedAt);
  assert.equal(removed.updatedAt,removed.deletedAt);
  assert.equal(taskRow(db,'a',task.id),undefined);
  assert.equal(summary().todayCount,0);
  assert.equal(goalProgress(db,'a',goalId).totalTasks,0);
  assert.deepEqual(openTasks(db,'a',{goalId}),[]);
  assert.deepEqual(recentTasks(db,'a',true),[]);
  assert.equal(taskTimeline(db,'a',{start:today},clock).days[0].count,0);
  assert.equal(taskDay(db,'a',{date:today},clock).count,0);
  assert.throws(()=>citation(db,'a','tasks:'+task.id),{status:404});
  assert.throws(()=>act('task.save',{...command,expectedUpdatedAt:removed.updatedAt,title:'过期编辑'}),{status:409});
  assert.throws(()=>act('task.restore',command),{status:409});
  assert.throws(()=>domainAction(db,'b','task.restore',{id:task.id,expectedUpdatedAt:removed.updatedAt}),{status:404});
  assert.deepEqual(page({view:'deleted'},'b').items,[]);
  act('practice.add',{id:practiceId,feedback:'easy',expectedUpdatedAt:practiceDetail(db,'a',practiceId).updatedAt});
  assert.equal(page({view:'completed'}).count,0);
  const trash = page({view:'deleted',goalId});
  assert.deepEqual(trash.items.map(r=>[r.id,r.deletedAt,r.canComplete,r.canRestore]),[[task.id,removed.deletedAt,false,false]]);
  const restored = act('task.restore',{id:task.id,expectedUpdatedAt:removed.updatedAt});
  const current = taskRow(db,'a',task.id);
  assert.ok(restored.updatedAt > removed.updatedAt);
  assert.equal(current.deletedAt,null);
  for (const k of ['id','title','goalId','practiceId','dueDate','priority','createdAt']) assert.equal(current[k],target[k]);
  assert.deepEqual([current.status,current.completionSource],['done','practice']);
  assert.equal(summary().todayDoneCount,1);
  assert.equal(citation(db,'a','tasks:'+task.id).id,'tasks:'+task.id);
  assert.equal(page({view:'deleted'}).count,0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('已删除分组按删除时间和 ID 续页，绑定玩家与筛选', t => {
  const {db,page} = setup(t);
  const add = db.prepare(`INSERT INTO tasks(id,owner_id,title,status,due_date,created_at,updated_at,deleted_at)
    VALUES(?,'a',?,'open',NULL,?,?,?)`);
  for (let i=0;i<43;i++) {
    const id = String(i).padStart(2,'0');
    add.run(id,id,today,today,i<21 ? '2026-11-28' : '2026-11-29');
  }
  const query={view:'deleted',group:'deleted'};
  const first=page(query);
  const second=page({...query,cursor:first.nextCursor});
  const last=page({...query,cursor:second.nextCursor});
  assert.equal(first.count,43);
  assert.equal(last.nextCursor,null);
  const expected=db.prepare('SELECT id FROM tasks ORDER BY deleted_at DESC,id').all().map(row=>row.id);
  assert.deepEqual([...first.items,...second.items,...last.items].map(row=>row.id),expected);
  assert.throws(()=>page({...query,cursor:first.nextCursor},'b'),{status:409});
});
