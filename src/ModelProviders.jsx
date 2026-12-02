import { useEffect, useRef, useState } from 'react';
import ChoiceSelect from './ChoiceSelect';
import { Icon } from './icons';
import { Modal } from './kit';
import { request, playerPath } from './api';

const blank = () => ({
  name: '',
  baseURL: '',
  apiKey: '',
  protocol: 'chat',
  path: '/chat/completions',
  models: [],
  revision: 0,
});
const pathFor = (p) => (p === 'responses' ? '/responses' : '/chat/completions');
export default function ModelProviders({ s, session, reload, login }) {
  const [selectedScope, setScope] = useState('personal');
  const admin = session?.role === 'admin';
  const scope = admin ? selectedScope : 'personal';
  return (
    <section className="page-body providers-page">
      <h1 className="page-title">模型与 API 接入</h1>
      {!session ? (
        <>
          <p>登录后可以接入自己的 AI 服务，密钥和模型选择跟随个人账号。</p>
          <button className="settings-primary" onClick={login}>登录玩家档案</button>
        </>
      ) : (
        <>
          {admin && <div className="provider-scope" role="group" aria-label="配置范围">
            {[['personal', '我的接入'], ['shared', '站点默认']].map(([id, name]) => (
              <button key={id} type="button" aria-pressed={scope === id}
                onClick={() => setScope(id)}>{name}</button>
            ))}
          </div>}
          <ProviderEditor key={session.id + ':' + scope} scope={scope} s={s} reload={reload} />
        </>
      )}
    </section>
  );
}

function ProviderEditor({ s, scope, reload }) {
  const [data, setData] = useState({ providers: [], selected: null }),
    [form, setForm] = useState(blank);
  const [ids, setIds] = useState(''),
    [model, setModel] = useState(''),
    [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const locked = useRef(false);
  const demo = s.config?.demo;
  const endpointFor = action => playerPath + 'providers/' + action + '?scope=' + scope;
  const list = signal => request(endpointFor('list'), undefined, undefined, {signal});
  function choose(row, selected) {
    setForm({ ...blank(), ...row, apiKey: '' });
    setIds(row.models.join('\n'));
    setModel(
      selected && selected.providerId === row.id ? selected.model : row.models[0] || '',
    );
    setMessage('');
    setError('');
  }
  async function load(signal) {
    const d = await list(signal);
    setData(d);
    setLoaded(true);
    choose(
      d.providers.find((x) => x.id === d.selected?.providerId) ||
        d.providers[0] ||
        blank(),
      d.selected,
    );
  }
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [scope]);
  const patch = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setMessage('');
  };
  const models = () => [
    ...new Set(
      ids
        .split(/[\n,，]/)
        .map((m) => m.trim())
        .filter(Boolean),
    ),
  ];
  const current = data.providers.find((x) => x.id === form.id);
  const changed =
    !current ||
    !!form.apiKey ||
    ['name', 'baseURL', 'protocol', 'path'].some(
      (k) => form[k] !== current[k],
    ) ||
    JSON.stringify(models().sort()) !==
      JSON.stringify(current.models.slice().sort());
  const options = models();
  const target = options.includes(model) ? model : options[0] || '';
  async function action(kind) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      let id = form.id,
        working = data;
      if (kind === 'fallback') {
        await request(endpointFor('select'), { id: null });
        await load();
        await reload();
        setMessage('已恢复默认，个人接口仍然保留。');
        return;
      }
      if (kind === 'structured') {
        await request(playerPath + 'ai/test', { kind: 'structured' });
        setMessage('结构化引用检查通过。');
        return;
      }
      if (kind === 'remove') {
        await request(endpointFor('remove'), {
          id,
          revision: form.revision,
        });
        setConfirm(false);
        await load();
        await reload();
        setMessage('已移除提供方。');
        return;
      }
      if (changed) {
        const result = await request(endpointFor('save'), {
          ...form,
          name: form.name.trim() || new URL(form.baseURL.trim()).hostname,
          models: options,
        });
        id = result.id;
        working = await list();
        setData(working);
        const saved = working.providers.find((p) => p.id === id);
        setForm({ ...saved, apiKey: '' });
        setIds(saved.models.join('\n'));
        await reload();
      }
      if (kind === 'models') {
        const result = await request(endpointFor('models'), { id });
        const merged = [...new Set([...options, ...result.models])].slice(
          0,
          250,
        );
        setIds(merged.join('\n'));
        setModel(target || merged[0] || '');
        setMessage(
          '获取到 ' +
            result.models.length +
            ' 个模型。点「保存提供方」保留列表。',
        );
      } else if (kind === 'select') {
        await request(endpointFor('select'), { id, model: target });
        setData(await list());
        await reload();
        setMessage('默认模型已更新，下一轮对话生效。');
      } else if (kind === 'connection' || kind === 'tools') {
        await request(endpointFor('check'), {
          id,
          model: target,
          kind,
        });
        setMessage(
          kind === 'tools'
            ? '工具检查通过，已调用测试工具并读回结果。'
            : '连接检查通过，模型已返回文本。',
        );
      } else setMessage('提供方已保存。');
    } catch (e) {
      setError(e.message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const base = form.baseURL.trim().replace(/\/+$/, '');
  const standardRoute = ['/chat/completions', '/responses'].includes(form.path);
  const endpoint = (standardRoute && /^https:\/\/api\.01yapi\.com(?::443)?$/i.test(base) ? base + '/v1' : base) + form.path;
  const selected = data.providers.find(p => p.id === data.selected?.providerId);
  const active = selected
    ? selected.name + ' / ' + data.selected.model
    : scope === 'personal' && data.inheritedModel
      ? '站点默认 · ' + data.inheritedModel
      : '档案模式';
  return (
    <>
      <p className="provider-hint">{scope === 'personal'
        ? '按需接入自己的 AI。密钥只用于你的账号，保存后可在其他设备沿用。'
        : '此处管理站点共用的模型，供未选用个人模型的玩家使用。'}</p>
      <div className="providers-default">
        <Icon name="settings" size={18} />
        当前模型 <strong>{loaded ? active : '读取中…'}</strong>
        {scope === 'personal' && data.selected && !demo && (
          <button type="button" className="settings-link" disabled={busy} onClick={() => action('fallback')}>恢复默认</button>
        )}
      </div>
      {demo && <p>演示模式仅可查看配置。</p>}
      <fieldset disabled={!loaded || busy || demo} className="providers-layout">
        {data.providers.length > 0 && <aside className="provider-menu">
          <h2>提供方</h2>
          {data.providers.map((p) => (
            <button
              type="button"
              key={p.id}
              aria-pressed={p.id === form.id}
              onClick={() => choose(p, data.selected)}
            >
              <span>{p.name}</span>
              <small>{p.models.length} 个模型</small>
            </button>
          ))}
          <button type="button" onClick={() => choose(blank(), null)}>
            <Icon name="plus" size={16} />
            添加提供方
          </button>
        </aside>}
        <div className="provider-editor">
          <h2>{form.id ? '编辑提供方' : '添加模型提供方'}</h2>
          <label>
            API 地址
            <input
              type="url"
              autoCapitalize="none"
              spellCheck="false"
              placeholder="https://api.01yapi.com"
              value={form.baseURL}
              onChange={(e) => patch('baseURL', e.target.value)}
            />
          </label>
          <label>
            API Key
            <input
              type="password"
              autoComplete="new-password"
              placeholder={
                form.hasKey
                  ? '留空沿用已保存密钥'
                  : '在这里粘贴提供方的 API Key'
              }
              value={form.apiKey}
              onChange={(e) => patch('apiKey', e.target.value)}
            />
          </label>
          <details className="provider-advanced">
            <summary>名称、协议与请求路径</summary>
            <label>
              名称
              <input
                value={form.name}
                maxLength={80}
                placeholder="可选，默认使用域名"
                onChange={(e) => patch('name', e.target.value)}
              />
            </label>
            <label>
              API 协议
              <ChoiceSelect
                aria-label="API 协议"
                value={form.protocol}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    protocol: e.target.value,
                    path: pathFor(e.target.value),
                  }))
                }
              >
                <option value="chat">OpenAI Chat Completions 兼容</option>
                <option value="responses">OpenAI Responses API 兼容</option>
              </ChoiceSelect>
            </label>
          <label>
            请求路径
            <input
              autoCapitalize="none"
              spellCheck="false"
              value={form.path}
              onChange={(e) => patch('path', e.target.value)}
            />
          </label>
            {base && <p className="endpoint-preview">最终请求地址 <code>{endpoint}</code></p>}
          </details>
          <label>
            模型 ID <small>每行一个，也可以从提供方获取</small>
            <textarea
              rows={3}
              spellCheck="false"
              autoCapitalize="none"
              placeholder="输入模型 ID"
              value={ids}
              onChange={(e) => setIds(e.target.value)}
            />
          </label>
          <div className="provider-buttons">
            <button
              type="button"
              className="primary-action"
              disabled={!base}
              onClick={() => action('save')}
            >
              保存提供方
            </button>
            <button type="button" disabled={!base} onClick={() => action('models')}>
              {changed ? '保存并获取模型' : '获取模型'}
            </button>
          </div>
          {options.length > 0 && (
            <div className="provider-test">
              <label>
                测试或设为默认的模型
                <ChoiceSelect
                  aria-label="测试或设为默认的模型"
                  value={target}
                  onChange={(e) => setModel(e.target.value)}
                >
                  {options.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </ChoiceSelect>
              </label>
              <div className="provider-buttons">
                <button type="button" onClick={() => action('connection')}>
                  {changed ? '保存并检查连接' : '检查连接'}
                </button>
                <button type="button" onClick={() => action('tools')}>
                  {changed ? '保存并检查工具' : '检查工具调用'}
                </button>
                <button
                  type="button"
                  onClick={() => action('select')}
                  disabled={
                    !changed &&
                    data.selected && data.selected.providerId === form.id &&
                    data.selected.model === target
                  }
                >
                  设为默认模型
                </button>
              </div>
            </div>
          )}
          {scope === 'shared' && selected && (
            <button type="button" className="settings-link" onClick={() => action('structured')}>测试站点默认模型的结构化引用</button>
          )}
          {form.id && (
            <button
              type="button"
              className="remove-provider"
              onClick={() => setConfirm(true)}
            >
              移除提供方
            </button>
          )}
        </div>
      </fieldset>
      {busy && <p role="status">正在处理…</p>}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="error">
          {error}{' '}
          <button
            disabled={busy}
            onClick={() => load().catch((e) => setError(e.message))}
          >
            重新载入配置
          </button>
        </p>
      )}
      {confirm && (
        <Modal
          title="移除模型提供方"
          busy={busy}
          onClose={() => setConfirm(false)}
        >
          <p>
            移除「{form.name}」及已保存的密钥和模型列表。
            {data.selected?.providerId === form.id
              ? '当前默认模型也会停用。'
              : ''}
          </p>
          <button onClick={() => action('remove')} disabled={busy}>
            确认移除
          </button>
        </Modal>
      )}
    </>
  );
}
