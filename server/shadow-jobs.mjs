import { randomUUID } from 'node:crypto';
import { date, now, problem, zoneOf } from './domain-common.mjs';
import { effectiveProvider, providerRevision } from './model-providers.mjs';
import { persistTask } from './shadow-tools.mjs';
import { checkedVoiceSource } from './shadow-schedule-plan.mjs';

function checkedText(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000)
    problem(400, '请提交 1 至 4000 字已校对的原文。');
  return text.trim();
}

function ownedJob(db, owner, id) {
  if (typeof id !== 'string' || id.length > 100) problem(400, '委托编号无效。');
  const job = db.prepare('SELECT * FROM shadow_jobs WHERE owner_id=? AND id=?').get(owner, id);
  if (!job) problem(404, '找不到这项委托。');
  return job;
}

function view(row) {
  return {
    id: row.id, state: row.state, version: row.version, sourceVersion: row.source_version,
    voiceSource: row.voice_source && JSON.parse(row.voice_source),
    text: row.source_text, sourceAt: row.source_at, createdAt: row.created_at, updatedAt: row.updated_at,
    proposal: row.proposal ? JSON.parse(row.proposal) : null, taskId: row.task_id,
    stage: row.stage?.replaceAll('待办', '计划') ?? row.stage, error: row.error,
  };
}

export function createShadowJobs({ db, key, accountRevision, plan, calendarRevision, reserveCapacity }) {
  let closed = false, timer, active;
  // The service's directory lock guarantees that no previous worker still owns these rows.
  db.prepare("UPDATE shadow_jobs SET state='queued',stage='恢复委托',updated_at=? WHERE state='running'").run(now());

  function grant(row) {
    if (!row.agenda_grant || row.account_revision !== accountRevision(row.owner_id))
      problem(403, '委托授权已失效。');
  }

  function revoke(row) {
    db.prepare(`UPDATE shadow_jobs SET state='revoked',agenda_grant=0,source_text='',voice_source=NULL,
      proposal=NULL,checkpoint=NULL,stage='已撤回授权',error=NULL,version=version+1,updated_at=? WHERE id=?`)
      .run(now(), row.id);
    if (active?.id === row.id) active.controller.abort();
  }

  function refreshGrant(row) {
    if (row.agenda_grant && row.account_revision !== accountRevision(row.owner_id)) {
      revoke(row);
      return ownedJob(db, row.owner_id, row.id);
    }
    return row;
  }

  function schedule(delay = 0) {
    if (!closed && !timer && !active)
      timer = setTimeout(() => {
        timer = undefined;
        void work();
      }, delay).unref();
  }

  async function work() {
    const row = db.prepare("SELECT * FROM shadow_jobs WHERE state='queued' ORDER BY updated_at,id LIMIT 1").get();
    if (!row || closed) return;
    const controller = new AbortController();
    active = { id: row.id, controller };
    let release, nextDelay = 0;
    const check = () => {
      controller.signal.throwIfAborted();
      const current = ownedJob(db, row.owner_id, row.id);
      grant(current);
      if (current.state !== 'running' || current.version !== row.version)
        problem(409, '委托原文或状态已更新。');
      if (zoneOf(db, row.owner_id) !== row.zone)
        problem(409, '玩家时区已更改，请重新核对委托。');
    };
    try {
      grant(row);
      try {
        release = reserveCapacity?.(row.mode);
      } catch (error) {
        if (error.status !== 503) throw error;
        nextDelay = 1000;
        return;
      }
      db.prepare("UPDATE shadow_jobs SET state='running',stage='正在读取日程',updated_at=? WHERE id=?").run(now(), row.id);
      const result = await plan({
        db, key, owner: row.owner_id, zone: row.zone, text: row.source_text,
        acceptedAt: row.source_at, runId: row.id, mode: row.mode,
        providerRevision: row.provider_revision, check, signal: controller.signal,
        checkpoint: row.checkpoint ? JSON.parse(row.checkpoint) : null,
        saveCheckpoint(value) {
          check();
          db.prepare('UPDATE shadow_jobs SET checkpoint=?,updated_at=? WHERE id=?').run(JSON.stringify(value), now(), row.id);
        },
        onProgress(stage) {
          check();
          const stages = { delegate_schedule: '委派日程查询', read_course_slots: '核对课程时段',
            delegate_plan: '委派行动规划', propose_task: '拟定计划' };
          if (Object.hasOwn(stages, stage))
            db.prepare('UPDATE shadow_jobs SET stage=?,updated_at=? WHERE id=?').run(stages[stage], now(), row.id);
        },
      });
      check();
      if (!result.declined && result.evidenceRevision !== calendarRevision(db, row.owner_id, row.zone, result.evidenceDate))
        problem(409, '课表发生变化，请重新拟定建议。');
      db.prepare(`UPDATE shadow_jobs SET state=?,stage=?,proposal=?,checkpoint=NULL,error=NULL,
        version=version+1,updated_at=? WHERE id=?`).run(result.declined ? 'declined' : 'ready',
        result.declined ? '未拟定计划' : '等待确认', JSON.stringify(result), now(), row.id);
    } catch (error) {
      if (!closed && !controller.signal.aborted) {
        let revoked = false;
        if (error.status === 403) {
          try {
            revoked = row.account_revision !== accountRevision(row.owner_id);
          } catch (readError) {
            error = readError;
          }
        }
        if (revoked) revoke(row);
        else db.prepare(`UPDATE shadow_jobs SET state='failed',stage='等待重试',error=?,version=version+1,
          updated_at=? WHERE id=? AND version=? AND state IN ('queued','running')`).run(
          error.status >= 400 && error.status < 500 ? error.message : '拟定建议暂未完成，可以重试。',
          now(), row.id, row.version);
      }
    } finally {
      release?.();
      active = undefined;
      schedule(nextDelay);
    }
  }

  function checkProvider(owner, mode, revision) {
    if (!['model', 'local'].includes(mode)) problem(400, '请选择对话模式。');
    if (mode === 'model') {
      const current = providerRevision(effectiveProvider(db, owner));
      if (!current || current !== revision) problem(409, '模型已更改，请重新核对提供方。');
      return current;
    }
    return null;
  }

  function delegate(owner, body) {
    const text = checkedText(body.text);
    if (!Array.isArray(body.scopes) || !body.scopes.includes('agenda')) problem(403, '请授权本次委托读取日程。');
    const provider = checkProvider(owner, body.mode, body.providerRevision);
    const voice = checkedVoiceSource(body.voiceSource,text);
    const account = accountRevision(owner);
    if (account === undefined) problem(403, '玩家账号已停用。');
    const id = randomUUID(), stamp = now();
    db.prepare(`INSERT INTO shadow_jobs
      (id,owner_id,state,source_text,source_at,zone,agenda_grant,account_revision,mode,provider_revision,stage,created_at,updated_at,voice_source)
      VALUES(?,?,'queued',?,?,?,1,?,?,?,'已接单',?,?,?)`)
      .run(id, owner, text, stamp, zoneOf(db, owner), account, body.mode, provider, stamp, stamp, voice && JSON.stringify(voice));
    schedule();
    return { id, version: 1 };
  }

  function change(owner, action, body) {
    if (action === 'delegate') return delegate(owner, body);
    const row = ownedJob(db, owner, body.id);
    if (action === 'job-confirm' && row.state === 'saved') {
      grant(row);
      const confirmation = row.proposal && JSON.parse(row.proposal).confirmation;
      if (!confirmation || body.version !== confirmation.version ||
          (body.title !== undefined && body.title !== confirmation.title) ||
          (body.dueDate !== undefined && date(body.dueDate) !== confirmation.dueDate))
        problem(409, '已在另一项操作中保存，请重新读取计划。');
      return { id: row.id, version: row.version };
    }
    if (!Number.isSafeInteger(body.version) || body.version !== row.version)
      problem(409, '这项委托已更新，请重新打开。');
    if (action === 'job-revoke') {
      revoke(row);
      return { id: row.id, version: row.version + 1 };
    }
    grant(row);
    if (row.state === 'cancelled') problem(409, '委托已取消。');
    const stamp = now();
    if (action === 'job-confirm') {
      if (row.state !== 'ready' || !row.proposal) problem(409, '委托还没有可确认的建议。');
      const proposal = JSON.parse(row.proposal);
      if (row.zone !== zoneOf(db, owner) ||
          proposal.evidenceRevision !== calendarRevision(db, owner, row.zone, proposal.evidenceDate))
        problem(409, '时区或课表已变更，请重新拟定建议后确认。');
      const task = persistTask(db, owner, {
        title: body.title ?? proposal.title,
        dueDate: date(body.dueDate === undefined ? proposal.dueDate : body.dueDate),
      });
      proposal.confirmation = { version: row.version, title: task.title, dueDate: task.dueDate };
      db.prepare(`UPDATE shadow_jobs SET state='saved',task_id=?,proposal=?,stage='已保存',version=version+1,updated_at=? WHERE id=?`)
        .run(task.id, JSON.stringify(proposal), stamp, row.id);
    } else if (action === 'job-cancel') {
      if (row.task_id) problem(409, '计划已经保存。');
      db.prepare(`UPDATE shadow_jobs SET state='cancelled',stage='已取消',proposal=NULL,checkpoint=NULL,error=NULL,
        version=version+1,updated_at=? WHERE id=?`).run(stamp, row.id);
    } else if (action === 'job-correct' || action === 'job-retry') {
      const correct = action === 'job-correct';
      if (!correct && !['failed','ready'].includes(row.state)) problem(409, '委托当前不能重试。');
      const text = correct ? checkedText(body.text) : row.source_text;
      const zone = zoneOf(db, owner);
      // A correction of the source on a saved task never repeats its business write.
      db.prepare(`UPDATE shadow_jobs SET source_text=?,source_version=source_version+?,
        source_at=?,voice_source=?,state=?,zone=?,stage=?,error=NULL,proposal=NULL,checkpoint=?,version=version+1,updated_at=? WHERE id=?`)
        .run(text, correct ? 1 : 0, correct ? stamp : row.source_at, correct ? null : row.voice_source, row.task_id ? 'saved' : 'queued',
          zone, row.task_id ? '原文已更正' : '等待处理', correct || zone !== row.zone ? null : row.checkpoint, stamp, row.id);
    } else problem(404, '未知委托操作。');
    if (active?.id === row.id) active.controller.abort();
    schedule();
    return { id: row.id, version: row.version + 1 };
  }

  schedule();
  return {
    change,
    get: (owner, id) => view(refreshGrant(ownedJob(db, owner, id))),
    taskSource(owner, taskId) {
      const job = db.prepare('SELECT * FROM shadow_jobs WHERE owner_id=? AND task_id=?').get(owner, taskId);
      if (job) {
        const current = refreshGrant(job);
        return current.agenda_grant ? { kind: 'job', id: current.id, text: current.source_text,
          version: current.source_version, at: current.source_at, voiceSource: current.voice_source && JSON.parse(current.voice_source) } : null;
      }
      // Keep the first linked exchange even when a later chat rescheduled the task.
      // Reading a different exchange after revocation would resurrect withdrawn evidence.
      const turn = db.prepare(`SELECT seq,conversation_id,prompt,created_at,
        json_extract(attachments,'$.scheduleSource') AS source, json_extract(attachments,'$.voiceSource') AS voice FROM shadow_turns
        WHERE owner_id=? AND json_type(attachments,'$.task')='object'
        AND json_extract(attachments,'$.task.id')=? ORDER BY seq LIMIT 1`).get(owner, taskId);
      if (!turn) return null;
      const source = turn.source ? JSON.parse(turn.source) : {};
      return source.revoked || !turn.prompt ? null : {
        kind: 'turn', id: turn.seq, conversationId: turn.conversation_id, text: turn.prompt,
        version: source.version ?? 1, at: source.updatedAt ?? turn.created_at, voiceSource: turn.voice && JSON.parse(turn.voice),
      };
    },
    list(owner, before) {
      let cursor;
      if (before) cursor = ownedJob(db, owner, before);
      const rows = db.prepare('SELECT * FROM shadow_jobs WHERE owner_id=?' +
        (cursor ? ' AND (created_at,id)<(?,?)' : '') + ' ORDER BY created_at DESC,id DESC LIMIT 21')
        .all(owner, ...(cursor ? [cursor.created_at, cursor.id] : []));
      const more = rows.length > 20;
      if (more) rows.pop();
      return { jobs: rows.map(row => view(refreshGrant(row))), before: more ? rows.at(-1).id : null };
    },
    close() {
      closed = true;
      clearTimeout(timer);
      active?.controller.abort();
    },
  };
}
