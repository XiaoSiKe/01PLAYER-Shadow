import { useEffect, useRef, useState } from 'react';
import { playerPath, request } from './api';
import { HeaderSearchButton } from './PageTools';
import { Icon } from './icons';
import { Button } from './kit';
import McpReader from './McpReader';
import Whoop from './Whoop';
import FeishuKnowledge from './FeishuKnowledge';
import FeishuExcerpt from './FeishuExcerpt';
import './interconnect.css';

const categories = ['推荐','硬件','健康','办公','学习','理财','生活'];
const catalog = [
  { name:'WHOOP', brand:'whoop', categories:['硬件','健康'], detail:'睡眠、恢复与训练', route:'interconnect-whoop', recommended:true },
  { name:'飞书', brand:'feishu', categories:['办公','学习'], detail:'导入知识库文档', route:'interconnect-feishu', recommended:true },
  { name:'节律台灯', brand:'01player', categories:['硬件','生活'], detail:'配对台灯、调节灯光', route:'lamp', recommended:true },
  { name:'Hevy', brand:'hevy', categories:['健康'], detail:'同步训练或导入 CSV', route:'connections' },
  { name:'Microsoft Learn MCP', brand:'microsoft', categories:['办公','学习'], detail:'查找微软技术文档', route:'settings-mcp' },
  { name:'生活费账本', brand:'01player', categories:['理财','生活'], detail:'登记收支，核对余额', route:'ledger', builtin:true },
  { name:'校园课表', brand:'01player', categories:['学习','生活'], detail:'从 ICS 导入课表', route:'schedule' },
];
function Directory({ go, s, session, mobile }) {
  const [status, setStatus] = useState({});
  useEffect(() => {
    if (!session) return;
    const ctl = new AbortController();
    request(playerPath+'interconnect/status',undefined,undefined,{signal:ctl.signal}).then(setStatus)
      .catch(() => { if (!ctl.signal.aborted) setStatus({}); });
    return () => ctl.abort();
  }, [session?.id]);
  const connected = {
    'interconnect-feishu': status.feishu === 'connected',
    'interconnect-whoop': status.whoop === 'connected',
    lamp: status.lamp === 'paired',
    connections: s.config?.hevyConnected,
    'settings-mcp': s.shadow?.docsMcp,
    'interconnect-mcp': true, // Each custom row comes from the player's saved endpoints.
  };
  const [category, select] = useState('推荐'), [searching, search] = useState(false), [query, setQuery] = useState('');
  const searchButton = useRef(null);
  function closeSearch() {
    search(false);
    setQuery('');
    searchButton.current?.focus({preventScroll:true});
  }
  const custom = (s.shadow?.mcpServers || []).map(({name,url}) => ({ name, detail:new URL(url).hostname, brand:'mcp', route:'interconnect-mcp', categories:[], recommended:true }));
  const entries = [...catalog,...custom].filter(item => !(mobile && item.route === 'ledger')).filter(item => searching
    ? [item.name,item.detail,item.route==='interconnect-feishu' ? '飞书个人知识库' : '',...item.categories].join(' ').toLowerCase().includes(query.trim().toLowerCase())
    : category === '推荐' ? item.recommended : item.categories.includes(category));
  return <>
    <HeaderSearchButton label="搜索零一互联" expanded={searching} buttonRef={searchButton}
      onClick={()=>searching ? closeSearch() : search(true)}/>
    {searching && <label className="settings-search">
      <input autoFocus type="search" value={query} aria-label="搜索零一互联" placeholder="搜索应用、设备或服务"
        onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();closeSearch();}}}/>
    </label>}
    {!searching && <div className="page-tabs" role="group" aria-label="零一互联分类">{categories.filter(value => !mobile || value !== '理财').map(value =>
      <button type="button" key={value} onClick={()=>select(value)} aria-pressed={value===category}>{value}</button>)}</div>}
    <ul className="connect-list">{entries.map(item => {
      const connectable = Object.hasOwn(connected,item.route);
      const configured = Boolean(session && connected[item.route]);
      const action = connectable ? (configured ? '已连接，管理连接' : '添加连接') : undefined;
      return <li key={item.route+item.name+item.detail}>
        <button type="button" aria-description={action} onClick={()=>go(item.route)}>
          <span className="connect-mark" data-brand={item.brand}>{item.brand === 'mcp' ? <Icon name="mcp" size={32}/> :
            <img alt="" width="32" height="32" src={import.meta.env.BASE_URL + (item.brand === '01player' ? 'brand/icon.svg' : 'brand/integrations/' + item.brand + '.png')}/>}</span>
          <span className="connect-copy"><strong title={item.name}>{item.name}</strong><small title={item.detail}>{item.detail}</small></span>
          <span className="connect-action" data-connected={connectable ? configured : undefined}><Icon name={connectable ? (configured ? 'check' : 'plus') : 'chevron'} size={connectable ? 22 : 16}/></span>
        </button>
      </li>;
    })}</ul>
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
      {page==='interconnect-mcp' ? <McpPage {...props}/> : page==='interconnect-whoop' ? <Whoop {...props}/> : <FeishuPage {...props}/>}
    </>}
  </div>;
}
