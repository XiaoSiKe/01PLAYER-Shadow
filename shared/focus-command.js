export const defaultFocusTitle = '自由专注';

const focusWord = String.raw`(?:专注(?:计时|记录)?|番茄钟)`;
const startWord = String.raw`(?:启动|开始|开启|发起|创建|设置|计时|开|做|设)\s*(?:一?(?:个|次|场|段)\s*)?`;
const requestPrefix = /^(?:请\s*)?(?:(?:(?:能不能|可不可以|可以|能)\s*)?(?:帮我|给我|替我)\s*|我(?:想要|想|要)\s*)?(?:(?:现在|马上|立即|立刻|先)\s*)?/u;
const leadingFocus = new RegExp(`^(?:${startWord})?${focusWord}[：:，,、\\s]*`, 'u');
const endingFocus = new RegExp(`^${startWord}(.+?)${focusWord}$`, 'u');
const closingRequest = new RegExp(`[，,、]\\s*(?:请\\s*)?(?:(?:帮我|给我|替我)\\s*)?${startWord}${focusWord}$`, 'u');
const negated = /(?:不|别)(?:要|用|必|想|需要|帮|给|开|设|做|启|计|专注|保存|记录|创建|写入|自动)|先[别不]|暂不|不对|取消|算了/u;
const nonImmediate = /预约|安排在|提醒我|晚点|一会儿?后|等会|等我|待会|之后|以后|过后|稍后|今晚|明早|明晚|明天|后天|[上中下]午|晚上|(?:周|星期)[一二三四五六日天末]|刚[才刚]|已经|[完停]了|\d+\s*(?:[点时]|[:：]\d{2})/u;
const ambiguous = /如果|假如|要是|可能|或许|试试看|是否|什么|怎么|举例|示例|例如|比如|然后|接着|另外|顺便|同时|或者|还是|再帮我|再开始|改成|改为|[；;\n]/u;
const duration = /([0-9０-９零〇一二两三四五六七八九十百千]+)\s*(?:个\s*)?分钟/gu;
const incompleteDuration = /(?:\d\s*[.．点]|[+\-−~–—～]|[0-9０-９零〇一二两三四五六七八九十百千]\s*(?:到|至)|左右|上下|大约|约莫|约|差不多|至少|最多|不到|不超过|将近|大概|大致)\s*$/u;

function minuteCount(value) {
  const number = value.normalize('NFKC').replaceAll('两', '二').replaceAll('〇', '零');
  if (/^\d+$/u.test(number)) return Number(number);
  if (number === '零') return 0;
  const parts = /^(?:([一二三四五六七八九])千)?(?:零?([一二三四五六七八九])百)?(?:零?([一二三四五六七八九])?十)?(?:零?([一二三四五六七八九]))?$/u.exec(number);
  if (!parts || /[千百][一二三四五六七八九]$/u.test(number)) return null;
  const [, thousands, hundreds, tens, ones] = parts;
  const digit = char => char ? '零一二三四五六七八九'.indexOf(char) : 0;
  return digit(thousands) * 1000 + digit(hundreds) * 100 +
    (number.includes('十') ? (digit(tens) || 1) * 10 : 0) + digit(ones);
}

function cleanTitle(part) {
  return part.trim().replace(/^(?:的\s*)?(?:一(?:个|项|次|场|段)\s*)?/u, '')
    .replace(/的(?:一个)?(?:事情|事)$/u, '').trim();
}

// Only a standalone request with a supplied duration authorizes a write.
// Quoted instructions, scheduling and multi-action turns stay in ordinary chat.
export function parseFocusStart(text) {
  const sentence = text.trim();
  if (/[？?]|吗[。！!]*$/u.test(sentence) && !/^(?:请|(?:能不能|可不可以|可以|能)?\s*(?:帮我|给我|替我))/u.test(sentence)) return null;
  const request = sentence.replace(/[。！？!?]+$/u, '').replace(/(?:可以吗|好吗|吗|吧|就行)$/u, '').trim();
  if (negated.test(request) || nonImmediate.test(request) || ambiguous.test(request)) return null;
  const phrase = request.replace(requestPrefix, '');
  const opening = leadingFocus.exec(phrase);
  const detail = opening
    ? phrase.slice(opening[0].length).replace(leadingFocus, '')
    : endingFocus.exec(phrase)?.[1] ?? (closingRequest.test(phrase) ? phrase.replace(closingRequest, '') : null);
  if (!detail) return null;
  const [period, other] = detail.matchAll(duration);
  if (!period || other) return null;
  const minutes = minuteCount(period[1]);
  const before = detail.slice(0, period.index);
  const after = detail.slice(period.index + period[0].length);
  if (minutes == null || incompleteDuration.test(before) || /^\s*(?:左右|上下|以[上下]|起步)/u.test(after) ||
    /["“‘「『《][^"”’」』》]*$/u.test(before)) return null;
  const titles = new Set((before + '，' + after).split(/[，,、。：:]/u).map(cleanTitle).filter(Boolean));
  if (titles.size > 1) return null;
  return { minutes, title: titles.values().next().value || defaultFocusTitle };
}
