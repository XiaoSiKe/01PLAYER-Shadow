import { createHmac, randomUUID } from 'node:crypto';
import { courseAction } from './domain-calendar.mjs';
import { command, committedCommand, problem } from './db.mjs';
import { seal, unseal } from './secrets.mjs';
import { checkPersonalHost, publicDispatcher } from './provider-network.mjs';
import { markRewards, flushRewards } from './rewards.mjs';

const hour = 3_600_000;
const scope = (owner, id) => JSON.stringify(['course-feed', owner, id]);

function calendarUrl(input) {
  try {
    if (typeof input !== 'string' || input.length > 8192) throw Error();
    const url = new URL(input.trim().replace(/^webcal:/i, 'https:'));
    if (url.protocol !== 'https:' || url.username || url.password) throw Error();
    checkPersonalHost(url.hostname);
    url.hash = '';
    return url;
  } catch { problem(400, '请输入有效的公网 HTTPS 或 webcal 日历订阅地址。'); }
}

async function readFeed(source, signal, fetchFeed) {
  let url = calendarUrl(source);
  try {
    for (let n = 0; n < 5; n++) {
      const response = await fetchFeed(url, { signal, dispatcher: publicDispatcher, redirect: 'manual',
        headers: { accept: 'text/calendar, application/octet-stream;q=0.8, */*;q=0.2' } });
      if ([301,302,303,307,308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) break;
        url = calendarUrl(new URL(location, url).href);
        continue;
      }
      if (!response.ok || !response.body) { await response.body?.cancel(); break; }
      const chunks = [];
      let length = 0;
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > 2_000_000) problem(413, '订阅课表超过 2 MB。');
        chunks.push(chunk);
      }
      const content = Buffer.concat(chunks).toString('utf8').trim();
      if (!/^BEGIN:VCALENDAR\s*$/im.test(content) || !/^END:VCALENDAR$/i.test(content.split(/\r?\n/).at(-1)))
        problem(400, '链接未返回 ICS 课表，请复制日历订阅地址。');
      return content;
    }
  } catch (e) { if ([400,413].includes(e.status)) throw e; }
  problem(502, '未能读取订阅课表，请检查地址或稍后重试。');
}

export function verifyCourseKeys(db, key, sample) {
  for (const row of db.prepare('SELECT owner_id,id,secret FROM course_subscriptions' + (sample ? ' LIMIT 1' : '')).iterate())
    unseal(key, row.secret, scope(row.owner_id, row.id));
}

export function createCourseSubscriptions({ db, key, accountRevision, fetchFeed = fetch }) {
  const previews = new Map();
  const stop = new AbortController();
  const read = (url, signal) => readFeed(url, AbortSignal.any([stop.signal, AbortSignal.timeout(15000), ...(signal ? [signal] : [])]), fetchFeed);
  const list = owner => db.prepare('SELECT id,host,synced_at AS syncedAt,failed FROM course_subscriptions WHERE owner_id=? ORDER BY host,id').all(owner);
  const get = (owner,id) => db.prepare('SELECT * FROM course_subscriptions WHERE owner_id=? AND id=?').get(owner,id);
  function apply(owner,id,ics) {
    const result = courseAction(db, owner, 'course.import', { calendarId:'subscription:'+id, ics }, { subscription:true });
    markRewards(db,owner);
    return result;
  }
  function saveRefresh(row, ics) {
    const now = Date.now();
    if (!db.prepare('UPDATE course_subscriptions SET revision=?,synced_at=?,next_sync=?,failed=0 WHERE owner_id=? AND id=? AND revision=?')
      .run(randomUUID(),now,now+hour,row.owner_id,row.id,row.revision).changes) problem(409,'订阅已更新，请重新查看。');
    return apply(row.owner_id,row.id,ics);
  }
  async function action({ owner, name, body, reqKey, check, ensureProfile, zone, signal }) {
    if (name === 'preview') {
      let snapshot = previews.get(owner);
      if (!body.previewId) {
        const url = calendarUrl(body.url);
        const ics = await read(url.href,signal);
        check();
        snapshot = { token:randomUUID(), url:url.href, ics, zone, expires:Date.now()+15*60_000 };
        previews.delete(owner);
        if (previews.size >= 24) previews.delete(previews.keys().next().value);
        previews.set(owner,snapshot);
      }
      if (!snapshot || snapshot.expires < Date.now() || (body.previewId && body.previewId !== snapshot.token))
        problem(409,'预览已过期，请重新预览链接。');
      return { ...courseAction(db,owner,'course-preview',{ics:snapshot.ics, previewZone:snapshot.zone, offset:body.offset}, {subscription:true}),
        previewId:snapshot.token };
    }
    const payload = { route:'course-feeds/'+name,body };
    const replay = committedCommand(db,owner,reqKey,payload);
    if (replay) return replay;
    if (name === 'subscribe') {
      const snapshot = previews.get(owner);
      if (!snapshot || snapshot.token !== body.previewId || snapshot.expires < Date.now() || snapshot.zone !== zone)
        problem(409,'请重新预览课表后确认订阅。');
      const id = createHmac('sha256',key).update(scope(owner,snapshot.url)).digest('hex');
      const result = command(db,owner,reqKey,payload,()=>{
        ensureProfile();
        const now = Date.now();
        db.prepare(`INSERT INTO course_subscriptions(owner_id,id,host,secret,revision,synced_at,next_sync)
          VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,id) DO UPDATE SET revision=excluded.revision,
          synced_at=excluded.synced_at,next_sync=excluded.next_sync,failed=0`)
          .run(owner,id,new URL(snapshot.url).hostname,seal(key,snapshot.url,scope(owner,id)),randomUUID(),now,now+hour);
        return { id, ...apply(owner,id,snapshot.ics) };
      });
      previews.delete(owner);
      return result;
    }
    if (!['remove','refresh'].includes(name)) problem(404,'订阅操作不存在。');
    const row = typeof body.id === 'string' && get(owner,body.id);
    if (!row) problem(404,'未找到这份课表订阅。');
    if (name === 'remove') return command(db,owner,reqKey,payload,()=>{
      db.prepare('DELETE FROM course_subscriptions WHERE owner_id=? AND id=?').run(owner,row.id);
      return {ok:true};
    });
    const ics = await read(unseal(key,row.secret,scope(owner,row.id)),signal);
    check();
    return command(db,owner,reqKey,payload,()=>saveRefresh(row,ics));
  }
  let running = false;
  async function syncDue() {
    if (running || stop.signal.aborted) return;
    running = true;
    try {
      for (const [owner, snapshot] of previews) if (snapshot.expires <= Date.now()) previews.delete(owner);
      const rows = db.prepare('SELECT * FROM course_subscriptions WHERE next_sync<=? ORDER BY next_sync LIMIT 12').all(Date.now());
      for (const row of rows) {
        if (stop.signal.aborted) break;
        const revision = accountRevision(row.owner_id);
        try {
          if (revision === undefined) throw Error();
          const ics = await read(unseal(key,row.secret,scope(row.owner_id,row.id)));
          if (stop.signal.aborted || accountRevision(row.owner_id) !== revision) continue;
          db.exec('BEGIN IMMEDIATE');
          try { saveRefresh(row,ics); flushRewards(db); db.exec('COMMIT'); }
          catch (e) { db.exec('ROLLBACK'); throw e; }
        } catch {
          if (!stop.signal.aborted) db.prepare('UPDATE course_subscriptions SET failed=1,next_sync=? WHERE owner_id=? AND id=? AND revision=?')
            .run(Date.now()+15*60_000,row.owner_id,row.id,row.revision);
        }
      }
    } finally { running = false; }
  }
  const timer = setInterval(()=>void syncDue().catch(()=>{}),60_000).unref();
  return { list, action, syncDue, close() { clearInterval(timer); stop.abort(); previews.clear(); } };
}
