import { randomUUID } from 'node:crypto';
import { Context } from '@deepseek-ai/cordis';
import AgentRegistry from '@deepseek-ai/dsh-agent';
import AgentLoop from '@deepseek-ai/dsh-agent-loop';
import LlmRuntime, { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm';
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native';
import { problem } from './domain-common.mjs';
import { replayShadowHistory } from './shadow-history.mjs';

class ShadowModel extends LlmAdapter {
  constructor(complete, maxSteps) {
    super();
    this.complete = complete;
    this.remaining = maxSteps;
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: model };
  }

  async *stream({ model, messages, tools, signal }) {
    try {
      signal.throwIfAborted();
      if (--this.remaining < 0) problem(502, 'Shadow 已达到本轮处理步数，请把要求拆小一些。');
      // Reserve the last request for an answer from the evidence already read.
      const offered = this.remaining ? tools || [] : [];
      const { text, calls, replayState } = await this.complete({ model, messages, tools: offered, signal });
      signal.throwIfAborted();
      if (!calls.length && !text.trim()) problem(502, '模型没有返回可显示的回答。');
      if (calls.length > 8) problem(502, '模型一次请求了过多操作，请重新描述需求。');
      if (!this.remaining && calls.length) problem(502, 'Shadow 已达到本轮处理步数，请把要求拆小一些。');
      let index = 0;
      if (text) yield { type: 'text-delta', index: index++, text };
      for (const { id, name, arguments: args } of calls) {
        if (!id || !name || typeof args !== 'string') problem(502, '模型返回的工具调用格式不完整。');
        yield { type: 'tool-call-delta', index: index++, id: ToolCallId(id), name, argumentsDelta: args };
      }
      yield { type: 'finish', reason: { kind: calls.length ? 'tool-calls' : 'stop' },
        ...(replayState && { replayState }) };
    } catch (error) {
      this.failure = error;
      throw error;
    }
  }
}

export async function runShadowHarness({
  model, system, history = [], text, tools = [], complete, signal, onProgress, maxSteps = 8,
  conversationId = randomUUID(), terminalTool,
}) {
  const deadline = AbortSignal.timeout(120_000);
  const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
  lifetime.throwIfAborted();
  const ctx = new Context();
  try {
    for (const plugin of [LlmRuntime, SessionStore, SessionProjectionRegistry]) await ctx.plugin(plugin);
    await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: false });
    ctx.systemPrompt.section({ name: 'shadow', order: 0, text: system, interpolate: false });
    for (const plugin of [ToolRuntime, NativeToolExecutor, AgentRegistry]) await ctx.plugin(plugin);
    await ctx.plugin(AgentLoop, { agents: [] });
    const adapter = new ShadowModel(complete, maxSteps);
    ctx.llm.registerAdapter(['shadow'], adapter);
    let answer, ending, terminalCallId, toolResult;
    for (const tool of tools) {
      if (tool.name !== terminalTool) {
        ctx.tools.register(tool);
        continue;
      }
      ctx.tools.register({ ...tool, async execute(args, execution) {
        const value = await tool.execute(args, execution);
        const calls = answer?.content.filter(block => block.type === 'tool-call');
        if (calls?.length === 1 && calls[0].id === execution.callId) {
          terminalCallId = execution.callId;
          execution.concludeTurn();
        }
        return value;
      } });
    }
    if (onProgress) ctx.on('tools/execute', (exec, next) => {
      onProgress(exec.name);
      return next();
    });
    const agent = await ctx.agentLoop.create(SessionId(conversationId), { provider: 'shadow', model });
    replayShadowHistory(agent.session, history);
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'assistant/message') {
        answer = event.data.message;
        terminalCallId = undefined;
      }
      if (event.type === 'tool/result') toolResult = event.data.message;
      if (event.type === 'turn/end') ending = event.data.reason;
    });
    const settled = new Promise(resolve => ctx.on('agent/status', event => {
      if (event.agent === agent && event.status === 'idle') resolve();
    }));
    const onAbort = () => agent.cancel({ kind: 'user' });
    lifetime.throwIfAborted();
    lifetime.addEventListener('abort', onAbort, { once: true });
    try {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }));
      await settled;
      lifetime.throwIfAborted();
      if (adapter.failure) throw adapter.failure;
      if (ending?.kind !== 'completed') problem(502, 'Shadow 暂未完成本轮对话。');
      if (terminalCallId && toolResult?.toolCallId === terminalCallId && !toolResult.isError)
        return { text: '', completedTool: terminalTool };
      const reply = answer?.content.filter(b => b.type === 'text').map(b => b.text).join('');
      if (!reply) problem(502, '模型没有返回回答，请重试。');
      return { text: reply };
    } finally {
      lifetime.removeEventListener('abort', onAbort);
    }
  } catch (error) {
    if (lifetime.reason?.name === 'TimeoutError')
      throw Object.assign(new Error('模型处理超时，请重试。'), { status: 504, reason: 'model_timeout' });
    throw error;
  } finally {
    await ctx.fiber.dispose();
  }
}
