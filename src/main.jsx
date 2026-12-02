import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { changeSession, submitPlayerWrite, onPlayerUnauthorized, isCurrentPlayer, request, playerPath, newKey, sessionVersion } from './api';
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
import { attachVoice } from './voice-draft';
import ShadowVoiceButton from './ShadowVoiceButton';
import TaskEditor from './TaskEditor';
import {taskReport,recordTaskEvent,beginTaskWrite,submitTaskWrite,finishTaskWrite,pendingTaskWrites,readTaskReceipt,retainTaskOwner} from './task-recovery';
import { createShadowDesk } from './shadow-desk';
import { Handedness } from './handedness';
import ShadowWordmark from '@official/components/ShadowWordmark';
import BrandIntro from './BrandIntro';
import { Pages } from './pages';
import { pageIntent } from './page-modules';
import { PlayerEvents } from './PlayerEvents';
import { mobilePageName, mobileSection, nav, parentOf, sections } from './navigation';
import { forgetRunIdentity, useRunRecorder } from './useRunRecorder';
import { specFor } from './specs';
import { useNavigation } from './useNavigation';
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
      <p className="hint login-account-hint">使用本站的零一玩家 Shadow 账号登录</p>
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
        <Button type="submit" kind="primary wide" disabled={busy}>
          {busy ? '处理中…' : mode === 'login' ? '欢迎加入地球Online：零一玩家' : '注册并登录'}
          {arrow}
        </Button>
      </form>
      <Button
        kind="wide muted"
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
    [demo, setDemo] = useState(false),
    [entry, setEntry] = useState(null),
    [notice, tell] = useState(null),
    [epoch, reset] = useState(0);
  const [taskRevision, bumpTasks] = useState(0);
  const [taskRecovery, setTaskRecovery] = useState([]);
  const [recoveredTasks,setRecoveredTasks] = useState([]);
  const [taskIssue,setTaskIssue] = useState(null);
  const [taskReadFailed, setTaskReadFailed] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shadowDesk, setShadowDesk] = useState(createShadowDesk);
  const [voiceAnchor, setVoiceAnchor] = useState(null);
  const [friendsPrompt, setFriendsPrompt] = useState(null);
  const [contextPrompt, setContextPrompt] = useState(null);
  const { page, socialPlayerId, conversationId, taskRoute, motion, mainRef, previous, go: navigate, back } = useNavigation(setEntry, mobile);
  const openingLedger = useRef(null);
  const commands = useRef(new Map()),
    latestRead = useRef(0),
    loadedPlayer = useRef(null),
    reconnect = useRef(null),
    handled = useRef(new Set()),
    identity = useRef(null),
    toastTimer = useRef(0);
  function go(nextPage, options) {
    if (nextPage === 'ledger' && page !== 'ledger' && identity.current && identity.current === s.player?.id) {
      openingLedger.current?.controller.abort();
      openingLedger.current = beginLedgerRead(s);
    }
    navigate(nextPage, options);
  }
  useEffect(() => {
    if (page !== 'ledger') {
      openingLedger.current?.controller.abort();
      openingLedger.current = null;
    }
  }, [page]);
  const notify = useCallback((text, retry = false, action = null) => {
    clearTimeout(toastTimer.current);
    tell({ text, retry, action });
    if (!retry) toastTimer.current = setTimeout(() => tell(null), action ? 9000 : 3200);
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
    clearTimeout(toastTimer.current);
    clearFormDrafts();
    setShadowDesk(createShadowDesk);
    setHistoryOpen(false);
    setFriendsPrompt(null);
    setContextPrompt(null);
    commands.current.clear();
    handled.current.clear();
    tell(null);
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
  const runner = useRunRecorder(session?.id, reload);
  const lastPage = useRef(page);
  useEffect(() => {
    const returnedHome = page === 'today' && lastPage.current !== 'today';
    lastPage.current = page;
    if (returnedHome && identity.current && loadedPlayer.current === identity.current) {
      reload().catch((error) => {
        if (!error.sessionChanged && error.status !== 401) notify(error.message);
      });
    }
  }, [page, reload, notify]);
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
          notify(e.message);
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
      clearTimeout(toastTimer.current);
    };
  }, [reload, notify, resetPrivate]);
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
          notify('训练暂未同步，可在数据连接中重试。');
      });
    return () => {
      active = false;
    };
  }, [s.config?.hevyConnected, s.player?.id, reload, notify]);
  function openLogin() {
    if (sessionCheck === 'ready') askAuth(true);
    else if (sessionCheck === 'unavailable') reconnect.current?.();
    else notify('正在确认登录状态，请稍候。');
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
  async function saveTask(body, key, route = 'domains/task.save', options) {
    const owner = identity.current;
    const result = await write(route, body, key, options);
    const today = s.taskSummary?.today;
    let message = '待办已保存。';
    if (!body.id) message = !body.dueDate ? '已加入未定日期待办。' : body.dueDate === today ? '已加入今天待办。' : '已加入待办 · ' + body.dueDate;
    let action = {label:'查看',run:()=>open('task',{id:result.id})};
    if (route === 'domains/task.delete') {
      message = '待办已移到回收站。';
      action = {label:'撤销',run:()=>changeTaskTrash(result, false)};
    } else if (route === 'domains/task.restore') message = '待办已还原。';
    else if (body.status === 'done' && result.updatedAt) action = {label:'撤销',run:()=>changeTaskStatus(result,'open')};
    try {
      await reload(result.traceId);
      if (!options?.inlineFeedback && isCurrentPlayer(owner)) notify(message,false,action);
    } catch {
      if (!options?.inlineFeedback && isCurrentPlayer(owner)) {
        setTaskIssue(taskReport({traceId:result.traceId,route},'refresh','refresh_failed'));
        notify(route === 'domains/task.save' ? '已保存，暂时无法刷新待办。' : message + '列表暂时无法刷新。',true,route === 'domains/task.save' ? null : action);
      }
    }
    return result;
  }
  function changeTaskStatus(row,status,options) {
    return submitTaskChange('domains/task.save', {id:row.id,expectedUpdatedAt:row.updatedAt,status},options);
  }
  function changeTaskTrash(row, deleted) {
    const route = deleted ? 'domains/task.delete' : 'domains/task.restore';
    return submitTaskChange(route, {id:row.id,expectedUpdatedAt:row.updatedAt});
  }
  async function submitTaskChange(route,body,options) {
    const sign = JSON.stringify([route,body]);
    const attempt = commands.current.get(sign) || {key:newKey()};
    if (attempt.running) return false;
    commands.current.set(sign,attempt);
    attempt.running = true;
    try {
      await saveTask(body,attempt.key,route,options);
      commands.current.delete(sign);
      return true;
    } catch(e) {
      if (e.status >= 400 && e.status < 500) commands.current.delete(sign);
      if (options?.inlineFeedback) throw e;
      if (!e.sessionChanged && e.status !== 401) notify(e.message);
      return false;
    } finally {attempt.running=false;}
  }
  async function refresh(message, committed = false, traceId) {
    const marker = sessionVersion;
    if (committed && message) notify(message);
    try {
      await reload(traceId);
      if (marker === sessionVersion && message && !committed) notify(message);
    } catch {
      if (marker === sessionVersion)
        notify(
          (message ? message.replace(/[。！]$/, '') + '。' : '') +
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
    const marker = sessionVersion;
    try {
      await write(route, body, attempt.key);
      await refresh(message || '已保存', true);
      if (commands.current.get(sign) === attempt) commands.current.delete(sign);
    } catch (e) {
      if (marker !== sessionVersion) return;
      if (e.status >= 400 && e.status < 500) commands.current.delete(sign);
      if (!e.sessionChanged && e.status !== 401) notify(e.message);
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
    await refresh(entry ? '已登录，可以继续保存。' : '已登录。');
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
    revoke: [
      '撤回关系或共享',
      '对方将不能继续使用这项关系或共享内容。',
      '',
      '确认撤回',
    ],
    logout: [
      '退出当前账号',
      '退出后将关闭此设备上的个人档案。',
      'community/logout',
      '退出账号',
    ],
  };
  function open(id, row, ledger) {
    const r = row || {};
    if (id === 'task') {setEntry({task:r});return;}
    if (special[id]) {
      const [title, hint, defaultRoute, submit] = special[id],
        route =
          id === 'revoke'
            ? r.group === 'relationship'
              ? 'domains/relationship.remove'
              : 'domains/share.revoke'
            : defaultRoute;
      setEntry({
        title: id === 'revoke' && r.actionLabel ? r.actionLabel : title,
        hint: id === 'revoke' && r.confirmHint ? r.confirmHint : hint,
        submit,
        route,
        fields: [],
        map: () =>
          id === 'delete-record' || id === 'purge'
            ? { id: r.id, version: r.version }
            : id === 'revoke'
              ? { id: r.id }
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
    if (route === 'community/logout') {
      const v = await request('/api/community/logout', {});
      resetPrivate();
      announceSessionChange();
      return v;
    }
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
    const ended = entry.route === 'community/logout';
    setEntry(current => current === entry ? null : current);
    if (ended) {
      go('today');
      notify('已退出账号。');
    } else if (entry.ledger && result.ledger) {
      entry.ledger.receive(result.ledger);
      notify('已保存。');
      // The very first write also creates a persisted player and enables player events.
      if (!s.player?.persisted) await refresh();
    } else {
      await refresh(
        ({
          'health/delete': '记录已移入回收站。',
          'domains/relationship.request': '好友关系已更新，可在邀请或好友列表中查看。',
          'domains/shared.create': '共同目标邀请已发送。',
          'domains/share.offer': '约定邀请已发送。',
          'domains/relationship.remove': '关系已更新。',
          'domains/share.revoke': '已撤回这项共享。',
        })[entry.route] || '已保存。', true,
      );
    }
  }
  const inChat = page === 'chat';
  // The composer owns the active request and its retry key across both routes.
  const pageKey = epoch + '-' + (inChat ? 'today' : ['circle', 'square'].includes(page) ? 'social' : page);
  const parent = parentOf[page];
  const tab = parentOf[parent] || parent || page;
  const section = mobileSection(page);
  const showSectionTitle = mobile || page === 'goals';
  const moduleName = showSectionTitle && page !== 'today' ? section.title : tab !== 'today' && nav.find(([id]) => id === tab)?.[1];
  const headerOwnsTitle = showSectionTitle && !socialPlayerId && section.isLanding;
  const BrandHeading = headerOwnsTitle ? 'h1' : 'div';
  const backLabel = mobile ? mobilePageName(previous) : sections[previous];
  const sessionUnavailable = sessionCheck === 'unavailable';
  const profileError = session && profileUnavailable && !s.player;
  const voiceTarget = inChat ? conversationId || null : null;
  const voiceDraft = useSyncExternalStore(shadowDesk.subscribe, () => shadowDesk.get(voiceTarget));
  const hand = s.player?.preferences?.handedness === 'left' ? 'left' : 'right';
  const voiceSlot = <span className="bottom-voice-slot" ref={setVoiceAnchor} />;
  function enterChat(kind) {
    if (kind) shadowDesk.update(voiceTarget, { entryAction: kind });
    if (!inChat) go('chat');
  }
  function fillVoiceDraft(text, original, voiceNotice, source, sourceOffset) {
    const draft = shadowDesk.get(voiceTarget);
    const conflict = draft.text !== original || draft.busy;
    shadowDesk.update(voiceTarget, conflict
      ? { voiceAddition: { text, source, sourceOffset }, voiceNotice: '草稿已有更新，请核对要追加的录音文字。' }
      : { ...attachVoice(draft, text, source, sourceOffset), voiceNotice });
    if (page !== 'today' && !inChat) enterChat();
  }
  const navigation = (
    <nav className="bottom" aria-label="一级导航">
      {nav.map(([v, label], index) => (
        <Fragment key={v}>
          {index === 2 && voiceSlot}
          <button type="button" className="bottom-tab" aria-current={v === tab ? 'page' : undefined}
            {...pageIntent(v)} onClick={() => go(v)}>
            {label}
          </button>
        </Fragment>
      ))}
    </nav>
  );
  const homeNavigation = page === 'today' && !profileError ? navigation : null;
  const chatBack = inChat && <button type="button" className="chat-return" aria-label="返回首页" onClick={() => {
    if (previous === 'today' && history.state?.playerFrom === 'today') back();
    else go('today', { replace: true });
  }}><Icon name="back" size={18} /><span>返回</span></button>;
  return (
    <Handedness.Provider value={hand}><div className="app community-page" data-page={page} data-hand={hand}
      data-session-state={sessionCheck} data-session-name={session?.name}>
      <header className={inChat ? 'shadow-chat-bar' : 'topbar'}>
        <button type="button" className={!inChat || mobile ? 'history-toggle' : undefined} aria-label="聊天记录"
          aria-haspopup="dialog" onClick={() => setHistoryOpen(true)}><Icon name="history" size={inChat && !mobile ? 21 : 26}/></button>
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
          <BrandHeading className="brand-heading" aria-label={headerOwnsTitle ? moduleName : undefined}>
            <button type="button" className="shadow-return" aria-label={moduleName ? moduleName + '，回到 Shadow' : '回到 Shadow'}
              onClick={()=>{setContextPrompt(null);go('today');}}>
              {moduleName ? <span className="topbar-module-name">{moduleName}</span> : <ShadowWordmark aria-hidden="true" />}
            </button>
          </BrandHeading>
        </div>}
        <div className={inChat ? 'chat-header-actions' : 'topbar-actions'}>
          {mobile && chatBack}
          {inChat ? <button type="button" className={mobile ? 'icon-button top-settings' : undefined} aria-label="对话设置"
            aria-haspopup="dialog" onClick={() => enterChat('permissions')}><Icon name={mobile ? 'gear' : 'settings'} size={mobile ? 26 : 20}/></button> :
            <button type="button" className="icon-button top-settings" aria-label="设置" title="设置" {...pageIntent('settings')}
              onClick={() => go('settings')}><Icon name="gear" size={26} /></button>}
          {!mobile && chatBack}
        </div>
      </header>
      <main ref={mainRef} data-motion={motion} key={pageKey}>
        {!inChat && (socialPlayerId || parentOf[page]) && (
          <button
            type="button"
            className="page-back"
            onClick={back}
            aria-label={'返回' + backLabel}
          >
            <Icon name="back" size={17} /> {backLabel}
          </button>
        )}
        {profileError && page !== 'today' && page !== 'tasks' && page !== 'operations' ? (
          <div className="page-body">
            <p role="status">暂时无法读取这个账号的档案，请检查网络连接。</p>
            <Button onClick={() => reconnect.current?.()}>重新读取档案</Button>
          </div>
        ) : (
          <Pages
            {...{
              page, mobile, headerOwnsTitle,
              socialPlayerId, taskRoute, taskRevision, changeTaskStatus, changeTaskTrash, sessionCheck,
              s,
              open,
              go,
              command,
              write,
              refresh,
              reload,
              applyFunds,
              openingLedger,
              runner,
              session,
            }}
            taskReadState={sessionCheck==='checking' ? 'loading' : sessionCheck==='unavailable' || taskReadFailed ? 'error' : !session ? 'guest' : s.taskSummary ? 'ready' : 'loading'}
            retryTaskRead={()=>reconnect.current?.()}
            onDayBack={() => {
              if (history.state?.playerFrom === 'tasks') back();
              else go('tasks', { replace: true, goalId: taskRoute.goalId });
            }}
            homeNavigation={homeNavigation}
            enterChat={enterChat}
            voiceSlot={voiceSlot}
            conversationId={conversationId}
            desk={shadowDesk}
            contextPrompt={contextPrompt}
            askShadow={draft=>{setContextPrompt(draft);go('chat');}}
            composeFriends={metric=>{setFriendsPrompt({...metric,owner:identity.current});go('circle');}}
            friendsPrompt={friendsPrompt?.owner === session?.id ? friendsPrompt : null}
            consumeFriendsPrompt={()=>setFriendsPrompt(null)}
            consumePrompt={()=>setContextPrompt(null)}
            login={openLogin}
          />
        )}
      </main>
      {!homeNavigation && !inChat && navigation}
      <ShadowVoiceButton key={JSON.stringify([epoch, session?.id, page, voiceTarget])} anchor={voiceAnchor}
        disabled={Boolean(sessionCheck !== 'ready' || voiceDraft.busy || voiceDraft.voiceAddition || profileError)} reviewed={voiceDraft.voiceReviewed && !!voiceDraft.text}
        owner={session?.id || 'guest'} getDraft={() => shadowDesk.get(voiceTarget).text} onText={fillVoiceDraft} />
      <FocusAlarm focus={s.focus} reload={reload} notify={notify} />
      {historyOpen && <ShadowHistory key={'history-'+(session?.id || 'guest')} mobile={mobile} owner={session?.id} account={session?.user ?? session} appearance={s.player?.avatar || undefined}
        zone={s.player?.timezone} close={()=>setHistoryOpen(false)} login={openLogin} write={write} desk={shadowDesk} currentId={conversationId}
        onSettings={()=>{setHistoryOpen(false);go('settings');}} onDeleted={ids=>{if(ids.includes(conversationId))go('chat',{replace:true});}}
        select={id=>{setHistoryOpen(false);setContextPrompt(null);go('chat', { conversationId: id });}}/>}
      {s.player?.persisted && session?.id === s.player.id && (
        <PlayerEvents
          key={s.player.id}
          owner={s.player.id}
          health={s.attention?.health}
          fundsVersion={s.supplyReport?.version}
          timezone={s.player.timezone}
          blocked={inChat || historyOpen || !!entry || auth || (page === 'running' && !!runner.active)}
          go={go}
        />
      )}
      <div className="player-notices">
      {sessionUnavailable ? (
        <div className="toast" role="status">
          <span>暂时无法确认登录状态，请检查网络连接。</span>
          <button type="button" onClick={() => reconnect.current?.()}>重新连接</button>
        </div>
      ) : notice && (
        <div className="toast" role="status">
          <span>{notice.text}</span>
          {notice.action && <button type="button" onClick={()=>{tell(null);notice.action.run();}}>{notice.action.label}</button>}
          {notice.retry && (
            <button type="button" onClick={() => refresh('已刷新。',false,taskIssue?.traceId)}>
              重新加载
            </button>
          )}
        </div>
      )}
      {taskIssue && !entry && !taskRecovery.length && session && <aside className="task-recovery" aria-label="待办诊断">
        <span>{taskIssue.result==='refresh_failed' ? '待办已提交，列表待刷新。' : '待办操作需要核对。'}</span>
        <button onClick={async()=>{try {await navigator.clipboard.writeText(JSON.stringify(taskIssue));notify('诊断信息已复制。');}
          catch {notify('诊断编号 '+taskIssue.traceId);}}}>复制诊断信息</button>
        <button onClick={()=>setTaskIssue(null)}>关闭诊断提示</button>
      </aside>}
      {(taskRecovery.length > 0 || recoveredTasks.length > 0) && session && <aside className="task-recovery" aria-label="待办操作核对">
        {recoveredTasks.map(item=><button key={item.key} onClick={()=>{
          setRecoveredTasks(rows=>rows.filter(r=>r.key!==item.key));
          if (item.inTrash) go('tasks',{taskView:'deleted'});
          else if (item.task) open('task',item.task);
          else if (item.conversationId) go('chat',{conversationId:item.conversationId});
        }}>{item.inTrash ? '查看回收站' : item.task ? '查看已找回的待办 · '+item.task.title : '查看已找回的对话'}</button>)}
        {recoveredTasks.length>0 && <button onClick={()=>setRecoveredTasks([])}>关闭已找回提示</button>}
        {taskRecovery.length>0 && <><span role="status">{taskRecovery.some(row=>row.confirmed) ? '已核对到提交，详情暂未刷新。' : '尚未核对到 '+taskRecovery.length+' 项操作的结果'}</span>
        <button onClick={()=>reconcileTasks(session.id)}>再次核对</button>
        <button onClick={()=>go('tasks')}>查看待办</button>
        <button onClick={async()=>{try {await navigator.clipboard.writeText(JSON.stringify(taskRecovery.map(row=>taskReport(row,'lookup','unconfirmed'))));
          notify('诊断信息已复制。');} catch {notify('诊断编号 '+taskRecovery[0].traceId);}}}>复制诊断信息</button></>}
      </aside>}
      </div>
      {entry?.task && <TaskEditor key={JSON.stringify([epoch,entry.task.id || '',entry.task.goalId || ''])}
        row={entry.task} s={s} taskIssue={taskIssue} saveTask={saveTask} changeTaskStatus={changeTaskStatus} changeTaskTrash={changeTaskTrash} openTrash={()=>go('tasks',{taskView:'deleted'})} open={open} onClose={()=>setEntry(null)}
        onDiscuss={row=>{setEntry(null);setContextPrompt({task:{id:row.id,title:row.title}});go('chat');}}/>}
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
