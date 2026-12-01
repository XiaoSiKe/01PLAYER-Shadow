// Text and offsets use JS UTF-16 coordinates after the sent message is trimmed.
export function validVoiceSpan(text, span) {
  if (typeof text !== 'string' || !span || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
      span.start < 0 || span.start >= span.end || span.end > text.length) return false;
  const excerpt = text.slice(span.start,span.end);
  return !/[\uD800-\uDFFF]/u.test(excerpt) && !!excerpt.trim();
}
