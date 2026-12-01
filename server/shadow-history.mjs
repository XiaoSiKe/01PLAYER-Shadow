import { createAssistantMessage, createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm';

// Every model history read is scoped to the chat and the current disclosure permissions.
export const allowedTurn = `owner_id=? AND conversation_id=?
  AND coalesce(json_extract(attachments,'$.scheduleSource.revoked'),0)=0
  AND coalesce(json_extract(attachments,'$.whoopSingleUse'),0)=0
  AND (json_extract(attachments,'$.memoryVersion') IS NULL OR json_extract(attachments,'$.memoryVersion')=?)
  AND NOT EXISTS (SELECT 1 FROM json_each(attachments,'$.scopes') s
    WHERE s.value NOT IN (SELECT value FROM json_each(?)))`;

// The configured budget applies to prior conversation text. Preserve recent turns
// verbatim and use short, attributed extracts for older material when enabled.
export function projectHistory(turns, prefs) {
  const budget = prefs.contextChars;
  const size = (t) => t.prompt.length + t.answer.length;
  const compress =
    prefs.compression &&
    turns.reduce((sum, t) => sum + size(t), 0) >
      (budget * prefs.threshold) / 100;
  const recentBudget = compress
    ? Math.floor(((budget * prefs.threshold) / 100) * 0.9)
    : budget;
  let remaining = recentBudget,
    cursor = turns.length;
  const recent = [];
  while (cursor > 0) {
    const turn = turns[cursor - 1];
    if (size(turn) > remaining && recent.length) break;
    const prompt = turn.prompt.slice(0, remaining);
    const answer = turn.answer.slice(0, remaining - prompt.length);
    recent.unshift(
      { role: 'user', content: prompt },
      ...(answer ? [{ role: 'assistant', content: answer }] : []),
    );
    remaining -= prompt.length + answer.length;
    cursor--;
    if (!remaining) break;
  }
  if (!compress || !cursor) return recent;
  const prefix = '早期对话摘录（历史资料）\n';
  remaining = budget - (recentBudget - remaining) - prefix.length;
  const extracts = [];
  for (let i = cursor - 1; i >= 0; i--) {
    const { prompt, answer } = turns[i];
    const line =
      '问：' + prompt.slice(0, 140) + '\n答：' + answer.slice(0, 220);
    if (line.length + 1 > remaining) break;
    extracts.unshift(line);
    remaining -= line.length + 1;
  }
  return extracts.length
    ? [{ role: 'assistant', content: prefix + extracts.join('\n') }, ...recent]
    : recent;
}

// Rehydrate only settled text that already passed the current player's disclosure policy.
// The loop owns the system head and replaces this empty slot with today's assembled prompt.
export function replayShadowHistory(session, history) {
  if (!history.length) return;
  const append = { surfaceOp: 'append' };
  const events = [['system/message', { turn: 0, step: 0, message: createSystemMessage('') }, append]];
  for (const entry of history) {
    const content = [{ type: 'text', text: entry.content }];
    if (entry.role === 'user') {
      events.push(['user/message', createUserMessage({ content, source: { kind: 'user' } }), append]);
    } else {
      // Legacy rows store the final answer, without the original provider stream or model id.
      const message = createAssistantMessage({ content, source: { provider: 'shadow', model: 'archive' } });
      events.push(['assistant/message', { turn: 0, step: 0, stream: [], message }, append]);
    }
  }
  session.append(events);
}
