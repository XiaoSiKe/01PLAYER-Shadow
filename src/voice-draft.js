import { validVoiceSpan } from '../shared/voice-span.js';
export const messageLimit = 4000;

export function splitDraft(text) {
  let cut = messageLimit;
  if (text.length <= cut) return [text, ''];
  // Keep a Unicode pair together when a single sentence exceeds the request limit.
  if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
  const sentence = text.slice(0, cut).match(/[\s\S]*[。！？!?；;\n]/u);
  if (sentence && sentence[0].trim()) cut = sentence[0].length;
  return [text.slice(0, cut), text.slice(cut)];
}

export function sentDraft(chat) {
  const rest = chat.voiceRemainder || '';
  const offset = chat.text?.length || 0;
  const origin = chat.voiceOrigin;
  const next = origin && origin.end > offset && rest
    ? { ...origin, start: Math.max(0, origin.start - offset), end: origin.end - offset } : null;
  return { media:null, text: rest, voiceRemainder: '', voiceNotice: '', voiceReviewed: Boolean(next), voiceOrigin: next,
    ...(chat.whoopRefs && {whoopRefs:rest ? chat.whoopRefs : []}),
    ...(chat.feishuExcerpt && {feishuExcerpt:Boolean(rest)}) };
}

// Coordinates cover the editable part followed by any queued remainder. Keep the latest recording.
export function attachVoice(draft, text, source, sourceOffset = 0) {
  const prefix = draft.text ? draft.text + '\n' : '';
  return { text: prefix + text, voiceOrigin: { start: prefix.length + sourceOffset, end: prefix.length + text.length, source }, voiceReviewed: true };
}

export function draftVoiceSource(chat) {
  const origin = chat.voiceOrigin;
  if (!origin?.source || !chat.text || !chat.voiceReviewed) return {};
  const sent = chat.text.trim();
  const leading = chat.text.length - chat.text.trimStart().length;
  const span = { start: Math.max(0,origin.start - leading), end: Math.min(sent.length,origin.end - leading) };
  return validVoiceSpan(sent,span) ? { voiceSource:{...origin.source,span} } : {};
}

export function editDraft(chat, text, selection, inputType = 'insertText') {
  const origin = chat.voiceOrigin;
  const result = { text, voiceNotice: '', voiceReviewed: !!text && chat.voiceReviewed };
  if (!text && chat.whoopRefs) result.whoopRefs=[];
  if (!text && chat.feishuExcerpt) result.feishuExcerpt=false;
  if (!origin || text === chat.text) return result;
  let [start, end] = selection || [0, chat.text.length];
  const delta = text.length - chat.text.length;
  if (!selection || !text.startsWith(chat.text.slice(0,start)) ||
      !text.endsWith(chat.text.slice(end)) || end + delta < start) {
    start = 0;
    while (start < text.length && start < chat.text.length && text[start] === chat.text[start]) start++;
    end = chat.text.length;
    while (end > start && end + delta > start && text[end + delta - 1] === chat.text[end - 1]) end--;
  }
  let next = null;
  const corrected = inputType === 'trusted-correction' ||
    (end > start && ['insertText','insertCompositionText','insertReplacementText'].includes(inputType));
  if (end <= origin.start) next = { ...origin, start: origin.start + delta, end: origin.end + delta };
  else if (start >= origin.end) next = origin;
  else if (start >= origin.start && end <= origin.end && (start > origin.start || end < origin.end) &&
      (end + delta === start || corrected)) {
    next = { ...origin, end: origin.end + delta };
  } else {
    // New typing, pasted material and replacements across the edge aren't spoken. Keep a
    // contiguous surviving part, including when text was split for sending.
    const left = Math.max(0,start - origin.start);
    const right = Math.max(0,origin.end - end);
    if (left && left >= right) next = {...origin,end:start};
    else if (right) next = {...origin,start:end + delta,end:origin.end + delta};
  }
  if (next && next.end <= next.start) next = null;
  return { ...result, voiceOrigin: next, voiceReviewed: Boolean(next && next.start < text.length) };
}

// Offer a single review action for observed homophones in a spoken task command.
export function taskWordCorrection(chat) {
  const origin = chat.voiceOrigin;
  if (!origin) return null;
  const spoken = chat.text.slice(origin.start, origin.end);
  const phrase = /^\s*(?:请)?(?:帮我|给我)?(寄(一?[个条])(?:[代带]办|待办))(?=[，,：:\s]*(?:今天|明天|后天|明早|明晚|下周))/u.exec(spoken);
  if (phrase) {
    const end = origin.start + phrase[0].length;
    return { word: phrase[1], replacement: '记' + phrase[2] + '计划', start: end - phrase[1].length, end };
  }
  const candidate = /(?:拟|列|建|添加|加|记)(?:一?[条项个])?(?:(?:今天|明天|后天|周[一二三四五六日天])到期的)?\s*([代带][办版]|带板)(?=[，。？！、；,.?!;\s]|今天|明天|后天|$)/u.exec(spoken);
  if (!candidate) return null;
  const word = candidate[1];
  const end = origin.start + candidate.index + candidate[0].length;
  return { word, start: end - word.length, end };
}
