import { randomUUID } from 'node:crypto';
import { problem } from './domain-common.mjs';
import { modelService } from './model-providers.mjs';
import { runShadowHarness } from './shadow-harness.mjs';
import { shadowJsonTool } from './shadow-tool-definition.mjs';
import { contextError, contextInputBudget, estimateRequest, fitRequest } from './shadow-context.mjs';

function windowRejected(error) {
  const code = error?.code ?? error?.type;
  if (['context_length_exceeded', 'context_window_exceeded', 'input_too_long', 'prompt_too_long'].includes(code)) return true;
  const message = typeof error === 'string' ? error : error?.message;
  return typeof message === 'string' && /maximum context length|exceeds? (?:the )?(?:model.s? )?context (?:window|length)|context (?:length|window) (?:is )?exceeded|prompt is too long|input (?:is )?too (?:large|long) for.{0,40}context window/i.test(message);
}

async function rejectedContext(response) {
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body ?? []) {
    const part = Buffer.from(chunk).subarray(0, 8192 - length);
    chunks.push(part);
    length += part.length;
    if (length === 8192) break;
  }
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const data = JSON.parse(text);
    return windowRejected(data?.error ?? data);
  } catch {
    return windowRejected(text);
  }
}

async function exchange(service, url, payload, signal, hasImage = false) {
  service.check();
  let data;
  try {
    const response = await service.fetch(url, {
      method: payload ? 'POST' : 'GET',
      signal,
      headers: {
        ...(service.token ? { Authorization: 'Bearer ' + service.token } : {}),
        ...(payload ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if (!response.ok) {
      if (payload && [400, 413, 422].includes(response.status)) {
        if (await rejectedContext(response)) throw contextError();
      } else await response.body?.cancel();
      if (hasImage && [400,415,422].includes(response.status))
        problem(422, '当前提供方未接受这张图片。请在「选择模型」中使用支持图片的模型，或更换图片后重试。');
      if (response.status === 408 || response.status === 504) problem(504, '模型服务响应超时，请重试。');
      problem(
        502,
        '提供方返回 HTTP ' +
          response.status +
          '，请核对地址、密钥、模型与额度。',
      );
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 2 * 1024 * 1024) problem(502, '提供方返回的数据过大。');
      chunks.push(chunk);
    }
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (e) {
    if (e.status) throw e;
    if (signal.reason?.name === 'TimeoutError' || e.name === 'TimeoutError') problem(504, '模型服务响应超时，请重试。');
    problem(
      502,
      signal.aborted
        ? '模型请求已中止或超时。'
        : '未能读取模型服务，请检查地址、网络和协议。',
    );
  }
  service.check();
  return data;
}

// DSH returns replayState only to the adapter which produced the assistant message.
function wireMessages(messages, responses) {
  return messages.flatMap(message => {
    const { role, content, source } = message;
    if (role === 'assistant' && source.replayState) return source.replayState.response;
    const text = content.filter(block => block.type === 'text').map(block => block.text).join('');
    if (role === 'tool') return responses
      ? [{ type: 'function_call_output', call_id: message.toolCallId, output: text }]
      : [{ role, tool_call_id: message.toolCallId, content: text }];
    return [{ role, content: text }];
  });
}

function withTurnImage(request, image, responses) {
  if (!image) return request;
  const field = responses ? 'input' : 'messages';
  const items = [...request[field]];
  const index = items.findLastIndex(item => item.role === 'user');
  const text = items[index].content;
  items[index] = { ...items[index], content: responses
    ? [{type:'input_text',text}, {type:'input_image',image_url:image,detail:'auto'}]
    : [{type:'text',text}, {type:'image_url',image_url:{url:image,detail:'auto'}}] };
  return {...request,[field]:items};
}

export function completion(service, image = null) {
  const responses = service.protocol === 'responses';
  return async ({ model, messages, tools, signal }) => {
    const input = wireMessages(messages, responses);
    const payload = responses
      ? { model, input, store: false, include: ['reasoning.encrypted_content'] }
      : { model, messages: input };
    if (tools.length) payload.tools = tools.map(({ name, description, parameters }) => responses
      ? { type: 'function', name, description, parameters, strict: false }
      : { type: 'function', function: { name, description, parameters } });
    const budget = contextInputBudget(model) - (image ? 2048 : 0);
    if (budget <= 0) throw contextError();
    let request = fitRequest(payload, budget);
    let size = estimateRequest(request);
    if (size > budget) throw contextError();
    let result;
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        result = await exchange(service, service.endpoint, withTurnImage(request,image,responses), signal, Boolean(image));
        if (result?.error && windowRejected(result.error)) throw contextError();
        break;
      } catch (error) {
        if (error.reason !== 'model_context_limit' || attempt === 2) throw error;
        // Repeat only the rejected provider request, before DSH receives a reply.
        // Tool handlers and completed steps must never be run again by this retry.
        request = fitRequest(payload, Math.floor(size * (attempt ? 0.4 : 0.65)));
        const reducedSize = estimateRequest(request);
        if (reducedSize >= size) throw error;
        size = reducedSize;
      }
    }
    let text, calls, replay;
    if (responses) {
      if (!Array.isArray(result?.output) || ['failed', 'incomplete', 'cancelled'].includes(result.status))
        problem(502, 'Responses 服务没有返回完整结果。');
      calls = result.output.filter(item => item.type === 'function_call')
        .map(item => ({ id: item.call_id, name: item.name, arguments: item.arguments }));
      text = result.output.filter(item => item.type === 'message').flatMap(item => item.content || [])
        .filter(item => item.type === 'output_text' || item.type === 'refusal')
        .map(item => item.text || item.refusal).join('\n');
      replay = result.output;
    } else {
      const choice = result?.choices?.[0], message = choice?.message;
      if (!message || choice.finish_reason === 'length') problem(502, '对话服务没有返回完整结果。');
      calls = (message.tool_calls || []).map(call => ({
        id: call.id, name: call.function?.name, arguments: call.function?.arguments,
      }));
      text = message.content || message.refusal || '';
      replay = [message];
    }
    if (typeof text !== 'string' || text.length > 20000) problem(502, '模型回答格式或长度无效。');
    return { text, calls, replayState: calls.length ? { response: replay } : undefined };
  };
}
export async function providerOperation(
  db,
  key,
  body,
  kind,
  authorize,
  signal,
  owner = null,
) {
  const service = modelService(db, key, authorize, {
    id: body.id,
    model: body.model,
  }, owner);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(35000)]);
  if (kind === 'models') {
    const prefix = service.endpoint.replace(
      /\/(?:responses|chat\/completions)$/,
      '',
    );
    const data = await exchange(
      service,
      (prefix === service.endpoint ? service.baseURL : prefix) + '/models',
      null,
      deadline,
    );
    if (!Array.isArray(data?.data))
      problem(502, '提供方未返回模型列表，可手动输入模型 ID。');
    return {
      models: [
        ...new Set(
          data.data
            .map((m) => m.id)
            .filter(
              (m) => typeof m === 'string' && m.trim() && m.length <= 180,
            ),
        ),
      ].slice(0, 250),
    };
  }
  if (
    typeof body.model !== 'string' ||
    !body.model.trim() ||
    body.model.length > 180
  )
    problem(400, '请选择要检查的模型。');
  const complete = completion(service);
  if (body.kind === 'connection') {
    await runShadowHarness({
      model: body.model, complete, signal: deadline, maxSteps: 1,
      system: '测试模型连接。', text: '请只回答 OK。',
    });
  } else if (body.kind === 'tools') {
    const code = randomUUID().slice(0, 8);
    let used = false;
    const result = await runShadowHarness({
      model: body.model,
      signal: deadline,
      complete,
      system: '这是工具联测。先调用 read_sample，然后只输出工具返回的 code。',
      text: '读取测试资料并回复它的 code。',
      tools: [
        shadowJsonTool('read_sample', '读取沙盒测试资料',
          { type: 'object', properties: {}, additionalProperties: false }, () => {
            used = true;
            return { code };
          }),
      ],
    });
    if (!used || !result.text.includes(code))
      problem(502, '模型未完成工具调用和结果回读。');
  } else problem(400, '未知检查类型。');
  return { ok: true };
}
