import { averagePace, formatPace, runTargets } from '../shared/run-pace';
import React, { useEffect, useState } from 'react';
import { Button, Empty, fmt, Heading, Row } from './kit';
import { PixelIcon } from './PixelIcon';
import { playerPath, request } from './api';
import { createRunDistance } from '../shared/run-distance';

export const formatDistance = (meters) =>
  ((Number(meters) || 0) / 1000).toFixed(2);
export function formatDuration(seconds) {
  const whole = Math.max(0, Math.floor(seconds || 0));
  return (
    (whole >= 3600 ? Math.floor(whole / 3600) + ':' : '') +
    String(Math.floor(whole / 60) % 60).padStart(2, '0') +
    ':' +
    String(whole % 60).padStart(2, '0')
  );
}
function RouteDrawing({ points, segments }) {
  const parts = [];
  const track = createRunDistance(segments);
  let line;
  const scale = Math.max(
    0.01,
    Math.cos(((points[0]?.[1] || 0) * Math.PI) / 180),
  );
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  const origin = points[0]?.[2] || 0;
  for (const p of points) {
    const draw = track.add(p);
    if (draw === 'start') {
      line = [];
      parts.push(line);
    } else if (draw !== 'line') continue;
    const x = (((p[2] - origin + 540) % 360) - 180) * scale,
      y = -p[1];
    line.push([x, y]);
    minX = Math.min(x, minX);
    maxX = Math.max(x, maxX);
    minY = Math.min(y, minY);
    maxY = Math.max(y, maxY);
  }
  if (!parts.length) return <p>这页没有可绘制的有效定位点。</p>;
  const factor = Math.min(
    272 / Math.max(0.00001, maxX - minX),
    132 / Math.max(0.00001, maxY - minY),
  );
  const project = ([x, y]) => [
    150 + (x - (maxX + minX) / 2) * factor,
    80 + (y - (maxY + minY) / 2) * factor,
  ];
  return (
    <svg
      className="run-route"
      viewBox="0 0 300 160"
      role="img"
      aria-label="本页跑步轨迹"
    >
      {parts.map((line, i) =>
        line.length === 1 ? (
          <circle
            key={i}
            cx={project(line[0])[0]}
            cy={project(line[0])[1]}
            r="2"
            fill="currentColor"
          />
        ) : (
          <polyline
            key={i}
            points={line.map((p) => project(p).join(',')).join(' ')}
            stroke="currentColor"
            fill="none"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ),
      )}
    </svg>
  );
}
function SplitTable({ id }) {
  const [splits, setSplits] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [limit, setLimit] = useState(10);
  useEffect(() => {
    let live = true;
    setError('');
    request(playerPath + 'runs/splits?id=' + encodeURIComponent(id))
      .then(data => { if (live) setSplits(data.splits); })
      .catch(e => { if (live && !e.sessionChanged) setError(e.message); });
    return () => { live = false; };
  }, [id, retry]);
  if (error) return <p role="alert">{error} <Button onClick={() => setRetry(n => n + 1)}>重读分段</Button></p>;
  if (!splits) return <p role="status">正在计算分段…</p>;
  if (!splits.length) return <p className="meta">有效里程不足，暂无配速。</p>;
  return <div className="run-splits"><table>
    <caption>每公里分段</caption><thead><tr><th>距离</th><th>用时</th><th>配速 / 公里</th></tr></thead>
    <tbody>{splits.slice(0, limit).map((s, i) => <tr key={i}>
      <th scope="row">{s.meters === 1000 ? '第 ' + (i + 1) + ' 公里' : '末段 ' + s.meters + ' 米'}</th>
      <td>{formatDuration(s.seconds)}</td><td>{formatPace(averagePace(s.seconds, s.meters))}</td>
    </tr>)}</tbody></table>{splits.length > limit && <Button onClick={() => setLimit(n => n + 10)}>更多分段</Button>}</div>;
}
function Track({ id }) {
  const [index, setIndex] = useState(0),
    [retry, setRetry] = useState(0);
  const [base, setBase] = useState([]),
    [page, setPage] = useState(null),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setPage(null);
    setError('');
    request(
      playerPath +
        'runs/route?id=' +
        encodeURIComponent(id) +
        '&cursor=' +
        index,
    )
      .then((row) => {
        if (live) {
          if (!index) setBase(row.segments || []);
          setPage(row);
        }
      })
      .catch((e) => {
        if (live && !e.sessionChanged) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [id, index, retry]);
  if (error)
    return (
      <div role="alert">
        {error} <Button onClick={() => setRetry((v) => v + 1)}>重读轨迹</Button>
      </div>
    );
  return !page ? (
    <p role="status">正在读取轨迹…</p>
  ) : (
    <div>
      <RouteDrawing points={page.points} segments={base} />
      <p className="meta">
        第 {index + 1} 页 · {page.points.length} 个定位点
      </p>
      <div className="actions">
        {index > 0 && (
          <Button onClick={() => setIndex(index - 1)}>上一页轨迹</Button>
        )}
        {page.nextCursor != null && (
          <Button onClick={() => setIndex(Number(page.nextCursor))}>
            下一页轨迹
          </Button>
        )}
      </div>
    </div>
  );
}
export function RunHistory({ owner, revision, zone }) {
  const [cursor, setCursor] = useState(null),
    [retry, setRetry] = useState(0);
  const [view, setView] = useState(null),
    [selected, select] = useState(null),
    [error, setError] = useState('');
  useEffect(() => {
    setCursor(null);
    setView(null);
    select(null);
  }, [owner, revision]);
  useEffect(() => {
    if (!owner) return;
    let live = true;
    setError('');
    const path =
      playerPath +
      'runs' +
      (cursor ? '?cursor=' + encodeURIComponent(cursor) : '');
    request(path)
      .then((row) => {
        if (live)
          setView((old) => ({
            owner,
            cursor,
            next: row.nextCursor,
            records:
              cursor && old?.owner === owner
                ? [...old.records, ...row.records]
                : row.records,
          }));
      })
      .catch((e) => {
        if (live && !e.sessionChanged) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [owner, revision, cursor, retry]);
  const current = view?.owner === owner ? view : null;
  return (
    <section className="running-history" aria-label="跑步记录">
      <Heading title="跑步记录" />
      {!owner ? (
        <Empty>登录后查看你的跑步记录。</Empty>
      ) : current?.records.length === 0 ? (
        <Empty>完成并同步的跑步会出现在这里。</Empty>
      ) : !error && !current ? (
        <p role="status">正在读取…</p>
      ) : null}
      {current?.records.map((r) => (
        <React.Fragment key={r.id}>
          <Row
            title={r.title || '跑步'}
            icon="run"
            detail={
              fmt(r.startedAt, zone) +
              ' · ' +
              formatDistance(r.distanceMeters) +
              ' 公里 · ' +
              formatDuration(r.activeSeconds) + ' · 均配 ' +
              formatPace(averagePace(r.activeSeconds, r.distanceMeters)) + ' / 公里' +
              (r.targetMeters ? ' · ' + r.targetMeters / 1000 + ' 公里目标' + (r.distanceMeters >= r.targetMeters ? '已达成' : '') : '')
            }
            onClick={() => select(selected === r.id ? null : r.id)}
          />
          {selected === r.id &&
            (r.pointCount ? (
              <div className="run-review"><Track id={r.id} /><SplitTable id={r.id} /></div>
            ) : (
              <p>本场只记录了时间，没有定位点。</p>
            ))}
        </React.Fragment>
      ))}
      {error ? (
        <div role="alert">
          {error}{' '}
          <Button onClick={() => setRetry((n) => n + 1)}>重试读取</Button>
        </div>
      ) : (
        current?.next && (
          <Button
            disabled={current.cursor !== cursor}
            onClick={() => setCursor(current.next)}
          >
            更早的跑步
          </Button>
        )
      )}
    </section>
  );
}

export function Running({ runner, session, login, s }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [confirm, setConfirm] = useState(false);
  const active = runner.active;
  const [targetMeters, setTargetMeters] = useState(0);
  async function act(action) {
    if (!session) {
      login();
      return;
    }
    if (busy) return;
    setBusy(true);
    setError('');
    setConfirm(false);
    try {
      await runner.act(action, action === 'start' && targetMeters ? { targetMeters } : undefined);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <section className="run-desk" aria-label="跑步计时">
        <div className="run-state">
          <PixelIcon name="run" size={32} />
          <strong>
            {active
              ? active.status === 'paused'
                ? '已暂停'
                : '跑步中'
              : '准备出发'}
          </strong>
        </div>
        {!active && <fieldset className="run-targets"><legend>本次距离目标</legend>
          <div className="focus-lengths">{[0, ...runTargets].map(meters => <button type="button" key={meters}
            disabled={busy} aria-pressed={targetMeters === meters} onClick={() => setTargetMeters(meters)}>
            {meters ? meters / 1000 + ' 公里' : '自由跑'}</button>)}</div></fieldset>}
        {active?.targetMeters > 0 && <p className="run-target-progress">
          {active.distanceMeters >= active.targetMeters ? '已达成 ' : '本场目标 '}{active.targetMeters / 1000} 公里
          <progress aria-label="跑步目标进度" value={Math.min(active.distanceMeters, active.targetMeters)} max={active.targetMeters}/>
        </p>}
        <div className="run-numbers">
          <div className="run-distance"><span>估算里程 · 公里</span><strong>{formatDistance(active?.distanceMeters)}</strong></div>
          <div><span>运动用时</span><strong>{formatDuration(active?.activeSeconds)}</strong></div>
          <div><span>当前配速 / 公里</span><strong>{formatPace(active?.currentPace)}</strong></div>
          <div><span>平均配速 / 公里</span><strong>{formatPace(averagePace(active?.activeSeconds, active?.distanceMeters))}</strong></div>
        </div>
        <div className="actions">
          {!active ? (
            <Button
              kind="primary"
              disabled={busy || (!!session && !runner.ready)}
              onClick={() => act('start')}
            >
              开始跑步
            </Button>
          ) : confirm ? (
            <>
              <Button
                kind="primary"
                disabled={busy}
                onClick={() => act('finish')}
              >
                确认结束并保存
              </Button>
              <Button onClick={() => setConfirm(false)}>返回计时</Button>
            </>
          ) : (
            <>
              <Button
                kind="primary"
                disabled={busy}
                onClick={() =>
                  act(active.status === 'running' ? 'pause' : 'resume')
                }
              >
                {active.status === 'running' ? '暂停跑步' : '继续跑步'}
              </Button>
              <Button disabled={busy} onClick={() => setConfirm(true)}>
                结束跑步
              </Button>
            </>
          )}
        </div>
        <p className="meta">
          {runner.native
            ? '跑步保存在本机，联网后自动同步。'
            : '浏览器体验需保持页面可见。锁屏跑步请使用零一玩家手机 App。'}
        </p>
        {active && <p className="meta">
          {runner.locationNotice || (active.pointCount ? `已保存 ${active.pointCount} 个定位点` :
            active.status === 'paused' ? '尚未采到定位点' : '正在等待第一个定位点…')}
        </p>}
        {error && <p role="alert">{error}</p>}
        {(runner.pendingCount > 0 || runner.notice) && (
          <div role="status">
            {runner.pendingCount > 0 && (
              <p>{runner.pendingCount} 场已保存在设备，等待同步。</p>
            )}
            {runner.notice && <p>{runner.notice}</p>}{' '}
            <Button onClick={() => runner.sync()}>重试同步</Button>
          </div>
        )}
      </section>
      {s.health?.weekly?.running && <p className="run-week">本周已跑 <strong>{formatDistance(s.health.weekly.running.distanceMeters)}</strong> 公里 · {s.health.weekly.running.count} 场</p>}
      <RunHistory
        owner={session?.id}
        revision={runner.revision}
        zone={s.player?.timezone}
      />
    </>
  );
}
