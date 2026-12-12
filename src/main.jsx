import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { day, changeSession, submitPlayerWrite, onPlayerUnauthorized, isCurrentPlayer, request, playerPath, newKey, sessionVersion } from './api';
import { ThemeProvider, useTheme } from '@official/ThemeControl';
import { announceSessionChange } from '@official/community/account/navigation.js';
import '@official/community/community.css';
import '@official/theme.css';
import '@official/community/account/navigation.css';
import { Button, clearFormDrafts, EntryForm, Modal } from './kit';
import { Icon } from './icons';
import { beginLedgerRead } from './LivingFunds';
import { FocusAlarm } from './Focus';
import ShadowHistory from './ShadowHistory';
import TaskEditor from './TaskEditor';
import TaskAddMenu from './TaskAddMenu';
import {taskReport,recordTaskEvent,beginTaskWrite,submitTaskWrite,finishTaskWrite,pendingTaskWrites,readTaskReceipt,retainTaskOwner} from './task-recovery';
import { createShadowDesk, pageDraftDesk } from './shadow-desk';
import { messageLimit } from './voice-draft';
import { Handedness } from './handedness';
import ShadowWordmark from '@official/components/ShadowWordmark';
import BrandIntro from './BrandIntro';
import { usePlanSwipe } from './PlanMenu';
import { PageToolHost, PageBack, PageBackHost } from './PageTools';
import { useDelivery } from './delivery';
import { Pages } from './pages';
import Shadow from './Shadow';
import { pageIntent } from './page-modules';
import { pageTitle, nav, parentOf, sections, requiresLogin } from './navigation';
import { forgetRunIdentity, useRunRecorder } from './useRunRecorder';
import { specFor } from './specs';
import { useNavigation } from './useNavigation';
import { installScrollMarker } from './scroll-marker';
import './shadow-wordmark.css';
import './ui-system.css';
import './style.css';
import './planning.css';
import './home.css';

function Login({ onSuccess, close, demo, expired }) {
  const [mode, change] = useState('login'),
    [busy, lock] = useState(false),
    [error, fail] = useState('');
  const arrow = (
    <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12h14M12 5l7 7-7 7" />
    </svg>
  );
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    lock(true);
    fail('');
    try {
      const data = Object.fromEntries(new FormData(e.currentTarget));
      const result = await request('/api/community/' + mode, data);
      await onSuccess(result.user);
    } catch (e) {
      fail(e.message);
    } finally {
      lock(false);
    }
  }
  return (
    <Modal
      title={mode === 'login' ? '登录「零一玩家 Shadow」' : '注册「零一玩家」'}
      onClose={close}
      busy={busy}
      className="login-dialog"
    >
      <p className="hint login-account-hint">零一玩家社区官网与 Shadow 共用账号</p>
      {expired && <p className="hint" role="status">登录状态已失效，请重新登录后继续。</p>}
      <form onSubmit={submit}>
        {mode === 'register' && (
          <label className="community-field field">
            <span>玩家昵称</span>
            <input
              required
              name="name"
              autoComplete="nickname"
              maxLength={40}
            />
          </label>
        )}
        <label className="community-field field">
          <span>{mode === 'register' ? '邮箱' : '账号或邮箱'}</span>
          <input
            required
            type={mode === 'register' ? 'email' : 'text'}
            name="email"
            autoComplete="username"
            inputMode={mode === 'register' ? 'email' : 'text'}
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
        <label className="community-field field">
          <span>密码</span>
          <input
            required
            type="password"
            name="password"
            autoComplete={
              mode === 'login' ? 'current-password' : 'new-password'
            }
            minLength={mode === 'register' ? 10 : 1}
            maxLength={128}
          />
          {mode === 'register' && <small>至少 10 位。</small>}
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" className="login-action" disabled={busy}>
          {busy ? '处理中…' : mode === 'login' ? '欢迎加入地球Online：零一玩家' : '注册并登录'}
          {arrow}
        </Button>
      </form>
      <Button
        className="login-action login-switch"
        onClick={() => {
          change(mode === 'login' ? 'register' : 'login');
          fail('');
        }}
        disabled={busy}
      >
        {mode === 'login' ? '还没有零一账号，先注册' : '已有账号，去登录'}
        {arrow}
      </Button>
      {demo && (
        <p className="hint">演示模式 · player@example.test / Player-2026!</p>
      )}
    </Modal>
  );
}
function App() {
  const [backHost, setBackHost] = useState(null);
  const [planMenu, setPlanMenu] = useState(false);
  const [toolHost,setToolHost] = useState(null);
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 699px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 699px)');
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const { theme } = useTheme();
  const [session, user] = useState(null),
    [s, store] = useState({}),
    [auth, askAuth] = useState(false),
    [sessionCheck, setSessionCheck] = useState('checking'),
    [profileUnavailable, setProfileUnavailable] = useState(false),
    [loggingOut, setLoggingOut] = useState(false),
    [demo, setDemo] = useState(false),
    [entry, setEntry] = useState(null),
    [pageError, setPageError] = useState(null),
    [epoch, reset] = useState(0);
  const [taskRevision, bumpTasks] = useState(0);
  const [taskRecovery, setTaskRecovery] = useState([]);
  const [recoveredTasks,setRecoveredTasks] = useState([]);
  const [taskIssue,setTaskIssue] = useState(null);
  const [taskReadFailed, setTaskReadFailed] = useState(false);
  const [dailyCheckin, setDailyCheckin] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shadowDesk, setShadowDesk] = useState(createShadowDesk);
  const activeConversationId = useSyncExternalStore(shadowDesk.subscribe, shadowDesk.active);
  const [contextPrompt, setContextPrompt] = useState(null);
  const [undoTask, setUndoTask] = useState(null);
  const { page, homeTab, showDailyReport, conversationId, skillId, taskRoute, motion, mainRef, previous, go: navigate, back } = useNavigation(setEntry, mobile);
  const moduleDesk = useMemo(() => pageDraftDesk(shadowDesk, page), [shadowDesk, page]);
  useEffect(installScrollMarker, [page]);
  const openingLedger = useRef(null);
  const checkinAttempt = useRef(null);
  const commands = useRef(new Map()),
    latestRead = useRef(0),
    loadedPlayer = useRef(null),
    reconnect = useRef(null),
    handled = useRef(new Set()),
    identity = useRef(null);
  function go(nextPage, options) {
    if (!identity.current && requiresLogin(nextPage)) {
      openLogin();
      return;
    }
    setPageError(null);
    setUndoTask(null);
    if (nextPage === 'ledger' && page !== 'ledger' && identity.current && identity.current === s.player?.id) {
      openingLedger.current?.controller.abort();
      openingLedger.current = beginLedgerRead(s);
    }
    if (nextPage === 'chat') {
      const id = options?.conversationId || shadowDesk.active();
      if (id) shadowDesk.activate(id);
      options = { ...options, conversationId:id };
    }
    navigate(nextPage, options);
  }
  useEffect(() => {
    if (page === 'chat' && conversationId) shadowDesk.activate(conversationId);
  }, [page, conversationId, shadowDesk]);
  useEffect(() => {
    if (!session?.id || shadowDesk.active()) return;
    try {
      const stored = sessionStorage.getItem('shadow-active-conversation:' + session.id);
      if (stored) shadowDesk.activate(stored);
    } catch { /* Continuation still works when browser storage is unavailable. */ }
  }, [session?.id, shadowDesk]);
  useEffect(() => {
    if (!session?.id) return;
    try {
      const key = 'shadow-active-conversation:' + session.id;
      const id = shadowDesk.active();
      if (id) sessionStorage.setItem(key, id);
      else sessionStorage.removeItem(key);
    } catch { /* Conversation contents remain on the server. */ }
  }, [session?.id, shadowDesk, activeConversationId]);
  useEffect(() => {
    if (sessionCheck === 'ready' && !session && requiresLogin(page)) askAuth(current => current || true);
  }, [page, sessionCheck, session?.id]);
  useEffect(() => {
    if (page !== 'ledger') {
      openingLedger.current?.controller.abort();
      openingLedger.current = null;
    }
  }, [page]);
  const reportError = useCallback((text, retry = false) => {
    setPageError({ text, retry });
  }, []);
  const resetPrivate = useCallback(() => {
    openingLedger.current?.controller.abort();
    openingLedger.current = null;
    forgetRunIdentity(identity.current);
    retainTaskOwner(null);
    setTaskRecovery([]);
    setRecoveredTasks([]);
    setTaskIssue(null);
    setTaskReadFailed(false);
    changeSession();
    clearFormDrafts();
    setShadowDesk(createShadowDesk);
    setHistoryOpen(false);
    setContextPrompt(null);
    commands.current.clear();
    checkinAttempt.current = null;
    setDailyCheckin(null);
    handled.current.clear();
    setPageError(null);
    setUndoTask(null);
    identity.current = null;
    loadedPlayer.current = null;
    setProfileUnavailable(false);
    user(null);
    store({});
    setEntry(null);
    reset((n) => n + 1);
  }, []);
  const reload = useCallback(async (traceId) => {
    const marker = sessionVersion;
    const read = ++latestRead.current;
    const operation = typeof traceId === 'string' && {route:'state',traceId};
    let responseMeta;
    try {
      const v = await request(playerPath + 'state',undefined,undefined,operation ?
        {traceId,onResponse:meta=>{responseMeta=meta;}} : {});
      if (read === latestRead.current && marker === sessionVersion && identity.current === v.player.id) {
        setTaskReadFailed(false);
        setTaskIssue(current=>current?.result==='refresh_failed'?null:current);
        loadedPlayer.current = v.player.id;
        setProfileUnavailable(false);
        if (v.focus) v.focus.receivedAt = Date.now();
        store(current => {
          // A state request can have started before a ledger save that has already painted.
          if (current.player?.id !== v.player.id ||
              (current.supplyReport?.version ?? 0) <= (v.supplyReport?.version ?? 0)) return v;
          return { ...v, supplyReport: current.supplyReport,
            attention: { ...v.attention, funds: current.attention.funds } };
        });
        recordTaskEvent(operation,'refresh','applied',responseMeta);
      } else if (marker === sessionVersion) {
        recordTaskEvent(operation,'refresh','superseded',responseMeta);
      }
      return v;
    } catch (error) {
      if (marker === sessionVersion) recordTaskEvent(operation,'refresh','refresh_failed',{
        ...responseMeta,status:error.status ?? responseMeta?.status,reason:error.reason,
      });
      if (read === latestRead.current && marker === sessionVersion && identity.current && error.status !== 401) setTaskReadFailed(true);
      if (read === latestRead.current && marker === sessionVersion && identity.current &&
          loadedPlayer.current !== identity.current && error.status !== 401) {
        setProfileUnavailable(true);
      }
      throw error;
    }
  }, []);
  const applyFunds = useCallback((owner, ledger) => {
    if (!owner || identity.current !== owner || !ledger.report) return;
    store(current => {
      if (current.player?.id !== owner || (current.supplyReport?.version ?? 0) > ledger.report.version) return current;
      return { ...current, supplyReport: ledger.report, attention: { ...current.attention, funds: ledger.warning } };
    });
  }, []);
  const applyReport = useCallback(report => {
    store(current => current.player?.id === report.owner ? {...current,dailyReport:report} : current);
  }, []);
  const delivery = useDelivery(s.player, sessionCheck === 'ready' && (!session || session.id === s.player?.id),applyReport, s.dailyReport?.editions?.some(item=>item.generating));
  const report = sessionCheck === 'ready' && s.dailyReport?.owner === session?.id && s.dailyReport;
  const [readReportKey,setReadReportKey] = useState('');
  const editionIds = report?.editions?.filter(item=>item.body).map(item=>item.id).join(',');
  const reportKey = report && [report.owner,report.day,editionIds].join('/');
  const unreadReport = report?.message && !report.message.readAt && readReportKey !== reportKey;
  const acknowledgeReport = useCallback(async () => {
    if (!reportKey) return;
    setReadReportKey(reportKey);
    try { await request(playerPath+'daily-report/read',{day:report.day,...(editionIds && {editionIds:editionIds.split(',')})},undefined,{expectedIdentity:report.owner}); }
    catch (error) {
      if (isCurrentPlayer(report.owner)) { setReadReportKey(''); reportError(error.message); }
    }
  }, [reportKey,report?.day,report?.owner,editionIds,reportError]);
  const openedReport = useRef(null);
  useEffect(() => {
    if (!showDailyReport || page !== 'today') { openedReport.current = null; return; }
    if (unreadReport && reportKey !== openedReport.current) {
      openedReport.current = reportKey;
      void acknowledgeReport();
    }
  }, [page,showDailyReport,unreadReport,reportKey,acknowledgeReport]);
  const runner = useRunRecorder(session?.id, reload);
  const lastPage = useRef(page);
  useEffect(() => {
    const returnedHome = page === 'today' && lastPage.current !== 'today';
    lastPage.current = page;
    if (returnedHome && identity.current && loadedPlayer.current === identity.current) {
      reload().catch((error) => {
        if (!error.sessionChanged && error.status !== 401) reportError(error.message);
      });
    }
  }, [page, reload, reportError]);
  useEffect(() => {
    let mounted = true;
    let sequence = 0;
    let sessionConfirmed = false;
    function expired() {
      if (!identity.current) return;
      resetPrivate();
      askAuth('expired');
      void load(false);
    }
    const unsubscribe = onPlayerUnauthorized(expired);
    async function load(refreshState = true) {
      let marker = sessionVersion;
      const current = ++sequence;
      try {
        const v = await request('/api/community/session');
        if (!mounted || marker !== sessionVersion || current !== sequence) return;
        const sessionConfirmedBefore = sessionConfirmed;
        sessionConfirmed = true;
        setSessionCheck('ready');
        setDemo(!!v.demo);
        const id = v.user?.id || null;
        if (!sessionConfirmedBefore && identity.current === id) retainTaskOwner(id);
        if (!id && !identity.current && !sessionConfirmedBefore) forgetRunIdentity();
        if (identity.current && !id) return expired();
        const changed = identity.current !== id;
        if (changed) {
          if (identity.current) resetPrivate();
          // A confirmed guest may have left a draft before a different tab signed in.
          else if (sessionConfirmedBefore) setShadowDesk(createShadowDesk);
          changeSession(id);
          retainTaskOwner(id);
          marker = sessionVersion;
          identity.current = id;
          user(v.user || null);
          if (id) askAuth(false);
        } else if (id) {
          user(previous=>previous?.role === v.user.role ? previous : v.user);
        }
        if (id && (refreshState || loadedPlayer.current !== id)) await reload();
      } catch (e) {
        if (!mounted || current !== sequence || marker !== sessionVersion || e.sessionChanged || e.status === 401) return;
        if (!sessionConfirmed && !identity.current) {
          setSessionCheck('unavailable');
        } else if (refreshState && (!identity.current || loadedPlayer.current === identity.current)) {
          reportError(e.message);
        }
      }
    }
    reconnect.current = () => load();
    load();
    let foregroundTimer;
    const visible = () => {
      clearTimeout(foregroundTimer);
      if (!document.hidden) foregroundTimer = setTimeout(() => load(), 0);
    };
    const accountChanged = (event) => {
      if (event.key === '01player-account-change') load();
    };
    const timer = window.setInterval(() => {
      if (!document.hidden && (identity.current || !sessionConfirmed)) load(false);
    }, 30000);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    window.addEventListener('online', visible);
    window.addEventListener('storage', accountChanged);
    return () => {
      mounted = false;
      reconnect.current = null;
      unsubscribe();
      window.clearInterval(timer);
      clearTimeout(foregroundTimer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', visible);
      window.removeEventListener('online', visible);
      window.removeEventListener('storage', accountChanged);
    };
  }, [reload, reportError, resetPrivate]);
  useEffect(() => {
    if (!s.config?.hevyConnected || !s.player?.id) return;
    const id = s.player.id;
    if (handled.current.has(id)) return;
    handled.current.add(id);
    if (
      s.config.hevyLastSync &&
      Date.now() - Date.parse(s.config.hevyLastSync) < 3600000
    )
      return;
    let active = true;
    request(playerPath + 'connections/sync', {}, newKey())
      .then(() => {
        if (active && identity.current === id) return reload();
      })
      .catch(() => {
        if (active && identity.current === id)
          reportError('训练暂未同步，可在个人数据中重试。');
      });
    return () => {
      active = false;
    };
  }, [s.config?.hevyConnected, s.player?.id, reload, reportError]);
  function openLogin() {
    if (sessionCheck === 'ready') askAuth(true);
    else if (sessionCheck === 'unavailable') reconnect.current?.();
    else reportError('正在确认登录状态，请稍候。');
  }
  async function write(route, body, key, options) {
    if (!identity.current) {
      if (sessionCheck === 'checking') throw Error('正在确认登录状态。输入仍在，请稍后再次保存。');
      openLogin();
      if (sessionCheck === 'unavailable') throw Error('账号连接暂未恢复。输入仍在，连接恢复后可再次保存。');
      throw Error('登录后可继续保存，本次输入已保留。');
    }
    const marker = sessionVersion, owner = identity.current;
    const row = beginTaskWrite(owner, route, body, key, options?.traceId);
    if (row) setTaskIssue(null);
    try {
      const result = row ? await submitTaskWrite(row, body, options) : await submitPlayerWrite(route, body, key, options);
      if (marker === sessionVersion) {
        if (row) {
          setTaskRecovery(current => current.filter(item => item.key !== row.key || item.route !== row.route));
          if (route !== 'shadow/send' || result.turn?.attachments.task) {
            latestRead.current++;
            bumpTasks(n => n + 1);
          }
        }
      }
      return result;
    } catch (error) {
      if (row && marker === sessionVersion && !error.pageLeaving && !options?.inlineFeedback) {
        setTaskRecovery(pendingTaskWrites(owner));
        if (error.taskReport) setTaskIssue(error.taskReport);
      }
      if (error.status === 409) await reload().catch(() => {});
      throw error;
    }
  }
  useEffect(() => {
    if (!dailyCheckin?.showUntil) return;
    const timer = setTimeout(() => {
      setDailyCheckin(current => current === dailyCheckin ? {...current,showUntil:0} : current);
    }, Math.max(0,dailyCheckin.showUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [dailyCheckin]);
  async function checkInToday(day, zone) {
    const owner = identity.current;
    if (!owner) return openLogin();
    const marker = sessionVersion;
    const previous = checkinAttempt.current;
    const attempt = previous?.owner === owner && previous.day === day ? previous : { owner, day, key: newKey() };
    if (attempt.pending || attempt.saved) return;
    attempt.pending = true;
    checkinAttempt.current = attempt;
    setDailyCheckin({ owner, day, status: 'saving' });
    const isCurrentAttempt = () => checkinAttempt.current === attempt && marker === sessionVersion && identity.current === owner;
    try {
      const { personal } = await write('personal/checkin', { day }, attempt.key);
      attempt.saved = true;
      if (!isCurrentAttempt()) return;
      if (personal?.checkedIn && personal.today === day) {
        latestRead.current++;
        store(current => current.player?.id === owner && current.player.timezone === zone && !(current.personal?.today > day)
          ? { ...current, personal }
          : current);
      }
      setDailyCheckin({ owner, day, status:'saved', streak:personal.streak, showUntil:Date.now()+1800 });
      void reload().catch(() => {});
    } catch (error) {
      if (!isCurrentAttempt() || error.sessionChanged || error.status === 401) return;
      setDailyCheckin({ owner, day, status: 'error', error: error.status ? error.message : '打卡暂未确认，请重试。' });
      if (!error.status) void reload().catch(() => {});
    } finally {
      attempt.pending = false;
    }
  }
  async function reconcileTasks(owner) {
    const rows = pendingTaskWrites(owner);
    if (!rows.length) return;
    const marker = sessionVersion;
    const found = [], confirmed = new Set();
    for (const row of rows) {
      const result=await readTaskReceipt(row).catch(()=>null);
      if (marker !== sessionVersion) return;
      if (!result) continue;
      let task;
      let inTrash = row.route === 'domains/task.delete';
      if (result.id && !inTrash) {
        try {task=await request(playerPath+'shadow/task?id='+encodeURIComponent(result.id),undefined,undefined,{traceId:row.traceId});}
        catch (e) {
          if (marker !== sessionVersion) return;
          if (e.status === 404) inTrash = true;
          else { confirmed.add(row.key); continue; }
        }
      }
      if (marker !== sessionVersion) return;
      finishTaskWrite(row);
      for (const [signature, attempt] of commands.current) {
        if (attempt.key === row.key && !attempt.running) commands.current.delete(signature);
      }
      found.push({key:row.key,conversationId:result.conversationId,task,inTrash});
    }
    // A retry or another write may have finished while the receipt was being read.
    const checked = new Set(rows.map(row => row.key));
    const pending = pendingTaskWrites(owner);
    setTaskRecovery(current => pending.flatMap(row => {
      const previous = current.find(item => item.key === row.key);
      if (!checked.has(row.key) && !previous) return [];
      return confirmed.has(row.key) ? { ...row, confirmed: true } : previous || row;
    }));
    if (found.length) {
      bumpTasks(n=>n+1);
      setRecoveredTasks(current=>[...current.filter(item=>!found.some(r=>r.key===item.key)),...found]);
      await refresh();
    }
  }
  useEffect(() => {
    if (session?.id) void reconcileTasks(session.id);
  }, [session?.id]);
  async function saveTask(body, route = 'domains/task.save', options) {
    const owner = identity.current;
    // A re-entered submission can retry its unresolved write without restoring any form fields.
    const sign = JSON.stringify([route,body]);
    const attempt = commands.current.get(sign) || {key:newKey()};
    if (attempt.running) return false;
    commands.current.set(sign,attempt);
    attempt.running = true;
    try {
      const result = await write(route, body, attempt.key, options);
      try {
        await reload(result.traceId);
        if (route === 'domains/task.delete' && isCurrentPlayer(owner)) setUndoTask(result);
      } catch {
        if (!options?.inlineFeedback && isCurrentPlayer(owner)) {
          setTaskIssue(taskReport({traceId:result.traceId,route},'refresh','refresh_failed'));
          reportError('已保存，暂时无法刷新计划。',true);
        }
      }
      if (commands.current.get(sign) === attempt) commands.current.delete(sign);
      return true;
    } catch (e) {
      if (e.status >= 400 && e.status < 500 && commands.current.get(sign) === attempt) commands.current.delete(sign);
      throw e;
    } finally { attempt.running = false; }
  }
  function changeTaskStatus(row,status,options) {
    return submitTaskChange(row.startsAt ? 'domains/course.status' : 'domains/task.save',
      {id:row.id,expectedUpdatedAt:row.updatedAt,status},options);
  }
  function changeTaskTrash(row, deleted) {
    const route = deleted ? 'domains/task.delete' : 'domains/task.restore';
    return submitTaskChange(route, {id:row.id,expectedUpdatedAt:row.updatedAt});
  }
  async function submitTaskChange(route,body,options) {
    try {
      return await saveTask(body,route,options);
    } catch(e) {
      if (options?.inlineFeedback) throw e;
      if (!e.sessionChanged && e.status !== 401) reportError(e.message);
      return false;
    }
  }
  async function refresh(message, committed = false, traceId) {
    const marker = sessionVersion;
    try {
      await reload(traceId);
      if (marker === sessionVersion) setPageError(null);
    } catch {
      if (marker === sessionVersion)
        reportError(
          (message && committed ? message.replace(/[。！]$/, '') + '。' : '') +
            '暂时无法刷新列表。',
          true,
        );
    }
  }
  async function command(route, body, message) {
    if (!identity.current) {
      openLogin();
      return;
    }
    const sign = JSON.stringify([route, body]);
    const attempt = commands.current.get(sign) || { key: newKey() };
    if (attempt.running) return;
    commands.current.set(sign, attempt);
    attempt.running = true;
    setPageError(null);
    const marker = sessionVersion;
    try {
      await write(route, body, attempt.key);
      await refresh(message || '已保存', true);
      if (commands.current.get(sign) === attempt) commands.current.delete(sign);
    } catch (e) {
      if (marker !== sessionVersion) return;
      if (e.status >= 400 && e.status < 500) commands.current.delete(sign);
      if (!e.sessionChanged && e.status !== 401) reportError(e.message);
    } finally {
      attempt.running = false;
    }
  }
  async function afterLogin(person) {
    if (identity.current && identity.current !== person.id) resetPrivate();
    // Keep what the guest typed in this tab, even if a session poll saw the login first.
    else if (!session && identity.current === person.id) setShadowDesk(shadowDesk);
    resetPrivateForLogin(person);
    announceSessionChange();
    askAuth(false);
    await refresh();
  }
  function resetPrivateForLogin(person) {
    changeSession(person.id);
    retainTaskOwner(person.id);
    setSessionCheck('ready');
    identity.current = person.id;
    loadedPlayer.current = null;
    setProfileUnavailable(false);
    user(person);
    store({});
  }
  async function logout() {
    if (loggingOut || !identity.current) return;
    const marker = sessionVersion;
    setLoggingOut(true);
    try {
      await request('/api/community/logout', {});
      resetPrivate();
      announceSessionChange();
      go('today');
    } catch (error) {
      if (marker === sessionVersion && !error.sessionChanged && error.status !== 401) reportError(error.message);
    } finally {
      setLoggingOut(false);
    }
  }
  const special = {
    'delete-record': [
      '移入回收站',
      '可以在回收站恢复这条记录。',
      'health/delete',
      '移入回收站',
    ],
    purge: [
      '永久清除记录',
      '确认后将清除这条记录及其原始明细，无法从回收站恢复。',
      'health/purge',
      '确认永久清除',
    ],
    disconnect: [
      '断开训练连接',
      '已导入的训练仍保存在你的档案中。',
      'connections/disconnect',
      '确认断开',
    ],
  };
  function open(id, row, ledger) {
    if (!identity.current) { openLogin(); return; }
    setPageError(null);
    const r = row || {};
    if (id === 'task') {setEntry({task:r.id ? r : {dueDate:r.dueDate}});return;}
    if (special[id]) {
      const [title, hint, route, submit] = special[id];
      setEntry({
        title,
        hint,
        submit,
        route,
        fields: [],
        map: () =>
          id === 'delete-record' || id === 'purge'
            ? { id: r.id, version: r.version }
            : {},
      });
      return;
    }
    const spec = specFor(id, s, r);
    if (ledger) spec.ledger = ledger;
    if (spec.route === 'profile/save') {
      const map = spec.map;
      spec.map = (b) => ({ ...map(b), version: s.player?.version || 0 });
    }
    setEntry(spec);
  }
  async function formWrite(route, body, key) {
    const ledger = entry?.ledger;
    if (!ledger) return write(route, body, key);
    const month = route === 'ledger/save' ? body.localDate.slice(0, 7) : ledger.month;
    try {
      return await write(route + '?month=' + encodeURIComponent(month), body, key);
    } catch (error) {
      if (error.status === 404 && route.startsWith('ledger/')) ledger.reread();
      throw error;
    }
  }
  async function complete(result) {
    setEntry(current => current === entry ? null : current);
    if (entry.route === 'domains/course.save') {
      await refresh();
    } else if (entry.ledger && result.ledger) {
      entry.ledger.receive(result.ledger);
      // The very first write also creates a persisted player and enables player events.
      if (!s.player?.persisted) await refresh();
    } else {
      await refresh(
        ({
          'health/delete': '记录已移入回收站。',
        })[entry.route] || '已保存。', true,
      );
    }
  }
  useEffect(() => { if (page !== 'tasks') setPlanMenu(false); }, [page]);
  const planSwipe = usePlanSwipe(() => setPlanMenu(true));
  const inChat = page === 'chat';
  // The composer owns the active request and its retry key across both routes.
  const pageKey = epoch + '-' + (inChat ? 'today' : page);
  let tab = page;
  while (parentOf[tab]) tab = parentOf[tab];
  const moduleName = page === 'today' ? undefined : pageTitle(page);
  const BrandHeading = moduleName ? 'h1' : 'div';
  const backLabel = mobile ? pageTitle(previous) : sections[previous];
  const sessionUnavailable = sessionCheck === 'unavailable';
  const profileError = session && profileUnavailable && !s.player;
  const voiceTarget = conversationId || activeConversationId;
  const hand = s.player?.preferences?.handedness === 'left' ? 'left' : 'right';
  function enterChat(kind) {
    if (kind) shadowDesk.update(voiceTarget, { entryAction: kind });
    if (!inChat) go('chat');
  }
  function newConversation() {
    const id = newKey();
    shadowDesk.update(id, { ready:true, newConversation:true });
    shadowDesk.activate(id);
    setHistoryOpen(false);
    setContextPrompt(null);
    go('chat', {conversationId:id});
  }
  function queueMessage(entry) {
    const id = shadowDesk.active() || newKey();
    const current = shadowDesk.get(id);
    shadowDesk.update(id, {
      ...(!shadowDesk.active() && { ready:true, newConversation:true }),
      queuedEntries:[...(current.queuedEntries || []), entry],
      failedEntry:null,
    });
    shadowDesk.activate(id);
    setContextPrompt(null);
    go('chat', {conversationId:id});
    if (sessionCheck === 'ready' && !session) openLogin();
  }
  function handlePageRecording(recording) {
    if (recording.send && !recording.notice && session && recording.text.length <= messageLimit) {
      queueMessage({ recording });
      return;
    }
    // Guest and interrupted recordings open the transcript without losing a pending draft.
    const current = shadowDesk.active();
    const id = current || newKey();
    shadowDesk.update(id, { ...(!current && {ready:true, newConversation:true}), entryVoice:recording });
    shadowDesk.activate(id);
    go('chat', {conversationId:id});
  }
  const pageOwnsHeaderAction = page === 'settings' || page === 'interconnect' || page === 'settings-skills';
  const isTopLevel = nav.some(([id]) => id === page);
  const navigation = (
    <nav className="bottom" aria-label="一级导航">
      {nav.map(([v, label]) => (
        <button key={v} type="button" className={v === 'today' ? 'bottom-tab bottom-tab--today' : 'bottom-tab'}
          aria-current={v === tab ? 'page' : undefined}
          {...pageIntent(v)} onClick={() => go(v)}>
          {label}
        </button>
      ))}
    </nav>
  );
  const homeNavigation = page === 'today' && !profileError ? navigation : null;
  const backButton = !inChat && parentOf[page] && <PageBack label={backLabel} onClick={back}/>;
  const chatBackLabel = previous && previous !== 'today' && previous !== 'chat' ? '返回' + pageTitle(previous) : '返回首页';
  function returnFromChat() {
    if (history.state?.playerFrom && previous !== 'chat') back();
    else go('today', { replace: true });
  }
  const shadowProps = {
    open, go, config:s.config, preferences:s.shadow, focus:s.focus, timezone:s.player?.timezone,
    session, login:openLogin, write, reload, desk:shadowDesk, enterChat, returnFromChat, chatBackLabel,
    voiceDisabled:sessionCheck !== 'ready' || Boolean(profileError),
    entryReady:sessionCheck === 'ready' && s.player?.id === session?.id,
    conversationId:conversationId || (inChat ? activeConversationId : null),
    // The source page may still be mounted during a transition. Only the chat can consume the excerpt.
    contextPrompt:inChat ? contextPrompt : null, consumePrompt:()=>setContextPrompt(null),
  };
  return (
    <Handedness.Provider value={hand}><div className="app community-page" data-page={page} data-detail={!isTopLevel || undefined} data-hand={hand}
      {...(page === 'tasks' ? planSwipe : {})} data-session-state={sessionCheck} data-session-name={session?.name}>
      <header className={inChat ? 'shadow-chat-bar' : 'topbar'}>
        <button type="button" className={!inChat || mobile ? 'history-toggle' : undefined} aria-label={page === 'tasks' ? '计划菜单' : '聊天记录'}
          aria-haspopup="dialog" onClick={() => page === 'tasks' ? setPlanMenu(true) : setHistoryOpen(true)}><Icon name="history" size={inChat && !mobile ? 21 : 26}/></button>
        {inChat ? <h1 aria-label="Shadow 对话"><ShadowWordmark aria-hidden="true" /></h1> : <div className="platform-brand">
          <a className="brand-home" href="https://club.01aiedu.com/" aria-label="零一玩家官网">
              <img
                className="brand-image"
                src={import.meta.env.BASE_URL + (theme === 'light' ? 'brand/01player.svg' : 'brand/01player-white.svg')}
                alt="零一玩家"
                width="180"
                height="63"
              />
          </a>
          <BrandHeading className="brand-heading" aria-label={moduleName}>
            <button type="button" className="shadow-return" aria-label={moduleName ? moduleName + '，回到 Shadow' : '回到 Shadow'}
              onClick={()=>{setContextPrompt(null);go('today');}}>
              {moduleName ? <span className="topbar-module-name" data-long={moduleName.length > 4 || undefined}>{moduleName}</span> : <ShadowWordmark aria-hidden="true" />}
            </button>
          </BrandHeading>
        </div>}
        <div className={inChat ? 'chat-header-actions' : 'topbar-actions'} ref={pageOwnsHeaderAction ? setToolHost : undefined}>
          {inChat ? <button type="button" className={mobile ? 'icon-button top-settings' : undefined} aria-label="对话设置"
            aria-haspopup="dialog" onClick={() => enterChat('permissions')}><Icon name={mobile ? 'gear' : 'settings'} size={mobile ? 26 : 20}/></button> :
            page === 'today' ? <button type="button" className="icon-button top-settings" aria-label="日历" title="日历"
              disabled={sessionCheck==='checking'} {...pageIntent('tasks')} onClick={()=>go('tasks')}><Icon name="calendar" size={26}/></button> :
            page === 'tasks' ? <TaskAddMenu disabled={sessionCheck==='checking' || Boolean(session && !s.player)}
              view={taskRoute.view} login={session ? null : openLogin}
              onSchedule={()=>open('course', {dueDate:taskRoute.date || (taskRoute.view === 'timeline' ? day(s.player?.timezone) : '')})}
              onTodo={()=>open('task', {dueDate:taskRoute.date || (taskRoute.view === 'timeline' ? day(s.player?.timezone) : '')})}/> :
            pageOwnsHeaderAction ? null : <button type="button" className="icon-button top-settings" aria-label="设置" title="设置" {...pageIntent('settings')}
              onClick={() => go('settings')}><Icon name="gear" size={26} /></button>}
        </div>
      </header>
      {mobile && parentOf[page] && !inChat && !pageOwnsHeaderAction && <div className="mobile-page-tools" ref={setToolHost}/>}
      <PageToolHost.Provider value={pageOwnsHeaderAction || (mobile && parentOf[page]) ? toolHost : null}>
      <PageBackHost.Provider value={backHost}>
      <main ref={mainRef} data-motion={motion} key={pageKey}>
        <div className="page-feedback">
          {sessionUnavailable ? (
            <div className="page-error" role="alert">
              <span>暂时无法确认登录状态，请检查网络连接。</span>
              <button type="button" onClick={() => reconnect.current?.()}>重新连接</button>
            </div>
          ) : pageError && (
            <div className="page-error" role="alert">
              <span>{pageError.text}</span>
              {pageError.retry && <button type="button" onClick={() => refresh(undefined,false,taskIssue?.traceId)}>重新加载</button>}
              <button type="button" onClick={() => setPageError(null)}>关闭提示</button>
            </div>
          )}
          {undoTask && session && <div className="task-undo">
            <button type="button" onClick={async()=>{
              if (await changeTaskTrash(undoTask,false)) setUndoTask(current=>current===undoTask ? null : current);
            }}>撤销</button>
            <button type="button" onClick={()=>setUndoTask(null)}>关闭撤销</button>
          </div>}
          {taskIssue && !entry && !taskRecovery.length && session && <aside className="task-recovery" aria-label="计划诊断">
            <span>{taskIssue.result==='refresh_failed' ? '计划已提交，列表待刷新。' : '计划操作需要核对。'}</span>
            <button onClick={async()=>{try {await navigator.clipboard.writeText(JSON.stringify(taskIssue));}
              catch {reportError('诊断编号 '+taskIssue.traceId);}}}>复制诊断信息</button>
            <button onClick={()=>setTaskIssue(null)}>关闭诊断提示</button>
          </aside>}
          {(taskRecovery.length > 0 || recoveredTasks.length > 0) && session && <aside className="task-recovery" aria-label="计划操作核对">
            {recoveredTasks.map(item=><button key={item.key} onClick={()=>{
              setRecoveredTasks(rows=>rows.filter(r=>r.key!==item.key));
              if (item.inTrash) go('tasks',{taskView:'pending'});
              else if (item.task) open('task',item.task);
              else if (item.conversationId) go('chat',{conversationId:item.conversationId});
            }}>{item.inTrash ? '返回待办' : item.task ? '查看已找回的计划 · '+item.task.title : '查看已找回的对话'}</button>)}
            {recoveredTasks.length>0 && <button onClick={()=>setRecoveredTasks([])}>关闭已找回提示</button>}
            {taskRecovery.length>0 && <><span role="status">{taskRecovery.some(row=>row.confirmed) ? '已核对到提交，详情暂未刷新。' : '尚未核对到 '+taskRecovery.length+' 项操作的结果'}</span>
              <button onClick={()=>reconcileTasks(session.id)}>再次核对</button>
              <button onClick={()=>go('tasks')}>查看计划</button>
              <button onClick={async()=>{try {await navigator.clipboard.writeText(JSON.stringify(taskRecovery.map(row=>taskReport(row,'lookup','unconfirmed'))));}
                catch {reportError('诊断编号 '+taskRecovery[0].traceId);}}}>复制诊断信息</button></>}
          </aside>}
        </div>
        {profileError && page !== 'today' && page !== 'tasks' && page !== 'operations' ? (
          <div className="page-body">
            <p role="status">暂时无法读取这个账号的档案，请检查网络连接。</p>
            <Button onClick={() => reconnect.current?.()}>重新读取档案</Button>
          </div>
        ) : (
          <Pages
            {...{
              page, mobile, homeTab, showDailyReport, returnFromChat, chatBackLabel, skillId,
              delivery, planMenu, setPlanMenu,
              taskRoute, taskRevision, changeTaskStatus, changeTaskTrash, sessionCheck,
              s,
              open,
              go,
              command,
              write,
              refresh,
              reload,
              checkInToday,
              dailyCheckin,
              profileError,
              applyFunds,
              openingLedger,
              runner,
              session,
              logout,
              loggingOut,
            }}
            taskReadState={sessionCheck==='checking' ? 'loading' : sessionCheck==='unavailable' || taskReadFailed ? 'error' : !session ? 'guest' : s.taskSummary ? 'ready' : 'loading'}
            retryTaskRead={()=>reconnect.current?.()}
            onDayBack={() => {
              if (history.state?.playerFrom === 'tasks') back();
              else go('tasks', { replace: true, goalId: taskRoute.goalId });
            }}
            homeNavigation={homeNavigation}
            shadowProps={shadowProps}
            enterChat={enterChat}
            voiceDisabled={sessionCheck !== 'ready' || Boolean(profileError)}
            entryReady={sessionCheck === 'ready' && s.player?.id === session?.id}
            conversationId={conversationId || (inChat ? activeConversationId : null)}
            desk={shadowDesk}
            contextPrompt={contextPrompt}
            askShadow={draft=>{if(draft.send) queueMessage({text:draft.prompt});else {setContextPrompt(draft);go('chat');}}}
            consumePrompt={()=>setContextPrompt(null)}
            login={openLogin}
          />
        )}
      </main>
      </PageBackHost.Provider>
      </PageToolHost.Provider>
      {page !== 'today' && !inChat && <div className={'page-dock' + (isTopLevel ? ' page-dock--with-nav' : '')} role="group" aria-label="Shadow 对话与页面操作">
        <div className="dock-back" ref={setBackHost}>{backButton}</div>
        <Shadow key={pageKey} {...shadowProps} desk={moduleDesk} compact conversation={false}
          onPageRecording={handlePageRecording}/>
      </div>}
      {isTopLevel && !homeNavigation && navigation}
      <FocusAlarm focus={s.focus} reload={reload} />
      {historyOpen && <ShadowHistory key={'history-'+(session?.id || 'guest')} mobile={mobile} owner={session?.id} displayName={session?.name} appearance={s.player?.id === session?.id ? s.player?.avatar : undefined}
        zone={s.player?.timezone} close={()=>setHistoryOpen(false)} login={openLogin} write={write} desk={shadowDesk} currentId={conversationId || activeConversationId}
        onNewConversation={newConversation}
        onInspiration={()=>{setHistoryOpen(false);go('inspiration');}}
        onSettings={()=>{setHistoryOpen(false);go('settings');}} onDeleted={ids=>{if(ids.includes(conversationId))go('chat',{replace:true});}}
        select={id=>{setHistoryOpen(false);setContextPrompt(null);go('chat', { conversationId: id });}}/>}
      {entry?.task && <TaskEditor key={JSON.stringify([epoch,entry.task.id || ''])}
        row={entry.task} zone={s.player?.timezone} taskIssue={taskIssue} saveTask={saveTask} changeTaskTrash={changeTaskTrash} onClose={()=>setEntry(null)}/>}
      {entry && !entry.task && (
        <EntryForm
          key={entry.title}
          spec={entry}
          write={formWrite}
          complete={complete}
          onClose={() => setEntry(null)}
        />
      )}
      {auth && (
        <Login
          demo={demo}
          expired={auth === 'expired'}
          close={() => askAuth(false)}
          onSuccess={afterLogin}
        />
      )}
    </div></Handedness.Provider>
  );
}
createRoot(document.getElementById('root')).render(<ThemeProvider><App /><BrandIntro /></ThemeProvider>);
