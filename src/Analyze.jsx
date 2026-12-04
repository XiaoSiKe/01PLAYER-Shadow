import { calendarText } from './calendar-labels';
import { useRef, useState } from 'react';
import ChoiceSelect from './ChoiceSelect';
import { Button, Row } from './kit';
import { day, playerPath, request } from './api';

const categories = {
  knowledge: '个人知识库',
  health: '健康',
  campus: '校园出行',
  growth: '主线',
  reading: '阅读',
  learning: '学习',
  journal: '日记',
  reflection: '思考与决定',
};
export function Analyze({ state = {}, write, open, go, decision }) {
  const zone = state.player?.timezone,
    [kind, setKind] = useState(decision ? 'decision' : 'week'),
    [from, setFrom] = useState(day(zone, decision ? -29 : -6)),
    [to, setTo] = useState(day(zone)),
    [cats, setCats] = useState(decision ? ['growth', 'reflection'] : ['growth']),
    [consent, setConsent] = useState(false),
    [result, show] = useState(null),
    [citation, cite] = useState(null),
    [question, ask] = useState(decision?.title || ''),
    [optionText, setOptions] = useState((decision?.options || []).join('\n')),
    [error, fail] = useState(''),
    [busy, setBusy] = useState(false);
  const revision = useRef(0);
  function reset(allowModel = false) {
    revision.current++;
    show(null);
    cite(null);
    fail('');
    setConsent(allowModel);
    setBusy(false);
  }
  const options = optionText.split('\n').map(value => value.trim()).filter(Boolean);
  function draft(compare) {
    const ids = compare ? compare.citations : result.citations.map(row => row.id);
    open('decision', {
      ...decision, title: question.trim(), options, evidenceIds: ids,
      choice: compare?.option ?? decision?.choice ?? '',
      nextStep: compare?.nextStep ?? decision?.nextStep ?? '',
    });
  }
  async function analyze(e) {
    e.preventDefault();
    if (busy) return;
    const current = ++revision.current;
    setBusy(true);
    fail('');
    show(null);
    cite(null);
    try {
      if (!cats.length) throw Error('请至少选择一个类别。');
      if (kind === 'decision' && (!question.trim() || options.length < 2 || options.length > 4 ||
          new Set(options).size !== options.length || options.some(value => value.length > 500)))
        throw Error('请填写决定，并列出 2 至 4 个不同的选项，每个选项最多 500 字。');
      const response = await write('ai/analyze', {
        kind, from, to, categories: cats, consent, question,
        ...(kind === 'decision' ? { options } : {}),
        ...(decision?.id ? { decisionId: decision.id, version: decision.updatedAt } : {}),
      });
      if (current === revision.current) show(response);
    } catch (e) {
      if (current === revision.current) fail(e.message);
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }
  async function read(id) {
    const current = ++revision.current;
    cite(null);
    fail('');
    try {
      const response = await request(
        playerPath + 'citations/' + encodeURIComponent(id),
      );
      if (current === revision.current) cite(response);
    } catch (e) {
      if (current === revision.current) fail(e.message);
    }
  }
  return (
    <>
      <form onSubmit={analyze}>
        {!decision && <label className="community-field field">
          <span>分析入口</span>
          <ChoiceSelect
            aria-label="分析入口"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              reset();
            }}
          >
            <option value="week">每周回顾</option>
            <option value="today">今日安排</option>
            <option value="decision">具体决定</option>
          </ChoiceSelect>
        </label>}
        <label className="community-field field">
          <span>{kind === 'decision' ? '你在考虑什么？' : '想问什么（可选）'}</span>
          <input
            required={kind === 'decision'}
            maxLength={kind === 'decision' ? 235 : 1200}
            value={question}
            onChange={(e) => {
              ask(e.target.value);
              reset();
            }}
            placeholder={kind === 'decision' ? '例如，下周留给主线的两个晚上怎么用？' : '例如，哪些天推进了主线？'}
          />
        </label>
        {kind === 'decision' && (
          <label className="community-field field">
            <span>备选方案（每行一个）</span>
            <textarea required rows={3} value={optionText} onChange={e => { setOptions(e.target.value); reset(); }}
              placeholder={'先做一版原型\n先约用户访谈'} />
          </label>
        )}
        <div className="split">
          <label className="community-field field">
            <span>开始日期</span>
            <input
              required
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                reset();
              }}
            />
          </label>
          <label className="community-field field">
            <span>结束日期</span>
            <input
              required
              type="date"
              min={from}
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                reset();
              }}
            />
          </label>
        </div>
        <fieldset>
          <legend>本次使用的记录</legend>
          <div className="checks">
            {Object.entries(categories).map(([id, l]) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={cats.includes(id)}
                  onChange={(e) => {
                    setCats((c) =>
                      e.target.checked ? [...c, id] : c.filter((x) => x !== id),
                    );
                    reset();
                  }}
                />
                {l}
              </label>
            ))}
          </div>
        </fieldset>
        {state.config?.aiConfigured ? (
          <label className="checkline">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => reset(e.target.checked)}
            />
            <span>
              允许将 {from} 至 {to} 的
              {cats.map((k) => categories[k]).join('、') || '所选'}
              摘要和记录编号{kind === 'decision' ? '，以及本次问题和备选方案' : ''}交给已配置的模型。
            </span>
          </label>
        ) : (
          <p className="hint">
            {kind === 'decision' ? '当前可查看个人记录并起草决定。配置模型后可生成逐项比较。' : '当前用本地记录生成统计。'}
            {state.player && !state.config?.demo && (
              <Button kind="small" onClick={() => go('providers')}>模型接入</Button>
            )}
          </p>
        )}
        <Button type="submit" kind="primary" disabled={busy}>
          {busy ? '正在分析…' : kind === 'decision' ? (consent ? '用 AI 比较选项' : '查看决定依据') : consent ? '发送并分析' : '查看本地统计'}
        </Button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="receipt">
          <h3>{result.comparison ? 'AI 选项比较' : result.mode === 'model' ? '模型回顾' : '本地统计'}</h3>
          <p>{result.summary}</p>
          {result.notice && <small>{result.notice}</small>}
          <p className="meta">
            {result.coverage.days} / {result.coverage.totalDays} 天有记录 ·{' '}
            {result.coverage.records} 条依据 · {result.coverage.minutes} 分钟 ·{' '}
            {result.coverage.unknownDuration} 条缺少时长
          </p>
          {result.comparison?.map(item => (
            <section key={item.option} aria-label={item.option}>
              <h4>{item.option}</h4>
              <dl className="decision-comparison">
                <dt>可能的收益</dt><dd>{item.benefit}</dd>
                <dt>需要权衡</dt><dd>{item.tradeoff}</dd>
                <dt>可以先试</dt><dd>{item.nextStep}</dd>
              </dl>
              {item.citations.map(id => {
                const record = result.citations.find(row => row.id === id);
                return record && <Row key={id} title={record.label} detail={calendarText(record.date)} onClick={() => read(id)} />;
              })}
              <Button onClick={() => draft(item)}>用这个选项起草决定</Button>
            </section>
          ))}
          {result.uncertainty && <p>还需确认 · {result.uncertainty}</p>}
          {!result.comparison && result.citations.map((c) => (
            <Row
              key={c.id}
              title={c.label}
              detail={calendarText(c.date)}
              onClick={() => read(c.id)}
            />
          ))}
          {citation && (
            <div role="status">
              <strong>{citation.label}</strong>
              <p>
                {calendarText(citation.date)} {citation.text}
              </p>
            </div>
          )}
          {kind === 'decision' && !result.comparison && (
            <Button onClick={() => draft()}>{result.citations.length ? '根据这些记录起草决定' : '手动起草决定'}</Button>
          )}
          {kind !== 'decision' && result.mode === 'model' && (
            <Button onClick={() => open('decision')}>写下自己的决定</Button>
          )}
        </div>
      )}
    </>
  );
}
