import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { day, playerPath, request, sessionVersion, wallTime } from './api';
import { Icon } from './icons';
import { Button, fmt, Row } from './kit';
import { yuan } from '../shared/funds';
import './living-funds.css';

function warningLabel(funds) {
  const days = funds.availableCents / funds.dailyCents;
  if (days <= 0) return '生活费余额已用完';
  if (days < 1) return '生活费不足 1 天';
  return '生活费约够 ' + Number(days.toFixed(1)) + ' 天';
}

// Home: a compact balance at the top right of the profile row. Health page: a list row.
export function HomeFunds({ state, go, login, detailed = false }) {
  const owner = state.player?.id;
  const zone = state.player?.timezone;
  const report = owner && state.supplyReport;
  const amount = report ? yuan(report.availableCents) : null;
  const visit = () => owner ? go('ledger') : login();
  if (detailed) {
    return <Row icon="wallet" title="生活费账本"
      detail={report ? '可用余额 ' + amount + ' · 查看收支流水' : '登记余额，开始记录每一笔收支'}
      onClick={visit} />;
  }
  const warning = owner && state.attention?.funds;
  const date = report && wallTime(report.recordedAt, zone).slice(0, 10);
  const stale = date && date < day(zone, -6);
  const detail = report && '查看账本 · 最近更新于 ' + fmt(report.recordedAt, zone) + (stale ? '（已超过一周）' : '') +
    ' · 每日必要开销 ' + yuan(report.dailyCents);
  const label = warning ? warningLabel(warning) : '生活费';
  const value = amount ?? (owner ? '未登记' : '登录查看');
  return (
    <button type="button" className={'home-funds' + (warning ? ' is-warning' : '')} onClick={visit}
      aria-label={label + ' ' + value + '，' + (owner ? '打开账本' : '登录')}
      title={detail || undefined} aria-description={detail || undefined}>
      <span className="home-funds-label">{label}</span>
      <span className="home-funds-value">{value}<Icon name="chevron" size={14} /></span>
    </button>
  );
}

function ledgerPage(month, cursor, signal, version) {
  const params = new URLSearchParams({ month });
  if (cursor) params.set('cursor', cursor);
  if (version != null) params.set('version', version);
  return request(playerPath + 'ledger?' + params, undefined, undefined, { signal });
}

// The navigation click can send this read before React paints the account and statement shell.
export function beginLedgerRead(state) {
  if (!state.supplyReport) return null;
  const controller = new AbortController();
  const month = day(state.player.timezone).slice(0, 7), version = state.supplyReport.version;
  const promise = ledgerPage(month, null, controller.signal, version);
  // The click may be superseded before the destination has attached its own error handler.
  promise.catch(() => {});
  return { owner: state.player.id, session: sessionVersion, month, version, controller, promise };
}

function LedgerRow({ entry, open }) {
  const amount = (entry.deltaCents > 0 ? '+' : '') + yuan(entry.deltaCents);
  const copy = <><span className="ledger-entry-copy"><strong>{entry.category}</strong>
    {entry.note && <small>{entry.note}</small>}</span><b>{amount}</b></>;
  if (entry.kind === 'opening' || entry.kind === 'adjustment')
    return <li className="ledger-adjustment"><span>{entry.category}</span><span>{amount}</span></li>;
  return <li><details className="ledger-entry">
    <summary>{copy}<Icon name="down" size={14} /></summary>
    <div className="ledger-row-actions">
      <button type="button" onClick={() => open('fund-entry', entry)}>修改流水</button>
      <button type="button" onClick={() => open('fund-delete', entry)}>删除流水</button>
    </div>
  </details></li>;
}

function MonthStatement({ month, open, initial, cached, balanceVersion, reconcile, remember, openingLedger, owner }) {
  const [data, setData] = useState(initial || cached);
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const pendingPage = useRef(null);
  useEffect(() => () => pendingPage.current?.abort(), []);
  useEffect(() => {
    if (initial) {
      setData(initial);
      setReadError('');
      setError('');
      return;
    }
    let firstRead = openingLedger.current;
    openingLedger.current = null;
    if (firstRead && (firstRead.owner !== owner || firstRead.session !== sessionVersion ||
        firstRead.month !== month || firstRead.version !== balanceVersion)) {
      firstRead.controller.abort();
      firstRead = null;
    }
    const controller = firstRead?.controller ?? new AbortController();
    const pending = firstRead?.promise ?? ledgerPage(month, null, controller.signal, balanceVersion);
    pending.then(({ account, ...statement }) => {
        if (controller.signal.aborted) return;
        if (account) reconcile({ ...account, statement });
        else {
          remember(statement);
          // A revalidation and a click on "earlier entries" may finish in either order.
          setData(current => current?.version === statement.version ? current : statement);
        }
      })
      .catch(e => { if (!controller.signal.aborted && !e.sessionChanged) setReadError(e.message); });
    return () => controller.abort();
  }, [month, retry, initial, balanceVersion, reconcile, remember, openingLedger, owner]);
  async function loadMore() {
    if (pendingPage.current) return;
    const controller = new AbortController();
    pendingPage.current = controller;
    setLoadingMore(true);
    setError('');
    try {
      const { account, ...next } = await ledgerPage(month, data.next, controller.signal, data.version);
      if (controller.signal.aborted) return;
      if (account) reconcile({ ...account, statement: next });
      else setData({ ...next, rows: [...data.rows, ...next.rows] });
    } catch (e) {
      if (!controller.signal.aborted && !e.sessionChanged) setError(e.message);
    } finally {
      pendingPage.current = null;
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }
  const retryRead = readError && <div role="alert">
    <p>{data ? '当前显示上次读取的账单。' : ''}{readError}</p>
    <Button onClick={() => { setReadError(''); setRetry(n => n + 1); }}>重新读取</Button>
  </div>;
  if (!data) return retryRead || <p className="hint" role="status">正在读取账单…</p>;
  const groups = new Map();
  for (const row of data.rows) {
    if (!groups.has(row.localDate)) groups.set(row.localDate, []);
    groups.get(row.localDate).push(row);
  }
  return <>
    <dl className="ledger-totals" aria-label="月度收支">
      <div><dt>收入</dt><dd>{yuan(data.incomeCents)}</dd></div>
      <div><dt>支出</dt><dd>{yuan(data.expenseCents)}</dd></div>
      <div><dt>结余</dt><dd>{yuan(data.incomeCents - data.expenseCents)}</dd></div>
    </dl>
    {data.expenses.length > 0 && <details className="ledger-breakdown">
      <summary>支出分类 <span>{data.expenses.length} 类 <Icon name="down" size={14} /></span></summary>
      <ul>{data.expenses.map(({ category, cents }) => <li key={category}>
        <span>{category}</span><progress aria-label={category + '支出占比'} value={cents} max={data.expenseCents} />
        <b>{yuan(cents)}</b>
      </li>)}</ul>
    </details>}
    <div className="ledger-list-title"><h2>收支流水</h2><span>{data.count} 笔收支</span></div>
    {!data.count && <p className="ledger-empty">这个月还没有收支记录。</p>}
    {Array.from(groups, ([date, entries]) => <section className="ledger-day" key={date} aria-label={date + ' 流水'}>
      <h3><time dateTime={date}>{Number(date.slice(5, 7))}月{Number(date.slice(8))}日</time></h3>
      <ul>{entries.map(entry => <LedgerRow key={entry.id} entry={entry} open={open} />)}</ul>
    </section>)}
    {retryRead}
    {error && <p role="alert" className="error">{error}</p>}
    {data.next && <Button kind="wide" disabled={loadingMore} onClick={loadMore}>{loadingMore ? '正在读取…' : '更早的流水'}</Button>}
  </>;
}

function monthShift(month, delta) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

export function FundsLedger({ state, open, login, applyFunds, openingLedger }) {
  const player = state.player;
  const report = state.supplyReport;
  const today = day(player?.timezone);
  const currentMonth = today.slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [saved, setSaved] = useState(null);
  const [readRevision, setReadRevision] = useState(0);
  const owner = player?.id;
  const issuedSession = sessionVersion;
  const recentMonths = useMemo(() => new Map(), [owner, issuedSession]);
  const remember = useCallback(statement => {
    if (issuedSession !== sessionVersion || recentMonths.get(statement.month)?.version > statement.version) return;
    recentMonths.delete(statement.month);
    recentMonths.set(statement.month, statement);
    if (recentMonths.size > 6) recentMonths.delete(recentMonths.keys().next().value);
  }, [issuedSession, recentMonths]);
  const reconcile = useCallback(ledger => {
    if (issuedSession !== sessionVersion) return;
    remember(ledger.statement);
    applyFunds(owner, ledger);
    setSaved(previous => previous?.version > ledger.statement.version ? previous : ledger.statement);
  }, [owner, issuedSession, remember, applyFunds]);
  function edit(action, row) {
    open(action, row, {
      month,
      receive(ledger) {
        setMonth(ledger.statement.month);
        reconcile(ledger);
      },
      reread() {
        setSaved(null);
        setReadRevision(value => value + 1);
      },
    });
  }
  function changeMonth(delta) {
    setSaved(null);
    setMonth(monthShift(month, delta));
  }
  function balanceSettings() {
    edit('supplies', report && { available: report.availableCents / 100,
      daily: report.dailyCents / 100, version: report.version });
  }
  if (!player || !report) return <div className="ledger-start">
    <Icon name="wallet" size={32} />
    <h2>{player ? '从手头的余额开始' : '登录后打开你的账本'}</h2>
    <p>{player ? '设好起始余额后，每记一笔，余额都会自动更新。' : '按月查看自己的收支和可用余额。'}</p>
    <Button kind="primary" onClick={player ? balanceSettings : login}>{player ? '设置起始余额' : '登录'}</Button>
  </div>;
  const cached = recentMonths.get(month);
  const lastDay = new Date(monthShift(month, 1) + '-01T00:00:00Z');
  lastDay.setUTCDate(0);
  return <div className="funds-ledger">
    <section className="ledger-account" aria-label="账本余额">
      <div className="ledger-balance-label"><span><Icon name="wallet" size={20} />当前可用余额</span>
        <button type="button" onClick={balanceSettings}>校准余额 <Icon name="chevron" size={13} /></button></div>
      <strong className="ledger-balance">{yuan(report.availableCents)}</strong>
      <div className="ledger-account-foot"><p>每日必要开销 {yuan(report.dailyCents)}<br />
        <span>{report.availableCents > 0 ? '余额约可用 ' + Number((report.availableCents / report.dailyCents).toFixed(1)) + ' 天' : warningLabel(report)}</span></p>
        <Button kind="primary" onClick={() => edit('fund-entry', { localDate: month === currentMonth ? today : lastDay.toISOString().slice(0, 10) })}>
          <Icon name="plus" size={16} />记一笔</Button></div>
    </section>
    <section aria-label="月度账单">
      <div className="ledger-month"><h2><time dateTime={month}>{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</time></h2>
        <div><button type="button" aria-label="上个月" disabled={month <= '0001-01'} onClick={() => changeMonth(-1)}><Icon name="chevron" size={16} /></button>
          <button type="button" aria-label="下个月" disabled={month >= currentMonth} onClick={() => changeMonth(1)}><Icon name="chevron" size={16} /></button></div>
      </div>
      <MonthStatement key={month + '/' + report.version + '/' + readRevision} month={month} open={edit} balanceVersion={report.version} reconcile={reconcile}
        openingLedger={openingLedger} owner={owner} remember={remember} cached={cached?.version === report.version ? cached : null}
        initial={saved?.version === report.version && saved.month === month ? saved : null} />
    </section>
  </div>;
}
