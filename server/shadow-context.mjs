const defaultWindow = 32768;
const bytes = value => Buffer.byteLength(JSON.stringify(value));

export function contextInputBudget(model) {
  let limits;
  try {
    limits = JSON.parse(process.env.SHADOW_MODEL_CONTEXT_WINDOWS ?? '{}');
    if (!limits || typeof limits !== 'object' || Array.isArray(limits) ||
        Object.values(limits).some(n => !Number.isSafeInteger(n) || n < 512)) throw Error();
  } catch {
    throw Object.assign(new Error('模型窗口配置无效，请检查 SHADOW_MODEL_CONTEXT_WINDOWS。'), { status: 503 });
  }
  const window = Object.hasOwn(limits, model) ? limits[model] : limits['*'] ?? defaultWindow;
  return window - Math.min(4096, Math.ceil(window / 8));
}

// Different providers tokenize the same input differently. Count serialized UTF-8
// bytes conservatively, including tool schemas, provider replay and per-message framing.
export function estimateRequest(payload) {
  const items = payload.input ?? payload.messages;
  return bytes(payload) + 32 + 12 * items.length + 24 * (payload.tools?.length ?? 0);
}

export function contextError() {
  return Object.assign(new Error('本轮内容超过模型上下文窗口。可以缩短提问、减少附带资料或选择更大窗口的模型。'), {
    status: 422, reason: 'model_context_limit',
  });
}

function excerpt(item, field, limit) {
  if (bytes(item) <= limit) return item;
  const text = item[field];
  function shortened(length) {
    const head = Math.ceil(length * 0.75), tail = length - head;
    const preview = (text.slice(0, head) + '…' + (tail ? text.slice(-tail) : '')).toWellFormed();
    return { ...item, [field]: JSON.stringify({ truncated: true, excerpt: preview }) };
  }
  let low = 0, high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (bytes(shortened(mid)) > limit) high = mid - 1;
    else low = mid;
  }
  const result = shortened(low);
  return bytes(result) < bytes(item) ? result : item;
}

// The durable conversation and the DSH session remain intact. Only the copy for
// this model request can omit old turns and abbreviate evidence from tool results.
export function fitRequest(payload, limit) {
  if (estimateRequest(payload) <= limit) return payload;
  const key = payload.input ? 'input' : 'messages';
  const fieldOf = item => item.role === 'tool' ? 'content' : item.type === 'function_call_output' ? 'output' : null;
  function trimTool(item, maximum) {
    const field = fieldOf(item);
    return field && typeof item[field] === 'string' ? excerpt(item, field, maximum) : item;
  }
  const originals = new Map();
  const items = payload[key].map(item => {
    const shortened = trimTool(item, Math.floor(limit / 4));
    if (fieldOf(item)) originals.set(shortened, item);
    return shortened;
  });
  let size = estimateRequest({ ...payload, [key]: items });
  const latestUser = items.findLastIndex(item => item.role === 'user');
  const kept = [];
  let dropping = size > limit;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.role === 'user') dropping = size > limit;
    if (i < latestUser && dropping && item.role !== 'system' && item.role !== 'developer') {
      size -= bytes(item) + 13;
    } else kept.push(item);
  }
  // Keep all calls, call IDs and opaque reasoning from the active turn. If
  // necessary shorten the largest remaining tool results before smaller ones.
  const outputs = kept.map((item, i) => ({ i, size: fieldOf(item) ? bytes(item) : 0 }))
    .filter(output => output.size).sort((a, b) => b.size - a.size);
  for (const output of outputs) {
    if (size <= limit) break;
    const item = kept[output.i];
    // Start from the original evidence to avoid wrapping an excerpt in another excerpt.
    const reduced = trimTool(originals.get(item), output.size - (size - limit));
    size += bytes(reduced) - output.size;
    kept[output.i] = reduced;
  }
  return { ...payload, [key]: kept };
}
