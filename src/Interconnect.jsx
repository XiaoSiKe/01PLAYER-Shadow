import { useEffect, useState } from 'react';
import { playerPath, request } from './api';
import { Icon } from './icons';
import { Button } from './kit';
import { mobilePageName, sections } from './navigation';
import McpReader from './McpReader';
import Whoop from './Whoop';
import FeishuKnowledge from './FeishuKnowledge';
import FeishuExcerpt from './FeishuExcerpt';
import './interconnect.css';

const categories = ['推荐','硬件','健康','办公','学习','理财','生活'];
const catalog = [
  { name:'WHOOP', icon:'heart', categories:['硬件','健康'], detail:'授权读取睡眠、恢复与训练指标', route:'interconnect-whoop', recommended:true },
  { name:'飞书个人知识库', icon:'book', categories:['办公','学习'], detail:'选择空间与文档，管理个人知识副本', route:'interconnect-feishu', recommended:true },
  { name:'节律台灯', icon:'clock', categories:['硬件','生活'], detail:'配对台灯，管理作息与调光授权', route:'lamp', recommended:true },
  { name:'Hevy', icon:'run', categories:['健康'], detail:'管理训练连接与 CSV 导入', route:'connections' },
  { name:'Microsoft Learn MCP', icon:'book', categories:['办公','学习'], detail:'查找微软官方技术文档', route:'settings-mcp' },
  { name:'生活费账本', icon:'wallet', categories:['理财','生活'], detail:'Shadow 内置 · 登记收支、核对余额', route:'ledger', builtin:true },
  { name:'校园课表', icon:'calendar', categories:['学习','生活'], detail:'从 ICS 文件导入课程', route:'schedule' },
];
const labels = { connected:'已连接', disconnected:'未连接', setup:'等待配置', expired:'授权已到期', revoking:'撤销中',
  virtual:'模拟设备', paired:'已配对', configured:'已配置', disabled:'未启用', enabled:'已启用' };
function Directory({ go, s, session, headerOwnsTitle }) {
  const [status, setStatus] = useState({});
  useEffect(() => {
    if (!session) return;
    const ctl = new AbortController();
    request(playerPath+'interconnect/status',undefined,undefined,{signal:ctl.signal}).then(setStatus)
      .catch(() => { if (!ctl.signal.aborted) setStatus({unavailable:true}); });
    return () => ctl.abort();
  }, [session?.id]);
  const states = { 'interconnect-feishu':status.feishu, 'interconnect-whoop':status.whoop, lamp:status.lamp,
    connections:s.config && (s.config.hevyConnected ? 'connected':'disconnected'),
    'settings-mcp':s.shadow && (s.shadow.docsMcp ? 'enabled':'disabled'), 'interconnect-mcp':'configured' };
  const [category, select] = useState('推荐'), [searching, search] = useState(false), [query, setQuery] = useState('');
  const custom = (s.shadow?.mcpServers || []).map(({name,url}) => ({ name, detail:new URL(url).hostname, icon:'branch', route:'interconnect-mcp', categories:[], recommended:true }));
  const entries = [...catalog,...custom].filter(item => searching
    ? [item.name,item.detail,...item.categories].join(' ').toLowerCase().includes(query.trim().toLowerCase())
    : category === '推荐' ? item.recommended : item.categories.includes(category));
  return <>
    <header className="connect-heading">
      {searching ? <label className="connect-search"><Icon name="search"/><input autoFocus type="search" value={query}
        aria-label="搜索零一互联" placeholder="搜索应用、设备或服务" onChange={e=>setQuery(e.target.value)} /></label> :
        !headerOwnsTitle && <h1 className="page-title">零一互联</h1>}
      {searching ? <Button onClick={()=>{search(false);setQuery('');}}>取消</Button> :
        <button type="button" className="connect-icon" aria-label="搜索零一互联" onClick={()=>search(true)}><Icon name="search"/></button>}
      <button type="button" className="connect-icon" aria-label="添加自定义 MCP" onClick={()=>go('interconnect-mcp')}><Icon name="plus"/></button>
    </header>
    {!searching && <div className="connect-tabs" role="group" aria-label="零一互联分类">{categories.map(value =>
      <button type="button" key={value} onClick={()=>select(value)} aria-pressed={value===category}>{value}</button>)}</div>}
    <ul className="connect-list">{entries.map(item => <li key={item.route+item.name+item.detail}>
      <button type="button" onClick={()=>go(item.route)}>
        <span className="connect-mark"><Icon name={item.icon}/></span>
        <span><strong>{item.name}</strong><small>{item.detail}{!item.builtin && item.route !== 'schedule' && ' · ' + (!session ? '登录查看' :
          labels[states[item.route]] || (status.unavailable ? '状态暂不可用' : '读取状态中'))}</small></span><Icon name="chevron" size={17}/>
      </button></li>)}</ul>
    {!entries.length && <p>{searching ? '没有找到匹配的服务。' : '这个分类暂时没有已接入的服务。'}</p>}
  </>;
}
function McpPage({s, write, askShadow, reload, session, login}) {
  if (!session) return <Button onClick={login}>登录后添加 MCP</Button>;
  if (!s.shadow) return <p role="status">正在读取 MCP 配置…</p>;
  async function change(servers) {
    try { await write('shadow/preferences', {revision:s.shadow.revision, patch:{mcpServers:servers}}); }
    catch (error) { if (error.status === 409) await reload(); throw error; }
    await reload();
  }
  return <McpReader servers={s.shadow.mcpServers || []} saveImmediately write={write} askShadow={askShadow} change={change}/>;
}
function FeishuPage({ session, login, desk, askShadow }) {
  const [doc, setDoc] = useState(null);
  return <><FeishuKnowledge initialOpen signedIn={Boolean(session)} onUseInShadow={setDoc}/>
    {!session && <Button onClick={login}>登录玩家账号</Button>}
    {doc && session && <FeishuExcerpt doc={doc} draftText={desk.get(null).text || ''} close={()=>setDoc(null)} append={askShadow}/>}</>;
}

export default function Interconnect(props) {
  const { page, session } = props;
  return <div className="page-body interconnect-page" key={session?.id || 'guest'}>
    {page==='interconnect' ? <Directory {...props}/> : <>
      <h1 className="page-title">{props.mobile ? mobilePageName(page) : sections[page]}</h1>
      {page==='interconnect-mcp' ? <McpPage {...props}/> : page==='interconnect-whoop' ? <Whoop {...props}/> : <FeishuPage {...props}/>}
    </>}
  </div>;
}
