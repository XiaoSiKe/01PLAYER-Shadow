import { useState } from 'react';
import { ThemeSwitch } from '@official/ThemeControl';
import ChoiceSelect from './ChoiceSelect';
import McpReader from './McpReader';
import SocialPrivacySettings from './SocialPrivacySettings';
import { Icon } from './icons';
import { playerPath, request } from './api';
import { availableSkills, builtinSkills, shadowDefaults } from '../shared/shadow-preferences';
import { noticeModules, resolveNoticeFocus } from '../shared/home-notice-preferences';
import { ImportDocuments } from './Knowledge';
import './shadow-settings.css';

import { settingsGroups, settingsTitles } from './shadow-settings-nav';

function SettingsList({ s, go, session }) {
  const [search, setSearch] = useState('');
  const prefs = s.shadow || shadowDefaults,
    config = s.config || {};
  const keyword = search.trim().toLowerCase();
  const groups = settingsGroups.map(([group, rows]) => [
    group,
    rows.filter(([, title, , detail]) =>
      (group + title + detail).toLowerCase().includes(keyword),
    ),
  ]);
  const status = {
    'settings-notices': s.player && noticeModules[resolveNoticeFocus(s.player.preferences?.noticeFocus)],
    providers: config.providerSource === 'personal' ? config.defaultModel : config.aiConfigured ? '站点默认' : '按需接入',
    'settings-web': prefs.web ? '已开启' : '未开启',
    'settings-mcp':
      prefs.mcpServers.length || prefs.docsMcp
        ? prefs.mcpServers.length + Number(prefs.docsMcp) + ' 个服务'
        : '未配置',
    'settings-skills': builtinSkills.length + prefs.skills.length + ' 个',
    'settings-agent': prefs.memoryEnabled ? '记忆已开启' : '记忆已关闭',
    'settings-context': prefs.compression
      ? prefs.threshold + '%'
      : '压缩已关闭',
  };
  return (
    <section className="page-body shadow-settings">
      <h1 className="page-title">设置</h1>
      <label className="settings-search">
        <Icon name="search" size={18} />
        <input
          type="search"
          aria-label="搜索设置"
          placeholder="搜索设置"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      {groups.map(
        ([group, rows]) =>
          rows.length > 0 && (
            <section key={group} aria-label={group}>
              <h2>{group}</h2>
              <div className="settings-group">
                {rows.map(([id, title, icon]) => (
                  <button key={id} onClick={() => go(id)}>
                    <Icon name={icon} size={20} />
                    <span>{title}</span>
                    <small>{session ? status[id] : ''}</small>
                    <Icon name="chevron" size={15} />
                  </button>
                ))}
              </div>
            </section>
          ),
      )}
      {groups.every(([, rows]) => !rows.length) && (
        <p role="status">没有找到匹配的设置。</p>
      )}
    </section>
  );
}

function InterfaceSettings({ page, s, session, write, reload, login }) {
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
    {message && <p role="status">{message}</p>}
  </div>;
}

function NetworkTest({ service, enabled }) {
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
        service,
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
            placeholder={
              service === 'web'
                ? '输入要搜索的公开信息'
                : '例如 OneNote 使用方法'
            }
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

function SkillEditor({ skills, saved, change, use }) {
  const [name, setName] = useState(''),
    [prompt, setPrompt] = useState(''),
    [editing, setEditing] = useState(null),
    [error, setError] = useState('');
  const catalog = availableSkills(skills);
  const savedCatalog = availableSkills(saved);
  function add() {
    const title = name.trim(),
      text = prompt.trim();
    if (
      !title ||
      !text ||
      catalog.some((s, i) => (editing === null || i !== builtinSkills.length + editing) &&
        s.name.toLowerCase() === title.toLowerCase())
    ) {
      setError('请填写不重复的技能名和指令。');
      return;
    }
    change(
      editing === null
        ? [...skills, { name: title, prompt: text }]
        : skills.map((s, i) =>
            i === editing ? { name: title, prompt: text } : s,
          ),
    );
    setEditing(null);
    setName('');
    setPrompt('');
    setError('');
  }
  async function importSkill(file) {
    if (!file) return;
    try {
      if (file.size > 20000) throw Error('技能文件最大 20 KiB。');
      const data = (await file.text()).replace(/\r\n/g, '\n').trim();
      const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(data);
      const text = data.slice(front?.[0].length || 0).trim();
      const title = (
        front?.[1].match(/^name:\s*(.+)$/m)?.[1] ||
        text.match(/^#\s+(.+)$/m)?.[1] ||
        file.name.replace(/\.md$/i, '')
      ).replace(/^["']|["']$/g, '');
      if (!text || text.length > 2400 || title.length > 48)
        throw Error('需要 1 至 2400 字的指令与不超过 48 字的名称。');
      setName(title);
      setPrompt(text);
      setEditing(null);
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <>
      <p>
        聊天时输入「/技能名 任务」即可使用。自定义指令中的{' '}
        {'{{输入}}'} 会替换成任务内容。
      </p>
      {catalog.map((s, i) => (
        <div key={s.name} className="skill-row">
          <div className="shadow-skill-name"><strong>{s.name}</strong>{s.description && <small>{s.description}</small>}</div>
          <button
            type="button"
            disabled={
              i < builtinSkills.length ? savedCatalog[i].name !== s.name :
                !saved.some((v) => v.name === s.name && v.prompt === s.prompt)
            }
            onClick={() =>
              use(i < builtinSkills.length && !s.method ? s.prompt : '/' + s.name + ' ')
            }
          >
            使用
          </button>
          {i >= builtinSkills.length && (
            <>
              <button
                type="button"
                onClick={() => {
                  setEditing(i - builtinSkills.length);
                  setName(s.name);
                  setPrompt(s.prompt);
                }}
              >
                编辑
              </button>
              <button
                type="button"
                onClick={() => {
                  change(skills.filter((k) => k.name !== s.name));
                  setEditing(null);
                  setName('');
                  setPrompt('');
                }}
              >
                移除
              </button>
            </>
          )}
        </div>
      ))}
      <label>
        导入 SKILL.md
        <input
          type="file"
          accept=".md,.markdown"
          onChange={(e) => {
            importSkill(e.target.files[0]);
            e.target.value = '';
          }}
        />
      </label>
      <label>
        技能名称
        <input
          maxLength={48}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        技能指令
        <textarea
          maxLength={2400}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      <button
        className="settings-secondary"
        type="button"
        disabled={editing === null && skills.length >= 16}
        onClick={add}
      >
        {editing === null ? '加入技能列表' : '更新技能'}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

const sectionFields = {
  'settings-web': ['web'],
  'settings-mcp': ['docsMcp', 'mcpServers'],
  'settings-skills': ['skills'],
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
  async function save() {
    lock(true);
    message('');
    try {
      const values = Object.fromEntries(fields.map((k) => [k, form[k]]));
      const result = await write('shadow/preferences', {
        revision: base.revision,
        patch: values,
      });
      const saved = { ...form, revision: result.revision };
      setBase(saved);
      setForm(saved);
      setConflict(false);
      await reload();
      message('设置已保存。');
    } catch (e) {
      message(e.message);
      if (e.status === 409) setConflict(true);
    } finally {
      lock(false);
    }
  }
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
  const service =
    page === 'settings-web'
      ? 'web'
      : page === 'settings-mcp'
        ? 'docsMcp'
        : null;
  return (
    <>
      <fieldset disabled={busy} className="settings-fields">
        {service && (
          <>
            {toggle(
              service,
              service === 'web'
                ? '启用 Exa 联网搜索'
                : '启用 Microsoft Learn MCP',
            )}
            <p>
              {service === 'web'
                ? '在聊天输入「联网搜索：关键词」可查公开网页。'
                : '在聊天输入「微软文档：关键词」可查微软官方文档。此连接使用 Streamable HTTP。'}
              只将冒号后面的搜索词发给检索服务。
            </p>
          </>
        )}
        {page === 'settings-mcp' && (
          <McpReader
            write={write}
            askShadow={askShadow}
            servers={form.mcpServers}
            change={(v) => patch('mcpServers', v)}
          />
        )}
        {page === 'settings-skills' && (
          <SkillEditor
            skills={form.skills}
            saved={base.skills}
            change={(v) => patch('skills', v)}
            use={(text) => askShadow({ text })}
          />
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
              开启时，记忆会随模型请求发送。清空并保存即可删除当前记忆。档案模式下输入「我的记忆」可查看。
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
      {info && <p role="status">{info}</p>}
      {conflict && (
        <button
          className="settings-link"
          onClick={async () => {
            try {
              const fresh = (await reload()).shadow;
              setBase(fresh);
              setForm(fresh);
              setConflict(false);
              message('已载入最新设置。');
            } catch (e) {
              message(e.message);
            }
          }}
        >
          载入最新设置
        </button>
      )}
      {page === 'settings-agent' && <div className="settings-group">
        <button type="button" onClick={() => enterChat('jobs')}>后台委托<Icon name="chevron" size={15} /></button>
        <button type="button" onClick={() => enterChat('coach')}>空间设计教练<Icon name="chevron" size={15} /></button>
      </div>}
      {service && <NetworkTest service={service} enabled={base[service]} />}
    </>
  );
}

export default function ShadowSettings(props) {
  const { page, s, session, go, login, write } = props;
  const [info, message] = useState('');
  if (page === 'settings') return <SettingsList {...props} />;
  return (
    <section className="page-body settings-detail">
      <h1 className="page-title">{settingsTitles[page]}</h1>
      {page === 'settings-appearance' || page === 'settings-notices' ? <InterfaceSettings key={page} {...props} /> : !session ? (
        <button className="settings-primary" onClick={login}>
          登录玩家档案
        </button>
      ) : page === 'settings-social' && s.player ? (
        <SocialPrivacySettings {...props} />
      ) : !s.shadow || (page === 'settings-social' && !s.player) ? (
        <p role="status">正在读取设置…</p>
      ) : page === 'settings-parser' ? (
        <>
          <p>
            在当前浏览器提取正文，预览后保存到个人知识库。支持文字版
            PDF、DOCX、TXT、Markdown 和资料 JSON。
          </p>
          <ImportDocuments write={write} onImported={message} />
          {info && <p role="status">{info}</p>}
          <button className="settings-link" onClick={() => go('knowledge')}>
            打开个人知识库
          </button>
        </>
      ) : (
        <Preferences key={page} {...props} />
      )}
    </section>
  );
}
