export const bioLimit = 30;
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh-CN', {granularity:'grapheme'}) : null;

export function shortBio(text = '') {
  if (typeof text !== 'string') return '';
  if (!segmenter) return Array.from(text).slice(0,bioLimit).join('');
  let count = 0;
  for (const {index} of segmenter.segment(text)) {
    if (count++ === bioLimit) return text.slice(0,index);
  }
  return text;
}
