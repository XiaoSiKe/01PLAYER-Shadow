import { Fragment, useRef, useState } from 'react';
import { ThemeSwitch } from '@official/ThemeControl';
import ChoiceSelect from './ChoiceSelect';
import McpReader from './McpReader';
import { Icon } from './icons';
import { isCurrentPlayer, playerPath, request } from './api';
import { shadowDefaults } from '../shared/shadow-preferences';
import { HeaderSearchButton } from './PageTools';
import SkillLibrary from './SkillLibrary';
import { version } from '../package.json';
import { notificationPermission } from './delivery';
import { shadowDescription } from '../shared/shadow-identity';
import { Button } from './OfficialUi';
import { noticeModules, resolveNoticeFocus } from '../shared/home-notice-preferences';
import './shadow-settings.css';

import { settingsGroups, settingsTitles, chatSetting } from './shadow-settings-nav';

const currentVersion = () => window.__shadowVersion || version;

function SettingsRows({rows, go, status = {}, switches}) {
  return <div className="settings-group">{rows.map(([id,title,icon,detail]) => {
    const isSwitch = switches && Object.hasOwn(switches.values,id);
    const feedback = switches?.feedback[id];
    const description = isSwitch && (feedback || switches.hints[id] || detail);
    return <Fragment key={id}>
      <button type="button" aria-label={title} aria-describedby={description ? 'detail-' + id : undefined}
        role={isSwitch ? 'switch' : undefined} aria-checked={isSwitch ? switches.values[id] : undefined}
        disabled={isSwitch && switches.busy} onClick={() => isSwitch ? switches.toggle(id) : go(id)}>
        <Icon name={icon} size={20}/>
        <span className="settings-row-copy"><span className="setting-title">{title}</span>
          {description && <span className="setting-description" id={'detail-' + id} role={feedback ? 'status' : undefined}>{description}</span>}
        </span>
        {isSwitch ? <i aria-hidden="true" className="switch-track"/> : <>
          {status[id] && <small>{status[id]}</small>}<Icon name="chevron" size={15}/>
        </>}
      </button>
      {id === 'notifications' && switches?.canAuthorize && <button type="button" className="settings-authorize"
        disabled={switches.busy} onClick={() => switches.toggle(id,true)}>允许系统通知</button>}
    </Fragment>;
  })}</div>;
}

function BackgroundActions({activate}) {
  return <SettingsRows go={activate} rows={[
    ['jobs','后台委托','clock','查看委托进度和处理结果'],
    ['coach','空间设计教练','branch','提交设计问题，查看教练反馈'],
  ]}/>;
}

function SettingsList({ s, go, session, logout, loggingOut, login, write, reload, delivery }) {
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef(null);
  function closeSearch() {
    setSearch('');
    setSearchOpen(false);
    searchButton.current?.focus();
  }
  const prefs = s.shadow || shadowDefaults;
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState({});
  const settings = s.player?.preferences || {};
  const values = { notifications: settings.notifications !== false && delivery.permission !== 'denied', background: settings.background !== false };
  async function toggle(key, authorize = false) {
    if (!session) return login();
    if (saving || !s.player) return;
    const owner = session.id;
    const value = authorize || !values[key];
    setSaving(true);
    setFeedback({});
    const setMessage = text => setFeedback({ [key]:text });
    try {
      if (key === 'notifications' && value) {
        const result = await notificationPermission(true);
        if (!isCurrentPlayer(owner)) return;
        delivery.setPermission(result);
        if (result !== 'granted') {
          setMessage(result === 'unsupported' ? '请在原生应用中开启通知。' :
            result === 'denied' ? '系统已关闭通知，请到设置中开启。' : '尚未获得通知权限。');
          return;
        }
      }
      await write('profile/save', { version:s.player.version, preferences:{ [key]:value } });
      await reload();
    } catch (e) { if (isCurrentPlayer(owner)) setMessage(e.message); }
    finally { setSaving(false); }
  }
  const keyword = search.trim().toLowerCase();
  const showLogout = session && '退出登录退出当前账号'.includes(keyword);
  const primary = [['settings-account','me'], ['settings-invite','invite']].filter(([id]) =>
    settingsTitles[id].includes(keyword) || (id === 'settings-invite' && '邀请好友'.includes(keyword)));
  const groups = settingsGroups.map(([group, rows]) => [
    group,
    [...rows, ...(keyword && group === '通用' ? [chatSetting] : [])].filter(([, title, , detail]) =>
      (group + title + detail).toLowerCase().includes(keyword),
    ),
  ]);
  const status = {
    'settings-mcp':
      prefs.mcpServers.length || prefs.docsMcp
        ? prefs.mcpServers.length + Number(prefs.docsMcp) + ' 个服务'
        : '未配置',
    'settings-agent': prefs.memoryEnabled ? '记忆已开启' : '记忆已关闭',
    'settings-context': prefs.compression
      ? prefs.threshold + '%'
      : '压缩已关闭',
  };
  return (
    <section className="page-body shadow-settings">
      <HeaderSearchButton label="搜索设置" expanded={searchOpen} buttonRef={searchButton}
        onClick={() => searchOpen ? closeSearch() : setSearchOpen(true)}/>
      {searchOpen && <label className="settings-search">
        <input type="search" aria-label="搜索设置" placeholder="搜索设置" autoFocus value={search}
          onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); closeSearch(); } }}
          onChange={e => setSearch(e.target.value)} />
      </label>}
      {!!primary.length && <div className="settings-primary-links">{primary.map(([id,icon])=>
        <button key={id} type="button" aria-label={settingsTitles[id]} onClick={()=>id==='settings-account' && !session ? login() : go(id)}>
          <Icon name={icon} size={22}/><strong>{settingsTitles[id]}</strong><Icon name="chevron" size={14}/>
        </button>)}</div>}
      {groups.map(
        ([group, rows]) =>
          rows.length > 0 && (
            <section key={group} aria-label={group}>
              <h2>{group}</h2>
              <SettingsRows rows={rows} go={go} status={session ? status : undefined}
                switches={{ values, toggle, busy:saving || Boolean(session && !s.player),
                  canAuthorize:session && values.notifications && delivery.permission === 'default',
                  hints:{
                    notifications:session && delivery.permission === 'unsupported' && '当前仅支持应用内日报。',
                    background:session && window.__shadowDelivery === 'ios' && '后台刷新由 iOS 调度。',
                  },
                  feedback:{background:delivery.error,...feedback},
                }}/>
            </section>
          ),
      )}
      {showLogout && <button className="settings-logout" onClick={logout} disabled={loggingOut}>退出登录</button>}
      {!keyword && <p className="settings-version">Shadow v{currentVersion()}</p>}
      {!primary.length && !showLogout && groups.every(([, rows]) => !rows.length) && (
        <p role="status">没有找到匹配的设置。</p>
      )}
    </section>
  );
}

function InterfaceSettings({ page, s, session, write, reload, login, go }) {
  const [saving, setSaving] = useState('');
  const [message, setMessage] = useState('');
  const notices = page === 'settings-notices';
  const preference = notices ? 'noticeFocus' : 'handedness';
  const stored = s.player?.preferences?.[preference];
  const current = notices ? resolveNoticeFocus(stored) : stored || 'right';
  const disabled = Boolean(saving) || !s.player;
  async function save(value) {
    if (disabled || value === current) return;
    setSaving(value);
    setMessage('');
    try {
      await write('profile/save', { version: s.player.version, preferences: { [preference]: value } });
      await reload();
      setMessage(notices ? '首页通知偏好已保存。' : '操作偏好已保存。');
    } catch (error) {
      if (!error.sessionChanged && error.status !== 401) {
        setMessage(error.message);
        if (error.status === 409) await reload().catch(() => {});
      }
    } finally {
      setSaving('');
    }
  }
  if (notices) return session ? <div className="settings-fields">
    <label>优先关注
      <ChoiceSelect aria-label="优先关注" name="noticeFocus" disabled={disabled} value={saving || current}
        onChange={event => save(event.target.value)}>
        {Object.entries(noticeModules).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </ChoiceSelect>
    </label>
    {message && <p role="status">{message}</p>}
  </div> : <button className="settings-primary" onClick={login}>登录后设置首页通知</button>;
  return <div className="settings-fields">
    <ThemeSwitch renderButton={({ label, toggleTheme, icon }) => <button type="button" className="appearance-theme" onClick={toggleTheme}>{icon}{label}</button>} />
    {session ? <fieldset className="hand-options" disabled={disabled}>
      <legend>惯用手</legend>
      {[['right', '右手'], ['left', '左手']].map(([value, label]) =>
        <label key={value}><input type="radio" name="handedness" checked={(saving || current) === value} onChange={() => save(value)} />{label}</label>)}
    </fieldset> : <button className="settings-primary" onClick={login}>登录后设置惯用手</button>}
    <SettingsRows rows={[chatSetting]} go={go}/>
    {message && <p role="status">{message}</p>}
  </div>;
}

function NetworkTest({ enabled }) {
  const [query, setQuery] = useState(''),
    [results, setResults] = useState([]),
    [info, message] = useState(''),
    [busy, lock] = useState(false);
  async function run(probe) {
    lock(true);
    message('');
    setResults([]);
    try {
      const result = await request(playerPath + 'shadow/network', {
        service: 'docsMcp',
        ...(!probe && { query: query.trim() }),
      });
      if (probe) message(result.name + ' 已连接，可调用 ' + result.tool + '。');
      else {
        setResults(result.sources);
        message('找到 ' + result.sources.length + ' 条结果。');
      }
    } catch (e) {
      message(e.message);
    } finally {
      lock(false);
    }
  }
  return (
    <div className="settings-tool">
      <button
        className="settings-link"
        disabled={busy}
        onClick={() => run(true)}
      >
        检查工具连接
      </button>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (enabled && !busy && query.trim()) run(false);
        }}
      >
        <label>
          测试搜索词
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={300}
            placeholder="例如 OneNote 使用方法"
          />
        </label>
        <button
          className="settings-secondary"
          disabled={!enabled || !query.trim() || busy}
        >
          {busy ? '连接中…' : '执行搜索'}
        </button>
      </form>
      {info && <p role="status">{info}</p>}
      {results.map((r) => (
        <article key={r.id}>
          <a href={r.id} target="_blank" rel="noreferrer">
            {r.title}
          </a>
          <p>{r.excerpt}</p>
        </article>
      ))}
    </div>
  );
}

const sectionFields = {
  'settings-mcp': ['docsMcp', 'mcpServers'],
  'settings-agent': ['agent', 'memoryEnabled', 'memory', 'history'],
  'settings-chat': ['sendKey'],
  'settings-context': ['contextChars', 'compression', 'threshold'],
};
function Preferences({ page, s, reload, write, askShadow, enterChat }) {
  const [base, setBase] = useState(s.shadow),
    [form, setForm] = useState(s.shadow);
  const [busy, lock] = useState(false),
    [info, message] = useState(''),
    [conflict, setConflict] = useState(false);
  const fields = sectionFields[page];
  const changed = fields.some(
    (k) => JSON.stringify(base[k]) !== JSON.stringify(form[k]),
  );
  const patch = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    message('');
  };
  async function saveValues(values, draft, success) {
    lock(true);
    message('');
    try {
      const result = await write('shadow/preferences', {
        revision: base.revision,
        patch: values,
      });
      setBase({ ...base, ...values, revision: result.revision });
      setForm({ ...draft, revision: result.revision });
      setConflict(false);
      await reload();
      message(success);
    } catch (e) {
      message(e.message);
      if (e.status === 409) setConflict(true);
    } finally {
      lock(false);
    }
  }
  const save = () => saveValues(Object.fromEntries(fields.map(key => [key, form[key]])), form, '设置已保存。');
  const feedback = <>
    {info && <p role="status">{info}</p>}
    {conflict && <button className="settings-link" onClick={async () => {
      try {
        const fresh = (await reload()).shadow;
        setBase(fresh);
        setForm(fresh);
        setConflict(false);
        message('已载入最新设置。');
      } catch (e) {
        message(e.message);
      }
    }}>载入最新设置</button>}
  </>;
  const toggle = (key, label) => (
    <label className="settings-toggle">
      <input
        type="checkbox"
        checked={form[key]}
        onChange={(e) => patch(key, e.target.checked)}
      />
      {label}
    </label>
  );
  return (
    <>
      <fieldset disabled={busy} className="settings-fields">
        {page === 'settings-mcp' && (
          <>
            {toggle('docsMcp', '启用 Microsoft Learn MCP')}
            <p>
              在聊天输入「微软文档：关键词」可查微软官方文档。此连接使用 Streamable HTTP。
              只将冒号后面的搜索词发给检索服务。
            </p>
            <McpReader
              write={write}
              askShadow={askShadow}
              servers={form.mcpServers}
              change={(v) => patch('mcpServers', v)}
            />
          </>
        )}
        {page === 'settings-agent' && (
          <>
            <label>
              Agent 回答偏好
              <textarea
                maxLength={1000}
                value={form.agent}
                onChange={(e) => patch('agent', e.target.value)}
                placeholder="例如：先给出今天能完成的一步"
              />
            </label>
            {toggle('history', '允许引用历史对话')}
            {toggle('memoryEnabled', '启用个人记忆')}
            <label>
              个人记忆
              <textarea
                maxLength={2400}
                value={form.memory}
                onChange={(e) => patch('memory', e.target.value)}
                placeholder="填写希望 Shadow 长期记住的偏好或事实"
              />
            </label>
            <p>
              开启时，记忆会随模型请求发送。清空并保存即可删除当前记忆。
            </p>
          </>
        )}
        {page === 'settings-chat' && (
          <label>
            键盘发送方式
            <ChoiceSelect
              aria-label="键盘发送方式"
              value={form.sendKey}
              onChange={(e) => patch('sendKey', e.target.value)}
            >
              <option value="modifier">
                Ctrl / ⌘ + Enter 发送，Enter 换行
              </option>
              <option value="enter">Enter 发送，Shift + Enter 换行</option>
            </ChoiceSelect>
          </label>
        )}
        {page === 'settings-context' && (
          <>
            <label>
              历史对话预算
              <ChoiceSelect
                aria-label="历史对话预算"
                value={form.contextChars}
                onChange={(e) => patch('contextChars', Number(e.target.value))}
              >
                {[4000, 12000, 24000].map((n) => (
                  <option key={n} value={n}>
                    {n.toLocaleString()} 字符
                  </option>
                ))}
              </ChoiceSelect>
            </label>
            {toggle('compression', '启用早期对话摘录')}
            <label>
              压缩阈值
              <ChoiceSelect
                aria-label="压缩阈值"
                disabled={!form.compression}
                value={form.threshold}
                onChange={(e) => patch('threshold', Number(e.target.value))}
              >
                {[50, 75, 90].map((n) => (
                  <option key={n} value={n}>
                    {n}%
                  </option>
                ))}
              </ChoiceSelect>
            </label>
            <p>
              在最近 80
              轮已授权的历史里保留近期原文。达到阈值后，把较早问答压成短摘录；关闭时只取预算内的最近对话。完整历史仍可在左上角查看。
            </p>
          </>
        )}
        <button
          type="button"
          className="settings-primary"
          disabled={!changed}
          onClick={save}
        >
          保存设置
        </button>
      </fieldset>
      {feedback}
      {page === 'settings-agent' && <BackgroundActions activate={enterChat}/>}
      {page === 'settings-mcp' && <NetworkTest enabled={base.docsMcp} />}
    </>
  );
}

export default function ShadowSettings(props) {
  const { page, s, session, login } = props;
  if (['settings-skills','settings-skill-detail','settings-skill-community'].includes(page))
    return <SkillLibrary key={JSON.stringify([session?.id,page,props.skillId])} {...props} />;
  if (['settings-account','settings-invite','settings-about','settings-support'].includes(page))
    return <SettingsInfo key={page} {...props} />;
  if (page === 'settings') return <SettingsList {...props} />;
  return (
    <section className="page-body settings-detail">
      {page === 'settings-appearance' || page === 'settings-notices' ? <InterfaceSettings key={page} {...props} /> : !session ? (
        <button className="settings-primary" onClick={login}>登录「零一玩家」</button>
      ) : !s.shadow ? (
        <p role="status">正在读取设置…</p>
      ) : (
        <Preferences key={page} {...props} />
      )}
    </section>
  );
}

function SettingsInfo({page,session,s,go,login}) {
  const [notice,setNotice] = useState('');
  const link = 'https://shadow.01aiedu.com/player/';
  const address = useRef(null);
  async function copyInvite() {
    try { await navigator.clipboard.writeText(link); setNotice('邀请链接已复制。'); }
    catch { address.current.focus();address.current.select();setNotice('已选中邀请链接，可复制给好友。'); }
  }
  return <section className="page-body settings-detail settings-info">
    {page==='settings-account' && (session ? <>
      <dl className="skill-properties"><div><dt>昵称</dt><dd>{s.player?.avatar?.nickname || session.name}</dd></div>
        {session.email && <div><dt>账号邮箱</dt><dd>{session.email}</dd></div>}</dl>
      <div className="actions"><Button onClick={()=>go('me')}>查看我的资料</Button>
        <Button onClick={()=>go('settings-invite')}>{settingsTitles['settings-invite']}</Button></div></> : <Button onClick={login}>登录账号</Button>)}
    {page==='settings-invite' && <><label>邀请链接<input readOnly value={link} ref={address}/></label>
      <div className="actions"><Button onClick={copyInvite}>复制链接</Button>
      {typeof navigator.share==='function' && <Button onClick={async()=>{
        try { await navigator.share({title:'零一玩家 Shadow',text:'邀请你加入零一玩家 Shadow',url:link}); }
        catch(error){ if(error.name!=='AbortError') await copyInvite(); }
      }}>分享邀请</Button>}</div>{notice && <p role="status">{notice}</p>}</>}
    {page==='settings-about' && <><p>{shadowDescription}</p>
      <p>当前版本 <strong>v{currentVersion()}</strong></p>
      <details className="version-guide"><summary>版本号说明</summary>
        <p>前三位依次是主版本、次版本和修订号，对应不兼容变更、兼容的新功能和兼容的修复。</p>
        <p>预发布阶段写在短横线后，alpha 为早期测试，beta 为功能测试，rc 为候选发布。小数点后的序号从 1 开始。Release 表示正式版，省略阶段后缀。</p>
        <p>加号后是构建日期和当日批次。例如 +20261205.a 表示 2026 年 12 月 5 日的第一批构建，后续依次为 b、c。构建信息不参与版本优先级比较。</p>
        <a href="https://semver.org/lang/zh-CN/" target="_blank" rel="noreferrer">语义化版本 2.0.0 ↗</a>
      </details><a href="https://club.01aiedu.com/" target="_blank" rel="noreferrer">零一玩家社区官网 ↗</a></>}
    {page==='settings-support' && <><p>遇到使用问题或想提出建议，可以在 Shadow 项目反馈区联系维护者。</p>
      <a href="https://github.com/XiaoSiKe/01PLAYER-Shadow/issues" target="_blank" rel="noreferrer">打开问题反馈 ↗</a></>}
  </section>;
}
