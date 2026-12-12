import assert from 'node:assert/strict';
import test from 'node:test';
import { createShadowDesk, pageDraftDesk } from '../src/shadow-desk.js';
import { attachVoice, draftVoiceSource, editDraft, sentDraft, splitDraft, taskWordCorrection } from '../src/voice-draft.js';

const source = { sessionId: '01111111-1111-4111-8111-111111111111', model: 'X-ASR-480ms' };
test('编辑、替换或删掉录音后只关联仍属于本稿的语音', () => {
  let draft = attachVoice({ text: '已有键盘文字' }, '明天代办', source);
  assert.deepEqual(draftVoiceSource(draft), { voiceSource: {...source,span:{start:7,end:11}} });
  draft = { ...draft, ...editDraft(draft, '已有键盘文字\n明天待办', [9, 10]) };
  assert.deepEqual(draftVoiceSource(draft), { voiceSource: {...source,span:{start:7,end:11}} });
  const replaceAll = editDraft(draft, '也有同样的文字', [0, draft.text.length]);
  assert.deepEqual(draftVoiceSource(replaceAll), {});
  const deleteVoice = editDraft(draft, '已有键盘文字', [6, draft.text.length]);
  assert.deepEqual(draftVoiceSource(deleteVoice), {});
  const corrected = editDraft(draft, '今天\n' + draft.text, [0, 0]);
  assert.equal(corrected.voiceOrigin.start, draft.voiceOrigin.start + 3);
});
test('首段与剩余文字分别继承各自的语音依据', () => {
  const full = attachVoice({ text: '手写。' + '天'.repeat(3996) + '。' }, '剩下的录音', source);
  const [text, voiceRemainder] = splitDraft(full.text);
  const first = { ...full, text, voiceRemainder };
  assert.deepEqual(draftVoiceSource(first), {});
  const next = sentDraft(first);
  assert.deepEqual(draftVoiceSource(next), { voiceSource: {...source,span:{start:0,end:5}} });
  assert.equal(draftVoiceSource(sentDraft(next)).voiceSource, undefined);
});

test('中断后补说保留旧定稿，最新录音来源仅覆盖补说的文字', () => {
  const draft = attachVoice({ text: '手写' }, '旧定稿\n补说的文字', source, '旧定稿\n'.length);
  assert.equal(draft.text, '手写\n旧定稿\n补说的文字');
  const { voiceSource } = draftVoiceSource(draft);
  assert.equal(draft.text.slice(voiceSource.span.start, voiceSource.span.end), '补说的文字');
  assert.equal(voiceSource.sessionId, source.sessionId);
});

test('只提示语音片段中建待办的同音词，保留键入、代办业务、否定和日期', () => {
  const draft = attachVoice({text:'键入：帮我拟一条明天到期的代办'}, '明天也许去跑步，先别给我建代办。', source);
  const correction = taskWordCorrection(draft);
  assert.equal(draft.text.slice(correction.start, correction.end), '代办');
  const edited = editDraft(draft, draft.text.slice(0, correction.start) + '待办' + draft.text.slice(correction.end),
    [correction.start, correction.end]);
  assert.equal(edited.text, '键入：帮我拟一条明天到期的代办\n明天也许去跑步，先别给我建待办。');
  assert.deepEqual(draftVoiceSource(edited), {voiceSource:{...source,span:{start:draft.voiceOrigin.start,end:draft.voiceOrigin.end}}});
  assert.equal(taskWordCorrection(edited), null);
  for (const text of ['明天请同学代办一张学生证。', '我们新建代办公司。', '请去找代办。', '请帮我加一条带饭。', '明天去工地时记得带板。']) {
    assert.equal(taskWordCorrection(attachVoice({text:''}, text, source)), null);
  }
  assert.equal(taskWordCorrection({text:'拟一条明天到期的代办。'}), null);
  const spoken = attachVoice({text:''}, '帮我记个代办明天下午三点前把方案发给小林', source);
  assert.equal(taskWordCorrection(spoken)?.word, '代办');
  const phrase = attachVoice({text:'语音记录'}, '帮我寄个代办， 明天下午三点前把方案发给小林', source);
  const suggestion = taskWordCorrection(phrase);
  assert.equal(phrase.text.slice(suggestion.start, suggestion.end), '寄个代办');
  assert.equal(suggestion.replacement, '记个计划');
  assert.equal(taskWordCorrection(attachVoice({text:''}, '帮我寄个代办业务的表格', source)), null);
  assert.equal(taskWordCorrection(attachVoice({text:''}, '帮我记个代办业务的联系方式', source)), null);
  for (const word of ['代办','代版','带办','带版','带板']) {
    const recorded = attachVoice({text:''}, '看看课表，帮我拟一条明天到期的' + word + '。', source);
    assert.equal(taskWordCorrection(recorded).word,word);
  }
});

test('发送范围相对 trim 后的实际消息；键盘、飞书追加、跨界粘贴及分段均不混入录音', () => {
  const spoken = input => {
    const span = draftVoiceSource(input).voiceSource?.span;
    return span ? input.text.trim().slice(span.start,span.end) : '';
  };
  let draft = attachVoice({text:'  键入前缀'},'我今晚🕐要收尾  ',source);
  assert.equal(spoken(draft),'我今晚🕐要收尾');
  const original = draft.text;
  draft = {...draft,...editDraft(draft,original+'\n飞书参考资料：第三方原文',[original.length,original.length],'insertFromPaste')};
  assert.equal(spoken(draft).trim(),'我今晚🕐要收尾');
  let cut = draft.text.indexOf('🕐');
  const typedMiddle = {...draft,...editDraft(draft,draft.text.slice(0,cut)+'键入补充'+draft.text.slice(cut),
    [cut,cut],'insertText')};
  assert(!spoken(typedMiddle).includes('键入补充'));
  let modified = {...draft,...editDraft(draft,draft.text.slice(0,cut)+'粘贴第三方'+draft.text.slice(cut),
    [cut,cut],'insertFromPaste')};
  assert(!spoken(modified).includes('第三方'));
  assert(!spoken(modified).includes('飞书'));
  cut = draft.voiceOrigin.start + 2;
  modified = {...draft,...editDraft(draft,'粘贴内容'+draft.text.slice(cut),[0,cut],'insertFromPaste')};
  assert(!spoken(modified).includes('粘贴'));
  const long = attachVoice({text:'  前缀'},'话'.repeat(4100),source);
  const [text,voiceRemainder] = splitDraft(long.text);
  const first = {...long,text,voiceRemainder};
  assert.equal(spoken(first),'话'.repeat(text.length - long.voiceOrigin.start));
  assert.equal(spoken(sentDraft(first)),voiceRemainder);
  const firstWithCitation = {...first,...editDraft(first,text+'引用',[text.length,text.length],'insertFromPaste')};
  assert(!spoken(firstWithCitation).includes('引用'));
});

test('页面输入与首页草稿分开，切换页面和录音续聊不清空其他草稿', () => {
  const desk = createShadowDesk();
  desk.update(null, { text:'首页草稿', media:{ name:'附件' } });
  desk.activate('history');
  desk.update('history', { text:'聊天草稿' });
  const tasks = pageDraftDesk(desk, 'tasks');
  const me = pageDraftDesk(desk, 'me');
  assert.equal(tasks.get(null).text, '');
  assert.equal(tasks.get(null).media, undefined);
  tasks.update(null, { text:'待办页草稿' });
  me.visit(null);
  assert.equal(me.get(null).text, '');
  me.update(me.active(), { queuedEntries:[{ recording:{ text:'本次录音' } }] });
  assert.equal(desk.get('history').queuedEntries[0].recording.text, '本次录音');
  assert.equal(desk.get('history').text, '聊天草稿');
  assert.equal(pageDraftDesk(desk, 'tasks').get(null).text, '待办页草稿');
  assert.equal(desk.get(null).text, '首页草稿');
  assert.equal(desk.get(null).media.name, '附件');
  assert.equal(pageDraftDesk(createShadowDesk(), 'tasks').get(null).text, '');
});
