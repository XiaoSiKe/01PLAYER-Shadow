import { randomUUID } from 'node:crypto';
import { explicitTaskWrite } from '../shared/shadow-task.js';
import { createServer } from 'node:http';

export const workflowSkill = '今日行动规划';
export const workflowPrompt = '帮我安排一下今天';
export const workflowTask = '明天记得读完建筑史第三章';
export const workflowFocus = '我要专注阅读二十分钟';
const model = 'shadow-workflow-simulated';
const planRequests = new Set([workflowPrompt, '帮我看看今天先做什么，我下午只有三十分钟']);

function draftPlan(agenda) {
  const course = agenda.courses.find(item => item.scheduleStatus !== '已结束');
  const task = agenda.goal?.nextTask ?? agenda.tasks[0];
  return [
    course ? `**固定日程**　留出「${course.title}」${course.location ? ' · ' + course.location : ''}的上课时间。` :
      '**固定日程**　已查到的课表没有未结束的课程。',
    task ? `**现在先做**　给「${task.title}」留 20 分钟，先做一个能检查的草稿。` :
      '**现在先做**　从你最希望完成的事情里选一项，用 20 分钟做出草稿。',
    '**最后 10 分钟**　核对草稿，记下下一步。其余事项等核对后再排。',
  ].join('\n\n');
}

function chooseResponse(body) {
  const lastUser = body.messages.findLastIndex(message => message.role === 'user');
  const prompt = body.messages[lastUser]?.content?.trim().replace(/[。！？!?]+$/u, '');
  const planPrompt = prompt?.replace(/^(?:这轮)?(?:请)?(?:先)?(?:不要|别)(?:使用|调用)(?:任何)?技能[，,\s]+/u, '');
  const tools = new Map((body.tools || []).map(tool => [tool.function.name, tool.function]));
  const calls = new Map();
  const outputs = new Map();
  for (const message of body.messages.slice(lastUser + 1)) {
    for (const call of message.tool_calls || []) calls.set(call.id, call.function.name);
    if (message.role === 'tool' && calls.has(message.tool_call_id)) {
      outputs.set(calls.get(message.tool_call_id), JSON.parse(message.content));
    }
  }
  if (planRequests.has(planPrompt)) {
    const skills = tools.get('load_skill')?.parameters.properties.name.enum || [];
    if (prompt === planPrompt && skills.includes(workflowSkill) && !outputs.has('load_skill')) {
      return { call:['load_skill', { name:workflowSkill }] };
    }
    if (tools.has('read_agenda') && !outputs.has('read_agenda')) return { call:['read_agenda', {}] };
    if (outputs.has('read_agenda')) return { text:draftPlan(outputs.get('read_agenda')) };
    return { text:'先做一个简单的今日计划。挑一件今天最重要的事，用 20 分钟做出能检查的第一版，再留 10 分钟核对和记下下一步。按你的课表安排时，可以在对话设置授权查阅主线、计划与课表。' };
  }
  if (prompt && explicitTaskWrite(prompt, 'model')) {
    if (outputs.get('prepare_task')?.prepared) return { text:'已根据你的原话整理计划。' };
    if (tools.has('prepare_task')) return { call:['prepare_task', {}] };
    return { text:'请先在对话设置允许查阅主线、计划与课表。' };
  }
  return { text:'这是本机模拟模型。可以试试「帮我安排一下今天」，或说「明天记得读完建筑史第三章」。' };
}

export async function startWorkflowModel() {
  const apiKey = randomUUID();
  const requests = [];
  const server = createServer(async (req, res) => {
    const send = (status, data) => res.writeHead(status, { 'Content-Type':'application/json' }).end(JSON.stringify(data));
    if (req.headers.authorization !== 'Bearer ' + apiKey) return send(401, { error: '模拟模型认证失败。' });
    try {
      if (req.url === '/v1/models' && req.method === 'GET') return send(200, { data:[{ id:model }] });
      if (req.url !== '/v1/chat/completions' || req.method !== 'POST') return send(404, { error:'未知模拟模型接口。' });
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 512_000) return send(413, { error:'模拟模型输入过长。' });
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks));
      const { call, text } = chooseResponse(body);
      requests.push({ body, tool: call?.[0] });
      if (requests.length > 120) requests.shift();
      const message = call ? { role:'assistant', content:null, tool_calls:[{
        id:'workflow-' + randomUUID(), type:'function',
        function:{ name:call[0], arguments:JSON.stringify(call[1]) },
      }] } : { role:'assistant', content:text };
      return send(200, { model, choices:[{ index:0, finish_reason:call ? 'tool_calls' : 'stop', message }] });
    } catch {
      if (!res.headersSent) send(400, { error:'模拟模型收到无效请求。' });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    provider: { name:'校园工作流模拟模型', protocol:'chat', baseURL:`http://127.0.0.1:${server.address().port}/v1`,
      apiKey, models:[model] },
    requests,
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
  };
}
