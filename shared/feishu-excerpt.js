export const feishuExcerptLabel = '飞书参考资料 · ';
export function hasFeishuExcerpt(text, marked = false) {
  return marked || text.split('\n').some(line=>line.startsWith(feishuExcerptLabel) || line.startsWith('WHOOP 参考资料 · '));
}
