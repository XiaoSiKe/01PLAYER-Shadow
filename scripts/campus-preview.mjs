import { serveSiteContent } from '../community/server/site-content.mjs';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Agent, setGlobalDispatcher } from 'undici';
import { createSuite } from '../server/api.mjs';
import { saveProvider } from '../server/model-providers.mjs';
import { loadKey } from '../server/secrets.mjs';
import { command } from '../server/db.mjs';
import { changeFundEntry } from '../server/funds-ledger.mjs';
import { adjacentDay, localDay } from '../server/domain-common.mjs';
import { domainAction } from '../server/domains.mjs';
import { personalAction } from '../server/personal-modules.mjs';
import { saveConversationTurn } from '../server/shadow-conversations.mjs';
import { playerBuild, websiteBuild } from '../server/paths.mjs';
import { serveAssets } from '../server/static.mjs';
import { startWorkflowModel, workflowFocus, workflowPrompt, workflowTask } from './workflow-model.mjs';

const workflow = process.argv.includes('--workflow');
const port = Number(process.env.PLAYER_PREVIEW_PORT || (workflow ? 4198 : 4197));
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error('PLAYER_PREVIEW_PORT 需要设置为 1 到 65535 之间的端口。');
const origin = 'http://localhost:' + port;
const loopback = 'http://127.0.0.1:' + port;
const zone = 'Asia/Shanghai';
const dataRoot = mkdtempSync(join(tmpdir(), 'shadow-campus-preview-'));
process.once('exit', () => rmSync(dataRoot, { recursive: true, force: true }));
const suite = createSuite({ env: { PLAYER_DATA_DIR: join(dataRoot, 'campus'), ...(workflow && { PLAYER_OPS_SCAN_ENABLED:'0' }) } });
if (!workflow) void suite.prewarmVoice().catch(() => {});
const playerAssets = serveAssets(playerBuild);
const communityAssets = serveAssets(websiteBuild, { website: true });
const cookieName = 'shadow_campus_preview_' + port;
const routes = { '/preview': 'today', '/preview/ledger': 'ledger', '/preview/tasks': 'tasks', '/preview/chat': 'chat',
  '/preview/schedule': 'schedule', '/preview/focus': 'focus',
  '/preview/calendar': 'tasks', '/preview/inspiration': 'inspiration', '/preview/settings': 'settings', '/preview/skills': 'settings-skills',
  '/preview/me': 'me', '/preview/interconnect': 'interconnect' };
let viewer, recordingViewer, mock, agent;
const minute = 60000;

function refreshTimetable(student) {
  const now = Date.now();
  const { courseIds, refreshAfter } = student;
  if (now < refreshAfter) return;
  const midnight = Date.parse(localDay(now, zone) + 'T00:00:00+08:00');
  const nextMidnight = midnight + 86400000;
  const firstStart = Math.max(midnight, Math.floor(now / (5 * minute)) * 5 * minute - 10 * minute);
  const untilMidnight = nextMidnight - now;
  const firstEnd = Math.min(firstStart + 90 * minute, now + Math.ceil(untilMidnight / 2));
  const nextStart = Math.min(firstEnd + 15 * minute, nextMidnight - 1);
  const rows = [
    ['城市设计工作坊', '设计楼 302', firstStart, firstEnd, 1],
    ['设计表达与制图', '绘图室 205', nextStart, nextStart + 50 * minute, 0],
  ];
  const updatedIds = [];
  command(suite.db, student.id, randomUUID(), { firstStart, nextStart }, () => {
    rows.forEach(([title, location, start, end, important], index) => {
      const id = courseIds[index];
      const saved = id && suite.db.prepare('SELECT updated_at FROM courses WHERE owner_id=? AND id=?').get(student.id, id);
      const result = domainAction(suite.db, student.id, 'course.save', {
        title, location, important, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(),
        ...(saved && { id, expectedUpdatedAt: saved.updated_at }),
      });
      updatedIds.push(result.id);
    });
    return { updated: rows.length };
  });
  courseIds.splice(0, courseIds.length, ...updatedIds);
  student.refreshAfter = firstEnd;
}

const server = http.createServer(async (req, res) => {
  try {
    if (!['localhost:' + port, '127.0.0.1:' + port].includes(req.headers.host)) {
      res.writeHead(403).end();
      return;
    }
    const { pathname } = new URL(req.url, origin);
    // Simulate the round trip on the local walkthrough so pending cards can be inspected.
    if (workflow && pathname === '/api/player/v1/shadow/send' && req.method === 'POST') await delay(750);
    const recording = workflow && pathname === '/preview/recording';
    if ((recording || Object.hasOwn(routes, pathname)) && req.method === 'GET') {
      const student = recording ? recordingViewer : viewer;
      if (!student) return res.writeHead(503).end('示例正在准备');
      refreshTimetable(student);
      return res.writeHead(302, {
        location: '/player/#' + (recording ? 'today' : routes[pathname]), 'set-cookie': student.cookie, 'cache-control': 'no-store',
      }).end();
    }
    const token = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(cookieName + '='));
    req.headers.cookie = token ? 'lingyi_session=' + token.slice(cookieName.length + 1) : '';
    const setHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => {
      const rename = cookie => cookie.replace(/^lingyi_session=/, cookieName + '=');
      return setHeader(name, name.toLowerCase() === 'set-cookie'
        ? (Array.isArray(value) ? value.map(rename) : rename(value))
        : value);
    };
    await serveSiteContent(req, res, () => suite.handle(req, res, () => {
      if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
      const path = decodeURIComponent(pathname);
      if (path === '/player') return res.writeHead(302, { location: '/player/' }).end();
      if (path.startsWith('/player/')) return playerAssets(extname(path) ? path.slice(7) : '/index.html', req, res);
      if (path.startsWith('/api/')) return res.writeHead(404).end();
      return communityAssets(extname(path) ? path : '/index.html', req, res);
    }));
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

async function post(route, body, cookie) {
  const result = await fetch(loopback + '/api/' + route, {
    method: 'POST',
    headers: { origin: loopback, 'content-type': 'application/json', 'x-community-request': '1',
      'x-player-request': '1', 'x-player-timezone': zone, 'idempotency-key': randomUUID(),
      ...(cookie && { cookie: cookie.split(';')[0] }) },
    body: JSON.stringify(body),
  });
  if (!result.ok) throw Error(route + ' ' + result.status + ' ' + (await result.text()));
  return { data: await result.json(), cookie: result.headers.get('set-cookie') };
}

async function createStudent(name, alias, profile = {}) {
  const { data, cookie } = await post('community/register', { name, email: alias + '@campus-preview.test', password: randomUUID() });
  await post('player/v1/profile/save', { timezone: zone, avatar: { nickname: name, ...profile.avatar }, preferences: profile.preferences || {} }, cookie);
  return { id: data.user.id, cookie, courseIds:[], refreshAfter:0 };
}

function seedExampleEntries(student) {
  const localDate = localDay(Date.now(), zone);
  command(suite.db, student.id, 'campus-example-ledger-v1', { sample: 'ledger' }, () => {
    const entries = [
      ['income', '兼职', 80, '周末排版兼职'],
      ['expense', '餐饮', 18.5, '食堂午饭'],
      ['expense', '学习', 61.5, '买书和打印底图'],
    ];
    for (const [kind, category, amount, note] of entries)
      changeFundEntry(suite.db, student.id, 'save', { kind, category, amount, note, localDate });
    return { added: entries.length };
  });
}

function seedChatHistory(student, now) {
  const entries = [
    [36, '街区观察手册从哪里开始？', '先选一条常走的街道，记下三个让你愿意停留的地方。'],
    [18, '帮我列一份街访提纲', '可以问：你常在这里做什么？通常会停留多久？希望这里多些什么？'],
    [4, '整理北街旧书店的访谈笔记', '把店主讲的日常和你亲眼看到的细节分开记录，引用原话时保留当时的语境。'],
    [2, '手册里的观察图怎么排版？', '把街区小地图放在页首。每个观察点配一张局部图，下方标出时间和现场记录。'],
    [1, '树荫下的座椅应该记录哪些细节？', '可以先看座椅的朝向和阴影范围，再记一记人们选择的位置、停留的时长。'],
    [0, '今天的工作坊在哪间教室？', '城市设计工作坊在设计楼 302。'],
  ];
  command(suite.db, student.id, 'campus-example-chat-v1', { sample: 'chat-history' }, () => {
    const dateTurn = suite.db.prepare('UPDATE shadow_turns SET created_at=? WHERE owner_id=? AND seq=?');
    for (const [daysAgo, prompt, answer] of entries) {
      const seq = saveConversationTurn(suite.db, student.id, randomUUID(), randomUUID(),
        { after: 0, mode: 'local' }, prompt, answer, {});
      dateTurn.run(new Date(now - daysAgo * 86400000).toISOString(), student.id, seq);
    }
    return { added: entries.length };
  });
}

async function seedCampus(alias) {
  const student = await createStudent('林知夏', alias, {
    preferences: { bio: '喜欢走路观察街区。', lifeDirection: '让城市空间更适合人们的日常生活。' } });
  const action = (student, type, data) => domainAction(suite.db, student.id, type, data);
  const goal = action(student, 'goal.save', { title: '完成第一本街区观察手册', reason: '把田野观察整理成设计研究。',
    nextStep: '绘制街角停留点分布图', criteria: '完成四项观察，整理成图文手册。' });
  const today = localDay(Date.now(), zone);
  for (const [title, status, dueDate] of [
    ['选定北街观察路线', 'done'], ['走访三家沿街小店', 'done'],
    ['绘制街角停留点分布图', 'open', today], ['排版并完成手册初稿', 'open'],
  ]) {
    action(student, 'task.save', { goalId: goal.id, title, status, dueDate });
  }
  for (const [title, offset] of [
    ['核对北街访谈记录', 0], ['给调研小组发点位图', 0], ['标注公交站到街口的步行路线', 1],
    ['打印评图用的总平面', 1], ['回访沿街店主', 2], ['整理周五评图意见', 4],
  ]) action(student, 'task.save', { title, dueDate: adjacentDay(today, offset) });
  const now = Date.now();
  for (const [offset, minutes, mood, bpm, steps] of [
    [-2, 428, '轻松', 68, 7310], [-1, 462, '期待', 65, 8094], [0, 456, '平静', 62, 6482],
  ]) {
    const localDate = adjacentDay(today, offset);
    action(student,'journal.add',{kind:'mood',title:mood,localDate});
    for (const record of [
      {kind:'sleep',title:'夜间睡眠',durationMinutes:minutes},
      {kind:'heart_rate',title:'心率',details:{bpm}},
      {kind:'steps',title:'步数',details:{steps}},
    ]) await post('player/v1/health/log', {...record,localDate}, student.cookie);
  }
  if (alias === 'zhixia') suite.db.prepare('INSERT INTO player_memberships(owner_id,plan,expires_ms) VALUES(?,?,?)')
    .run(student.id,'进阶版',now + 30 * 86400000);
  await post('player/v1/health/log', { kind: 'health', title: '晨间状态', localDate: localDay(now, zone),
    details: { life: 86, energy: 78, satiety: 74, recovery: 82 } }, student.cookie);
  await post('player/v1/personal/supplies', { available: 486.50, daily: 35, version: 0 }, student.cookie);
  seedExampleEntries(student);
  if (!workflow) seedChatHistory(student, now);
  for (let n = 3; n > 0; n--) {
    const stamp = new Date(now - n * 86400000).toISOString();
    personalAction(suite.db, student.id, 'checkin', { day: localDay(stamp, zone) }, stamp);
  }
  for (const [ago, minutes, title] of [[49, 25, '整理街访笔记'], [27, 25, '整理街访笔记'], [4, 50, '绘制街区底图']]) {
    const stamp = new Date(now - ago * 3600000).toISOString();
    personalAction(suite.db, student.id, 'focus.start', { title, minutes, goalId: goal.id }, stamp);
  }
  refreshTimetable(student);
  return student;
}

function stop() {
  server.close(async () => {
    await suite.close();
    await mock?.close();
    await agent?.close();
    process.exit(0);
  });
  server.closeAllConnections();
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, stop);
try {
  if (workflow) {
    mock = await startWorkflowModel();
    agent = new Agent();
    const allowed = new Set([loopback, new URL(mock.provider.baseURL).origin]);
    const networkError = () => Error('校园工作流预览仅连接本机模拟服务。');
    // Some integrations supply their own dispatcher. Check fetch URLs before either dispatcher can connect.
    const fetchRequest = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (!allowed.has(url.origin)) return Promise.reject(networkError());
      return fetchRequest(input, { ...options, redirect:'error' });
    };
    setGlobalDispatcher({
      dispatch(options, handler) {
        if (allowed.has(new URL(options.origin).origin)) return agent.dispatch(options, handler);
        queueMicrotask(() => handler.onError(networkError()));
        return true;
      },
    });
    saveProvider(suite.db, loadKey(suite.paths.dir), mock.provider);
  } else if (process.env.PLAYER_PREVIEW_MODEL) {
    const modelPort = Number(process.env.PLAYER_PREVIEW_MODEL_PORT);
    if (!Number.isInteger(modelPort) || modelPort < 1 || modelPort > 65535)
      throw Error('请指定本机模型服务的端口 PLAYER_PREVIEW_MODEL_PORT。');
    saveProvider(suite.db, loadKey(suite.paths.dir), { name: '本机模型', protocol: 'chat',
      baseURL: 'http://127.0.0.1:' + modelPort + '/v1', models: [process.env.PLAYER_PREVIEW_MODEL] });
    void suite.prewarmVoice().catch(() => console.warn('语音识别预热暂不可用。'));
  }
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  viewer = await seedCampus('zhixia');
  if (workflow) {
    recordingViewer = await seedCampus('zhixia-recording');
    console.log(`校园工作流（合成档案、本机模拟模型） ${loopback}/preview`);
    console.log(`录制专用独立档案 ${loopback}/preview/recording`);
    console.log(`添加「今日行动规划」后，依次说「${workflowPrompt}」「${workflowTask}」「${workflowFocus}」。`);
  } else console.log('校园示例 ' + origin + '/preview');
} catch (error) {
  server.closeAllConnections();
  server.close();
  suite.close();
  await mock?.close();
  await agent?.close();
  if (error.code === 'EADDRINUSE')
    throw Error('校园示例的 ' + port + ' 端口已被占用，可设置 PLAYER_PREVIEW_PORT 另选端口。');
  throw error;
}
