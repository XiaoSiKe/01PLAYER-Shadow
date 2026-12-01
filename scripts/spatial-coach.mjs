import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { coachCard, resultSchema } from '../server/coach-protocol.mjs';

function suggest(text, sourceMessageId) {
  const movement = /通行|人流|动线|停留|交叉/.test(text);
  const evidence = text.slice(0,200);
  return { schema:resultSchema, sourceMessageId, evidence,
    issue:movement ? '核对反馈涉及的通行与停留位置。' : '核对这段反馈能否在当前方案中定位。',
    title:movement ? '在底图上叠画通行线与停留区' : '在方案底图上标出反馈所指的位置',
    criterion:movement ? '一张标出通行线、停留区及交叉点或无交叉说明的图。' : '一张注明原话、位置和仍需现场验证之处的图。' };
}

// A deterministic reference peer for local interoperability. It uses its own database and no Shadow accounts.
export function spatialCoachServer({ token, database, advertisedEndpoint }) {
  if (!token) throw Error('请先设置 SHADOW_COACH_TOKEN。');
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, message TEXT NOT NULL UNIQUE, context TEXT NOT NULL,
    source TEXT NOT NULL,state TEXT NOT NULL,result TEXT)`);
  let endpoint, work;
  function wake() {
    if (work) return;
    work = setImmediate(() => {
      work = null;
      const rows = db.prepare("SELECT * FROM jobs WHERE state='SUBMITTED' LIMIT 32").all();
      const finish = db.prepare("UPDATE jobs SET state='COMPLETED',result=? WHERE id=? AND state='SUBMITTED'");
      for (const row of rows) finish.run(JSON.stringify(suggest(row.source,row.message)),row.id);
      if (rows.length === 32) wake();
    });
  }
  const asTask = row => {
    const task = { id:row.id, contextId:row.context, status:{state:'TASK_STATE_' + row.state} };
    if (row.state === 'COMPLETED') task.artifacts = [{artifactId:row.id + '-result',
      parts:[{mediaType:'application/json',data:JSON.parse(row.result)}]}];
    return task;
  };
  const server = createServer(async (req,res) => {
    const send = (status, value, type = 'application/a2a+json') => {
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store'}); res.end(JSON.stringify(value));
    };
    const error = (status,title) => send(status,{type:'about:blank',title,status},'application/problem+json');
    try {
      if (req.method === 'GET' && req.url === '/.well-known/agent-card.json')
        return send(200,coachCard(endpoint),'application/json');
      if (req.headers.authorization !== 'Bearer ' + token) return error(401,'Unauthorized');
      if (req.headers['a2a-version'] !== '1.0') return error(400,'A2A-Version 1.0 required');
      if (req.method === 'POST' && req.url === '/a2a/message:send') {
        let size = 0; const chunks = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 16000) return error(413,'Message too large');
          chunks.push(chunk);
        }
        const {message} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const text = message?.parts?.length === 1 && message.parts[0].text;
        if (!message || message.role !== 'ROLE_USER' || message.taskId || typeof text !== 'string' || !text.trim() || text.length > 2400 ||
          ![message.messageId,message.contextId].every(value=>typeof value === 'string' && /^[\w-]{1,160}$/.test(value))) return error(400,'Invalid message');
        let row = db.prepare('SELECT * FROM jobs WHERE message=?').get(message.messageId);
        if (row && (row.source !== text || row.context !== message.contextId)) return error(409,'Message differs');
        if (!row) {
          db.prepare("INSERT INTO jobs(id,message,context,source,state) VALUES(?,?,?,?,'SUBMITTED')").run(randomUUID(),message.messageId,message.contextId,text);
          row = db.prepare('SELECT * FROM jobs WHERE message=?').get(message.messageId);
          wake();
        }
        return send(200,{task:asTask(row)});
      }
      const route = /^\/a2a\/tasks\/([\w-]+)(:cancel)?$/.exec(req.url);
      if (!route || req.method !== (route[2] ? 'POST' : 'GET')) return error(404,'Unknown operation');
      const row = db.prepare('SELECT * FROM jobs WHERE id=?').get(route[1]);
      if (!row) return error(404,'Unknown task');
      if (route[2] && row.state === 'COMPLETED') return error(409,'Task already completed');
      if (route[2] && row.state === 'SUBMITTED') {
        row.state = 'CANCELED';
        db.prepare('UPDATE jobs SET state=? WHERE id=?').run(row.state,row.id);
      }
      send(200,asTask(row));
    } catch { if (!res.headersSent) error(400,'Invalid request'); else res.destroy(); }
  });
  server.on('listening',() => { endpoint = advertisedEndpoint || 'http://127.0.0.1:' + server.address().port + '/a2a'; wake(); });
  server.on('close',() => { clearImmediate(work); db.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const database = process.env.COACH_DATABASE || join(homedir(),'.local','share','01player-coach','jobs.sqlite');
  mkdirSync(dirname(database),{recursive:true,mode:0o700});
  const server = spatialCoachServer({token:process.env.SHADOW_COACH_TOKEN,database});
  server.listen(Number(process.env.COACH_PORT ?? 4198),'127.0.0.1',() => {
    console.log('空间设计教练示例已就绪：http://127.0.0.1:' + server.address().port + '/a2a');
  });
}
