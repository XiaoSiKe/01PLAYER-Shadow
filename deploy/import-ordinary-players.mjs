// Run against a restored website snapshot first; --apply only against a stopped writer.
import {existsSync,realpathSync,readFileSync,writeFileSync,renameSync,lstatSync,chownSync,chmodSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

export function reconcileOrdinaryPlayers(website,shadow) {
  if (!website.instanceId || !shadow.instanceId || website.instanceId===shadow.instanceId ||
      website.demo!==false || shadow.demo!==false) throw Error('需要两个不同的正式身份实例。');
  const retired=new Set(website.deletedUserIds||[]),shadowRetired=new Set(shadow.deletedUserIds||[]);
  const ids=new Map(website.users.map(u=>[u.id,u]));
  const logins=new Map();
  const names=u=>[u.email,u.loginName].filter(Boolean).map(s=>s.toLowerCase());
  for (const u of website.users) for (const name of names(u)) logins.set(name,u.id);
  const additions=[];
  for (const u of shadow.users) {
    const existing=ids.get(u.id);
    if(u.role!=='player') {
      if(existing || names(u).some(n=>logins.has(n))) throw Error('站点专属账号与官网现有账号冲突。');
      continue;
    }
    if(!u.email || !u.password || u.id==='admin' || retired.has(u.id) || shadowRetired.has(u.id) ||
       names(u).some(n=>logins.has(n) && logins.get(n)!==u.id)) throw Error('普通账号存在归属冲突，未写入。');
    if(existing) {
      if(existing.role!=='player' || existing.email!==u.email || existing.password!==u.password ||
         (existing.accountRevision??0)!==(u.accountRevision??0) || (existing.status??'active')!==(u.status??'active'))
        throw Error('同一 ID 的现有凭据、状态或权限不一致，未写入。');
      continue;
    }
    ids.set(u.id,u);for(const n of names(u))logins.set(n,u.id);
    // Website staff privileges can also be carried by the identity field on a
    // role=player account. Never import that site-specific grant or staff history.
    const {id,email,loginName,password,name,role,createdAt,accountRevision,status,university,bio,avatar}=u;
    const user={id,email,password,name,role};
    for (const [key,value] of Object.entries({loginName,createdAt,accountRevision,status,university,bio,avatar}))
      if (value!==undefined) user[key]=value;
    additions.push(user);
  }
  if(website.users.some(u=>shadowRetired.has(u.id))) throw Error('官网身份与 Shadow 注销记录冲突。');
  return {next:{...website,users:[...website.users,...additions]},added:additions.length};
}

if(process.argv[1] && existsSync(process.argv[1]) && import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href) {
  const [web,shadow,flag]=process.argv.slice(2);
  if(!web || !shadow || (flag && flag!=='--apply')) throw Error('参数：官网身份文件 Shadow身份文件 [--apply]');
  const info=lstatSync(web);if(!info.isFile() || !lstatSync(shadow).isFile())throw Error('需要普通文件。');
  const bytes=readFileSync(web),source=readFileSync(shadow);
  const {next,added}=reconcileOrdinaryPlayers(JSON.parse(bytes),JSON.parse(source));
  if(flag && added) {
    const tmp=web+'.ordinary-'+randomUUID();
    try {
      writeFileSync(tmp,JSON.stringify(next,null,2),{flag:'wx',mode:0o600});
      chownSync(tmp,info.uid,info.gid);chmodSync(tmp,0o600);
      if(!readFileSync(web).equals(bytes) || !readFileSync(shadow).equals(source))throw Error('身份库已变化，请核对写入服务。');
      renameSync(tmp,web);
    }finally{rmSync(tmp,{force:true});}
  }
  console.log(JSON.stringify({mode:flag?'apply':'preview',added,websiteAccounts:next.users.length,instanceId:next.instanceId}));
}
