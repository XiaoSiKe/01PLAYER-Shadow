import { calendarText } from './calendar-labels';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { playerPath, request, sessionVersion } from './api';
import { Button, Empty, fmt, Heading, Panel } from './kit';
import { metricEvidence, metricSummaries } from './metrics';

function ActivityFact({ id }) {
  const [result, setResult] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setResult(null);
    request(playerPath + 'citations/' + encodeURIComponent('activity:' + id))
      .then((fact) => { if (active) setResult({ fact }); })
      .catch((error) => { if (active && !error.sessionChanged) setResult({ error: error.message }); });
    return () => { active = false; };
  }, [id, attempt]);
  return (
    <div className="receipt" role="status">
      {result?.fact ? (
        <>
          <strong>{result.fact.label}</strong>
          <p>{calendarText(result.fact.date)} · {result.fact.text}</p>
        </>
      ) : result?.error ? (
        <>
          <p>{result.error}</p>
          <Button onClick={() => retry((n) => n + 1)}>重试读取原记录</Button>
        </>
      ) : '正在读取原记录…'}
    </div>
  );
}

async function fetchEvidence(metric, cursor) {
  const query = new URLSearchParams({ metric });
  if (cursor) query.set('cursor', cursor);
  const result = await request(playerPath + 'health/evidence?' + query);
  if (result.metric !== metric || !Array.isArray(result.changes) ||
      (cursor && result.nextCursor === cursor)) {
    throw Error('状态明细暂时无法读取，请重试。');
  }
  return result;
}

function MetricPanel({ summary, owner, zone, snapshot, open }) {
  const [expanded, expand] = useState(false);
  const [view, setView] = useState(null);
  const [selected, select] = useState(null);
  const readMore = useRef(null);
  const metric = summary.storageKey;
  useLayoutEffect(() => {
    if (!expanded || !owner) return;
    const version = sessionVersion;
    let active = true, busy = false;
    let data = null, notice = '';
    const current = () => active && version === sessionVersion;
    const publish = (error = '') => {
      if (current()) setView({ snapshot, owner, data, busy, notice, error });
    };
    async function load() {
      if (!current() || busy) return;
      busy = true;
      publish();
      try {
        let cursor = data?.nextCursor;
        let next;
        try {
          next = await fetchEvidence(metric, cursor);
        } catch (error) {
          if (!current() || !cursor || error.status !== 409) throw error;
          cursor = null;
          data = null;
          notice = '依据已有更新，已从最近的变化重新读取。';
          select(null);
          publish();
          next = await fetchEvidence(metric);
        }
        if (!current()) return;
        const page = metricEvidence(summary, next);
        data = {
          ...page,
          changes: cursor ? [...data.changes, ...page.changes] : page.changes,
          nextCursor: next.nextCursor,
          totalChanges: next.totalChanges,
        };
        busy = false;
        publish();
      } catch (error) {
        busy = false;
        publish(error.message);
      }
    }
    select(null);
    readMore.current = load;
    void load();
    return () => {
      active = false;
      readMore.current = null;
    };
  }, [expanded, owner, snapshot, metric]);
  const visible = view && view.snapshot === snapshot && view.owner === owner ? view : null;
  const data = visible?.data;
  const state = data || summary;
  return (
    <Panel
      label={summary.label}
      detail={state.value == null ? '未记录' :
        state.value + ' / 100 · ' + (state.source === 'rule' ? '估算' : '自评') + ' · ' + fmt(state.at, zone)}
      onToggle={(e) => {
        if (e.target === e.currentTarget) expand(e.currentTarget.open);
      }}
    >
      {expanded && (
        <>
          {!owner && <Empty>登录后查看个人状态依据。</Empty>}
          {visible?.notice && <p role="status">{visible.notice}</p>}
          {data && (data.value == null ? (
            <Empty>还没有{summary.label}自评记录。</Empty>
          ) : (
            <div className="health-details">
              <p>{data.reason}</p>
              {data.baseline && (
                <Button onClick={() => select(data.baseline.activityId)}>
                  查看自评依据 · {data.baseline.value} · {fmt(data.baseline.at, zone)}
                </Button>
              )}
              {data.totalChanges > 0 ? (
                <>
                  <p className="meta">已显示 {data.changes.length} / {data.totalChanges} 条变化 · 最近在前</p>
                  <ul>
                    {data.changes.map((change) => (
                      <li key={change.activityId}>
                        <button type="button" onClick={() => select(change.activityId)}>
                          <time dateTime={change.at}>{fmt(change.at, zone)}</time>
                          {' · '}{change.delta > 0 ? '+' : ''}{change.delta} · {change.reason}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : <p className="meta">自评后暂无变化记录。</p>}
            </div>
          ))}
          {selected && data && <ActivityFact key={selected} id={selected} />}
          {visible?.error && <p className="error" role="alert">{visible.error}</p>}
          {visible?.busy ? (
            <p role="status">正在读取状态依据…</p>
          ) : (visible?.error || data?.nextCursor) ? (
            <Button onClick={() => readMore.current?.()}>
              {visible?.error ? '重试读取依据' : '加载更早变化'}
            </Button>
          ) : null}
          <Button onClick={() => open('health', { metricKey: summary.key })}>记录{summary.label}</Button>
        </>
      )}
    </Panel>
  );
}

export default function HealthMetrics({ snapshot, owner, zone, open }) {
  return (
    <>
      <Heading title="状态明细" />
      {metricSummaries(snapshot?.states).map((summary) => (
        <MetricPanel key={summary.key} summary={summary} owner={owner} zone={zone} snapshot={snapshot} open={open} />
      ))}
    </>
  );
}
