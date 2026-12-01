import { createHmac } from 'node:crypto';
import { command, committedCommand, problem } from './db.mjs';
import { seal, unseal } from './secrets.mjs';

const previewLifetime = 5 * 60_000;
const webhookPattern = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9_-]{1,256}$/u;
const beijingTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

function field(value, maxBytes) {
  const text = String(value || '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replaceAll('<', '＜').replaceAll('>', '＞').replaceAll('@', '＠').trim();
  if (Buffer.byteLength(text) <= maxBytes) return text || '未填写';
  let length = 3, result = '';
  for (const char of text) {
    length += Buffer.byteLength(char);
    if (length > maxBytes) break;
    result += char;
  }
  return result + '…';
}

function reminderContent(task) {
  const source = URL.parse(task.sourceUrl);
  if (!source || source.protocol !== 'https:' || source.username || source.password || source.port ||
      !/^(?:[a-z0-9-]+\.)*feishu\.cn$/u.test(source.hostname))
    problem(409, '飞书任务缺少可分享的原记录链接。');
  const due = task.deadline ? new Date(task.deadline) : null;
  const date = due && Number.isFinite(due.getTime()) ? beijingTime.format(due) + '（北京时间）' : '未填写';
  const content = ['零一玩家 · 飞书任务提醒', field(task.title, 480), '负责人　' + field(task.owner, 280),
    '截止时间　' + date, '状态　' + field(task.status, 180), source.href].join('\n');
  if (Buffer.byteLength(content) > 2048) problem(413, '任务提醒超过企业微信文本长度限制。');
  return content;
}

function inputs(body, send) {
  const allowed = send ? ['selection', 'confirmation'] : ['selection', 'repeat'];
  if (!body || Array.isArray(body) || Object.keys(body).some(key => !allowed.includes(key)) ||
      typeof body.selection !== 'string' || !body.selection || body.selection.length > 16384 ||
      (body.repeat !== undefined && (typeof body.repeat !== 'string' || !body.repeat || body.repeat.length > 2048)) ||
      (send && (typeof body.confirmation !== 'string' || !body.confirmation || body.confirmation.length > 2048)))
    problem(400, '请选择一条飞书任务并核对提醒。');
}

export function createWecom({ db, key, env, demo, readTask, fetchWebhook = fetch }) {
  const webhook = env.WECOM_WEBHOOK_URL || '';
  const destination = (env.WECOM_GROUP_NAME || '').trim();
  const senders = new Set((env.WECOM_SENDER_IDS || '').split(',').map(id => id.trim()).filter(Boolean));
  const configured = webhookPattern.test(webhook) && destination && destination.length <= 100 &&
    !/[\p{Cc}\p{Cf}]/u.test(destination) && senders.size > 0;
  function status(owner) {
    let setup = '';
    if (demo) setup = '请在个人模式打开企业微信群提醒。';
    else if (!configured) setup = '等待管理员配置企业微信群、Webhook 和提醒发送人。';
    else if (!senders.has(owner)) setup = '当前玩家没有向这个企业微信群发送提醒的权限。';
    return { ready: !setup, destination: setup ? '' : destination, setup };
  }
  function authorize(owner, check) {
    check();
    const { setup } = status(owner);
    if (setup) problem(demo || configured ? 403 : 503, setup);
  }
  const digest = (...parts) => createHmac('sha256', key).update(JSON.stringify(['wecom-task-reminder', ...parts])).digest('hex');
  const scope = owner => JSON.stringify(['wecom-task-preview', owner]);
  const latest = db.prepare(`SELECT id,state,retry_after FROM wecom_task_reminders WHERE message_digest=?
    AND state IN ('sent','unknown') ORDER BY rowid DESC LIMIT 1`);
  const successor = db.prepare(`SELECT id FROM wecom_task_reminders WHERE message_digest=?
    AND predecessor=? AND state IN ('sent','unknown')`);
  const byId = db.prepare('SELECT state FROM wecom_task_reminders WHERE id=?');
  async function rendered(owner, selection, check) {
    const content = reminderContent(await readTask(owner, selection, check));
    authorize(owner, check);
    return { content, message: digest('message', webhook, content) };
  }
  async function preview(owner, body, check) {
    authorize(owner, check);
    inputs(body, false);
    const { content, message } = await rendered(owner, body.selection, check);
    const previous = latest.get(message);
    const proof = { message, selection: digest('selection', body.selection), destination,
      predecessor: previous?.id || '', expires: Date.now() + previewLifetime };
    if (body.repeat) {
      const repeat = openProof(owner, body.repeat, 'repeat');
      if (!previous || previous.retry_after > Date.now() || repeat.predecessor !== previous.id ||
          repeat.message !== message || repeat.selection !== proof.selection)
        problem(409, '任务或投递记录已更新，请重新打开预览。');
    } else if (previous) {
      const repeat = previous.retry_after <= Date.now()
        ? seal(key, JSON.stringify({ ...proof, type: 'repeat' }), scope(owner)) : '';
      return { destination, content, state: previous.state, confirmation: '', repeat };
    }
    const confirmation = seal(key, JSON.stringify({ ...proof, type: 'send' }), scope(owner));
    return { destination, content, state: 'ready', confirmation, repeat: '' };
  }
  function openProof(owner, token, type) {
    let proof;
    try { proof = JSON.parse(unseal(key, token, scope(owner))); } catch {}
    if (!proof || proof.type !== type || proof.expires <= Date.now() || proof.destination !== destination)
      problem(409, '请重新预览这条任务的群提醒。');
    return proof;
  }
  function replay(id) {
    return { state: byId.get(id)?.state || 'unknown', replayed: true };
  }
  async function send(owner, body, reqKey, check) {
    authorize(owner, check);
    inputs(body, true);
    const action = { route: 'wecom/send', body };
    const saved = committedCommand(db, owner, reqKey, action);
    if (saved) return replay(saved.id);
    const proof = openProof(owner, body.confirmation, 'send');
    if (proof.selection !== digest('selection', body.selection))
      problem(409, '请重新预览这条任务的群提醒。');
    const { message, content } = await rendered(owner, body.selection, check);
    if (message !== proof.message || proof.expires <= Date.now())
      problem(409, '预览已过期或飞书任务已更新，请重新预览。');

    // Reserve before starting the POST. Any interruption leaves an uncertain result that cannot trigger another send.
    const reservation = command(db, owner, reqKey, action, () => {
      const id = digest('attempt', owner, body.confirmation);
      if (byId.get(id)) return { id, created: false };
      const existing = successor.get(message, proof.predecessor);
      if (existing) return { id: existing.id, created: false };
      db.prepare(`INSERT INTO wecom_task_reminders(id,owner_id,message_digest,predecessor,retry_after,state)
        VALUES(?,?,?,?,?,'unknown')`).run(id, owner, message, proof.predecessor, Date.now() + 60_000);
      return { id, created: true };
    });
    if (reservation.replayed || !reservation.created) return replay(reservation.id);

    let state = 'unknown';
    try {
      const response = await fetchWebhook(webhook, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ msgtype: 'text', text: { content } }),
      });
      if (response.ok) {
        const result = await response.json();
        if (Number.isSafeInteger(result?.errcode)) state = result.errcode === 0 ? 'sent' : 'rejected';
      }
    } catch {
      // A lost reply does not identify whether WeCom accepted the POST.
    }
    db.prepare('UPDATE wecom_task_reminders SET state=?,retry_after=0 WHERE id=?').run(state, reservation.id);
    return { state, replayed: false };
  }
  return { status, preview, send };
}
