// Website owns ordinary account credentials. Shadow only reads the private index
// of eligible player sessions; its own admin sessions never enter that index.
import {readFileSync,statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {seal,unseal} from './secrets.mjs';
import {problem} from './domain-common.mjs';

export function sharedPlayerAuth(env,key) {
  const file=env.SHADOW_PLAYER_INDEX, origin=env.SHADOW_ACCOUNT_ORIGIN;
  if (!file && !origin) return null;
  if (!file || !isAbsolute(file) || !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin || '') || !env.SHADOW_ACCOUNT_INSTANCE)
    throw Error('共用账号需要固定的回环服务、身份实例及私有索引。');
  const scope='ordinary-website-session:'+env.SHADOW_ACCOUNT_INSTANCE;
  let fingerprint,users,logins,sessions;
  function index() {
    try {
      const st=statSync(file,{bigint:true});
      if (!st.isFile() || Number(st.mode)&0o027 || Date.now()-Number(st.mtimeMs)>15000) throw Error();
      const version=[st.dev,st.ino,st.ctimeNs,st.size].join(':');
      if (version!==fingerprint) {
        const doc=JSON.parse(readFileSync(file));
        if (doc.version!==1 || doc.instanceId!==env.SHADOW_ACCOUNT_INSTANCE) throw Error();
        users=new Map(doc.users.filter(u=>u.id!=='admin').map(u=>[u.id,{...u,role:'player',identity:'player'}]));
        logins=new Map([...users.values()].map(u=>[u.loginName||u.email,u]));
        sessions=new Map(doc.sessions.map(s=>[s.token,s]));
        fingerprint=version;
      }
    } catch {fingerprint=null; problem(503,'共用账号服务暂不可用，请稍后重试。');}
  }
  const digest=s=>createHash('sha256').update(s).digest('hex');
  function decode(token) {
    if (!token?.startsWith('p1.') || token.length>512) return;
    try {return unseal(key,token.slice(3),scope);} catch {return;}
  }
  function resolve(token) {
    const raw=decode(token);
    if (!raw) return null;
    index();
    const s=sessions.get(digest(raw));
    return s && s.expires>Date.now() ? users.get(s.userId) || null : null;
  }
  async function call(route,body,token,peer) {
    if (!['login','register','logout','account/profile','account/password','account/avatar'].includes(route.split('?')[0]))
      throw Error('不支持的账号操作');
    index();
    const raw=decode(token);
    const headers={'Origin':origin.replace('http:','https:'),
      'X-Community-Request':'1','Content-Type':'application/json','X-Real-IP':peer};
    if (raw) headers.Cookie='lingyi_session='+raw;
    const r=await fetch(origin+'/api/community/'+route,{headers,method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15000),
      ...(body && {body:JSON.stringify(body)})});
    if (!r.ok) {const error=await r.json().catch(()=>({}));problem(r.status,error.error || '账号服务暂不可用。');}
    if (route.startsWith('account/avatar?')) return Buffer.from(await r.arrayBuffer());
    const data=await r.json();
    if (data.user && (data.user.role!=='player' || data.user.id==='admin')) problem(403,'此登录入口仅用于普通玩家。');
    if (data.user) data.user.identity='player';
    if (route!=='login' && route!=='register') return {data};
    const canonical=/^lingyi_session=([a-f0-9]{64});/.exec(r.headers.getSetCookie()[0]||'')?.[1];
    if (!canonical) problem(503,'账号服务未返回玩家会话。');
    const wrapped='p1.'+seal(key,canonical,scope);
    const user=resolve(wrapped);
    if (!user || user.id!==data.user?.id) problem(503,'玩家身份尚未同步，请重试登录。');
    return {data,wrapped,user};
  }
  return {instanceId:env.SHADOW_ACCOUNT_INSTANCE,check:index,call,resolve,login(value){index();return logins.get(value);},revision(id){index();return users.get(id)?.accountRevision;}};
}
