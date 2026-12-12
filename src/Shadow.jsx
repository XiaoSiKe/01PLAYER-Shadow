import { calendarText, dateLabel, deadlineLabel } from './calendar-labels';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import ShadowAttachments from './ShadowAttachments';
import ChoiceSelect from './ChoiceSelect';
import {AddRhythmObservation,rhythmVoiceText} from './RhythmObservation';
import {hasFeishuExcerpt} from '../shared/feishu-excerpt';
import ShadowWordmark from '@official/components/ShadowWordmark';
import { Icon } from './icons';
import { enableFocusAlarmSound, PinnedFocus } from './Focus';
import { Modal } from './kit';
import { taskDueDate } from '../shared/task-date';
import { parseFocusStart } from '../shared/focus-command';
import { day, newKey, playerPath, request } from './api';
import TaskBatch from './TaskBatch';
import SpatialCoach from './SpatialCoach';
import { BackgroundPlans, PlanCardHeading, PlanEvidence, PlanFields, PlanReceipt } from './ShadowPlan';
import { explicitTaskWrite, isScheduleTask, parseTaskCommand } from '../shared/shadow-task';
import { mayDescribePlan, receiptTimeReply, resolvePlanReply } from '../shared/plan-dialogue';
import { externalCommand, shadowDefaults } from '../shared/shadow-preferences';
import { attachVoice, draftVoiceSource, editDraft, messageLimit, sentDraft, splitDraft, taskWordCorrection } from './voice-draft';
import VoiceRecordingPanel from './VoiceRecordingPanel';
import { useShadowVoice } from './useShadowVoice';
import './shadow.css';
import './shadow-message.css';

const ShadowAnswer = lazy(() => import('./ShadowAnswer').catch(() => ({
  default: ({ text }) => <p>{text}</p>,
})));

const categories = [
  ['agenda', '主线、计划与课表'],
  ['knowledge', '笔记'],
  ['decisions', '决定'],
  ['wellbeing', '健康、生活费与专注'],
];
function hasTaskReceipt(turn) {
  return Boolean(turn?.attachments.task?.id || turn?.attachments.taskBatch?.saved?.length);
}

function startPlanCard(requestKey, preview) {
  return {requestKey, preview, startedAt:performance.now()};
}

function receiptUpdate(turn, previous) {
  if (!hasTaskReceipt(turn) || previous.turns.some(item => item.seq === turn.seq && hasTaskReceipt(item))) return {};
  const created = turn.attachments.task && !turn.attachments.taskAction && !turn.attachments.alreadyPlanned;
  return { receiptEvent: { seq: turn.seq },
    ...(created && !previous.planCreation && previous.attempt && previous.attempt.key === turn.requestKey &&
      {planCreation:startPlanCard(turn.requestKey,turn.attachments.task)}) };
}

function Processing({ text, stop, action, inReply = false }) {
  return <div className={'shadow-processing' + (inReply ? ' shadow-processing-turn' : '')}>
    <div className="shadow-pending-fields">
      <span className="shadow-processing-label" role="status"><span className="shadow-status-mark" aria-hidden="true" />{text}</span>
      {action && <strong>{action.title}</strong>}
      {action?.dueDate && <small><time dateTime={action.dueDate}>{action.plannedTime ?
        dateLabel(action.dueDate,true) + ' ' + action.plannedTime : deadlineLabel(action.dueDate)}</time></small>}
      {action?.minutes && <small>专注 {action.minutes} 分钟</small>}
    </div>
    {stop && <button type="button" className="text-action" onClick={stop}>停止</button>}
  </div>;
}

const directAccess = { scopes: ['agenda', 'knowledge', 'decisions'], history: true, memory: true };
const modelAccess = { scopes: [], memory: false };

export default function Shadow(props) {
  const [grants, setGrants] = useState({});
  return <ShadowChat key={props.conversationId || 'new'} {...props} grants={grants} setGrants={setGrants} />;
}

function ShadowComposer({
  chat, field, owner, ready, voiceDisabled, getDraft, receiveVoice, setText, sendKey, sendLabel,
  hasText, attachmentsOpen, addAttachment, submit, returnFromChat, chatBackLabel,
}) {
  const { text, pending, busy } = chat;
  const editSelection = useRef(null);
  const recordingDisabled = voiceDisabled || Boolean(busy || chat.voiceAddition || !ready);
  const voice = useShadowVoice({ owner: owner || 'guest', disabled: recordingDisabled, getDraft, onText: receiveVoice,
    onSendGesture: owner ? enableFocusAlarmSound : undefined });
  useLayoutEffect(() => {
    const input = field.current;
    const fit = () => {
      input.style.height = 'auto';
      input.style.height = input.scrollHeight + 'px';
    };
    fit();
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth !== width) { width = input.clientWidth; fit(); }
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [field, text, pending]);
  useEffect(() => {
    const textarea = field.current;
    if (!textarea) return;
    const beforeEdit = event => { editSelection.current = {range:[textarea.selectionStart, textarea.selectionEnd],type:event.inputType}; };
    textarea.addEventListener('beforeinput', beforeEdit);
    return () => textarea.removeEventListener('beforeinput', beforeEdit);
  }, [field]);
  return <>
    <form className="shadow-form" onSubmit={e => { e.preventDefault(); if (!voice.panel) void submit(); }}>
      {returnFromChat && <button type="button" className="shadow-input-button" aria-label={chatBackLabel} onClick={returnFromChat}><Icon name="back"/></button>}
      <button className="shadow-input-button" type="button" aria-label="添加附件" title="添加附件"
        aria-haspopup="dialog" aria-expanded={attachmentsOpen} disabled={!!busy || !!voice.panel} onClick={addAttachment}>
        <Icon name="compose-add" />
      </button>
      <label className="shadow-compose">
        <textarea
          aria-label="给 Shadow 发消息"
          ref={field}
          rows={1}
          value={pending ? '' : text}
          disabled={!!busy}
          readOnly={Boolean(voice.panel)}
          placeholder="点击输入或按住说话"
          data-voice-hold={!hasText && !recordingDisabled ? '' : undefined}
          {...(!hasText && !recordingDisabled ? voice.fieldEvents : {})}
          onChange={(e) => {
            setText(e.target.value, editSelection.current?.range ?? null, editSelection.current?.type || e.nativeEvent.inputType || 'unknown');
            editSelection.current = null;
          }}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229 && (sendKey === 'enter' || e.metaKey || e.ctrlKey)
            ) {
              e.preventDefault();
              if (!busy && hasText) e.currentTarget.form.requestSubmit();
            }
          }}
        />
      </label>
      {hasText ? <button type="submit" className="shadow-input-button shadow-send"
        aria-label={sendLabel} title={sendLabel} disabled={!!busy || !!voice.panel || !ready || text.length > messageLimit}>
        <Icon name="arrow" />
      </button> : <button type="button" className="shadow-input-button" aria-label="录音" title="录音"
        aria-haspopup="dialog" disabled={recordingDisabled} onClick={voice.start}>
        <Icon name="shadow-voice" size={22} />
      </button>}
    </form>
    {voice.panel && <VoiceRecordingPanel {...voice.panel} />}
  </>;
}

function ShadowChat({
  compact = false, conversation = false, conversationId, desk, enterChat, onPageRecording, voiceDisabled, entryReady = true,
  preferences = shadowDefaults, timezone, session, config = {}, focus, login, open, go, write, reload,
  contextPrompt, consumePrompt, grants, setGrants, returnFromChat, chatBackLabel,
}) {
  const id = conversation ? conversationId : null;
  const chat = useSyncExternalStore(desk.subscribe, () => desk.get(id));
  const { turns, text, busy, pending, error } = chat;
  const needsModel = Boolean(error && chat.modelSetup);
  const ready = !id || (chat.ready && !chat.readRequest);
  // A mounted chat may celebrate its own live receipt. Opening a transcript starts from a quiet baseline.
  const seenReceipt = useRef(chat.receiptEvent);
  const [freshSeq, setFreshSeq] = useState(null);
  useEffect(() => {
    if (!chat.receiptEvent || seenReceipt.current === chat.receiptEvent) return;
    seenReceipt.current = chat.receiptEvent;
    setFreshSeq(chat.receiptEvent.seq);
    const timer = setTimeout(() => setFreshSeq(null), 950);
    return () => clearTimeout(timer);
  }, [chat.receiptEvent]);
  const wordCorrection = !pending && taskWordCorrection(chat);
  function setText(value, selection, inputType) {
    const draft = desk.get(id);
    desk.update(id, editDraft(draft, value, selection === undefined ? [0, draft.text.length] : selection, inputType));
  }
  const setError = (value, modelSetup = false) => desk.update(id, { error: value, modelSetup });
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () =>
      document.documentElement.style.setProperty(
        '--shadow-viewport',
        viewport.height + 'px',
      );
    update();
    viewport.addEventListener('resize', update);
    return () => {
      viewport.removeEventListener('resize', update);
      document.documentElement.style.removeProperty('--shadow-viewport');
    };
  }, []);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false), [source, setSource] = useState(null);
  const [permissions,setPermissions] = useState(false);
  const [imageView,setImageView] = useState(null);
  useEffect(() => {
    if (imageView && turns.some(turn => turn.seq === imageView.seq && !turn.attachments.media?.saved)) setImageView(null);
  }, [turns,imageView]);
  const [backgroundOpen, setBackgroundOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  // Tools opened from Settings can use the home draft while the current conversation stays selected.
  const [toolDraftId, setToolDraftId] = useState(null);
  const toolDraft = useSyncExternalStore(desk.subscribe, () => desk.get(toolDraftId));
  const delegateAttempt = useRef(null);
  const [editingProposal, setEditingProposal] = useState(null);
  const [sourceEdit, setSourceEdit] = useState(null);
  const [observationTurn,setObservationTurn]=useState(null);
  const field = useRef(null), log = useRef(null), prepend = useRef(null), lastScroll = useRef('');
  useLayoutEffect(() => {
    if (!conversation || !chat.entryAction) return;
    if (chat.entryAction === 'permissions') setPermissions(true);
    if (['jobs','coach'].includes(chat.entryAction)) setToolDraftId(desk.get(id).text.trim() ? id : null);
    if (chat.entryAction === 'jobs') setBackgroundOpen(true);
    if (chat.entryAction === 'coach') setCoachOpen(true);
    desk.update(id,{entryAction:null});
  }, [conversation,chat.entryAction,desk,id]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    desk.visit(id);
    return () => { mounted.current = false; };
  }, [desk, id]);
  const owner = session?.id;
  const hasModel = Boolean(config.aiConfigured);
  const accessKey = JSON.stringify([owner, hasModel && config.providerRevision]);
  const defaults = hasModel ? modelAccess : directAccess;
  const { scopes: scope, history: useHistory, memory: useMemory } = grants[accessKey] || defaults;
  function updateAccess(patch) {
    setGrants((all) => ({ ...all, [accessKey]: { ...(all[accessKey] || defaults), ...patch } }));
  }
  const hasText = Boolean(!pending && (text.trim() || chat.media));
  const research = !chat.media && externalCommand(text);
  const historyEnabled = preferences.history && useHistory !== false;
  const taskCommand = parseTaskCommand(text);
  const lastTaskTurn = turns.findLast(turn => turn.attachments.task);
  const selected = lastTaskTurn?.attachments;
  const matchingModel = !hasModel || useHistory === true || (lastTaskTurn?.mode === 'model' &&
    selected?.providerRevision === config.providerRevision);
  const canReferToTask = historyEnabled && scope.includes('agenda') && (selected ? matchingModel &&
    (selected.scopes || []).every(s => scope.includes(s)) &&
    (!selected.memoryVersion || (preferences.memoryEnabled && Boolean(preferences.memory) && useMemory)) : !!chat.before);
  const displayDay = day(timezone);
  function canSaveTask(draft, intent, privateExcerpt) {
    return !draft.media && !privateExcerpt && !draft.whoopRefs?.length && !draft.text.trimStart().startsWith('/') &&
      (!draft.taskRef || scope.includes('agenda')) && explicitTaskWrite(draft.text, hasModel ? 'model' : 'local', intent) &&
      taskDueDate(intent, displayDay) !== null;
  }
  const privateExcerpt = hasFeishuExcerpt(text, chat.feishuExcerpt);
  const allowWrite = canSaveTask(chat, taskCommand, privateExcerpt);
  const sendLabel = taskCommand?.timeQuestion ? '发送并核对时间' :
    allowWrite ? taskCommand.statedPlan ? '发送并创建计划' : '发送并保存计划' : '发送';
  const sync = useCallback(async (before = null) => {
    if (!owner || !id) return;
    const ticket = {};
    desk.update(id, { readRequest: ticket });
    let data;
    try {
      const query = new URLSearchParams({ conversationId: id, ...(before && { before }) });
      data = await request(playerPath + 'shadow/history?' + query);
    } catch (e) {
      const current = desk.get(id);
      if (ticket !== current.readRequest) return;
      desk.update(id,{readRequest:null});
      if (e.status === 404 && current.newConversation) return;
      if (e.status === 404 || e.status === 410) {
        desk.forget([id]);
        if (mounted.current) {
          setImageView(null); setSource(null);
          desk.update(null,{error:'这段对话已删除或不可用。'});
          go('chat',{replace:true});
        }
        return;
      }
      throw e;
    }
    const current = desk.get(id);
    if (ticket !== current.readRequest) return;
    const applied = !before && current.attempt && data.turns.find(turn => turn.requestKey === current.attempt.key);
    if (before && log.current) prepend.current = { height: log.current.scrollHeight, top: log.current.scrollTop };
    const overlaps = !before && data.turns.length && current.turns.some(turn => turn.seq === data.turns[0].seq);
    const prefix = overlaps ? current.turns.filter(turn => turn.seq < data.turns[0].seq) : [];
    desk.update(id, {
      turns: before ? [...data.turns.filter(turn => turn.seq < current.turns[0].seq), ...current.turns] : [...prefix, ...data.turns],
      ready: true, newConversation: false, readRequest:null, before: prefix.length ? current.before : data.before,
      ...(applied && { ...receiptUpdate(applied, current), pending: '', pendingAction: null, attempt: null,
        ...(!current.preserveDraft && {taskRef:null,...sentDraft(current)}), preserveDraft:false, failedEntry:null, error: '' }),
    });
  }, [owner, id, desk]);
  useEffect(() => {
    if (!owner || !id) return;
    let active = true;
    const update = () => {
      if (!document.hidden && !desk.get(id).busy)
        sync().catch(e => {
          if (active && !e.sessionChanged && e.status !== 401) desk.update(id, { error: e.message });
        });
    };
    update();
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      active = false;
      desk.update(id, { readRequest: null });
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [desk, id, owner, sync]);
  useEffect(() => {
    if (contextPrompt) {
      if (contextPrompt.task) desk.update(id,{taskRef:contextPrompt.task});
      else if (contextPrompt.prompt) {
        const draft = desk.get(id);
        const joined = [draft.text, contextPrompt.prompt].filter(Boolean).join('\n\n');
        if (joined.length > messageLimit) setError('草稿剩余字数不足，请先完成当前草稿。');
        else setText(joined, [draft.text.length, draft.text.length], 'insertFromPaste');
      }
      else if (contextPrompt.appendText) {
        const current=desk.get(id), joined=[current.text,contextPrompt.appendText].filter(Boolean).join('\n\n');
        if(joined.length>messageLimit) setError('草稿已发生变化，剩余字数不足。可从个人数据重新选一段。');
        else if(externalCommand(joined)) setError('请先将外部搜索草稿改为普通提问，再加入私人摘录。');
        else if (contextPrompt.whoopRef && (current.whoopRefs?.length || 0) >= 8) setError('每次最多选择八条 WHOOP 指标。');
        else desk.update(id,{...editDraft(current,joined,[current.text.length,current.text.length],'insertFromPaste'),feishuExcerpt:true,
          ...(contextPrompt.whoopRef && {whoopRefs:[...(current.whoopRefs || []),contextPrompt.whoopRef]})});
      }
      else setText(contextPrompt.text);
      field.current?.focus();
      consumePrompt();
    }
  }, [contextPrompt]);
  const latestTimerActive = Boolean(focus?.active && turns.at(-1)?.attachments.focus?.id === focus.active.id);
  useLayoutEffect(() => {
    if (!log.current) return;
    if (prepend.current) {
      log.current.scrollTop = prepend.current.top + log.current.scrollHeight - prepend.current.height;
      prepend.current = null;
    } else {
      const end = (turns.at(-1)?.seq || 0) + ':' + (pending || '') + ':' + needsModel;
      // The state refresh can attach the running clock just after the reply was painted.
      const timer = latestTimerActive && log.current.querySelector('.pinned-focus');
      const distanceToEnd = log.current.scrollHeight - log.current.clientHeight - log.current.scrollTop;
      if (end !== lastScroll.current || (timer && distanceToEnd <= timer.offsetHeight + 32))
        log.current.scrollTop = log.current.scrollHeight;
      lastScroll.current = end;
    }
  }, [turns, pending, latestTimerActive, needsModel]);
  async function act(label, fn) {
    if (desk.get(id).busy) return;
    desk.update(id, { busy: label, error: '' });
    try {
      await fn();
    } catch (e) {
      if (!e.sessionChanged && e.status !== 401) setError(e.message || '网络连接中断，请重试。');
    } finally {
      desk.update(id, { busy: '' });
    }
  }
  function receiveVoice({ text: spoken, original, notice, source, sourceOffset, send }) {
    const draft = desk.get(id);
    if (draft.text !== original || draft.busy || draft.media) {
      desk.update(id, { voiceAddition: { text: spoken, source, sourceOffset }, voiceNotice: '草稿已有更新，请核对要追加的录音文字。' });
      return;
    }
    const recorded = attachVoice(draft, spoken, source, sourceOffset);
    desk.update(id, { ...recorded, voiceNotice: notice || '' });
    if (send && owner && !notice && recorded.text.length <= messageLimit) void submitMessage(true);
  }
  useEffect(() => {
    const recording = chat.entryVoice;
    if (conversation && recording && desk.get(id).entryVoice === recording) {
      desk.update(id, { entryVoice:null });
      receiveVoice(recording);
    }
  }, [conversation, chat.entryVoice, desk, id]);
  useEffect(() => {
    const entry = chat.queuedEntries?.[0];
    const current = desk.get(id);
    if (!conversation || !owner || !entryReady || !ready || current.readRequest || current.busy || current.failedEntry || !entry || current.queuedEntries?.[0] !== entry) return;
    desk.update(id, { queuedEntries:chat.queuedEntries.slice(1) });
    void submitMessage(false, entry);
  }, [conversation, owner, entryReady, ready, chat.busy, chat.failedEntry, chat.queuedEntries, desk, id]);

  async function refreshAfterTurn(target, turn) {
    const item = hasTaskReceipt(turn) ? '计划' : turn.attachments.focus?.id ? '专注' : null;
    if (!item) return;
    desk.update(target, { busy: item === '计划' ? '正在刷新计划清单…' : '正在同步专注计时…' });
    try { await reload(turn.attachments.traceId); }
    catch (error) {
      if (!error.sessionChanged && error.status !== 401) desk.update(target, {
        refreshTrace: turn.attachments.traceId, error: item + '已保存，暂时无法刷新。',
      });
    }
  }
  async function submitMessage(fromRecording = false, entry = null) {
    if (!owner) return login();
    const draft = desk.get(id);
    const current = entry ? entry.recording
      ? attachVoice({text:''}, entry.recording.text, entry.recording.source, entry.recording.sourceOffset)
      : {text:entry.text} : draft;
    if (!fromRecording && /专注|番茄钟/u.test(current.text)) enableFocusAlarmSound();
    if (draft.busy || (id && draft.readRequest) || (!current.text.trim() && !current.media) || current.text.length > messageLimit || !ready) return;
    if (current.media && !hasModel) { setError('请先选择可处理附件的模型。', true); return; }
    if (current.taskRef && !scope.includes('agenda')) {setError('请在「对话设置」中授权读取计划，或移除引用。'); return;}
    const intent = parseTaskCommand(current.text);
    const referencesPlan = ['reschedule','complete','delete'].includes(intent?.kind);
    const privateExcerpt = hasFeishuExcerpt(current.text, current.feishuExcerpt);
    const directWrite = canSaveTask(current, intent, privateExcerpt);
    let target = id || desk.active() || newKey();
    if (target !== id && desk.get(target).busy) {
      setError('当前对话仍在工作，请稍后再发送。');
      go('chat', {conversationId:target});
      return;
    }
    if (target !== id && desk.active() && !desk.get(target).newConversation) {
      desk.update(id, {busy:'正在读取对话…',error:''});
      try {
        const history = await request(playerPath + 'shadow/history?conversationId=' + encodeURIComponent(target));
        desk.update(target, {...history,ready:true});
      } catch (error) {
        if (error.status === 404 || error.status === 410) {
          desk.forget([target]);
          target = newKey();
        } else {
          if (!error.sessionChanged && error.status !== 401) setError(error.message);
          desk.update(id,{busy:''});
          return;
        }
      }
      desk.update(id,{busy:''});
    }
    const targetChat = desk.get(target);
    const standalone = !current.media && !privateExcerpt && !current.whoopRefs?.length && !current.taskRef && !externalCommand(current.text);
    const focusAction = standalone && parseFocusStart(current.text);
    const latest = targetChat.turns.at(-1);
    const choice = standalone && resolvePlanReply(latest?.attachments.planQuestion,current.text,displayDay);
    const interpret = standalone && !focusAction && !intent && mayDescribePlan(current.text);
    const supplement = standalone && historyEnabled && targetChat.turns.some(turn=>
      turn.attachments.taskReceiptOnly && receiptTimeReply(turn.attachments.task,current.text,displayDay,{namedOnly:turn!==latest}));
    const allowWrite = Boolean(directWrite || supplement || choice || interpret || (standalone && intent?.dayQuestion));
    const preserveDraft = Boolean(entry || (target !== id && (targetChat.text || targetChat.media)));
    const reference = targetChat.turns.findLast(turn => turn.attachments.task);
    const body = {
      conversationId: target, text: current.text.trim() || (current.media?.kind === 'image' ? '请描述这张图片。' : '请总结这段文件内容。'), scopes: scope, ...draftVoiceSource(current),
      ...(privateExcerpt && {feishuExcerpt:true}),
      ...(current.whoopRefs?.length && {whoopRefs:current.whoopRefs}),
      ...(current.media && {media:current.media}),
      ...(current.taskRef && {taskId:current.taskRef.id}),
      ...(allowWrite && {displayZone:timezone,displayDay}),
      ...(choice && {planReplyTo:latest.seq}),
      ...(standalone && hasModel && !intent && {planSuggestions:true}),
      ...(preferences.history ? (useHistory !== undefined && { useHistory }) : { useHistory: false }),
      useMemory: preferences.memoryEnabled && useMemory, allowWrite,
      ...(referencesPlan && reference && !current.taskRef && !intent.targetTitle && { referenceSeq: reference.seq }),
      ...(hasModel && { providerRevision: config.providerRevision }),
      after: targetChat.turns.at(-1)?.seq || 0,
    };
    const signature = JSON.stringify(body);
    const previousAttempt = entry ? targetChat.attempt : current.attempt;
    const attempt = previousAttempt?.signature === signature ? previousAttempt : { signature, key: newKey() };
    const controller = new AbortController();
    // Freeze the same reviewed title and local date the player authorized in this submission.
    const pendingAction = choice?.draft || (directWrite
      ? {title:intent.title,plannedTime:intent.plannedTime,dueDate:taskDueDate(intent,body.displayDay)}
      : focusAction);
    const creatingPlan = !focusAction && (pendingAction || intent?.timeQuestion || intent?.dayQuestion || choice?.question || interpret);
    desk.update(target, {
      ...(!targetChat.ready && { newConversation: true, ready: true }),
      ...(!targetChat.title && {title:body.text,updatedAt:new Date().toISOString()}),
      readRequest: null, attempt, controller, pending: body.text, pendingAction,
      planCreation:creatingPlan ? startPlanCard(attempt.key,pendingAction) : null,
      ...(!preserveDraft && {text: current.text, voiceRemainder: current.voiceRemainder,
        voiceOrigin: current.voiceOrigin, voiceReviewed: current.voiceReviewed, media:current.media, taskRef:current.taskRef, feishuExcerpt:privateExcerpt, whoopRefs:current.whoopRefs || []}),
      preserveDraft, failedEntry:null, error: '', modelSetup: false, refreshTrace: null,
      busy: creatingPlan || focusAction ? '正在创建' : '正在生成',
    });
    desk.activate(target);
    if (!id) {
      desk.update(null, { ...sentDraft({}), taskRef:null, feishuExcerpt:false, whoopRefs:[], error: '', busy:'' });
      go('chat', { conversationId: target, replace: conversation });
    }
    try {
      const { turn } = await write('shadow/send', body, attempt.key, {
        signal: controller.signal,
        onProgress: tool => {
          const creating = ['prepare_task','capture_plan','prepare_task_list'].includes(tool);
          const planCreation = desk.get(target).planCreation || (creating ? startPlanCard(attempt.key,pendingAction) : null);
          desk.update(target, {busy:planCreation ? '正在创建' : '正在生成', planCreation});
        },
      });
      const previous = desk.get(target);
      desk.update(target, {
        ...receiptUpdate(turn, previous), controller: null,
        turns: [...previous.turns.filter(t => t.seq < turn.seq), turn],
        newConversation: false, ready: true, readRequest: null,
        pending: '', pendingAction: null, attempt: null,
        ...(!preserveDraft && {taskRef:null,...sentDraft(previous)}), preserveDraft:false, failedEntry:null, error: '',
      });
      await refreshAfterTurn(target, turn);
    } catch (err) {
      if (!err.pageLeaving && !err.sessionChanged && err.status !== 401) {
        // A lost response may already have committed. Reconcile only this conversation.
        try {
          desk.update(target, { busy: '正在核对本轮结果…', controller: null });
          const data = await request(playerPath + 'shadow/history?conversationId=' + encodeURIComponent(target),
            undefined, undefined, { signal: AbortSignal.timeout(8000) });
          const saved = data.turns.find(turn => turn.requestKey === attempt.key);
          desk.update(target, {
            turns: data.turns, before: data.before, ready: true, newConversation: false,
            ...(saved && { ...receiptUpdate(saved, desk.get(target)), pending: '', pendingAction: null,
              ...(!preserveDraft && {taskRef:null,...sentDraft(desk.get(target))}), preserveDraft:false, failedEntry:null, attempt: null }),
          });
          if (saved) {
            await refreshAfterTurn(target, saved);
            return;
          }
        } catch { /* The same idempotency key is kept for a retry. */ }
        desk.update(target, {
          error: controller.signal.aborted ? '已停止等待。可重新发送这段原话，核对本轮结果。' : err.message || '连接中断，请重试。',
          modelSetup: err.reason === 'model_required',
          failedEntry:entry,
        });
      }
    } finally {
      desk.update(target, { busy: '', pending: '', pendingAction: null, controller: null });
    }
  }
  function openSource(item) {
    act('正在打开资料…', async () => {
      const path = {
        document: 'personal/document',
        turn: 'shadow/excerpt',
        decision: 'shadow/decision',
      }[item.kind];
      const data = await request(
        playerPath + path + '?id=' + encodeURIComponent(item.id) + (item.kind === 'turn' ? '&conversationId=' + encodeURIComponent(item.conversationId ?? id) : ''),
      );
      if (!mounted.current) return;
      setSource({
        title: data.title,
        detail: data.source || (item.kind === 'turn' ? '历史对话' : '决定手记'),
        text:
          data.text ||
          [data.choice, data.reason, data.result].filter(Boolean).join('\n\n'),
      });
    });
  }
  function confirmTask(turn, edits = {}) {
    const body = { seq: turn.seq, conversationId: id, ...edits };
    const signature = JSON.stringify(body);
    return act('正在保存计划…', async () => {
      const prior = desk.get(id).confirmation;
      const attempt = prior?.signature === signature ? prior : { signature, key: newKey() };
      const proposal = turn.attachments.proposal;
      const preview = proposal && !proposal.id ? {...proposal,...edits} : null;
      desk.update(id, { savingSeq: turn.seq, confirmation: attempt, refreshTrace: null,
        ...(preview && {planCreation:startPlanCard(turn.requestKey,preview)}) });
      try {
        const result = await write('shadow/accept', body, attempt.key, { traceId: turn.attachments.traceId });
        setEditingProposal(null);
        desk.update(id, { confirmed: { seq:turn.seq, id:result.id, count:result.count, preview }, confirmation: null,
          busy:'正在刷新计划清单…' });
        const event = result.alreadyAccepted ? {} : { receiptEvent: { seq:turn.seq } };
        try {
          await sync();
          desk.update(id, event);
          await reload(result.traceId);
        } catch (error) {
          if (!error.sessionChanged && error.status !== 401) desk.update(id, {
            ...event, refreshTrace:result.traceId || turn.attachments.traceId, error:'计划已保存，暂时无法刷新。',
          });
        }
      } finally {
        desk.update(id, { savingSeq: null });
      }
    });
  }
  function editTask(id) {
    open('task',{id});
  }
  const setupNotice = needsModel && <div className="shadow-model-notice" role="alert">
    <button type="button" onClick={() => go('providers')}>1. 请在「我的 → 模型接入」配置 API。</button>
    <button type="button" onClick={() => go('subscription')}>2. 或前往「零一订阅」查看会员方案。</button>
  </div>;
  // The pending plan and its server turn share a React key, so the painted card survives the receipt.
  const pendingPlan = pending && chat.planCreation && chat.planCreation.requestKey === chat.attempt?.key
    ? {requestKey:chat.attempt.key, prompt:pending, attachments:{}} : null;
  const visibleTurns = pendingPlan ? [...turns,pendingPlan] : turns;
  return (
    <section className="shadow-desk" aria-label="Shadow 对话工作区">
      <div className="shadow-workspace">
        {!compact && !conversation && <div className="workspace-heading">
          <ShadowWordmark />
          <button type="button" onClick={() => go('overview')}>
            今日概览 <Icon name="chevron" size={14} />
          </button>
        </div>}
        {conversation && (turns.length > 0 || pending || needsModel) && (
          <div className="shadow-log" ref={log} role="log" aria-label="Shadow 对话">
            {chat.before && <button type="button" className="text-action" disabled={!!busy}
              onClick={() => act('正在读取消息…', () => sync(chat.before))}>更早的消息</button>}
            {visibleTurns.map(t => {
              const sending = t === pendingPlan;
              const creation = chat.planCreation?.requestKey === t.requestKey ? chat.planCreation : null;
              const confirmed = chat.confirmed && chat.confirmed.seq === t.seq && !hasTaskReceipt(t) ? chat.confirmed : null;
              const task = t.attachments.task || (confirmed?.preview && {...confirmed.preview,id:confirmed.id});
              const proposal = t.attachments.proposal;
              const saving = proposal && !proposal.id && chat.savingSeq === t.seq;
              const showPlanCard = sending || saving || Boolean(task);
              return <article
                key={t.requestKey ?? t.seq}
                data-seq={t.seq}
                data-live-receipt={freshSeq === t.seq || undefined}
              >
                <p className="shadow-user">{t.prompt}</p>
                {t.attachments.media && <div className="shadow-media-marker">{t.attachments.media.kind === 'image' ? '图片' : '文件选段'} · {t.attachments.media.name}
                  {t.attachments.media.saved && <button type="button" onClick={()=>act('正在打开图片…',async()=>{
                    const result = await request(playerPath+'shadow/image?seq='+t.seq);
                    if (mounted.current) setImageView(result);
                  })}>查看图片</button>}
                </div>}
                  {!sending && !(t.attachments.task && t.attachments.taskReceiptOnly) && !t.attachments.planQuestion && <div className="shadow-answer">
                    {t.mode === 'model' && !t.attachments.focus ? <Suspense fallback={<p>{t.answer}</p>}>
                      <ShadowAnswer text={t.answer} />
                    </Suspense> : <p>{t.answer}</p>}
                  </div>}
                  {t.attachments.planQuestion && <section className="shadow-plan-question" aria-label="确认计划">
                    <PlanCardHeading label="计划" dueDate={t.attachments.planQuestion.dueDate}>
                      <Icon name="calendar" size={18}/>
                    </PlanCardHeading>
                    <strong>{t.attachments.planQuestion.prompt}</strong>
                    {t.seq === turns.at(-1)?.seq && <>
                      <div className="shadow-plan-choices">{t.attachments.planQuestion.options.map(option => <button type="button" key={option.label} disabled={!!busy || !ready}
                        onClick={() => submitMessage(false,{text:option.label})}>{option.label}</button>)}
                        <button type="button" disabled={!!busy || !ready} onClick={() => submitMessage(false,{text:'先不安排'})}>先不安排</button></div>
                      <small>也可以直接回复日期或时间。</small>
                    </>}
                  </section>}
                  {focus?.active && t.attachments.focus?.id === focus.active.id &&
                    <PinnedFocus focus={focus} />}
                  {!!t.attachments.sources?.length && (
                    <div className="shadow-sources" aria-label="本轮查阅">
                      <small>本轮查阅</small>
                      {t.attachments.sources.map((item) => item.kind === 'web' ?
                        <a key={item.id} href={item.id} target="_blank" rel="noreferrer">{item.title} ↗</a> : (
                        <button
                          type="button"
                          key={item.kind + item.id}
                          onClick={() => openSource(item)}
                          disabled={!!busy}
                        >
                          <Icon name="book" size={14} />
                          {item.title}
                        </button>
                      ))}
                    </div>
                  )}
                  {confirmed && !task ? <div className="shadow-result shadow-committed">
                    <span className="shadow-receipt-check" aria-hidden="true">✓</span>
                    <strong>{chat.confirmed.count ? '已保存 ' + chat.confirmed.count + ' 项计划' : '计划已保存'}</strong>
                    <button type="button" onClick={() => chat.confirmed.id ? editTask(chat.confirmed.id) : go('tasks')}>
                      {chat.confirmed.id ? '查看 / 修改' : '打开计划清单'}</button>
                  </div> : <>
                  {t.attachments.dismissed && <p>提案已取消</p>}
                  {((proposal && !showPlanCard) || (t.attachments.taskBatch && !t.attachments.taskBatch.saved)) && <button type="button" disabled={!!busy}
                    onClick={()=>act('正在取消提案…',async()=>{await write('shadow/dismiss',{seq:t.seq,conversationId:id});await sync();})}>取消提案</button>}
                  {t.attachments.taskBatch && <TaskBatch batch={t.attachments.taskBatch} busy={busy} saving={chat.savingSeq === t.seq}
                    confirm={edits=>confirmTask(t, edits)} openTask={editTask}/>}
                  {t.attachments.taskSummary && <button type="button" onClick={()=>go('tasks')}>查看计划</button>}
                  {t.attachments.taskCandidates?.map(task=><button type="button" disabled={!!busy} key={task.id} onClick={()=>{
                    desk.update(id,{taskRef:task,text:t.prompt,voiceOrigin:null,voiceReviewed:false});
                    field.current?.focus();
                  }}>{task.title} · {calendarText(task.dueDate) || '未定日期'} · {task.goalTitle || '无主线'}</button>)}
                  {t.attachments.taskAction==='reschedule' && t.attachments.proposal &&
                    <p>{calendarText(t.attachments.previousDueDate) || '未定日期'} → {calendarText(t.attachments.proposal?.dueDate)}</p>}
                  {t.attachments.scheduleSource && !t.attachments.scheduleSource.revoked &&
                    <button type="button" onClick={() => setSourceEdit({seq:t.seq, version:t.attachments.scheduleSource.version, text:t.prompt})}>原文与授权</button>}
                  {t.attachments.schedule && <div className="shadow-scheduled-result">
                    <PlanEvidence plan={t.attachments.schedule}/>
                    {proposal && !task && <div hidden={Boolean(saving)}><PlanFields proposal={proposal} busy={!!busy}
                      confirm={edits=>confirmTask(t,edits)}/></div>}
                  </div>}
                  {proposal && !showPlanCard && !proposal.id && !t.attachments.schedule &&
                    <button type="button" disabled={!!busy} onClick={()=>setEditingProposal(t)}>编辑计划草稿</button>}
                  {proposal && !t.attachments.schedule && !showPlanCard && (
                    <div className="shadow-result">
                      <Icon name="flag" size={19} />
                      <div>
                        <small>计划草稿{proposal.dueDate && ' · ' + proposal.dueDate}{proposal.plannedTime && ' · ' + proposal.plannedTime}</small>
                        <strong>{proposal.title}</strong>
                      </div>
                      <button disabled={!!busy} onClick={()=>confirmTask(t)}>
                        {chat.savingSeq === t.seq ? '正在保存…' : t.attachments.taskAction==='reschedule' ? '确认改期' : t.attachments.taskAction==='delete' ? '确认移入回收站' : t.attachments.taskAction==='complete' ? '确认完成' : '确认保存'}
                      </button>
                    </div>
                  )}
                  </>}
                  {showPlanCard && <PlanReceipt task={task} creation={creation} preview={creation?.preview || proposal}
                    alreadyPlanned={t.attachments.alreadyPlanned} taskAction={t.attachments.taskAction}
                    pendingLabel={sending && !chat.controller ? busy : undefined}
                    stop={sending && chat.controller ? () => chat.controller.abort() : undefined} openTask={editTask} />}
              </article>;
            })}
            {pending && !pendingPlan && <div className="shadow-submission" aria-live="off">
              <p className="shadow-user shadow-pending">{pending}</p>
              {busy && <Processing text={busy} action={chat.pendingAction} inReply stop={chat.controller && (() => chat.controller.abort())} />}
            </div>}
            {setupNotice}
          </div>
        )}
        {!compact && (!conversation || (!turns.length && !pending && !needsModel && ready)) && (
          <div className="shadow-empty">
            <h2 className="shadow-question">{conversation ? '让一切，从此刻发生！' : '今天，想从哪件事开始？'}</h2>
          </div>
        )}
        <div className="shadow-composer">
          {!conversation && setupNotice}
          {attachmentsOpen && <ShadowAttachments close={()=>setAttachmentsOpen(false)} attach={media=>{
            desk.update(id,{media,error:''}); setAttachmentsOpen(false); field.current?.focus();
          }}/>}
          {permissions && (
            <Modal title="对话设置" onClose={() => setPermissions(false)}>
              <fieldset className="shadow-permissions" disabled={!!busy}>
                <legend>本轮可用资料</legend>
                {categories.map(([id, name]) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={scope.includes(id)}
                      onChange={(e) =>
                        updateAccess({ scopes: e.target.checked ? [...scope, id] : scope.filter((v) => v !== id) })
                      }
                    />
                    {name}
                  </label>
                ))}
                <label>历史对话
                  <ChoiceSelect aria-label="历史对话" disabled={!preferences.history} value={!historyEnabled ? 'off' : useHistory ? 'all' : 'model'}
                    onChange={e => updateAccess({ history: e.target.value === 'model' ? undefined : e.target.value === 'all' })}>
                    <option value="model">仅当前模型的本段对话</option>
                    <option value="all">本段已授权的全部记录</option>
                    <option value="off">关闭</option>
                  </ChoiceSelect>
                </label>
                {preferences.memoryEnabled && <label><input type="checkbox" checked={useMemory} onChange={e=>updateAccess({ memory: e.target.checked })} />个人记忆</label>}
                {session && (
                  <button type="button" onClick={() => go('providers')}>
                    模型接入
                  </button>
                )}
              </fieldset>
              {turns.some(rhythmVoiceText) && <details className="shadow-observation-tools">
                <summary>选取作息观察</summary>
                {turns.filter(rhythmVoiceText).map(turn =>
                  <button key={turn.seq} type="button" disabled={!!busy} onClick={() => {
                    setPermissions(false);
                    setObservationTurn(turn);
                  }}>{rhythmVoiceText(turn)}</button>)}
              </details>}
              <button className="chat-all-settings" type="button" onClick={()=>go('settings')}>
                打开全部设置 <Icon name="chevron" size={15} />
              </button>
            </Modal>
          )}
          {hasModel && !chat.media && !pending && text.trim() && (
            <p className="shadow-disclosure">
              {preferences.agent && '已应用 Agent 偏好。'}
              {preferences.memoryEnabled && useMemory && preferences.memory && '本轮附带个人记忆。'}
              {owner && !allowWrite && (taskCommand?.kind === 'create' || isScheduleTask(text)) && !scope.includes('agenda') && !privateExcerpt &&
                <button type="button" className="text-action" onClick={() => updateAccess({scopes:[...scope,'agenda']})}>
                  允许查阅主线、计划与课表
                </button>}
            </p>
          )}
          {research && <p className="shadow-disclosure">搜索词将发给 Microsoft Learn。</p>}
          {taskCommand?.kind === 'reschedule' && !taskCommand.targetTitle && !chat.taskRef && <p className="shadow-disclosure">
            {canReferToTask
              ? (selected ? '当前对话中的计划「' + selected.task.title + '」 · 目标日期 ' + taskDueDate(taskCommand, displayDay)
                : '将在当前对话中查找此前保存的计划。')
              : '当前对话没有本轮可引用的计划。'}
          </p>}
          {chat.taskRef && <div className="shadow-feedback"><span>引用计划 · {chat.taskRef.title}</span>{' '}
            <button type="button" aria-label="移除计划引用" onClick={()=>desk.update(id,{taskRef:null})}>移除</button></div>}
          {allowWrite && hasText && <p className="shadow-disclosure">{taskCommand.timeQuestion ? '发送后选择计划时间。' :
            '发送后创建计划，' + (taskCommand.plannedTime ? dateLabel(taskDueDate(taskCommand,displayDay),true) + ' ' + taskCommand.plannedTime :
              deadlineLabel(taskDueDate(taskCommand,displayDay))) + '。'}</p>}
          {busy && (!conversation || !pending) && <Processing text={busy} />}
          {error && (!needsModel || chat.failedEntry || chat.refreshTrace || (owner && !ready)) && (
            <div role="alert" className="error">
              {!needsModel && error}{' '}
              {chat.failedEntry && <button type="button" disabled={!!busy} onClick={() => submitMessage(false,chat.failedEntry)}>重试发送</button>}
              {chat.refreshTrace && <button type="button" onClick={()=>act('正在刷新…',async()=>{
                await sync();await reload(chat.refreshTrace);desk.update(id,{refreshTrace:null});
              })}>重试刷新</button>}
              {owner && !ready && (
                <button type="button" onClick={() => act('正在同步…', () => sync())}>
                  重试同步
                </button>
              )}
            </div>
          )}
          {chat.voiceNotice && <p className="shadow-feedback" role="status">{chat.voiceNotice}</p>}
          {wordCorrection && <div className="shadow-feedback">
            <button type="button" disabled={!!busy} onClick={() => {
              const draft = desk.get(id), correction = taskWordCorrection(draft);
              if (!correction || draft.text !== text) return;
              const { start, end, replacement = '计划' } = correction;
              setText(text.slice(0, start) + replacement + text.slice(end), [start, end],'trusted-correction');
              field.current?.focus();
              field.current?.setSelectionRange(start + replacement.length, start + replacement.length);
            }}>将「{wordCorrection.word}」改为「{wordCorrection.replacement || '计划'}」</button>
          </div>}
          {chat.voiceAddition && <div className="shadow-feedback">
            <p>{chat.voiceAddition.text}</p>
            <button type="button" disabled={!!busy} onClick={() => desk.update(id, {
              ...attachVoice(chat, chat.voiceAddition.text, chat.voiceAddition.source, chat.voiceAddition.sourceOffset), voiceAddition: '', voiceNotice: '',
            })}>追加到当前草稿</button>
            <button type="button" onClick={() => desk.update(id, { voiceAddition: '', voiceNotice: '' })}>丢弃这段录音</button>
          </div>}
          {!pending && text.length > messageLimit && <div className="shadow-feedback" role="status">
            草稿共 {text.length} 字，每次最多发送 {messageLimit} 字。
            <button type="button" disabled={!!busy} onClick={() => {
              const [first, rest] = splitDraft(text);
              desk.update(id, { text: first, voiceRemainder: rest + (chat.voiceRemainder || '') });
            }}>按句分段校对</button>
          </div>}
          {!pending && chat.voiceRemainder && <p className="shadow-feedback">
            正在校对第一段，其余 {chat.voiceRemainder.length} 字将在发送后回到输入框。
            <button type="button" disabled={!!busy} onClick={() => desk.update(id, {
              text: text + chat.voiceRemainder, voiceRemainder: '',
            })}>合并回全文</button>
          </p>}
          {chat.media && !pending && <div className="shadow-media-preview">
            {chat.media.kind === 'image' && <img src={chat.media.data} alt="待发送图片预览"/>}
            <div><strong>{chat.media.name}</strong>
              {chat.media.kind === 'document' && <p>{chat.media.text.slice(0,160)}</p>}
              <small>{hasModel ? '本轮将发送给 '+config.providerName+' · '+config.defaultModel : '请选择支持附件的模型。'}</small>
              <button type="button" onClick={()=>go('providers')}>选择模型</button>
              {chat.media.kind === 'image' && <label><input type="checkbox" checked={chat.media.save} disabled={!!busy} onChange={e=>desk.update(id,{media:{...chat.media,save:e.target.checked}})}/>随对话保存图片</label>}
            </div><button type="button" disabled={!!busy} onClick={()=>desk.update(id,{media:null})}>移除</button>
          </div>}
          <ShadowComposer key={(owner || 'guest') + ':' + conversation}
            {...{ chat, field, owner, ready, voiceDisabled, setText, sendLabel, hasText, attachmentsOpen }}
            receiveVoice={onPageRecording || receiveVoice}
            chatBackLabel={chatBackLabel} returnFromChat={conversation ? returnFromChat : undefined}
            getDraft={() => onPageRecording ? '' : desk.get(id).text} sendKey={preferences.sendKey} submit={submitMessage}
            addAttachment={() => setAttachmentsOpen(true)} />
          {!compact && !conversation && <button type="button" className="text-action" onClick={()=>enterChat ? enterChat('permissions') : setPermissions(true)}>对话设置</button>}
        </div>
      </div>
      {imageView && <Modal title="对话图片" onClose={()=>setImageView(null)}><img className="shadow-saved-image" src={imageView.data} alt="已保存的对话图片"/>
        {imageView.removing && <p>从这段对话删除已保存的图片？问答文字会保留。</p>}
        <button type="button" disabled={!!busy} onClick={()=> {
          if (!imageView.removing) { setImageView({...imageView,removing:true}); return; }
          act('正在删除图片…',async()=>{await write('shadow/remove-image',{seq:imageView.seq});setImageView(null);await sync();});
        }}>{imageView.removing ? '确认删除图片' : '删除已保存图片'}</button>
        {error && <p role="alert">{error}</p>}</Modal>}
      {editingProposal && <Modal title="编辑计划草稿" onClose={()=>setEditingProposal(null)} busy={!!busy}>
        <PlanFields proposal={editingProposal.attachments.proposal} busy={!!busy} confirm={edits=>confirmTask(editingProposal,edits)}/>
        {chat.savingSeq === editingProposal.seq && <Processing text="正在保存计划…" />}
        {error && <p role="alert">{error}</p>}
      </Modal>}
      {observationTurn && <AddRhythmObservation turn={observationTurn} write={write} go={go} close={()=>setObservationTurn(null)}/>}
      {sourceEdit && <Modal title="原文与授权" onClose={() => setSourceEdit(null)} busy={!!busy}>
        <label>已发送原文<textarea value={sourceEdit.text} maxLength={4000}
          onChange={e=>setSourceEdit({...sourceEdit, text:e.target.value})}/></label>
        <p>更正后可以用新原文重新拟定建议。已保存的计划可在清单中修改。</p>
        {[['保存更正', false], ['撤回本次授权', true]].map(([label, revoke]) =>
          <button key={label} type="button" disabled={!!busy || (!revoke && !sourceEdit.text.trim())}
            onClick={() => act('正在更新原文…', async () => {
              await write('shadow/source', {...sourceEdit, conversationId:id, revoke});
              setSourceEdit(null);
              await sync();
            })}>{label}</button>)}
        {error && <p role="alert">{error}</p>}
      </Modal>}
      {owner && coachOpen && <SpatialCoach key={owner} conversationId={id} initialText={toolDraft.text} write={write} reload={reload}
        onClose={()=>setCoachOpen(false)} openTask={taskId=>{setCoachOpen(false);editTask(taskId);}}/>}
      {owner && backgroundOpen && <BackgroundPlans key={owner} context={toolDraft.text.trim() && toolDraft.text.length <= 4000 && isScheduleTask(toolDraft.text) ? {
        text:toolDraft.text.trim(), scopes:['agenda'], mode: hasModel ? 'model' : 'local', ...draftVoiceSource(toolDraft), ...(hasModel && {providerRevision:config.providerRevision}),
      } : null} write={write} reload={reload} attempt={delegateAttempt} clearDraft={submitted => {
        const draft = desk.get(toolDraftId);
        if (draft.text.trim() === submitted) desk.update(toolDraftId, sentDraft(draft));
      }} onClose={() => setBackgroundOpen(false)} openTask={taskId => {setBackgroundOpen(false);editTask(taskId);}}/>}
      {source && (
        <Modal title={source.title} onClose={() => setSource(null)}>
          <small>{source.detail}</small>
          <p className="knowledge-body">{source.text}</p>
        </Modal>
      )}
    </section>
  );
}
