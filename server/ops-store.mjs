import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const day = 86400000;
const iso = value => value == null ? null : new Date(value).toISOString();
export function badInput(message) { throw Object.assign(new Error(message), { status: 400 }); }
function integer(value, fallback, maximum) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > maximum) badInput('分页或编号参数超出范围。');
  return n;
}
function period(value) {
  if (value == null || value === '') return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) badInput('时间筛选无效，请使用 ISO 日期。');
  return t;
}
function search(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || value.length > 200) badInput('筛选内容过长。');
  return value.trim().toLowerCase();
}
const sample = row => row && { id:row.id, at:iso(row.at), status:row.status, health:JSON.parse(row.health) };
const scan = row => row && { id:row.id, status:row.status, trigger:row.trigger, startedAt:iso(row.at), finishedAt:iso(row.finished),
  checkedAt:iso(row.checked), total:row.total, changed:row.changed, errors:row.errors, updates:row.updates, message:row.message };
const event = row => ({ id:row.id, at:iso(row.at), level:row.level, category:row.category, message:row.message });
const triggerLabel = {manual:'手动',scheduled:'定时',import:'导入'};

export function openOpsStore(dir) {
  const db = new DatabaseSync(join(dir, 'operations.sqlite'));
  try {
    // One writer owns this store. Return promptly if another SQLite client
    // holds the file so monitoring cannot stall the shared HTTP event loop.
    db.exec(`PRAGMA busy_timeout=25; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER, hours INTEGER);
    CREATE TABLE IF NOT EXISTS samples (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, status TEXT NOT NULL, health TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS sample_time ON samples(at);
    CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, level TEXT NOT NULL, category TEXT NOT NULL, message TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS log_time ON logs(at);
    CREATE TABLE IF NOT EXISTS scans (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, finished INTEGER, checked INTEGER, trigger TEXT NOT NULL, run_key TEXT,
      status TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', total INTEGER DEFAULT 0, changed INTEGER DEFAULT 0, errors INTEGER DEFAULT 0,
      updates INTEGER DEFAULT 0, dsh TEXT, changes TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS single_scan ON scans(status) WHERE status='running';
    CREATE TABLE IF NOT EXISTS scan_receipts (digest TEXT PRIMARY KEY,scan_id INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS receipt_scan ON scan_receipts(scan_id);
    CREATE TABLE IF NOT EXISTS expired_scans (id INTEGER PRIMARY KEY,status TEXT NOT NULL,trigger TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sources (id INTEGER PRIMARY KEY AUTOINCREMENT, scan_id INTEGER NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, candidate TEXT NOT NULL, searchable TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(scan_id,source_id));
    CREATE INDEX IF NOT EXISTS source_page ON sources(scan_id,id);
    `);
  } catch (error) { db.close(); throw error; }
  const byId = id => db.prepare('SELECT * FROM scans WHERE id=?').get(id);
  function log(at, level, category, message) {
    db.prepare('INSERT INTO logs(at,level,category,message) VALUES(?,?,?,?)').run(at,level,category,message);
  }
  function list(table, transform, params = {}, now) {
    const limit = integer(params.limit, 50, 100), before = integer(params.before, null, Number.MAX_SAFE_INTEGER);
    let from = period(params.from), to = period(params.to);
    const where = [], values = [];
    function filter(sql, value) { where.push(sql); values.push(value); }
    if (params.range) {
      const span = { '24h':day, '7d':7*day, '30d':30*day }[params.range];
      if (!Number.isFinite(span)) badInput('请选择 24h、7d 或 30d。');
      to ??= now; from ??= to-span;
    }
    if (from !== null && to !== null && from > to) badInput('起始时间晚于结束时间。');
    if (from !== null) filter('at>=?',from);
    if (to !== null) filter('at<=?',to);
    if (before !== null) filter('id<?',before);
    for (const field of table==='logs' ? ['level','category'] : ['status']) {
      if (params[field]) filter(field+'=?',search(params[field]));
    }
    const q = search(params.q);
    if (q && table==='logs') filter("instr(lower(category || ' ' || message),?)>0",q);
    if (q && table==='scans') filter("instr(lower(status || ' ' || message || ' ' || coalesce(dsh,'')),?)>0",q);
    const clause = where.length ? ' WHERE '+where.join(' AND ') : '';
    if (table==='samples' && (params.bucket===true || params.bucket==='true' || params.bucket==='1')) {
      if (from===null || to===null || before!==null) badInput('趋势分桶需要时间范围，不能与游标混用。');
      const recent = db.prepare('SELECT * FROM samples'+clause+' ORDER BY id DESC LIMIT ?').all(...values,limit+1);
      if (recent.length<=limit) return {items:recent.map(transform),nextBefore:null};
      const extent=db.prepare('SELECT min(at) AS first,max(at) AS last FROM samples'+clause).get(...values);
      const width = Math.max(1, Math.ceil((extent.last-extent.first+1)/limit));
      const rows = db.prepare('SELECT * FROM samples WHERE id IN (SELECT max(id) FROM samples'+clause+
        ' GROUP BY CAST((at-?)/? AS INTEGER)) ORDER BY id DESC').all(...values,extent.first,width);
      return { items:rows.map(transform), nextBefore:null };
    }
    const rows = db.prepare('SELECT * FROM '+table+clause+' ORDER BY id DESC LIMIT ?').all(...values,limit+1);
    const more = rows.length>limit;
    if (more) rows.pop();
    return { items:rows.map(transform),nextBefore:more ? rows.at(-1).id : null };
  }
  return {
    log, close:()=>db.close(),
    settings:()=>db.prepare('SELECT enabled,hours FROM settings WHERE id=1').get(),
    configure(enabled,hours) { db.prepare('INSERT OR REPLACE INTO settings VALUES(1,?,?)').run(+enabled,hours); },
    recordSample(at,status,health) {
      const {lastInsertRowid} = db.prepare('INSERT INTO samples(at,status,health) VALUES(?,?,?)').run(at,status,JSON.stringify(health));
      return { id:Number(lastInsertRowid),at:iso(at),status,health };
    },
    lastSample:()=>sample(db.prepare('SELECT * FROM samples ORDER BY id DESC LIMIT 1').get()) ?? null,
    lastScan:()=>scan(db.prepare('SELECT * FROM scans ORDER BY id DESC LIMIT 1').get()) ?? null,
    lastRun:()=>scan(db.prepare("SELECT * FROM scans WHERE trigger<>'import' ORDER BY id DESC LIMIT 1").get()) ?? null,
    samples:(q,now)=>list('samples',sample,q,now), logs:(q,now)=>list('logs',event,q,now), scans:(q,now)=>list('scans',scan,q,now),
    running() {
      const row=db.prepare("SELECT * FROM scans WHERE status='running'").get();
      return row && {...scan(row),runKey:row.run_key};
    },
    receipt(digest) {
      const row=db.prepare('SELECT scan_id FROM scan_receipts WHERE digest=?').get(digest);
      if (!row) return null;
      const current=byId(row.scan_id);
      if (current) return scan(current);
      const tombstone=db.prepare('SELECT * FROM expired_scans WHERE id=?').get(row.scan_id);
      return {...tombstone,expired:true,startedAt:null,finishedAt:null,checkedAt:null,total:null,updates:null,changed:null,errors:null,message:'原扫描历史已到保留期限。'};
    },
    linkReceipt(digest,id) { db.prepare('INSERT INTO scan_receipts VALUES(?,?)').run(digest,id); },
    begin(at,trigger,key,digest) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const id = db.prepare("INSERT INTO scans(at,trigger,run_key,status) VALUES(?,?,?,'running')").run(at,trigger,key).lastInsertRowid;
        if (digest) db.prepare('INSERT INTO scan_receipts VALUES(?,?)').run(digest,id);
        if (trigger!=='import') log(at,'info','updates','已受理'+triggerLabel[trigger]+'上游扫描 #'+id+'。');
        db.exec('COMMIT'); return scan(byId(id));
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    interrupt(at) {
      return Number(db.prepare("UPDATE scans SET status='interrupted',finished=?,message='上次服务在扫描完成前退出。' WHERE status='running'").run(at).changes);
    },
    finish(id,at,status,message,report) {
      const rows = report?.rows ?? [], dsh = report?.dsh ?? {}, changes = report?.changes ?? [];
      db.exec('BEGIN IMMEDIATE');
      try {
        const run=byId(id);
        if (!run || run.status!=='running') throw Error('扫描状态已变化。');
        const insert = db.prepare('INSERT INTO sources(scan_id,source_id,type,status,candidate,searchable,data) VALUES(?,?,?,?,?,?,?)');
        for (const row of rows) {
          if (typeof row.id!=='string' || typeof row.type!=='string' || typeof row.name!=='string' || typeof row.status!=='string')
            throw Error('上游报告含无效来源。');
          const candidate = row.type!=='dsh' ? '' : dsh.attempt?.status==='failed' ? '候选验证失败'
            : dsh.error || dsh.missing?.length || dsh.incompatible?.length ? '候选阻塞'
              : dsh.candidates?.some(c=>c.attempt?.status==='failed') ? '历史候选失败' : '';
          const index = [row.id,row.name,row.latest,row.error,row.status,row.type,
            ...(row.uses ?? []).map(u=>u.module+' '+(u.local ?? '')), candidate,
            ...(row.type==='dsh' ? [JSON.stringify(dsh)] : [])].filter(Boolean).join(' ').toLowerCase();
          insert.run(id,row.id,row.type,row.status,candidate,index,JSON.stringify(row));
        }
        db.prepare('UPDATE scans SET finished=?,checked=?,status=?,message=?,total=?,changed=?,errors=?,updates=?,dsh=?,changes=? WHERE id=? AND status=\'running\'')
          .run(at,report ? Date.parse(report.checkedAt) : null,status,message,rows.length,changes.length,rows.filter(r=>r.error).length,
            rows.filter(r=>r.status==='待评估').length,report ? JSON.stringify(dsh) : null,report ? JSON.stringify(changes) : null,id);
        const level=status==='completed' ? 'info' : ['failed','timed_out'].includes(status) ? 'error' : 'warn';
        log(at,level,'updates',triggerLabel[run.trigger]+'扫描 #'+id+' · '+message+(report?' 来源 '+rows.length+' 个。':''));
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    sources(params = {}) {
      const id = integer(params.scanId,null,Number.MAX_SAFE_INTEGER);
      const row = id ? byId(id) : db.prepare('SELECT * FROM scans WHERE checked IS NOT NULL ORDER BY id DESC LIMIT 1').get();
      if (id && !row) throw Object.assign(new Error('未找到这次扫描。'),{status:404});
      if (!row) return {scan:null,items:[],total:0,nextBefore:null,dsh:{},changes:[]};
      const where=['scan_id=?'], values=[row.id];
      if (params.type) { where.push('type=?'); values.push(search(params.type)); }
      if (params.status) { where.push('(status=? OR candidate=?)'); values.push(search(params.status),search(params.status)); }
      if (params.q) { where.push('instr(searchable,?)>0'); values.push(search(params.q)); }
      const base=' FROM sources WHERE '+where.join(' AND ');
      const total=db.prepare('SELECT count(*) AS n'+base).get(...values).n;
      const before=integer(params.before,null,Number.MAX_SAFE_INTEGER), limit=integer(params.limit,50,100);
      const rows=db.prepare('SELECT id,candidate,data'+base+(before ? ' AND id<?' : '')+' ORDER BY id DESC LIMIT ?')
        .all(...values,...(before ? [before] : []),limit+1);
      const more=rows.length>limit; if (more) rows.pop();
      return {scan:scan(row),items:rows.map(r=>({...JSON.parse(r.data),rowId:r.id,...(r.candidate && {candidateStatus:r.candidate})})),total,
        nextBefore:more ? rows.at(-1).id : null,dsh:JSON.parse(row.dsh ?? '{}'),changes:JSON.parse(row.changes ?? '[]')};
    },
    prune(at) {
      for (const table of ['samples','logs']) db.prepare('DELETE FROM '+table+' WHERE at<?').run(at);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare(`INSERT OR IGNORE INTO expired_scans SELECT id,status,trigger FROM scans
          WHERE finished<? AND EXISTS(SELECT 1 FROM scan_receipts WHERE scan_id=scans.id)`).run(at);
        db.prepare("DELETE FROM scans WHERE finished<? AND status<>'running'").run(at);
        db.exec('COMMIT');
      } catch (error) {db.exec('ROLLBACK');throw error;}
    },
  };
}
