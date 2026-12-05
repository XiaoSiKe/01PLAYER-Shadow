import http from 'node:http';

// Exercise both wire protocols with a deterministic, network-local model service.
export async function shadowProvider(t) {
  const requests = [];
  let rejectFinal = false;
  const server = http.createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== 'Bearer fixture-shadow-token')
      return send(401, {});
    if (req.url === '/v1/models')
      return send(200, {
        data: [{ id: 'shadow-fixture' }, { id: 'shadow-second' }],
      });
    if (!['/v1/chat/completions', '/v1/responses'].includes(req.url))
      return send(404, {});
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const b = JSON.parse(Buffer.concat(chunks));
    const responses = req.url.endsWith('/responses'),
      msgs = responses ? b.input : b.messages;
    requests.push({ responses, body: b });
    const output = msgs.filter(
      (m) => m.role === 'tool' || m.type === 'function_call_output',
    );
    // Some providers require the opaque reasoning record from their original tool call.
    const replayed = new Set(responses
      ? msgs.filter(m => m.type === 'reasoning').map(m => m.encrypted_content)
      : msgs.filter(m => m.role === 'assistant').map(m => m.reasoning_content));
    if (output.some(m => !replayed.has('opaque-' + (m.call_id ?? m.tool_call_id))))
      return send(422, { error: 'Tool reasoning history is incomplete' });
    let call, text;
    const names = (b.tools || []).map(t => t.name ?? t.function?.name);
    const prompt = msgs.findLast(m => m.role === 'user')?.content;
    if ((typeof prompt === 'string' && prompt.endsWith('Node.js 最新 LTS 是什么？')) || prompt === '请查浏览器最新 TLS 标准') {
      if (!output.length && names.includes('web_search')) call = ['web_search', {
        query: prompt.endsWith('Node.js 最新 LTS 是什么？') ? 'Node.js 最新 LTS' : '未授权的历史查询词',
      }];
      else {
        const result = output.length ? JSON.parse(output.at(-1).content || output.at(-1).output) : null;
        text = result?.sources?.[0]?.excerpt || '未核验到公开来源。';
      }
    } else if (names.includes('capture_plan') && prompt === '我跟小周约好了明天下午三点碰头看展') {
      call = ['capture_plan',{activity:'碰头看展',title:'与小周看展',day:'明天',times:['下午三点'],decided:true}];
    } else if (!names.length && prompt === '我明天下午四点要跟设计同事把新版首页里面每个按钮的对齐和字号都仔细检查一下') {
      text = '与设计同事检查新版首页按钮对齐和字号';
    } else if (prompt === '用一句话说明光的折射' || prompt === '我的飞书参考资料需要查找') text = '普通回答。';
    else if (names.includes('prepare_task_list')) {
      if (!output.length) call = ['prepare_task_list', {items:[
        {source:'先查出图尺寸',title:'查出图尺寸',priority:0,reason:'后一步要用尺寸',dueDate:''},
        {source:'再去打印',title:'去打印',priority:1,reason:'等待尺寸',dueDate:''},
      ]}];
      else text = '可逐项核对。';
    } else if (names.includes('delegate_schedule')) {
      if (!output.length) call = ['delegate_schedule', {}];
      else if (output.length === 1) call = ['delegate_plan', {goal:'画动线图'}];
      else text = '请确认建议。';
    } else if (names.includes('read_course_slots')) {
      if (!output.length) call = ['read_course_slots', {}];
      else text = '已核对课表。';
    } else if (names.includes('propose_task')) {
      if (!output.length) call = ['propose_task', {title:'画动线图'}];
      else text = '已拟定。';
    } else if (msgs.findLast(m => m.role === 'user')?.content === '核对多条日程') {
      if (b.tools?.length && output.length < 6) call = ['read_agenda', {}];
      else text = '已核对 ' + output.length + ' 次日程。';
    } else if (msgs.findLast(m => m.role === 'user')?.content === '合上书就想不起来，应该怎样练习？') {
      if (!output.length) call = ['load_skill', { name: '主动学习' }];
      else text = JSON.parse(output.at(-1).content || output.at(-1).output).instructions;
    } else if (msgs.findLast(m => m.role === 'user')?.content === '查找本聊天中的约定') {
      if (!output.length) call = ['search_history', { query: '分组暗号' }];
      else text = JSON.parse(output.at(-1).content || output.at(-1).output).map(turn => turn.prompt).join('、');
    } else if (!b.tools?.length || b.tools.every(t => ['search_history', 'load_skill', 'web_search','capture_plan'].includes(t.name ?? t.function?.name))) text = 'OK';
    else if (
      b.tools.some((x) => (x.name || x.function?.name) === 'read_sample')
    ) {
      if (!output.length) call = ['read_sample', {}];
      else
        text = JSON.parse(output.at(-1).content || output.at(-1).output).code;
    } else if (names.length === 1 && names[0] === 'prepare_task' &&
      !Object.keys((b.tools[0].function || b.tools[0]).parameters.properties).length) {
      if (msgs.findLast(m => m.role === 'user')?.content.includes('把那个交给他')) text = '请确认具体事项。';
      else if (!output.length) call = ['prepare_task', {}];
      else text = '已拟定。';
    } else if (['帮我记个待办，明天下午三点前把方案发给小林', '明天记得交材料'].includes(msgs.findLast(m => m.role === 'user')?.content)) {
      if (!output.length) call = ['prepare_task', {title:'省略了时间要求的模型标题', dueDate:'2099-12-31'}];
      else text = '已拟定。';
    } else if (msgs.findLast(m => m.role === 'user')?.content === '我的专注与余量') {
      if (!output.length) call = ['read_player_status', {}];
      else {
        const { focus, attention } = JSON.parse(output.at(-1).content || output.at(-1).output);
        text = focus.active.goalTitle + '，登记余额 ' + attention.funds.availableCents / 100 + ' 元。';
      }
    } else if (msgs.findLast(m => m.role === 'user')?.content === '新建今天待办：准备明天答辩') {
      if (!output.length) call = ['read_agenda', {}];
      else if (output.length === 1) {
        const agenda = JSON.parse(output[0].content || output[0].output);
        call = ['prepare_task', { id: agenda.tasks[0].id, title: '误读的标题', dueDate: '2099-12-31', goalId: agenda.goal.id }];
      } else text = '已整理好待办。';
    } else if(msgs.findLast(m=>m.role==='user')?.content==='改到明天') {
      if (!output.length) call=['read_agenda',{}];
      else if(output.length===1) {
        const agenda=JSON.parse(output[0].content || output[0].output);
        const dueDate=new Date(Date.parse(agenda.today+'T12:00:00Z')+86400000).toISOString().slice(0,10);
        call=['prepare_task',{id:agenda.tasks[0].id,dueDate}];
      }else text='已整理好这条待办的新日期。';
    } else if (!output.length) call = ['search_notes', { query: '踏勘' }];
    else if (output.length === 1) {
      const notes = JSON.parse(output[0].content || output[0].output);
      if (!Array.isArray(notes) || !notes[0]?.excerpt.includes('北入口'))
        return send(422, {});
      call = [
        'prepare_task',
        { title: '画北入口人流草图', dueDate: '2026-11-23' },
      ];
    } else if (rejectFinal) return send(503, {});
    else text = '踏勘笔记记下了北入口的人流。先画一张两处人流的对比草图。';
    const id = 'call-' + output.length;
    if (responses)
      return send(200, {
        status: 'completed',
        output: call
          ? [
              { type: 'reasoning', id: 'rs-' + id, encrypted_content: 'opaque-' + id, summary: [] },
              {
                type: 'function_call',
                call_id: id,
                name: call[0],
                arguments: JSON.stringify(call[1]),
              },
            ]
          : [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text }],
              },
            ],
      });
    return send(200, {
      choices: [
        {
          index: 0,
          finish_reason: call ? 'tool_calls' : 'stop',
          message: call
            ? {
                role: 'assistant',
                reasoning_content: 'opaque-' + id,
                content: null,
                tool_calls: [
                  {
                    id,
                    type: 'function',
                    function: {
                      name: call[0],
                      arguments: JSON.stringify(call[1]),
                    },
                  },
                ],
              }
            : { role: 'assistant', content: text },
        },
      ],
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    requests,
    failFinal: (v) => {
      rejectFinal = v;
    },
  };
}
