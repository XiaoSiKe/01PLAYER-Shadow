import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { fork } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createSuite } from '../server/api.mjs';
import { openStore, ensurePlayer, command } from '../server/db.mjs';
import { createShadowJobs } from '../server/shadow-jobs.mjs';

const text = '看看我明天的课表，找段时间画动线图，帮我拟一条明天到期的待办';
const body = { text, scopes: ['agenda'], mode: 'local' };
const credentials = { name: '待办验收', email: 'jobs@01player.test', password: 'test-player-password' };

if (process.argv[2] === '--job-service') {
  const suite = createSuite();
  const server = createServer((req, res) => {
    if (req.headers['x-test-lose-receipt']) res.end = () => res.destroy();
    suite.handle(req, res, () => { res.writeHead(404); res.end(); });
  }).listen(0, '127.0.0.1', () => process.send(server.address().port));
} else {
  test('已接单关页、进程硬重启、跨会话恢复、更正与时段冲突、丢失回执后只写入一次', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'shadow-job-http-'));
    let child, origin;
    async function stop() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    t.after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
    async function start() {
      child = fork(fileURLToPath(import.meta.url), ['--job-service'], {
        env: { ...process.env, PLAYER_DATA_DIR: dir, PLAYER_DEMO: '0',
          COMMUNITY_ADMIN_EMAIL: 'admin@01player.test', COMMUNITY_ADMIN_PASSWORD: 'testing-only-admin' },
        execArgv: [], stdio: ['ignore','ignore','inherit','ipc'],
      });
      const [port] = await once(child, 'message');
      origin = 'http://127.0.0.1:' + port;
    }
    function device() {
      let cookie;
      return async (path, data, { key = randomUUID(), status = 200, lose = false } = {}) => {
        const res = await fetch(origin + '/api/' + path, {
          method: data === undefined ? 'GET' : 'POST',
          headers: { cookie: cookie ?? '', origin, 'X-Community-Request':'1', 'X-Player-Request':'1',
            'Content-Type':'application/json', 'X-Player-Timezone':'Asia/Shanghai', 'Idempotency-Key':key,
            ...(lose ? { 'X-Test-Lose-Receipt':'1' } : {}) },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        });
        if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
        const result = await res.json();
        assert.equal(res.status, status, JSON.stringify(result));
        return result;
      };
    }
    await start();
    const phone = device(), desktop = device(), stranger = device();
    const prefix = 'player/v1/shadow/';
    const {user} = await phone('community/register', credentials);
    await desktop('community/login', credentials);
    await stranger('community/register', { ...credentials, email:'other@01player.test' });
    const modelURL = process.env.SHADOW_PLAN_TEST_MODEL_URL;
    let jobInput = body;
    if (modelURL) {
      const admin = device();
      await admin('community/login', {email:'admin@01player.test',password:'testing-only-admin'});
      const model = process.env.SHADOW_PLAN_TEST_MODEL;
      assert.ok(model, '请设置 SHADOW_PLAN_TEST_MODEL');
      await admin('player/v1/providers/save', {name:'独立验收模型',baseURL:modelURL,protocol:'chat',models:[model]});
      const {config} = await desktop('player/v1/state');
      jobInput = {...body,mode:'model',providerRevision:config.providerRevision};
    }
    const voiceSource = { sessionId: randomUUID(), model:'X-ASR-480ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3' };
    await phone(prefix+'delegate', { ...body, voiceSource:{...voiceSource,model:'unrecognized'} }, { status:400 });
    const {id} = await phone(prefix+'delegate', {...jobInput,voiceSource});
    await stop();
    await start();
    async function poll(id, state) {
      const deadline = Date.now() + (modelURL ? 135_000 : 5000);
      while (Date.now() < deadline) {
        const job = await desktop(prefix+'job?id='+id);
        if (job.state === state) return job;
        if (job.state === 'failed' || job.state === 'declined') assert.fail(job.error || job.proposal?.reason);
        await sleep(modelURL ? 200 : 30);
      }
      assert.fail('等待委托超时：'+state);
    }
    const first = await poll(id, 'ready');
    assert.equal((await desktop(prefix+'jobs')).jobs[0].id, id);
    await stranger(prefix+'job?id='+id, undefined, { status:404 });
    await stranger(prefix+'job-confirm', {id,version:first.version}, {status:404});
    assert.deepEqual((await stranger(prefix+'jobs')).jobs, []);
    const db = new DatabaseSync(join(dir, 'player.sqlite'), { readOnly:true });
    t.after(() => db.close());
    const taskCount = () => db.prepare('SELECT count(*) AS n FROM tasks WHERE owner_id=?').get(user.id).n;
    assert.equal(taskCount(), 0);
    function assertPlannedTitle(actual, source, action) {
      if (!modelURL) return assert.equal(actual,action);
      assert.ok(actual.includes(action) && source.includes(actual), '模型草稿必须引用原文中的行动：'+actual);
    }
    assertPlannedTitle(first.proposal.title, text, '画动线图');
    if (modelURL) assert.deepEqual(first.proposal.runs.map(r=>r.role),['schedule','planning']);
    assert.deepEqual(first.voiceSource, voiceSource);
    const day = first.proposal.evidenceDate;
    await desktop('player/v1/domains/course.save', {
      title:'课程冲突验收', startsAt: day+'T09:00:00+08:00', endsAt:day+'T10:00:00+08:00',
    });
    await desktop(prefix+'job-confirm', {id,version:first.version}, {status:409});
    assert.equal(taskCount(), 0);
    await desktop(prefix+'job-correct', {id, version:first.version, text:text.replace('动线图','草图')});
    const ready = await poll(id, 'ready');
    assert.equal(ready.sourceVersion, 2);
    assert.equal(ready.voiceSource, null);
    assertPlannedTitle(ready.proposal.title, ready.text, '画草图');
    assert.notEqual(ready.proposal.slot, first.proposal.slot);
    assert.ok(ready.proposal.evidence.some(item => item.includes('课程冲突验收')));
    await phone(prefix+'job-confirm', {id,version:first.version}, {status:409});
    const confirm = {id,version:ready.version,title:'画入口草图',dueDate:null}, key = randomUUID();
    await assert.rejects(phone(prefix+'job-confirm', confirm, {key,lose:true}), /fetch failed/);
    await stop();
    await start();
    assert.equal((await desktop(prefix+'job-confirm', confirm, {key})).replayed, true);
    await desktop(prefix+'job-confirm', confirm);
    await desktop(prefix+'job-confirm', {...confirm,title:'过期待办'}, {status:409});
    const saved = await phone(prefix+'job?id='+id);
    assert.equal(saved.state, 'saved');
    assert.equal(saved.taskId, (await desktop(prefix+'job?id='+id)).taskId);
    const task = await desktop(prefix+'task?id='+saved.taskId);
    assert.equal(task.title, '画入口草图');
    assert.equal(task.dueDate, null);
    assert.equal(task.sourceJobId, id);
    const sourcePath = prefix + 'task-source?id=' + saved.taskId;
    await stranger(sourcePath, undefined, {status:404});
    const source = (await desktop(sourcePath)).source;
    assert.equal(source.text, ready.text);
    assert.equal(source.version, 2);
    assert.equal(source.kind, 'job');
    assert.equal(taskCount(), 1);
    const events = db.prepare('SELECT * FROM shadow_job_events WHERE job_id=? ORDER BY seq').all(id);
    assert.equal(events[0].state, 'queued');
    assert.equal(events.at(-1).state, 'saved');
    assert.ok(!JSON.stringify(events).includes('草图'));
    assert.equal(db.prepare('SELECT count(*) AS n FROM command_receipts WHERE owner_id=? AND request_key=?').get(user.id,key).n, 1);
    await desktop(prefix+'job-correct', {id,version:saved.version,text:'原文补充'});
    const corrected = await phone(prefix+'job?id='+id);
    assert.equal(corrected.text,'原文补充');
    assert.equal((await phone(sourcePath)).source.text, corrected.text);
    assert.equal((await phone(sourcePath)).source.version, 3);
    assert.equal(corrected.taskId,saved.taskId);
    await desktop(prefix+'job-revoke', {id,version:corrected.version});
    const revoked = await phone(prefix+'job?id='+id);
    assert.equal(revoked.text,'');
    assert.equal(revoked.proposal,null);
    assert.equal((await desktop(sourcePath)).source, null);
    assert.equal((await phone(prefix+'task?id='+saved.taskId)).sourceJobId,undefined);
    assert.equal(taskCount(),1);
    if (modelURL) {
      const inFlight = await phone(prefix+'delegate', jobInput);
      const running = await poll(inFlight.id,'running');
      await desktop(prefix+'job-revoke',{id:running.id,version:running.version});
      const afterRevoke = await phone(prefix+'job?id='+running.id);
      assert.equal(afterRevoke.state,'revoked');
      assert.equal(afterRevoke.proposal,null);
      assert.equal(afterRevoke.text,'');
      assert.equal(taskCount(),1);
      t.diagnostic(JSON.stringify({model:process.env.SHADOW_PLAN_TEST_MODEL,runs:first.proposal.runs,revoked:running.id,
        savedId:saved.taskId, receiptCount:1, taskCountAfterReplay:taskCount(), slots:[first.proposal.slot,ready.proposal.slot]}));
    }
    const negative = await phone(prefix+'delegate',{...jobInput,text:'明天也许去跑步，先别给我建待办'});
    assert.equal((await poll(negative.id,'declined')).taskId,null);
    assert.equal(taskCount(),1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM activities WHERE owner_id=? AND kind='workout'").get(user.id).n,0);
    const conversationId = randomUUID();
    const {turn} = await phone(prefix+'send', {...body,conversationId,after:0});
    const accepted = await phone(prefix+'accept',{conversationId,seq:turn.seq});
    const turnSource = prefix+'task-source?id='+accepted.id;
    assert.equal((await desktop(turnSource)).source.text,text);
    await phone(prefix+'source',{conversationId,seq:turn.seq,version:1,text:'来源更正'});
    assert.equal((await desktop(turnSource)).source.version,2);
    assert.equal((await desktop(turnSource)).source.text,'来源更正');
    await phone(prefix+'source',{conversationId,seq:turn.seq,version:2,revoke:true});
    assert.equal((await desktop(turnSource)).source,null);
  });

  test('运行中的来源更正、撤权及恢复从持久化的只读步骤继续', async t => {
    const dir = mkdtempSync(join(tmpdir(),'shadow-job-step-'));
    let db = openStore(join(dir,'test.sqlite')), jobs, revision = 0;
    ensurePlayer(db,'a');
    t.after(() => { jobs.close(); db.close(); rmSync(dir,{recursive:true,force:true}); });
    const firstStep = Promise.withResolvers(), secondStep = Promise.withResolvers(), resumed = Promise.withResolvers();
    const output = { title:'草图', dueDate:'2026-12-01', slot:null, evidence:[], evidenceRevision:'r', evidenceDate:'2026-12-01', runs:[] };
    const held = signal => new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}));
    function worker(plan) {
      return createShadowJobs({db,accountRevision:()=>revision,calendarRevision:()=>'r', plan});
    }
    const change = (action, data) => command(db,'a',randomUUID(),data,()=>jobs.change('a',action,data));
    jobs = worker(async ({check,saveCheckpoint,signal,text:source}) => {
      check();
      saveCheckpoint({day:'2026-12-01',source});
      if (source === text) firstStep.resolve();
      else secondStep.resolve();
      await held(signal);
      check();
    });
    const {id} = change('delegate',body);
    await firstStep.promise;
    const edit = change('job-correct',{id,version:jobs.get('a',id).version,text:'更正原文'});
    await secondStep.promise;
    jobs.close();
    db.close();
    db = openStore(join(dir,'test.sqlite'));
    jobs = worker(async ({checkpoint,check,signal}) => {
      assert.deepEqual(checkpoint,{day:'2026-12-01',source:'更正原文'});
      resumed.resolve();
      await held(signal);
      check();
      return output;
    });
    await resumed.promise;
    change('job-revoke',{id,version:edit.version});
    await sleep(5);
    assert.equal(jobs.get('a',id).state,'revoked');
    assert.equal(jobs.get('a',id).proposal,null);
    assert.throws(()=>change('job-confirm',{id,version:jobs.get('a',id).version}),{status:403});
    const another = change('delegate',body);
    revision++;
    assert.equal(jobs.get('a',another.id).state,'revoked');
    assert.equal(db.prepare('SELECT count(*) AS n FROM tasks').get().n,0);
  });

  test('规划失败后暂时读不到账号修订号，单项委托可重试，队列继续处理', async t => {
    const db = openStore(':memory:');
    ensurePlayer(db,'a');
    ensurePlayer(db,'b');
    let outage = false, denyFirst = true;
    const jobs = createShadowJobs({
      db,
      accountRevision(owner) {
        if (owner === 'a' && outage) throw new Error('临时身份快照读取失败');
        return 0;
      },
      async plan({owner}) {
        if (owner === 'a' && denyFirst) {
          denyFirst = false;
          outage = true;
          throw Object.assign(new Error('规划服务暂拒请求'),{status:403});
        }
        return {declined:true};
      },
    });
    t.after(() => { jobs.close(); db.close(); });
    const submit = (owner, action, data) => command(db,owner,randomUUID(),data,() => jobs.change(owner,action,data));
    const first = submit('a','delegate',body), second = submit('b','delegate',body);
    const stored = db.prepare('SELECT state,version,proposal,error FROM shadow_jobs WHERE id=?');
    async function untilSettled(id) {
      for (let i = 0; i < 100; i++) {
        const row = stored.get(id);
        if (!['queued','running'].includes(row.state)) return row;
        await sleep(10);
      }
      assert.fail('等待委托结束超时');
    }
    await untilSettled(second.id);
    const failed = await untilSettled(first.id);
    assert.equal(failed.state,'failed');
    assert.equal(failed.proposal,null);
    assert.doesNotMatch(failed.error,/快照/);
    assert.equal(stored.get(second.id).state,'declined');
    outage = false;
    submit('a','job-retry',{id:first.id,version:failed.version});
    assert.equal((await untilSettled(first.id)).state,'declined');
  });
}
