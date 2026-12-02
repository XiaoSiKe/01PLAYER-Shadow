// Exercise model deployment and rollback on one disposable instance.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSuite} from '../server/api.mjs';

const file = process.argv[2];
if (!file) throw Error('请传入 16 kHz 单声道 PCM16 WAV 文件。');
const wav = await readFile(file);
assert.equal(wav.toString('ascii',0,4),'RIFF');
assert.equal(wav.toString('ascii',8,12),'WAVE');
let pcm, format;
for (let at=12; at+8<=wav.length;) {
  const size=wav.readUInt32LE(at+4), data=at+8;
  assert.ok(data+size<=wav.length);
  const name=wav.toString('ascii',at,at+4);
  if (name==='fmt ') format=[wav.readUInt16LE(data),wav.readUInt16LE(data+2),wav.readUInt32LE(data+4),wav.readUInt16LE(data+14)];
  if (name==='data') pcm=wav.subarray(data,data+size);
  at=data+size+(size%2);
}
assert.deepEqual(format,[1,1,16000,16]);
assert.ok(pcm?.length);
const directory=await mkdtemp(join(tmpdir(),'shadow-rollback-'));
const credentials={name:'切换验收',email:'rollback@example.test',password:randomUUID()};
let cookie,taskId;
try {
  for (const [index,setting] of ['480','160','unavailable','480'].entries()) {
    const fail=setting==='unavailable';
    const suite=createSuite({env:{...process.env,PLAYER_DATA_DIR:directory,
      PLAYER_ASR_CHUNK_MS:fail?'160':setting,...(fail && {PLAYER_ASR_HOME:join(directory,'unavailable')})}});
    const server=createServer((req,res)=>suite.handle(req,res,()=>{res.writeHead(404);res.end();}));
    try {
      await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
      const origin='http://127.0.0.1:'+server.address().port;
      async function api(path, data, status=200) {
        const response=await fetch(origin+'/api/'+path,{method:data===undefined?'GET':'POST',
          headers:{origin, cookie:cookie || '', 'Content-Type':'application/json','X-Player-Request':'1','X-Community-Request':'1','Idempotency-Key':randomUUID()},
          ...(data!==undefined && {body:JSON.stringify(data)})});
        if(response.headers.has('set-cookie')) cookie=response.headers.get('set-cookie').split(';')[0];
        assert.equal(response.status,status,path);
        return response.json();
      }
      if (!index) {
        await api('community/register',credentials);
        taskId=(await api('player/v1/domains/task.save',{title:'保留的验收待办'})).id;
      }
      assert.equal((await api('player/v1/shadow/task?id='+taskId)).id,taskId);
      await suite.prewarmVoice();
      const readiness=await fetch(origin+'/api/player/v1/voice/ready');
      assert.equal(readiness.status,fail?503:200);
      assert.match(readiness.headers.get('cache-control') || '',/no-store/);
      assert.equal(readiness.headers.get('set-cookie'),null);
      assert.deepEqual(await readiness.json(),{status:fail?'missing':'ready'});
      const sessionId=randomUUID();
      const voice=(action,body={},status)=>api('player/v1/voice/'+action,{sessionId,...body},status);
      const start=await voice('start',{},fail?503:200);
      if (fail) {
        assert.equal((await api('player/v1/shadow/task?id='+taskId)).title,'保留的验收待办');
        console.log(JSON.stringify({stage:'识别进程不可用',voiceStatus:503,taskId}));
        continue;
      }
      assert.ok(start.model.startsWith('X-ASR-'+setting+'ms'));
      const texts=new Map();
      const collect=({events})=>{for(const e of events) if(e.text) texts.set(e.segment,e.text);};
      let seq=0;
      for(let i=0;i<pcm.length;i+=12800) collect(await voice('chunk',{seq:++seq,pcm:pcm.subarray(i,i+12800).toString('base64')}));
      collect(await voice('finish',{seq}));
      const transcript=[...texts.values()].join('');
      assert.ok(transcript.trim());
      assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
      console.log(JSON.stringify({stage:index===3?'已回退':'已启用',model:start.model,transcribedChars:transcript.length,taskId}));
    } finally {server.closeAllConnections();await new Promise(ok=>server.close(ok));suite.close();}
  }
} finally {await rm(directory,{recursive:true,force:true});}
