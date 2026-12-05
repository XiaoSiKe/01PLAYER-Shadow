import { allowedModelAddress, modelSocketAddresses } from '../server/provider-network.mjs';
import { shadowProvider } from './shadow-provider.fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSuite } from '../server/api.mjs';
import { command } from '../server/db.mjs';
import { restore, snapshot } from '../server/storage.mjs';
import { noticeFocusDefault, noticeModules, resolveNoticeFocus } from '../shared/home-notice-preferences.js';
import { parseSkillFile } from '../shared/shadow-skill-library.js';

const csv = readFileSync(new URL('../examples/hevy-workouts.csv', import.meta.url), 'utf8');
const envFor = (dir) => ({
  PLAYER_DATA_DIR: dir,
  COMMUNITY_ADMIN_EMAIL: 'admin@01player.test',
  COMMUNITY_ADMIN_PASSWORD: 'example-admin-testing-only',
});
async function serve(t, fn) {
  const server = http.createServer(fn);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise((ok) => server.close(ok)));
  return 'http://127.0.0.1:' + server.address().port;
}
async function setup(t, transport, env = {}, intercept) {
  const root = mkdtempSync(join(tmpdir(), '01player-api-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const dir = join(root, 'private');
  const suite = createSuite({ env: { ...envFor(dir), ...env }, transport });
  t.after(() => suite.close());
  const origin = await serve(t, (req, res) => {
    if (intercept?.(req, res)) return;
    return suite.handle(req, res, () => {
      res.writeHead(404);
      res.end();
    });
  });
  return { suite, origin, root, dir };
}
function browser(origin) {
  let cookie = '';
  return async (
    path,
    body,
    { key = randomUUID(), status = 200, originHeader = origin, zone = 'Asia/Shanghai', displayedOwner, signal, retryAfter, view, accept, headers, onResponse } = {},
  ) => {
    const res = await fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      signal,
      headers: {
        Cookie: cookie,
        Origin: originHeader,
        'X-Community-Request': '1',
        'X-Player-Request': '1',
        'X-Player-Timezone': zone,
        ...(displayedOwner ? { 'X-Player-Identity': displayedOwner } : {}),
        ...(view ? { 'X-Player-View': view } : {}),
        ...(accept ? { Accept: accept } : {}),
        'Idempotency-Key': key,
        'Content-Type': 'application/json',
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    onResponse?.(res);
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    const json = await res.json();
    assert.equal(res.status, status, JSON.stringify(json));
    if (retryAfter !== undefined) assert.equal(res.headers.get('retry-after'), retryAfter);
    return json;
  };
}
const p = 'player/v1/';
async function acceptTask(client, turn) {
  assert.equal(turn.attachments.task, undefined);
  assert.ok(turn.attachments.proposal);
  const receipt = await client(p + 'shadow/accept', { seq: turn.seq, conversationId: turn.conversationId });
  return client(p + 'shadow/task?id=' + receipt.id);
}

test('旧格式昵称不会进入首页，保存时校验类型和长度并保留其余头像设置', async t => {
  const { origin, suite } = await setup(t);
  const client = browser(origin);
  const { user } = await client('community/register', credentials);
  const first = await client(p + 'profile/save', { avatar: { color: '#879975', nickname: '  云杉  ' } });
  assert.equal(first.avatar.nickname, '云杉');
  for (const nickname of [{ text: '旧格式' }, null, '字'.repeat(37)]) {
    await client(p + 'profile/save', { avatar: { nickname } }, { status: 400 });
  }
  assert.deepEqual((await client(p + 'state')).player.avatar, first.avatar);
  suite.db.prepare("UPDATE player_settings SET avatar=json_set(avatar,'$.nickname',json(?)) WHERE owner_id=?")
    .run('{"text":"旧格式"}', user.id);
  const legacy = (await client(p + 'state')).player;
  assert.equal(legacy.name, credentials.name);
  assert.deepEqual(legacy.avatar, { color: '#879975' });
  const updated = await client(p + 'profile/save', { version: legacy.version, avatar: { nickname: '新昵称' } });
  assert.deepEqual(updated.avatar, { color: '#879975', nickname: '新昵称' });
});

test('个人简介按可见字符限 30 字，更新其他资料时保留旧长简介', async t => {
  const {origin, suite} = await setup(t);
  const client = browser(origin);
  const {user} = await client('community/register',credentials);
  const bio = '读'.repeat(29) + '👩‍💻';
  const saved = await client(p + 'profile/save',{preferences:{bio}});
  assert.equal(saved.preferences.bio,bio);
  await client(p + 'profile/save',{preferences:{bio:bio+'书'}},{status:400});
  const old = '旧'.repeat(40);
  suite.db.prepare("UPDATE player_settings SET preferences=json_set(preferences,'$.bio',?) WHERE owner_id=?").run(old,user.id);
  const updated = await client(p + 'profile/save',{avatar:{nickname:'小林'}});
  assert.equal(updated.preferences.bio,old);
});

test('旧档案的首页通知默认均衡，修改关注模块时保留其他偏好并校验版本', async t => {
  const { origin } = await setup(t);
  const client = browser(origin);
  await client('community/register', credentials);
  const prior = { handedness: 'left', lifeDirection: '记录城市的变化' };
  let profile = await client(p + 'profile/save', { preferences: prior });
  const originalVersion = profile.version;
  assert.deepEqual(profile.preferences, prior);
  assert.equal(resolveNoticeFocus(profile.preferences.noticeFocus), noticeFocusDefault);
  for (const noticeFocus of Object.keys(noticeModules)) {
    profile = await client(p + 'profile/save', { version: profile.version, preferences: { noticeFocus } });
    assert.deepEqual(profile.preferences, { ...prior, noticeFocus });
  }
  for (const noticeFocus of [null, ['health'], 'constructor', 'unknown']) {
    await client(p + 'profile/save', { preferences: { noticeFocus } }, { status: 400 });
  }
  await client(p + 'profile/save', { version: originalVersion, preferences: { noticeFocus: 'tasks' } }, { status: 409 });
  const reloaded = (await client(p + 'state')).player;
  assert.deepEqual(reloaded.preferences, profile.preferences);
  assert.equal(reloaded.version, profile.version);
});

test('已移除的接口拒绝读取、写入和历史幂等重放', async t => {
  const { origin, suite } = await setup(t);
  const me = browser(origin);
  const { user } = await me('community/register', credentials);
  await me(p + 'profile/save', { preferences: { school: '测试大学' } });
  const body = { text: '历史记录' };
  command(suite.db, user.id, 'old-post', { route: 'domains/square.publish', body }, () => ({ id: 'legacy-post' }));
  for (const route of ['square', 'square/count', 'friends', 'social/profile', 'social/comments', 'social/reports'])
    await me(p + route, undefined, { status: 404 });
  for (const route of ['domains/square.publish', 'domains/relationship.request', 'domains/shared.create', 'social/review', 'social/site'])
    await me(p + route, body, { key: 'old-post', status: 404 });
  const state = await me(p + 'state');
  assert.equal(state.player.preferences.school, '测试大学');
  for (const key of ['relationships', 'sharedGoals', 'shares']) assert.ok(!Object.hasOwn(state.domains, key));
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM square_posts').get().n, 0);
});

test('Shadow 将记忆与回答偏好送入 Responses，撤销授权后历史也按权限过滤', async t => {
  const { origin } = await setup(t);
  const fixture = await shadowProvider(t);
  const me = browser(origin);
  await me('community/login', {email:'admin@01player.test',password:'example-admin-testing-only'});
  const { id } = await me(p+'providers/save',{name:'Shadow 测试',baseURL:fixture.url+'/v1',protocol:'responses',path:'/responses',models:['shadow-fixture'],apiKey:'fixture-shadow-token'});
  await me(p+'providers/select',{id,model:'shadow-fixture'});
  const config = (await me(p+'state')).config;
  const send = (after,text,options={}) => me(p+'shadow/send',{mode:'model',providerRevision:config.providerRevision,text,after,scopes:[],...options});
  await me(p+'shadow/preferences',{revision:0,patch:{agent:'按时间顺序回答，保留 {{序号}}',memoryEnabled:true,memory:'四月读诗 {{书名}}'}});
  await send(0,'我的记忆',{mode:'local'});
  await send(1,'测试习惯');
  const payload = () => JSON.stringify(fixture.requests.at(-1).body);
  assert.match(payload(), /极致的个人主义/);
  assert.match(payload(), /Shadow 就是用户，用户就是 Shadow/);
  assert.doesNotMatch(payload(), /个人助理|AI 助理|个人回顾助手/);
  assert.match(payload(), /四月读诗 \{\{书名\}\}/);
  assert.match(payload(), /按时间顺序回答，保留 \{\{序号\}\}/);
  assert.match(payload(), /我的记忆/);
  await send(2,'本轮关闭记忆',{useMemory:false});
  assert.doesNotMatch(payload(), /四月读诗|我的记忆|测试习惯/);
  await me(p+'shadow/preferences',{revision:1,patch:{memory:'',memoryEnabled:false,history:false}});
  await send(3,'清空后再次提问');
  assert.doesNotMatch(payload(), /四月读诗|我的记忆|本轮关闭记忆|search_history/);
  assert.match(payload(), /按时间顺序回答/);
  const recent = await me(p+'shadow/history');
  assert.equal(recent.turns[0].answer,'四月读诗 {{书名}}');
});
test('独立会话并发首发、幂等重试和续聊按各自游标提交，详情与引用按账号和会话隔离', async t => {
  const { origin } = await setup(t);
  const me = browser(origin), stranger = browser(origin);
  await me('community/register', credentials);
  await stranger('community/register', { ...credentials, email: 'separate-chat@example.test' });
  const a = randomUUID(), b = randomUUID();
  const { taskSummary: { today, timezone } } = await me(p + 'state');
  const body = (conversationId, after, text) => ({
    conversationId, after, text, mode: 'local', scopes: ['agenda'], allowWrite: true, displayDay: today, displayZone: timezone,
  });
  const send = p + 'shadow/send', key = randomUUID();
  const firstA = body(a, 0, '新建今天待办：准备答辩');
  const [ra, rb] = await Promise.all([
    me(send, firstA, { key }), me(send, body(b, 0, '新建今天待办：打印图纸')),
  ]);
  const ta = ra.turn, tb = rb.turn;
  assert.equal(ta.conversationId, a);
  assert.equal(tb.conversationId, b);
  assert.notEqual(ta.seq, tb.seq);
  const revised = body(a, ta.seq, '改到明天');
  const changed = (await me(send, revised)).turn;
  assert.partialDeepStrictEqual(await me(p + 'shadow/task?id=' + ta.attachments.task.id), ta.attachments.task);
  const accepted = await acceptTask(me, changed);
  assert.equal(accepted.id, ta.attachments.task.id);
  assert.notEqual(accepted.dueDate, ta.attachments.task.dueDate);
  assert.partialDeepStrictEqual(await me(p + 'shadow/task?id=' + tb.attachments.task.id), tb.attachments.task);
  const replay = (await me(send, firstA, { key })).turn;
  assert.equal(replay.seq, ta.seq);
  assert.equal(replay.conversationId, a);
  await me(send, revised, { status: 409 });
  const history = id => p + 'shadow/history?conversationId=' + id;
  assert.deepEqual((await me(history(a))).turns.map(turn => turn.seq), [ta.seq, changed.seq]);
  assert.deepEqual((await me(history(b))).turns.map(turn => turn.seq), [tb.seq]);
  const list = await me(p + 'shadow/conversations');
  assert.deepEqual(list.conversations.map(c => [c.id, c.title, c.lastSeq]), [
    [a, firstA.text, changed.seq], [b, tb.prompt, tb.seq],
  ]);
  assert.equal(list.before, null);
  assert.equal((await me(p + 'state')).domains.tasks.length, 2);
  assert.deepEqual((await stranger(p + 'shadow/conversations')).conversations, []);
  await stranger(history(a), undefined, { status: 404 });
  await me(history(randomUUID()), undefined, { status: 404 });
  await me(p + 'shadow/excerpt?id=' + tb.seq + '&conversationId=' + a, undefined, { status: 404 });
  await stranger(send, firstA, { status: 404 });
  await me(send, { ...body(a, changed.seq, '改到明天'), referenceSeq: tb.seq }, { status: 404 });
  await me(p + 'shadow/accept', { seq: tb.seq, conversationId: a }, { status: 404 });
});

test('Shadow 从明确的语音或文字开始专注，回执、重试与手动计时使用同一记录', async t => {
  const { origin } = await setup(t);
  const client = browser(origin), other = browser(origin);
  const send = p + 'shadow/send';
  const request = {
    conversationId: randomUUID(), after: 0, mode: 'local', scopes: [], useHistory: false, allowWrite: false,
    text: '我想做一个专注，专注二十分钟的一个阅读，阅读的事情',
    voiceSource: { sessionId: randomUUID(), model: 'X-ASR-160ms-punct-int8-2026-06-05/sherpa-onnx-2.0.3' },
  };
  await client(send, request, { status: 401 });
  await client('community/register', credentials);
  await other('community/register', { ...credentials, email: 'separate-focus@01player.test' });
  await client(p + 'shadow/preferences', { revision: 0, patch: { history: false } });
  const key = randomUUID();
  const { turn } = await client(send, request, { key });
  const { focus, traceId } = turn.attachments;
  assert.ok(focus.id && traceId);
  assert.deepEqual({ title: focus.title, minutes: focus.minutes }, { title: '阅读', minutes: 20 });
  assert.equal(turn.answer, '已开始「阅读」，专注 20 分钟。');
  assert.deepEqual(turn.attachments.voiceSource, request.voiceSource);
  const { active } = (await client(p + 'state')).focus;
  assert.equal(active.id, focus.id);
  assert.equal(active.endsAt - active.startedAt, 20 * 60000);
  assert.equal((await other(p + 'state')).focus.active, null);
  const history = p + 'shadow/history?conversationId=' + request.conversationId;
  assert.deepEqual((await client(history)).turns, [turn]);
  await other(history, undefined, { status: 404 });
  const replay = await client(send, request, { key });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.turn, turn);

  const typed = { conversationId: request.conversationId, after: turn.seq, mode: 'model', scopes: [],
    text: '可以帮我开一个２５分钟的阅读专注吗？' };
  const conflict = await client(send, typed, { status: 409 });
  assert.match(conflict.error, /已有一场专注/);
  assert.deepEqual((await client(history)).turns, [turn]);
  await client(p + 'personal/focus.stop', { id: focus.id });
  const second = await client(send, typed);
  assert.equal(second.turn.attachments.focus.minutes, 25);
  assert.equal(second.turn.attachments.focus.title, '阅读');
  assert.equal((await client(p + 'state')).focus.latest.id, focus.id);
});

test('Shadow 普通询问、延后或含糊的专注表达不会新建计时', async t => {
  const { origin } = await setup(t);
  const client = browser(origin);
  await client('community/register', credentials);
  const conversationId = randomUUID();
  for (const text of ['什么是专注20分钟？', '专注20分钟？', '别给我开一个专注20分钟阅读',
    '专注20分钟别保存', '开始专注二十分钟读书先别计时', '帮我专注二十分钟阅读，明天开始',
    '帮我专注20分钟读书9点开始', '专注二十分钟还是三十分钟', '专注2.5分钟阅读', '专注大约20分钟阅读']) {
    const failure = await client(p + 'shadow/send', { conversationId, after: 0, scopes: [], text }, { status: 409 });
    assert.equal(failure.reason, 'model_required', text);
  }
  const error = await client(p + 'shadow/send', { conversationId, after: 0, scopes: [],
    text: '帮我专注0分钟阅读' }, { status: 400 });
  assert.match(error.error, /1 至 1440/);
  assert.equal((await client(p + 'state')).focus.active, null);
});

test('模型只接续同一对话的授权历史，默认不回放本地输入，显式授权后的历史工具也不跨组', async t => {
  const { origin } = await setup(t);
  const fixture = await shadowProvider(t);
  const me = browser(origin);
  await me('community/login', { email: 'admin@01player.test', password: 'example-admin-testing-only' });
  const { id } = await me(p + 'providers/save', { name: '隔离测试', baseURL: fixture.url + '/v1',
    protocol: 'responses', path: '/responses', models: ['shadow-fixture'], apiKey: 'fixture-shadow-token' });
  await me(p + 'providers/select', { id, model: 'shadow-fixture' });
  const { config } = await me(p + 'state');
  const a = randomUUID(), b = randomUUID();
  async function send(conversationId, after, text, options = {}) {
    return (await me(p + 'shadow/send', { conversationId, after, text, mode: 'model',
      providerRevision: config.providerRevision, scopes: [], ...options })).turn;
  }
  const first = await send(a, 0, '分组暗号甲山茶');
  const second = await send(b, 0, '分组暗号乙白桦');
  const payload = () => JSON.stringify(fixture.requests.at(-1).body.input);
  assert.doesNotMatch(payload(), /甲山茶/);
  const local = await send(a, first.seq, '查找笔记：分组暗号私下的杉木', { mode: 'local' });
  const follow = await send(a, local.seq, '接着刚才的话题说');
  assert.match(payload(), /甲山茶/);
  assert.doesNotMatch(payload(), /乙白桦|私下的杉木/);
  const off = await send(a, follow.seq, '这一轮只看本句', { useHistory: false });
  assert.doesNotMatch(payload(), /甲山茶|乙白桦|私下的杉木|接着刚才/);
  const found = await send(a, off.seq, '查找本聊天中的约定', { useHistory: true });
  assert.match(found.answer, /甲山茶/);
  assert.doesNotMatch(found.answer, /乙白桦/);
  assert.ok(found.attachments.sources.some(source => source.kind === 'turn' && source.id === String(first.seq)));
  const bNext = await send(b, second.seq, '记得我的暗号吗');
  assert.equal(bNext.conversationId, b);
  assert.match(payload(), /乙白桦/);
  assert.doesNotMatch(payload(), /甲山茶|私下的杉木/);
});
test('在途对话关闭记忆后，不再向模型投递工具结果或历史', async t => {
  const { origin } = await setup(t);
  const me = browser(origin);
  await me('community/login', { email:'admin@01player.test', password:'example-admin-testing-only' });
  const arrived = Promise.withResolvers(), resume = Promise.withResolvers();
  let requests = 0;
  const baseURL = await serve(t, async (_req, res) => {
    requests++;
    arrived.resolve();
    await resume.promise;
    res.writeHead(200, {'content-type':'application/json'});
    res.end(JSON.stringify({choices:[{message:requests === 1
      ? {role:'assistant', tool_calls:[{id:'agenda', type:'function', function:{name:'read_agenda', arguments:'{}'}}]}
      : {role:'assistant', content:'OK'}}]}));
  });
  await me(p+'providers/save', {name:'测试', baseURL, protocol:'chat', models:['test']});
  await me(p+'shadow/preferences',{revision:0, patch:{memoryEnabled:true, memory:'私人的资料'}});
  const {config} = await me(p+'state');
  const result = me(p+'shadow/send', {mode:'model', providerRevision:config.providerRevision,
    after:0, text:'查课表', scopes:['agenda']}, {status:409});
  try {
    await Promise.race([arrived.promise, result.then(() => assert.fail('首轮模型请求未到达'))]);
    await me(p+'shadow/preferences', {revision:1, patch:{memoryEnabled:false}});
  } finally { resume.resolve(); }
  await result;
  assert.equal(requests, 1);
  assert.deepEqual((await me(p+'shadow/history')).turns, []);
});

test('修改最近待办只读取本轮仍有权引用的历史', async t => {
  const {origin} = await setup(t);
  const me = browser(origin);
  await me('community/register', credentials);
  const send = (after, text, scopes) =>
    me(p+'shadow/send', {after, text, mode:'local', scopes, allowWrite:true});
  const {turn: original} = await send(0, '新建待办：整理笔记摘录', ['agenda', 'knowledge']);
  const restricted = await send(1, '改到明天', ['agenda']);
  assert.equal(restricted.turn.attachments.task, undefined);
  assert.doesNotMatch(restricted.turn.answer, /笔记摘录/);
  const allowed = await send(2, '改到明天', ['agenda','knowledge']);
  assert.partialDeepStrictEqual(await me(p + 'shadow/task?id=' + original.attachments.task.id), original.attachments.task);
  const changed = await acceptTask(me, allowed.turn);
  assert.equal(changed.id, original.attachments.task.id);
  assert.notEqual(changed.dueDate, original.attachments.task.dueDate);
});

test('模型误选已有待办和日期时，明确的新建指令仍创建玩家指定的待办', async t => {
  const { origin } = await setup(t);
  const me = browser(origin), admin = browser(origin), fixture = await shadowProvider(t);
  await me('community/register', credentials);
  await admin('community/login', { email: 'admin@01player.test', password: 'example-admin-testing-only' });
  const { id } = await admin(p + 'providers/save', { name: '本轮测试', baseURL: fixture.url + '/v1',
    protocol: 'chat', models: ['shadow-fixture'], apiKey: 'fixture-shadow-token' });
  await admin(p + 'providers/select', { id, model: 'shadow-fixture' });
  const goal = await me(p + 'domains/goal.save', { title: '课程项目' });
  const old = await me(p + 'domains/task.save', { title: '旧待办', dueDate: '2001-01-01' });
  const oldTask = await me(p + 'shadow/task?id=' + old.id);
  const state = await me(p + 'state');
  const { turn } = await me(p + 'shadow/send', { mode: 'model', providerRevision: state.config.providerRevision,
    text: '新建今天待办：准备明天答辩', after: 0, scopes: ['agenda'], allowWrite: true });
  const task = turn.attachments.task;
  assert.equal(fixture.requests.length, 2);
  assert.notEqual(task.id, old.id);
  assert.equal(task.title, '准备明天答辩');
  assert.equal(task.dueDate, new Intl.DateTimeFormat('en-CA', { timeZone: state.player.timezone }).format(new Date()));
  assert.equal(task.goalId, goal.id);
  // The model picks the oldest due task from read_agenda. The player selected the newly created one.
  const moved = await me(p + 'shadow/send', { mode: 'model', providerRevision: state.config.providerRevision,
    text: '改到明天', after: 1, referenceSeq: 1, scopes: ['agenda'], allowWrite: true });
  assert.partialDeepStrictEqual(await me(p + 'shadow/task?id=' + task.id), task);
  const confirmed = await acceptTask(me, moved.turn);
  assert.equal(confirmed.id, task.id);
  assert.equal(confirmed.dueDate,
    new Date(Date.parse(task.dueDate) + 86400000).toISOString().slice(0, 10));
  assert.deepEqual(await me(p + 'shadow/task?id=' + old.id), oldTask);
});

test('模型模式处理口述时保留确切时间要求，隐含意图只返回可确认草稿', async t => {
  const {origin,suite} = await setup(t);
  const me = browser(origin), fixture = await shadowProvider(t);
  await me('community/login', { email:'admin@01player.test', password:'example-admin-testing-only' });
  const {id} = await me(p + 'providers/save', {name:'语音待办测试', baseURL:fixture.url + '/v1',
    protocol:'chat', models:['shadow-fixture'], apiKey:'fixture-shadow-token'});
  await me(p + 'providers/select', {id, model:'shadow-fixture'});
  const state = await me(p + 'state');
  const common = { mode:'model', providerRevision:state.config.providerRevision, after:0, scopes:['agenda'], allowWrite:true,
    displayDay:state.taskSummary.today, displayZone:state.player.timezone };
  const tomorrow = new Date(Date.parse(common.displayDay) + 86400000).toISOString().slice(0,10);
  const send = async text => (await me(p + 'shadow/send', {...common,text,conversationId:randomUUID()})).turn;
  const first = await send('帮我记个待办，明天下午三点前把方案发给小林');
  assert.equal(first.attachments.task.title,'下午三点前把方案发给小林');
  assert.equal(first.attachments.task.dueDate,tomorrow);
  assert.match(first.answer,/不会触发定时提醒/u);
  assert.equal(fixture.requests.length, 1);
  assert.deepEqual(fixture.requests[0].body.tools.map(tool => tool.function.name), ['prepare_task']);
  const clarification = await send('帮我记个待办，明天把那个交给他');
  assert.equal(clarification.attachments.task, undefined);
  assert.match(clarification.answer,/核对|确认/);
  const hint = await send('明天记得交材料');
  assert.equal(hint.attachments.task.title,'交材料');
  assert.equal(hint.attachments.task.dueDate,tomorrow);
  assert.equal(hint.attachments.proposal,undefined);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,2);
  assert.ok(fixture.requests.some(r => r.body.tools?.some(t => t.function?.name === 'prepare_task')));
  const before = fixture.requests.length;
  const continuation = await me(p + 'shadow/send', {...common, conversationId:first.conversationId, after:first.seq,
    text:'帮我记个待办，明天交建筑图纸', scopes:['agenda','knowledge']});
  assert.equal(continuation.turn.attachments.task.title,'交建筑图纸');
  assert.equal(fixture.requests.length,before+1);
  assert.doesNotMatch(JSON.stringify(fixture.requests.at(-1).body),/方案发给小林/);
});

test('普通模型对话按需检索公开网页，仅转发当前玩家消息的检索词', async t => {
  const { origin } = await setup(t);
  const fixture = await shadowProvider(t), client = browser(origin);
  const calls = [];
  const fetchRequest = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (new URL(typeof input === 'string' || input instanceof URL ? input : input.url).hostname !== 'mcp.exa.ai')
      return fetchRequest(input, options);
    const message = JSON.parse(options.body);
    if (message.method === 'notifications/initialized') return new Response(null, { status: 202 });
    let result;
    if (message.method === 'initialize') result = { protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} }, serverInfo: { name: 'exa-fixture', version: '1' } };
    if (message.method === 'tools/list') result = { tools: [{ name: 'web_search_exa', inputSchema: { type: 'object' } }] };
    if (message.method === 'tools/call') {
      calls.push(message.params);
      result = { content: [{ type: 'text', text: 'Title: Node.js Releases\nURL: https://nodejs.org/en/about/previous-releases\nText: 测试版 LTS 证据。' }] };
    }
    assert.ok(result, message.method);
    return Response.json({ jsonrpc: '2.0', id: message.id, result });
  });
  await client('community/login', { email:'admin@01player.test', password:'example-admin-testing-only' });
  const { id } = await client(p + 'providers/save', { name:'公开检索模型', baseURL:fixture.url + '/v1',
    protocol:'responses', path:'/responses', models:['shadow-fixture'], apiKey:'fixture-shadow-token' });
  await client(p + 'providers/select', { id, model:'shadow-fixture' });
  const { config } = await client(p + 'state');
  const send = (text, fields = {}) => client(p + 'shadow/send', {
    conversationId: randomUUID(), after: 0, scopes: ['agenda'], providerRevision: config.providerRevision, text, ...fields,
  });
  const { turn } = await send('我的问题是：\nNode.js 最新 LTS 是什么？');
  assert.equal(turn.answer, '测试版 LTS 证据。');
  assert.equal(turn.attachments.sources[0].id, 'https://nodejs.org/en/about/previous-releases');
  assert.deepEqual(calls, [{ name: 'web_search_exa', arguments: { query: 'Node.js 最新 LTS', numResults: 4 } }]);
  const history = await client(p + 'shadow/history?conversationId=' + turn.conversationId);
  assert.deepEqual(history.turns[0].attachments.sources, turn.attachments.sources);

  const ordinary = await send('用一句话说明光的折射');
  assert.equal(ordinary.turn.answer, '普通回答。');
  assert.ok(fixture.requests.at(-1).body.tools.some(tool => tool.name === 'web_search'));
  assert.deepEqual(ordinary.turn.attachments.sources, []);
  assert.equal((await send('请查浏览器最新 TLS 标准')).turn.answer, '未核验到公开来源。');
  await send('我的飞书参考资料需要查找', { feishuExcerpt: true });
  assert.ok(!fixture.requests.at(-1).body.tools.some(tool => tool.name === 'web_search'));
  assert.equal(calls.length, 1);
  await client(p + 'shadow/network', { service:'web', query:'Node.js 最新 LTS' }, { status: 400 });
});

test('旧设置兼容，明确的主线查询只按本轮资料权限读取', async t => {
  const { origin, suite } = await setup(t);
  const me = browser(origin);
  const { user } = await me('community/register', credentials);
  await me(p + 'domains/goal.save', { title: '校园踏勘', nextStep: '整理地形', criteria: '完成三张图' });
  suite.db.prepare('INSERT INTO shadow_preferences VALUES(?,?,?)').run(user.id, 1, JSON.stringify({ thinking: 'deep', sendKey: 'modifier' }));
  const settings = (await me(p + 'state')).shadow;
  assert.equal(settings.sendKey, 'modifier');
  assert.ok(!Object.hasOwn(settings, 'thinking'));
  await me(p + 'shadow/preferences', { revision: 1, patch: { thinking: 'deep' } }, { status: 400 });
  const send = (after, scopes) => me(p + 'shadow/send', { text: '我的主线', mode: 'local', after, scopes, thinking: 'deep' });
  const visible = await send(0, ['agenda']);
  assert.match(visible.turn.answer, /校园踏勘/);
  assert.doesNotMatch(visible.turn.answer, /完成三张图/);
  assert.ok(!Object.hasOwn(visible.turn.attachments, 'thinking'));
  const closed = await send(1, []);
  assert.doesNotMatch(closed.turn.answer, /校园踏勘|完成三张图/);
});

test('本地快速查课表区分完整日期、今天剩余课程和下一节尚未开始的课', async t => {
  t.mock.timers.enable({ apis:['Date'], now:Date.parse('2024-09-02T10:20:00+08:00') });
  const { origin } = await setup(t);
  const me = browser(origin);
  await me('community/register', credentials);
  for (const [title, day, hour] of [
    ['制图', '01', '15'], ['速写', '02', '08'], ['建筑史', '02', '10'], ['材料', '02', '14'], ['体育', '03', '10'],
  ]) {
    const start = '2024-09-' + day + 'T' + hour;
    await me(p+'domains/course.save', { title, location:'东楼', important: Number(title === '建筑史'), startsAt:start+':00:00+08:00', endsAt:start+':50:00+08:00' });
  }
  let after = 0;
  const ask = async text => (await me(p+'shadow/send', {after:after++, text, mode:'local', scopes:['agenda']})).turn.answer;
  const wholeDay = await ask('查 2024-09-02 的课表');
  assert.deepEqual(wholeDay.split('\n\n'), [
    '2024-09-02 · 课表',
    '08:00–08:50  速写\n东楼',
    '10:00–10:50  建筑史\n东楼 · 重要课程',
    '14:00–14:50  材料\n东楼',
  ]);
  const yesterday = await ask('昨天的课表');
  assert.match(yesterday, /2024-09-01[\s\S]*制图/);
  assert.doesNotMatch(yesterday, /速写|体育/);
  const remaining = await ask('今天还有什么课');
  assert.match(remaining, /建筑史[\s\S]*材料/);
  assert.doesNotMatch(remaining, /速写|体育/);
  const next = await ask('下一节课是什么');
  assert.match(next, /材料/);
  assert.doesNotMatch(next, /建筑史|速写|体育/);
  t.mock.timers.setTime(Date.parse('2024-09-02T18:00:00+08:00'));
  assert.match(await ask('今天还有什么课'), /没有后续课程/);
  assert.match(await ask('下节课'), /体育/);
  t.mock.timers.setTime(Date.parse('2024-09-03T01:00:00+08:00'));
  assert.match(await ask('昨天的课表'), /速写[\s\S]*建筑史[\s\S]*材料/);
  await me(p+'domains/course.save', { title:'夜间写生', startsAt:'2024-09-02T15:40:00Z', endsAt:'2024-09-02T16:25:00Z' });
  assert.match(await ask('昨天的课表'), /23:40–2024-09-03 00:25  夜间写生$/);
  assert.match(await ask('今天的课表'), /2024-09-02 23:40–00:25  夜间写生\n\n/);
});
test('DSH 达到调用上限时仍能用已取得的资料回答', async t => {
  const { origin } = await setup(t);
  const fixture = await shadowProvider(t);
  const me = browser(origin);
  await me('community/login', {email:'admin@01player.test',password:'example-admin-testing-only'});
  const { id } = await me(p + 'providers/save', {
    name:'测试', baseURL:fixture.url + '/v1', protocol:'responses', path:'/responses',
    models:['shadow-fixture'], apiKey:'fixture-shadow-token'
  });
  await me(p + 'providers/select', {id, model:'shadow-fixture'});
  const { config } = await me(p + 'state');
  const run = (after, thinking) => me(p + 'shadow/send', {
    mode:'model', providerRevision:config.providerRevision, text:'核对多条日程',
    scopes:['agenda'], useHistory:false, after, thinking
  });
  assert.match((await run(0, 'quick')).turn.answer, /4 次/);
  assert.match((await run(1, 'deep')).turn.answer, /4 次/);
  for (const { body } of fixture.requests)
    assert.ok((body.tools || []).every(t => ['read_agenda', 'prepare_task', 'load_skill', 'web_search'].includes(t.name)));
});
const credentials = {
  name: '移动端验收',
  email: 'mobile@01player.test',
  password: 'testing-player-password',
};
const log = { kind: 'workout', title: '背部训练', localDate: '2026-11-22', period: 'afternoon' };
test('同一官网身份在两台设备登录，重复写入、跨账号、退出、合并和备份恢复', async (t) => {
  const { suite, origin, root } = await setup(t);
  const phone = browser(origin),
    laptop = browser(origin),
    other = browser(origin);
  await phone(p + 'state', undefined, { status: 401 });
  const { user } = await phone('community/register', credentials);
  await laptop('community/login', credentials);
  assert.equal(
    (await phone(p + 'state', undefined, { zone: 'Africa/Lagos' })).player.timezone,
    'Africa/Lagos',
  );
  assert.equal(suite.db.prepare('SELECT count(*) n FROM players').get().n, 0);
  const key = randomUUID();
  const [a, b] = await Promise.all([
    phone(p + 'health/log', log, { key }),
    laptop(p + 'health/log', log, { key }),
  ]);
  assert.equal(a.id, b.id);
  await phone(p + 'health/log', { ...log, title: '不同内容' }, { key, status: 409 });
  await phone(p + 'health/log', log, { originHeader: 'https://elsewhere.test', status: 403 });
  assert.equal((await laptop(p + 'state')).health.records.length, 1);
  await other('community/register', { ...credentials, email: 'other@01player.test' });
  await other(p + 'citations/activity:' + a.id, undefined, { status: 404 });
  await other(p + 'health/update', { id: a.id, version: 1, title: '改写' }, { status: 404 });
  const preview = await laptop(p + 'health/preview', { csv });
  assert.ok(preview);
  // An ambiguous handwritten workout may require an explicit confirmation.
  const imported = await laptop(p + 'health/import', { csv });
  assert.ok(imported);
  let records = (await phone(p + 'state')).health.records;
  if (records.length === 2) {
    const extra = records.find((r) => r.id !== a.id),
      keep = records.find((r) => r.id === a.id);
    await phone(p + 'health/merge', {
      keepId: a.id,
      mergeId: extra.id,
      keepVersion: keep.version,
      mergeVersion: extra.version,
    });
  }
  await Promise.all([laptop(p + 'health/import', { csv }), phone(p + 'health/import', { csv })]);
  records = (await laptop(p + 'state')).health.records;
  assert.equal(records.length, 1);
  assert.equal(records[0].durationMinutes, 45);
  const answer = await phone(p + 'ai/analyze', {
    kind: 'week',
    from: '2026-11-16',
    to: '2026-11-22',
    categories: ['health'],
  });
  assert.equal(answer.coverage.workouts, 1);
  assert.equal(answer.coverage.minutes, 45);
  assert.ok((await phone(p + 'export')).records.workout_sets.length >= 2);
  await phone('community/logout', {});
  await phone(p + 'state', undefined, { status: 401 });
  const editor = browser(origin);
  const { COMMUNITY_ADMIN_EMAIL: email, COMMUNITY_ADMIN_PASSWORD: password } = envFor(root);
  await editor('community/login', { email, password });
  await editor('community/staff/events', {
    id: 'backup-workshop', name: '备份验收活动', description: '报名回执恢复演练', date: '长期开放',
  });
  await editor('community/staff/events/backup-workshop/publish', {});
  const receipt = await phone('community/events/backup-workshop/registrations', {
    name: '回执验收', contact: 'receipt@example.test', idempotencyKey: randomUUID(),
  });
  const { receiptToken, ...createdReceipt } = receipt;
  assert.ok(receiptToken);
  const ticketQuery = { id: receipt.id, receiptToken };
  const beforeBackup = await phone('community/registration-status', ticketQuery);
  assert.deepEqual(beforeBackup, { ...createdReceipt, name: '回执验收' });
  const backup = snapshot(suite.paths, suite.db);
  const dest = join(root, 'restored');
  restore(backup, dest);
  assert.throws(() => restore(backup, dest), /存在/);
  const recovered = createSuite({ env: envFor(dest) });
  t.after(() => recovered.close());
  const recoveredOrigin = await serve(t, (req, res) => recovered.handle(req, res));
  const same = browser(recoveredOrigin);
  assert.deepEqual(await same('community/registration-status', ticketQuery), beforeBackup);
  assert.equal((await same('community/login', credentials)).user.id, user.id);
  assert.equal((await same(p + 'state')).health.records[0].durationMinutes, 45);
  assert.equal(recovered.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  writeFileSync(join(backup, 'keys.bin'), 'broken');
  assert.throws(() => restore(backup, join(root, 'damaged')), /校验/);
});

test('新账号预览、取消和失败操作不会建档，首笔有效业务按设备时区原子保存', async (t) => {
  const { suite, origin } = await setup(t);
  const me = browser(origin);
  const { user } = await me('community/register', credentials);
  const selected = { zone: 'America/Los_Angeles' };
  const calendar = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:fall',
    'SUMMARY:傍晚课程',
    'DTSTART:20261122T180000',
    'DTEND:20261122T190000',
    'RRULE:FREQ=DAILY;COUNT=61',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  await me(
    p + 'health/log',
    { kind: 'workout', durationMinutes: -10, title: '误填' },
    { ...selected, status: 400 },
  );
  await me(p + 'health/preview', { csv: 'invalid' }, { ...selected, status: 400 });
  await me(p + 'connections/connect', { apiKey: '' }, { ...selected, status: 400 });
  const all = await me(p + 'domains/course-preview', { ics: calendar }, selected);
  assert.equal(all.rows[0].startsAt, '2026-11-23T02:00:00.000Z');
  assert.equal(all.count, 61);
  assert.equal(all.nextOffset, 50);
  const next = await me(
    p + 'domains/course-preview',
    { ics: calendar, offset: all.nextOffset },
    selected,
  );
  assert.equal(next.nextOffset, null);
  assert.equal(new Set([...all.rows, ...next.rows].map((entry) => entry.startsAt)).size, 61);
  const workouts = await me(p + 'health/preview', { csv }, selected);
  assert.equal(workouts.workouts.length, 1);
  assert.equal((await me(p + 'state')).player.persisted, false);
  assert.equal(
    suite.db.prepare('SELECT count(*) n FROM command_receipts WHERE owner_id=?').get(user.id).n,
    0,
  );
  const first = await me(p + 'health/import', { csv }, { ...selected, key: 'first-real-command' });
  assert.equal(first.created, 1);
  const second = await me(p + 'health/import', { csv }, { ...selected, key: 'first-real-command' });
  assert.equal(second.replayed, true);
  const state = await me(p + 'state');
  assert.equal(state.player.timezone, selected.zone);
  assert.equal(state.health.records.length, 1);
  assert.equal(state.health.records[0].startedAt, '2026-11-22T23:00:00.000Z');
});

test('模型的结构化输出、授权范围、外部失败与撤回引用', async (t) => {
  const { origin } = await setup(t);
  let payloads = [],
    bad = false,
    unavailable = false;
  const endpoint = await serve(t, async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    payloads.push(body);
    if (unavailable) {
      res.writeHead(503);
      res.end();
      return;
    }
    const prompt = body.messages.at(-1).content;
    let id = 'sample';
    try {
      id = JSON.parse(prompt).evidence[0].id;
    } catch {}
    const content = body.response_format
      ? JSON.stringify({
          summary: '已根据选中的训练生成。',
          citations: [bad ? 'activity:someone-else' : id],
        })
      : 'OK';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chat-test',
        object: 'chat.completion',
        created: 1,
        model: 'fixture',
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );
  });
  const admin = browser(origin),
    player = browser(origin);
  await admin('community/login', {
    email: 'admin@01player.test',
    password: 'example-admin-testing-only',
  });
  await player('community/register', credentials);
  const config = { baseURL: endpoint + '/v1', model: 'fixture', apiKey: 'server-only-fixture' };
  await player(p + 'ai/config', config, { status: 403 });
  await admin(p + 'ai/config', config);
  assert.ok((await admin(p + 'ai/test', { kind: 'connection' })).ok);
  assert.ok((await admin(p + 'ai/test', { kind: 'structured' })).ok);
  const rec = await player(p + 'health/log', log);
  await player(p + 'health/log', {
    kind: 'journal',
    title: '绝密日记验证码',
    localDate: log.localDate,
  });
  const body = { kind: 'week', from: '2026-11-20', to: '2026-11-22', categories: ['health'] };
  const before = payloads.length;
  assert.equal((await player(p + 'ai/analyze', body)).mode, 'local');
  assert.equal(payloads.length, before);
  const out = await player(p + 'ai/analyze', { ...body, consent: true });
  assert.equal(out.mode, 'model');
  assert.equal(out.citations[0].id, 'activity:' + rec.id);
  assert.ok(!JSON.stringify(payloads).includes('绝密日记验证码'));
  assert.ok(!JSON.stringify(await admin(p + 'state')).includes(config.apiKey));
  assert.ok(!JSON.stringify(await player(p + 'export')).includes(config.apiKey));
  bad = true;
  assert.equal((await player(p + 'ai/analyze', { ...body, consent: true })).mode, 'local');
  unavailable = true;
  assert.equal((await player(p + 'ai/analyze', { ...body, consent: true })).mode, 'local');
  await player(p + 'health/delete', { id: rec.id, version: rec.version || 1 });
  await player(p + 'citations/activity:' + rec.id, undefined, { status: 404 });
});

test('四轮模型对话在途时可查本地课表，模型与两种联网命令仍须取得名额', { timeout: 15000 }, async t => {
  const { origin, suite } = await setup(t);
  const arrived = Promise.withResolvers(), resume = Promise.withResolvers();
  t.signal.addEventListener('abort', () => resume.resolve(), { once: true });
  let modelCalls = 0;
  const baseURL = await serve(t, async (_req, res) => {
    if (++modelCalls === 4) arrived.resolve();
    await resume.promise;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '已收到' } }] }));
  });
  const localFetch = fetch;
  t.mock.method(globalThis, 'fetch', (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.ok(url.origin === origin || url.origin === baseURL, '此测试仅使用本机的玩家和模型服务');
    return localFetch(input, options);
  });
  const admin = browser(origin);
  await admin('community/login', { email: 'admin@01player.test', password: 'example-admin-testing-only' });
  await admin(p + 'providers/save', { name: '本机模拟模型', baseURL, protocol: 'chat', models: ['fixture'] });
  const players = [];
  for (let i = 0; i < 6; i++) {
    const request = browser(origin);
    await request('community/register', { name: '玩家' + i, email: 'capacity-' + i + '@example.test', password: randomUUID() });
    players.push(request);
  }
  const archive = players[4], next = players[5];
  await next(p + 'shadow/preferences', { revision: 0, patch: { docsMcp: true } });
  await archive(p + 'domains/course.save', { title: '模拟景观课', location: '临时教室',
    startsAt: '2026-11-23T09:00:00+08:00', endsAt: '2026-11-23T09:50:00+08:00' });
  const { config } = await next(p + 'state');
  const modelTurn = { mode: 'model', after: 0, text: '你好', scopes: [], providerRevision: config.providerRevision };
  const localTurn = { mode: 'local', after: 0, text: '查 2026-11-23 的课表', scopes: ['agenda'] };
  const send = p + 'shadow/send', localKey = randomUUID(), modelKey = randomUUID();
  const waiting = players.slice(0, 4).map(request => request(send, modelTurn));
  try {
    await Promise.race([arrived.promise, ...waiting.map(turn => turn.then(() => assert.fail('模型过早返回')))]);
    assert.equal(suite.traffic.snapshot().heavy, 4);
    const { turn } = await archive(send, localTurn, { key: localKey });
    assert.match(turn.answer, /09:00–09:50  模拟景观课\n临时教室/);
    assert.deepEqual((await archive(send, localTurn, { key: localKey })).turn, turn);
    assert.equal((await archive(p + 'shadow/history')).turns.length, 1);
    const full = { status: 503, retryAfter: '1', accept: 'application/x-ndjson' };
    await next(send, modelTurn, { ...full, key: modelKey });
    await next(send, { ...localTurn, text: '微软文档：课程' }, full);
    await next(send, { ...modelTurn, text: '当前课程的公开资料有哪些？' }, full);
    assert.equal(suite.traffic.snapshot().heavy, 4);
    assert.equal(modelCalls, 4);
  } finally {
    resume.resolve();
    await Promise.allSettled(waiting);
  }
  for (const { turn } of await Promise.all(waiting)) assert.equal(turn.answer, '已收到');
  await suite.traffic.whenIdle();
  assert.equal(suite.traffic.snapshot().heavy, 0);
  const retry = await next(send, modelTurn, { key: modelKey });
  assert.equal(retry.turn.answer, '已收到');
  assert.equal(retry.turn.seq, 1);
  const replay = await next(send, modelTurn, { key: modelKey });
  assert.deepEqual(replay.turn, retry.turn);
  assert.equal(replay.replayed, true);
  assert.equal(modelCalls, 5);
});

test('Hevy 实际读取路径的契约：真实密钥位置、增量游标、中断重试、断开', async (t) => {
  let broken = false,
    failCount = false,
    events = [];
  const authorized = [];
  const workout = {
    id: 'remote-workout',
    title: '背部训练',
    start_time: '2026-11-22T07:00:00Z',
    end_time: '2026-11-22T07:45:00Z',
    exercises: [
      { index: 0, title: '划船', sets: [{ index: 0, type: 'normal', weight_kg: 25, reps: 12 }] },
    ],
  };
  const server = async (url, options) => {
    assert.equal(options.method, 'GET');
    authorized.push(options.headers['api-key']);
    assert.equal(url.hostname, 'api.hevyapp.com');
    if (url.pathname.endsWith('/info')) return Response.json({ data: { id: 'hevy-user' } });
    if (url.pathname.endsWith('/count')) return Response.json({ workout_count: failCount ? 2 : 1 });
    if (url.pathname.endsWith('/events')) {
      if (broken) return new Response('', { status: 503 });
      return Response.json({ page: 1, page_count: 1, events });
    }
    return Response.json({ page: 1, page_count: 1, workouts: [workout] });
  };
  const { origin, suite } = await setup(t, server),
    player = browser(origin);
  await player('community/register', credentials);
  const secret = 'private-hevy-fixture-key';
  await player(p + 'connections/connect', { apiKey: secret });
  assert.ok(!suite.db.prepare('SELECT secret FROM hevy_connections').get().secret.includes(secret));
  failCount = true;
  await player(p + 'connections/sync', {}, { status: 409 });
  assert.equal((await player(p + 'state')).config.hevyLastSync, null);
  failCount = false;
  await player(p + 'connections/sync', {});
  const state = await player(p + 'state');
  assert.equal(state.health.records.length, 1);
  assert.ok(state.config.hevyLastSync);
  broken = true;
  await player(p + 'connections/sync', {}, { status: 502 });
  assert.equal((await player(p + 'state')).config.hevyLastSync, state.config.hevyLastSync);
  broken = false;
  events = [{ type: 'deleted', id: workout.id, deleted_at: new Date().toISOString() }];
  await player(p + 'connections/sync', {});
  assert.equal((await player(p + 'state')).health.records.length, 0);
  await player(p + 'connections/disconnect', {});
  assert.ok(!(await player(p + 'state')).config.hevyConnected);
  assert.ok(authorized.every((k) => k === secret));
});

test('七类分析和个人导出使用同一套正式表与授权', async (t) => {
  const { origin } = await setup(t),
    user = browser(origin);
  await user('community/register', credentials);
  await user(p + 'domains/practice.add', {
    title: '测试自己的记忆',
    evidence: '能独立完成',
    feedback: 'good',
  });
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  for (const category of [
    'health',
    'campus',
    'growth',
    'reading',
    'learning',
    'journal',
    'reflection',
  ]) {
    const out = await user(p + 'ai/analyze', {
      kind: 'today',
      from: day,
      to: day,
      categories: [category],
    });
    if (category === 'learning') {
      assert.ok(out.citations.some((r) => r.id.startsWith('practices:')));
      for (const ref of out.citations) assert.ok((await user(p + 'citations/' + ref.id)).label);
    }
  }
  assert.ok('health_observations' in (await user(p + 'export')).records);
});

test('成就与状态事件仅属本人；自动解锁与旧成就保留在个人导出', async (t) => {
  const { suite, origin } = await setup(t);
  const me = browser(origin),
    other = browser(origin),
    anonymous = browser(origin);
  await anonymous(p + 'rewards/pulse', { interactive: false }, { status: 401 });
  const { user } = await me('community/register', credentials);
  await other('community/register', {
    ...credentials,
    email: 'other-rewards@example.test',
    name: '其他玩家',
  });
  assert.equal((await me(p + 'rewards/pulse', { interactive: true })).notice, null);
  assert.equal((await me(p + 'state')).player.persisted, false);
  assert.deepEqual((await me(p + 'state')).domains.achievements, []);
  await me(p + 'domains/journal.add', { title: '课后小记' });
  await other(p + 'profile/save', { timezone: 'Asia/Shanghai', version: 0 });
  suite.db
    .prepare(
      "INSERT INTO achievements(id,owner_id,title,trigger,threshold,created_at) VALUES('custom',?,?,'manual',1,?)",
    )
    .run(user.id, '早期自定义的私人内容', new Date().toISOString());
  const stats = await me(p + 'state');
  assert.ok(stats.domains.achievements.some(item => item.unlocked));
  const achievement = (await me(p + 'rewards/pulse', { interactive:false })).notice;
  assert.equal(achievement.kind, 'achievement');
  await other(p + 'rewards/ack', { id:achievement.id }, { status:404 });
  await me(p + 'rewards/ack', { id:achievement.id });
  suite.db.prepare("INSERT INTO reward_unlocks(owner_id,achievement_id,unlocked_at,notify) VALUES(?,'keyring',?,1)")
    .run(user.id, '2020-01-01T00:00:00Z');
  await me(p + 'health/log', {kind:'health', title:'自评', details:{life:15}});
  await me(p + 'domains/achievement.define', { title: '试试' }, { status: 410 });
  await me(p + 'domains/achievement.claim', { id: 'custom' }, { status: 410 });
  await me(p + 'rewards/pulse', { interactive: 'yes' }, { status: 400 });
  await me(
    p + 'rewards/pulse',
    { interactive: false },
    { originHeader: 'https://elsewhere.test', status: 403 },
  );
  const [a, b] = await Promise.all([
    me(p + 'rewards/pulse', { interactive: false }, { key: 'a' }),
    me(p + 'rewards/pulse', { interactive: false }, { key: 'b' }),
  ]);
  const [delivery] = [a.notice, b.notice].filter(Boolean);
  assert.equal([a.notice, b.notice].filter(Boolean).length, 1);
  assert.equal(delivery.kind, 'chapter');
  await other(p + 'rewards/ack', { id: delivery.id }, { status: 404 });
  await me(p + 'rewards/ack', { id: delivery.id }, { key: 'ack' });
  await me(p + 'rewards/ack', { id: delivery.id }, { key: 'ack' });
  assert.equal((await me(p + 'rewards/pulse', { interactive: false })).notice, null);
  const own = await me(p + 'export');
  assert.equal(own.domains.achievements.length, 98);
  assert.equal(own.records.achievements[0].title, '早期自定义的私人内容');
  assert.ok(
    own.records.reward_unlocks.some((x) => x.achievement_id === 'keyring' && x.unlocked_at),
  );
  assert.equal(JSON.stringify(await other(p + 'export')).includes('早期自定义的私人内容'), false);
  assert.equal(
    Object.keys(own.records).some((k) => k === 'reward_pulses' || k === 'reward_deliveries'),
    false,
  );
});

test('官网账号停用、恢复与撤销立即覆盖玩家的每台设备及正在等待的写入', {timeout:12000}, async t => {
  const secret = randomUUID();
  const start = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const calls = [];
  const {suite,origin} = await setup(t, async url => {
    calls.push(url.pathname);
    start.resolve();
    await finish.promise;
    return Response.json({data:{id:'remote-user'}});
  }, {COMMUNITY_STAFF_BRIDGE_SECRET:secret});
  const phone = browser(origin), desktop = browser(origin);
  const {user} = await phone('community/register',credentials);
  await desktop('community/login',credentials);
  await phone(p + 'health/log',log);
  await desktop(p + 'health/log',{...log,title:'旧页面草稿'},{status:401,displayedOwner:'other-account'});
  const staff = async action => {
    const response = await fetch(origin + '/api/community/staff/users/' + user.id + '/' + action, {
      method:'POST',headers:{'content-type':'application/json','x-01-staff-secret':secret,
        'x-01-staff-role':'owner','x-01-staff-id':'owner-fixture'},body:'{}'
    });
    assert.equal(response.status,200,await response.text());
  };
  const connecting = phone(p + 'connections/connect',{apiKey:'test-fixture'},{status:401});
  await start.promise;
  try { await staff('disable'); }
  finally { finish.resolve(); }
  await connecting;
  assert.deepEqual(calls,['/v1/user/info']);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM hevy_connections').get().n,0);
  for (const device of [phone,desktop]) {
    assert.equal((await device('community/session')).user,null);
    await device(p + 'state',undefined,{status:401});
    await device(p + 'export',undefined,{status:401});
    await device(p + 'health/log',{...log,title:'不可保存'},{status:401});
  }
  const denied = await fetch(origin + '/api/community/login', {method:'POST',
    headers:{'content-type':'application/json','x-community-request':'1'},body:JSON.stringify(credentials)});
  assert.ok([401,403].includes(denied.status));
  assert.equal(denied.headers.has('set-cookie'),false);
  await staff('restore');
  for (const device of [phone,desktop]) await device(p + 'state',undefined,{status:401});
  const signed = await phone('community/login',credentials);
  assert.equal(signed.user.id,user.id);
  await desktop('community/login',credentials);
  assert.equal((await phone(p + 'state')).health.records.length,1);
  await staff('revoke-sessions');
  for (const device of [phone,desktop]) await device(p + 'domains/goal.create',{}, {status:401});
  assert.equal((await desktop('community/login',credentials)).user.id,user.id);
  assert.equal((await desktop(p + 'state')).health.records.length,1);
  await phone('community/login',credentials);
  const newPassword = 'new-player-test-password';
  await desktop('community/account/password',{currentPassword:credentials.password,newPassword});
  for (const device of [phone,desktop]) await device(p + 'state',undefined,{status:401});
  await phone('community/login',credentials,{status:401});
  assert.equal((await phone('community/login',{...credentials,password:newPassword})).user.id,user.id);
  assert.equal((await phone(p + 'state')).health.records.length,1);
});

test('外部连接占满重任务名额时仍能保存训练，关闭页面会取消等待并归还名额', async (t) => {
  const started = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const transport = async (_url, { signal }) => {
    started.resolve();
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        cancelled.resolve();
        reject(signal.reason);
      }, { once: true });
    });
  };
  const { origin, suite } = await setup(t, transport, { PLAYER_HEAVY_CONCURRENCY: '1' });
  const me = browser(origin), other = browser(origin);
  await me('community/register', credentials);
  await other('community/register', { ...credentials, email: 'second@01player.test' });
  const controller = new AbortController();
  const pending = me(p + 'connections/connect', { apiKey: 'local-test' }, { signal: controller.signal });
  try {
    await started.promise;
    await other(p + 'export', undefined, { status: 503, retryAfter: '1' });
    const saved = await other(p + 'health/log', log);
    assert.equal((await other(p + 'state')).health.records[0].id, saved.id);
  } finally {
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
  }
  await cancelled.promise;
  await suite.traffic.whenIdle();
  assert.equal(suite.traffic.snapshot().heavy, 0);
  assert.equal((await other(p + 'export')).records.activities.length, 1);
  assert.equal(suite.db.prepare('SELECT count(*) n FROM hevy_connections').get().n, 0);
});

test('Hevy 两台设备重试同一操作只读一次，取消授权立即停止本次读取', { timeout: 12000 }, async (t) => {
  const requests = [];
  const first = Promise.withResolvers(), release = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  let pause = false, limited = false;
  const { origin, suite } = await setup(t, async (url, { signal }) => {
    requests.push(url.pathname);
    if (pause) {
      delayed.resolve();
      await new Promise((_ok, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    if (limited) return new Response(null, { status: 429, headers: { 'Retry-After': '7' } });
    if (url.pathname.endsWith('/info')) {
      first.resolve();
      await release.promise;
      return Response.json({ data: { id: 'training-account' } });
    }
    if (url.pathname.endsWith('/count')) return Response.json({ workout_count: 0 });
    return Response.json({ page: 1, page_count: 0, workouts: [] });
  });
  const phone = browser(origin), laptop = browser(origin);
  await phone('community/register', credentials);
  await laptop('community/login', credentials);
  const key = randomUUID(), secret = { apiKey: 'personal-fixture' };
  const connect = phone(p + 'connections/connect', secret, { key });
  await first.promise;
  const duplicate = laptop(p + 'connections/connect', secret, { key });
  try {
    const deadline = Date.now() + 5000;
    while (suite.traffic.snapshot().heavy < 2 && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(suite.traffic.snapshot().heavy, 2);
  } finally {
    release.resolve();
  }
  const results = await Promise.all([connect, duplicate]);
  assert.ok(results.every(result => result.connected));
  assert.equal(results.filter(result => result.replayed).length, 1);
  assert.deepEqual(requests, ['/v1/user/info', '/v1/workouts']);

  limited = true;
  await phone(p + 'connections/sync', {}, { status: 429, retryAfter: '7' });
  limited = false;
  const syncKey = randomUUID();
  await phone(p + 'connections/sync', {}, { key: syncKey });
  pause = true;
  const pendingSync = laptop(p + 'connections/sync', {}, { status: 409 });
  await delayed.promise;
  await phone(p + 'connections/disconnect', {});
  await pendingSync;
  const callsAfterDisconnect = requests.length;
  assert.ok((await phone(p + 'connections/sync', {}, { key: syncKey })).replayed);
  assert.ok((await phone(p + 'connections/connect', secret, { key })).replayed);
  assert.equal(requests.length, callsAfterDisconnect);
  assert.equal((await phone(p + 'state')).config.hevyConnected, false);
});

test('分析模型停用后丢弃在途的回答，当前记录仍可做本地统计', { timeout: 12000 }, async (t) => {
  const { origin } = await setup(t);
  const admin = browser(origin), phone = browser(origin);
  await admin('community/login', { email: 'admin@01player.test', password: 'example-admin-testing-only' });
  await phone('community/register', credentials);
  const record = await phone(p + 'health/log', log);
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  const endpoint = await serve(t, async (req, res) => {
    for await (const _ of req) {}
    arrived.resolve();
    await release.promise;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      id: 'fixture', object: 'chat.completion', created: 1, model: 'test',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant',
        content: JSON.stringify({ summary: '根据训练生成。', citations: ['activity:' + record.id] }) } }],
    }));
  });
  await admin(p + 'ai/config', { baseURL: endpoint + '/v1', model: 'test', apiKey: 'fixture' });
  const scope = { kind: 'today', from: log.localDate, to: log.localDate, categories: ['health'], consent: true };
  const pending = phone(p + 'ai/analyze', scope, { status: 409 });
  await arrived.promise;
  try { await admin(p + 'ai/config', { clear: true }); }
  finally { release.resolve(); }
  await pending;
  assert.equal((await phone(p + 'ai/analyze', scope)).mode, 'local');
});

test('导出在等待配额时退出，重新登录后才能读取个人备份', { timeout: 12000 }, async (t) => {
  const { origin, suite } = await setup(t);
  const phone = browser(origin);
  await phone('community/register', credentials);
  const record = await phone(p + 'health/log', log);
  const admitted = Promise.withResolvers(), resume = Promise.withResolvers();
  const enterCostly = suite.traffic.enterCostly;
  suite.traffic.enterCostly = async (method, route, owner) => {
    const release = await enterCostly(method, route, owner);
    if (method === 'GET' && route === 'export') {
      admitted.resolve();
      await resume.promise;
    }
    return release;
  };
  const first = phone(p + 'export', undefined, { status: 401 });
  await admitted.promise;
  try { await phone('community/logout', {}); }
  finally { resume.resolve(); }
  await first;
  await phone('community/login', credentials);
  const backup = await phone(p + 'export');
  assert.equal(backup.records.activities[0].id, record.id);
});

test('已有 Hevy 连接的实例在启动时核对密钥，放回原文件即可重新同步', async (t) => {
  const root = mkdtempSync(join(tmpdir(), '01player-key-check-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const env = envFor(join(root, 'instance'));
  const transport = async (url, options) => {
    assert.equal(options.headers['api-key'], 'fixture-connection-key');
    if (url.pathname.endsWith('/info')) return Response.json({ data: { id: 'fixture-owner' } });
    if (url.pathname.endsWith('/count')) return Response.json({ workout_count: 0 });
    return Response.json({ page: 1, page_count: 0, workouts: [] });
  };
  const first = createSuite({ env, transport });
  try {
    const phone = browser(await serve(t, first.handle));
    await phone('community/register', credentials);
    await phone(p + 'connections/connect', { apiKey: 'fixture-connection-key' });
  } finally {
    first.close();
  }

  const file = join(env.PLAYER_DATA_DIR, 'keys.bin');
  const original = readFileSync(file);
  const other = Buffer.from(original);
  other[0] ^= 1;
  writeFileSync(file, other);
  try {
    assert.throws(() => createSuite({ env, transport }), /密钥/);
  } finally {
    writeFileSync(file, original);
  }
  const reopened = createSuite({ env, transport });
  try {
    const phone = browser(await serve(t, reopened.handle));
    await phone('community/login', credentials);
    assert.equal((await phone(p + 'state')).config.hevyConnected, true);
    assert.ok((await phone(p + 'connections/sync', {})).lastSuccess);
  } finally {
    reopened.close();
  }
});

test('手机版只接收一份首屏记录，向前翻页保留完整动作、原游标和账号边界', async (t) => {
  const { origin } = await setup(t);
  const phone = browser(origin);
  const compact = { view: 'compact' };
  await phone(p + 'state', undefined, { ...compact, status: 401 });
  await phone('community/register', credentials);
  const rows = ['title,start_time,end_time,exercise_title,set_index,reps,weight_kg'];
  for (let i = 0; i < 80; i++) {
    const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    for (let set = 0; set < 3; set++)
      rows.push(['训练 ' + i, day + 'T09:00:00Z', day + 'T09:40:00Z', '划船', set, 12, 40].join(','));
  }
  await phone(p + 'health/import', { csv: rows.join('\n') });
  const full = await phone(p + 'state');
  const mobile = await phone(p + 'state', undefined, compact);
  const { timeline, ...health } = full.health;
  assert.equal(timeline.length, 40);
  assert.deepEqual(timeline, health.records);
  assert.deepEqual(mobile, { ...full, health });
  assert.deepEqual((await phone(p + 'state')).health.timeline, timeline);
  const url = p + 'timeline?cursor=' + encodeURIComponent(health.nextCursor);
  const oldPage = await phone(url);
  const page = await phone(url, undefined, compact);
  assert.deepEqual(page, { records: oldPage.records, nextCursor: oldPage.nextCursor });
  assert.equal(page.nextCursor, null);
  assert.equal(new Set([...timeline, ...page.records].map(r => r.id)).size, 80);
  const other = browser(origin);
  await other('community/register', { ...credentials, email: 'other@01player.test' });
  assert.deepEqual((await other(url, undefined, compact)).records, []);
  await phone(p + 'timeline?limit=300', undefined, { ...compact, status: 400 });
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  t.diagnostic(`80 场训练，首页未压缩 JSON ${bytes(full)} → ${bytes(mobile)} 字节，第二页 ${bytes(oldPage)} → ${bytes(page)} 字节。`);
});

test('健康依据需要当前登录身份，手机版摘要与旧版输出一致且可续页', async (t) => {
  const { origin } = await setup(t);
  const me = browser(origin),
    other = browser(origin);
  const detail = p + 'health/evidence?metric=satiety&limit=1';
  await me(detail, undefined, { status: 401 });
  await me('community/register', credentials);
  assert.equal((await me(detail)).value, null);
  await me(p + 'health/log', {
    kind: 'health',
    title: '初始',
    localDate: '2026-08-01',
    details: { satiety: 10 },
  });
  const breakfast = await me(p + 'health/log', {
    kind: 'meal',
    title: '第一顿',
    localDate: '2026-08-02',
  });
  await me(p + 'health/log', { kind: 'meal', title: '第二顿', localDate: '2026-08-03' });
  const [summary] = (await me(p + 'state', undefined, { view: 'compact' })).health.states;
  const [legacy] = (await me(p + 'state')).health.states;
  assert.deepEqual(summary, { metric: 'satiety', value: 34, at: '2026-08-03', source: 'rule' });
  assert.equal(legacy.changes.length, 2);
  const first = await me(detail);
  assert.equal(first.totalChanges, 2);
  assert.equal(first.changes.length, 1);
  const next = detail + '&cursor=' + encodeURIComponent(first.nextCursor);
  assert.equal((await me(next)).changes[0].activityId, breakfast.id);
  await other('community/register', { ...credentials, email: 'evidence-other@01player.test' });
  assert.equal((await other(detail)).value, null);
  await other(next, undefined, { status: 409 });
  await me(p + 'health/delete', { id: breakfast.id, version: breakfast.version });
  await me(next, undefined, { status: 409 });
  await me(detail, undefined, { displayedOwner: 'previous-account', status: 401 });
  await me(p + 'health/evidence?metric=unknown', undefined, { status: 400 });
  await me(detail + '&cursor=bad', undefined, { status: 400 });
});

test('决定比较逐项核对本人选项和引用，日期范围内的回看结果能与高频活动一起使用', async (t) => {
  const { origin, suite } = await setup(t);
  const admin = browser(origin),
    phone = browser(origin);
  await admin('community/login', {
    email: 'admin@01player.test',
    password: 'example-admin-testing-only',
  });
  const { user } = await phone('community/register', credentials);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const options = ['午间练十分钟', '晚上练十分钟'];
  const scope = {
    kind: 'decision',
    question: '哪段时间适合我练习？',
    options,
    from: date,
    to: date,
    categories: ['health', 'reflection'],
    consent: true,
  };
  const local = async (params) => {
    const answer = await phone(p + 'ai/analyze', params);
    assert.equal(answer.mode, 'local');
    assert.equal(answer.comparison, undefined);
    assert.ok(answer.notice);
    return answer;
  };
  assert.equal((await local(scope)).coverage.records, 0);
  for (const patch of [
    { options: ['早上'] },
    { options: ['甲', '乙', '丙', '丁', '戊'] },
    { options: ['午间', ' 午间 '] },
    { options: ['午间', ' '] },
    { question: '  ' },
  ])
    await phone(p + 'ai/analyze', { ...scope, ...patch }, { status: 400 });

  const first = await phone(p + 'domains/decision.save', {
    title: '在哪里练习',
    options: ['宿舍', '操场'],
    choice: '操场',
    reason: '当时很看重安静'.repeat(40),
    result: '最后午间练习更容易坚持',
    nextStep: '先试三天，记录开始时间',
  });
  const original = (await phone(p + 'state')).domains.decisions.find((row) => row.id === first.id);
  // This decision was first acted on in a previous year and reviewed during the selected day.
  suite.db
    .prepare('UPDATE activities SET local_date=? WHERE owner_id=? AND id=?')
    .run('2001-01-01', user.id, original.activityId);
  const draft = await phone(p + 'domains/decision.save', { title: scope.question, options });
  const selected = (await phone(p + 'state')).domains.decisions.find((row) => row.id === draft.id);
  Object.assign(scope, { decisionId: draft.id, version: selected.updatedAt });
  for (let i = 0; i < 50; i++)
    await phone(p + 'health/log', { ...log, localDate: date, title: '训练记录 ' + i });
  assert.equal((await local(scope)).coverage.records, 51);
  const ownReview = 'decisions:' + first.id;
  assert.match((await phone(p + 'citations/' + ownReview)).text, /最后午间练习/);

  let variant = 'valid';
  let prompt,
    count = 0;
  const arrived = Promise.withResolvers(),
    release = Promise.withResolvers();
  const endpoint = await serve(t, async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    prompt = JSON.parse(JSON.parse(raw).messages.at(-1).content);
    count++;
    const reference = prompt.evidence[0].id;
    const cards = prompt.options
      ?.map((option, i) => ({
        option,
        benefit: '可以观察自己是否容易开始。',
        tradeoff: '留给其他事情的时间会减少。',
        nextStep: '先试一次，记下实际开始时间。',
        citations: [i ? ownReview : reference],
      }))
      .reverse();
    const response = { summary: '可以先做一次小实验。', citations: [reference] };
    if (cards) {
      response.uncertainty = '哪段时间较少被打断，仍需自己记录。';
      response.comparison = cards;
      if (variant === 'duplicate') cards[0].option = cards[1].option;
      if (variant === 'unknown') cards[0].option = '外加方案';
      if (variant === 'missing') cards.pop();
      if (variant === 'bad-citation') cards[0].citations = ['activity:outside-evidence'];
      if (variant === 'blank') cards[0].tradeoff = '   ';
      if (variant === 'abstain') response.comparison = [];
    }
    if (variant === 'waiting') {
      arrived.resolve();
      await release.promise;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'local-compare',
        object: 'chat.completion',
        created: 1,
        model: 'fixture',
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: JSON.stringify(response) },
          },
        ],
      }),
    );
  });
  await admin(p + 'ai/config', {
    baseURL: endpoint + '/v1',
    model: 'fixture',
    apiKey: 'local-test',
  });
  assert.ok((await local({ ...scope, consent: false })).citations.length);
  assert.equal(count, 0);
  const secondAccount = browser(origin);
  await secondAccount('community/register', {
    ...credentials,
    email: 'decision-second@01player.test',
  });
  await secondAccount(p + 'ai/analyze', scope, { status: 404 });
  assert.equal(count, 0);

  const answer = await phone(p + 'ai/analyze', scope);
  assert.equal(answer.mode, 'model', answer.notice);
  assert.deepEqual(
    answer.comparison.map((row) => row.option),
    options,
  );
  assert.ok(answer.uncertainty);
  assert.deepEqual(prompt.options, options);
  assert.equal(prompt.question, scope.question);
  assert.equal(prompt.evidence.length, 48);
  assert.deepEqual(new Set(prompt.evidence.map((row) => row.category)), new Set(scope.categories));
  assert.ok(prompt.evidence.find((row) => row.id === ownReview).detail.includes('最后午间练习'));
  assert.ok(prompt.evidence.find((row) => row.id === ownReview).detail.includes('先试三天'));
  assert.ok(!prompt.evidence.some((row) => row.id === 'decisions:' + draft.id));
  assert.ok(answer.citations.some((row) => row.id === ownReview));
  assert.ok(
    answer.comparison
      .flatMap((row) => row.citations)
      .every((id) => answer.citations.some((row) => row.id === id)),
  );
  for (variant of ['duplicate', 'unknown', 'missing', 'bad-citation', 'blank', 'abstain'])
    assert.equal((await local(scope)).coverage.records, 51);

  variant = 'valid';
  const { options: unused, ...legacy } = scope;
  const plain = await phone(p + 'ai/analyze', legacy);
  assert.equal(plain.mode, 'model');
  assert.equal(plain.comparison, undefined);
  assert.equal(prompt.options, undefined);

  // The draft is deliberately outside the evidence categories in this request.
  variant = 'waiting';
  const pending = phone(p + 'ai/analyze', { ...scope, categories: ['health'] }, { status: 409 });
  await arrived.promise;
  try {
    await phone(p + 'domains/decision.save', {
      id: draft.id,
      expectedUpdatedAt: selected.updatedAt,
      title: '问题已有更新',
    });
  } finally {
    release.resolve();
  }
  await pending;
  await phone(p + 'ai/analyze', scope, { status: 409 });
  await phone(p + 'health/delete', { id: original.activityId, version: 1 });
  await phone(p + 'citations/' + ownReview, undefined, { status: 404 });
  await phone(
    p + 'ai/analyze',
    { ...scope, decisionId: first.id, version: original.updatedAt },
    { status: 404 },
  );
});

test('学业资料兼容旧档案，支持逐项编辑、清空和个人导出', async (t) => {
  const { origin } = await setup(t);
  const me = browser(origin), peer = browser(origin);
  await me('community/register', credentials);
  await peer('community/register', { ...credentials, email: 'academic-peer@01player.test' });
  const prior = await me(p + 'profile/save', { preferences: { bio: '城市观察者', restTime: '23:30' } });
  assert.equal(prior.preferences.school, undefined);
  const profile = await me(p + 'profile/save', {
    version: prior.version,
    preferences: { school: ' 江城大学 ', grade: '大三', major: '城市设计' },
  });
  assert.deepEqual(profile.preferences, { ...prior.preferences, school: '江城大学', grade: '大三', major: '城市设计' });
  await me(p + 'profile/save', { version: prior.version, preferences: { school: '' } }, { status: 409 });
  for (const preferences of [{ school: ['无效'] }, { grade: '年'.repeat(41) }, { major: '系'.repeat(81) }])
    await me(p + 'profile/save', { preferences }, { status: 400 });
  assert.deepEqual((await me(p + 'export')).player.preferences, profile.preferences);
  assert.deepEqual((await peer(p + 'state')).player.preferences, {});
  assert.deepEqual((await peer(p + 'export')).player.preferences, {});
  await me(p + 'profile/save', { version: profile.version, preferences: { grade: '  ' } });
  assert.deepEqual((await me(p + 'state')).player.preferences, { ...profile.preferences, grade: '' });
});

test('个人知识库导入与引用隔离、每日打卡与昵称保存，衣橱下线后保留旧头像', async (t) => {
  const { origin, suite } = await setup(t);
  const a = browser(origin), b = browser(origin);
  await a(p + 'personal/knowledge', undefined, { status: 401 });
  const { user } = await a('community/register', credentials);
  await b('community/register', { ...credentials, email: 'personal-other@01player.test' });
  await a(p + 'domains/vehicle.save', { name:'已下线模块' }, { status:410 });
  await a(p + 'profile/save', { avatar: { outfit:'track' } }, { status:410 });
  assert.equal(suite.db.prepare('SELECT 1 FROM players WHERE id=?').get(user.id), undefined);
  const input = { documents: [{ title: '周末跑步笔记', source: '计划.md',
    text: '出门前检查天气，雨天改做室内训练。', date: '2026-11-22' }] };
  assert.equal((await a(p + 'personal/preview', input)).documents[0].duplicate, false);
  assert.equal(suite.db.prepare('SELECT 1 FROM players WHERE id=?').get(user.id), undefined);
  assert.equal((await a(p + 'personal/import', input)).created, 1);
  assert.equal((await a(p + 'personal/import', input)).skipped, 1);
  assert.equal((await a(p + 'personal/preview', input)).documents[0].duplicate, true);
  const [document] = (await a(p + 'personal/knowledge')).records;
  assert.equal((await a(p + 'personal/document?id=' + document.id)).source, '计划.md');
  assert.equal((await a(p + 'citations/knowledge_documents:' + document.id)).category, 'knowledge');
  const query = { kind: 'week', categories: ['knowledge'], from: '2026-11-22', to: '2026-11-22', consent: false };
  assert.deepEqual((await a(p + 'ai/analyze', query)).citations.map(r=>r.id), ['knowledge_documents:' + document.id]);
  assert.deepEqual((await a(p + 'ai/analyze', { ...query, categories: ['journal'] })).citations, []);
  assert.deepEqual((await b(p + 'ai/analyze', query)).citations, []);
  await b(p + 'personal/document?id=' + document.id, undefined, { status: 404 });
  await b(p + 'personal/delete', { id: document.id }, { status: 404 });
  const state = await a(p + 'state');
  assert.ok(!JSON.stringify(state).includes(input.documents[0].text));
  const [first, second] = await Promise.all([a(p + 'personal/checkin', { day: state.personal.today }),
    a(p + 'personal/checkin', { day: state.personal.today })]);
  assert.equal(first.created + second.created, 1);
  const profile = await a(p + 'profile/save', { version: state.player.version, avatar: { nickname: '跑者' } });
  // Old appearance data survives profile edits and exports without reopening the wardrobe.
  suite.db.prepare("UPDATE player_settings SET avatar=json_set(avatar,'$.outfit','track','$.headwear','visor') WHERE owner_id=?").run(user.id);
  const edited = await a(p + 'profile/save', { version: profile.version, avatar: { nickname: '晨跑者' } });
  assert.equal(edited.avatar.outfit, 'track');
  assert.equal(edited.avatar.headwear, 'visor');
  await a(p + 'profile/save', { version: profile.version, avatar: { nickname:'旧昵称' } }, { status:409 });
  for (const avatar of [{ outfit:'field' }, { headwear:'none' }, { outfit:'__proto__' }])
    await a(p + 'profile/save', { avatar }, { status:410 });
  await a(p + 'domains/vehicle.save', { name:'旧客户端的车' }, { status:410 });
  await a(p + 'domains/trip.add', { vehicleId:'legacy-bike', mode:'ride' }, { status:410 });
  const stamp = new Date().toISOString();
  suite.db.prepare(`INSERT INTO vehicles(id,owner_id,name,kind,parking,created_at,updated_at)
    VALUES('legacy-bike',?,'旧单车','自行车','图书馆',?,?)`).run(user.id, stamp, stamp);
  const after = await a(p + 'state');
  assert.equal(after.player.avatar.outfit, 'track');
  assert.equal(Object.hasOwn(after.domains, 'vehicles'), false);
  assert.equal(after.personal.checkedIn, true);
  const archive = await a(p + 'export');
  assert.equal(archive.records.knowledge_documents[0].id, document.id);
  assert.equal(archive.records.personal_checkins.length, 1);
  assert.equal(archive.player.avatar.outfit, 'track');
  assert.equal(archive.records.vehicles[0].name, '旧单车');
  assert.deepEqual((await b(p + 'export')).records.vehicles, []);
  await a(p + 'personal/delete', { id: document.id });
  await a(p + 'citations/knowledge_documents:' + document.id, undefined, { status: 404 });
  assert.deepEqual((await a(p + 'ai/analyze', query)).citations, []);
});

test('跑步 HTTP 同步回执、跨设备身份、个人导出与周报的同一场记录', async (t) => {
  const { origin, suite } = await setup(t);
  const me = browser(origin), secondDevice = browser(origin), stranger = browser(origin);
  const { user } = await me('community/register', credentials);
  await secondDevice('community/login', credentials);
  const owner = await stranger('community/register', { ...credentials, email: 'runner2@01player.test' });
  const runId = randomUUID();
  const start = Date.now() - 600000;
  const points = [[start, 22, 114, 7], [start + 60000, 22.001, 114, 7]];
  const chunk = {runId, index: 0, points};
  const body = {runId, timezone: 'UTC', segments: [{start, end: start+60000}],
    endedAt: start+60000, chunkCount: 1, pointCount: 2};
  await browser(origin)(p+'runs', undefined, {status: 401});
  await me(p+'runs/chunk', chunk, {displayedOwner: owner.user.id, status: 401});
  await me(p+'runs/chunk', chunk);
  const staged = await secondDevice(p+'export');
  assert.ok(!JSON.stringify(staged).includes('22.001'));
  const saved = await me(p+'runs/finish', body, {key: 'offline-finish'});
  const replay = await secondDevice(p+'runs/finish', body, {key: 'offline-finish'});
  const third = await secondDevice(p+'runs/finish', body);
  assert.equal(saved.id, replay.id);
  assert.equal(saved.id, third.id);
  const route = p+'runs/route?id='+saved.id;
  await stranger(route, undefined, {status: 404});
  await stranger(p+'runs/finish', body, {status: 409});
  assert.deepEqual((await me(route)).points, points);
  const listing = await me(p+'runs');
  assert.deepEqual(listing.records.map(r => r.id), [saved.id]);
  const state = await secondDevice(p+'state', undefined, {view:'compact'});
  assert.deepEqual(state.health.weekly.running, {count:1,distanceMeters:111,activeSeconds:60});
  assert.ok(!JSON.stringify(state).includes('22.001'));
  assert.equal((await me(p+'citations/activity:'+saved.id)).category,'health');
  const exported = await me(p+'export');
  assert.equal(exported.records.run_sessions[0].activity_id,saved.id);
  assert.deepEqual(JSON.parse(exported.records.run_track_chunks[0].points), points);
  await me(p+'health/delete', {id:saved.id, version:1});
  assert.deepEqual((await me(p+'export')).records.run_track_chunks, []);
  assert.equal((await secondDevice(p+'state')).health.weekly.running.count, 0);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM run_sessions WHERE owner_id=?').get(user.id).n, 1);
});

test('跑步同步中途关闭 HTTP 连接，重新连接后补交且不影响其他账号写入', async t => {
  const {origin,suite} = await setup(t);
  const me = browser(origin), other = browser(origin);
  await me('community/register', credentials);
  await other('community/register', {...credentials, email:'other-run-sync@fixture.test'});
  const runId = randomUUID(), start = Date.now()-300000;
  // Multiple small pages are deliberate: this test observes a real client disconnect
  // during an IO yield without needing a heavyweight route or a timing threshold.
  for (let index=0; index<40; index++)
    await me(p+'runs/chunk', {runId,index,points:[[start+index*1000,15,50+index*.00002,3]]});
  const body = {runId, timezone:'UTC', segments:[{start,end:start+50000}], endedAt:start+50000, pointCount:40, chunkCount:40};
  let measuring;
  const begun = new Promise(resolve => { measuring = resolve; });
  const original = suite.db.prepare;
  suite.db.prepare = function(sql) {
    const stmt = original.call(this, sql);
    if (sql.startsWith('SELECT chunk_index,points,digest FROM run_upload_chunks')) measuring();
    return stmt;
  };
  try {
    const abort = new AbortController();
    const interrupted = me(p+'runs/finish', body, {signal:abort.signal, key:'lost-finish'});
    await begun;
    abort.abort();
    await assert.rejects(interrupted, { name:'AbortError' });
    const ordinary = await other(p+'health/log', {kind:'water',title:'中途补水'});
    assert.ok(ordinary.id);
    assert.equal(suite.db.prepare('SELECT count(*) AS n FROM run_sessions').get().n, 0);
    const saved = await me(p+'runs/finish', body, {key:'lost-finish'});
    assert.equal((await me(p+'runs')).records[0].id, saved.id);
    assert.equal(suite.db.prepare('SELECT count(*) AS n FROM run_sessions').get().n, 1);
  } finally {
    suite.db.prepare = original;
  }
});

test('Shadow 两种协议、本人引用、跨端改期、写入回滚和多提供方权限', async (t) => {
  const { suite, origin } = await setup(t);
  const fixture = await shadowProvider(t);
  const admin = browser(origin),
    laptop = browser(origin),
    phone = browser(origin),
    other = browser(origin);
  await admin('community/login', {
    email: 'admin@01player.test',
    password: 'example-admin-testing-only',
  });
  const staged = await admin(p+'providers/save',{name:'01',baseURL:fixture.url+'/v1',protocol:'responses',path:'/responses',models:['shadow-fixture'],selectFirst:false});
  const initial = await admin(p+'providers/list');
  assert.equal(initial.selected,null);
  assert.equal(initial.providers[0].hasKey,false);
  await admin(p+'providers/save',{id:staged.id,revision:initial.providers[0].revision,name:'01',baseURL:fixture.url+'/v1',protocol:'responses',path:'/responses',models:['shadow-fixture'],apiKey:'fixture-shadow-token'});
  const active = await admin(p+'providers/list');
  assert.equal(active.selected.providerId,staged.id);
  assert.equal(active.providers[0].hasKey,true);
  const { user } = await laptop('community/register', credentials);
  await phone('community/login', credentials);
  await other('community/register', {
    ...credentials,
    email: 'other-shadow@example.test',
  });
  assert.deepEqual(await laptop(p + 'providers/list'), { providers: [], selected: null });
  await laptop(p + 'providers/list?scope=shared', undefined, { status: 403 });
  await laptop(p + 'providers/check', { id: staged.id, kind: 'tools' }, { status: 404 });
  await laptop(p + 'personal/import', {
    documents: [{ title: '踏勘手记', text: '北入口与食堂外的人流待比较。' }],
  });
  await other(p + 'personal/import', {
    documents: [{ title: '别人的踏勘', text: '不应读到的记录' }],
  });
  await laptop(p+'shadow/preferences', { revision:0, patch:{memoryEnabled:true, memory:'先画草图'} });
  let seq = 0,
    latestTask;
  const ownerTasks = () =>
    suite.db
      .prepare('SELECT count(*) AS n FROM tasks WHERE owner_id=?')
      .get(user.id).n;
  for (const protocol of ['chat', 'responses']) {
    const { id } = await admin(p + 'providers/save', {
      name: protocol,
      baseURL: fixture.url,
      path: protocol === 'chat' ? '/v1/chat/completions' : '/v1/responses',
      protocol,
      apiKey: 'fixture-shadow-token',
      models: ['shadow-fixture'],
    });
    await admin(p + 'providers/select', { id, model: 'shadow-fixture' });
    assert.deepEqual((await admin(p + 'providers/models', { id })).models, [
      'shadow-fixture',
      'shadow-second',
    ]);
    for (const kind of ['connection', 'tools'])
      assert.equal(
        (
          await admin(p + 'providers/check', {
            id,
            model: 'shadow-fixture',
            kind,
          })
        ).ok,
        true,
      );
    const send = {
      mode: 'model',
      providerRevision: (await laptop(p + 'state')).config.providerRevision,
      text: '查找踏勘笔记，加到今天待办',
      scopes: ['agenda', 'knowledge'],
      allowWrite: true,
      after: seq,
    };
    await laptop(
      p + 'shadow/send',
      { ...send, providerRevision: 'superseded' },
      { status: 409 },
    );
    const key = randomUUID();
    fixture.failFinal(true);
    const count = ownerTasks();
    await laptop(p + 'shadow/send', send, { key, status: 502 });
    assert.equal(ownerTasks(), count);
    fixture.failFinal(false);
    const [first, second] = await Promise.all([
      laptop(p + 'shadow/send', send, { key }),
      phone(p + 'shadow/send', send, { key }),
    ]);
    const { turn } = first;
    assert.deepEqual(second.turn, turn);
    assert.equal(turn.seq, ++seq);
    assert.equal(turn.attachments.sources.length, 1);
    const source = turn.attachments.sources[0];
    assert.equal(
      (await phone(p + 'personal/document?id=' + source.id)).text,
      '北入口与食堂外的人流待比较。',
    );
    await other(p + 'personal/document?id=' + source.id, undefined, {
      status: 404,
    });
    assert.equal(turn.attachments.proposal.title, '画北入口人流草图');
    assert.equal(ownerTasks(), count, '提出草稿时保留原来的任务数量');
    latestTask = await acceptTask(phone, turn);
    assert.equal((await phone(p + 'shadow/send', send, { key })).turn.seq, seq);
    assert.equal(ownerTasks(), count + 1);
    assert.equal((await phone(p + 'shadow/history')).turns.at(-1).seq, seq);
    await other(p + 'shadow/task?id=' + latestTask.id, undefined, {
      status: 404,
    });
    await laptop(
      p + 'shadow/send',
      { ...send, text: '不同输入' },
      { key, status: 409 },
    );
  }
  const empty = await other(p + 'shadow/history');
  assert.deepEqual(empty.turns, []);
  assert.ok(!JSON.stringify(fixture.requests).includes('不应读到的记录'));
  const revised = {
    mode: 'local',
    text: '改到明天',
    scopes: ['agenda', 'knowledge'],
    allowWrite: true,
    after: seq,
  };
  const updated = await phone(p + 'shadow/send', revised);
  assert.deepEqual(await phone(p + 'shadow/task?id=' + latestTask.id), latestTask);
  assert.equal((await acceptTask(laptop, updated.turn)).id, latestTask.id);
  assert.ok(updated.turn.attachments.memoryVersion);
  assert.equal(ownerTasks(), 2);
  const privateOff = await phone(p+'shadow/send', { ...revised, after:++seq, useMemory:false });
  assert.equal(privateOff.turn.attachments.task, undefined);
  const proposed = {
    ...revised,
    text: '新建待办：准备纸和笔',
    allowWrite: false,
    after: ++seq,
  };
  const pending = await phone(p + 'shadow/send', proposed);
  assert.equal(pending.turn.attachments.proposal.title, '准备纸和笔');
  await Promise.all([
    phone(p + 'shadow/accept', { seq: seq + 1 }),
    laptop(p + 'shadow/accept', { seq: seq + 1 }),
  ]);
  assert.equal(ownerTasks(), 3);
  assert.ok(
    !JSON.stringify(await admin(p + 'providers/list')).includes(
      'fixture-shadow-token',
    ),
  );
  assert.ok(
    !JSON.stringify(await laptop(p + 'export')).includes(
      'fixture-shadow-token',
    ),
  );
});


test('首页读回本人最后登记的生活费，包括零元与过期记录，提醒继续使用最近七天', async t => {
  const { origin, suite } = await setup(t);
  const me = browser(origin), peer = browser(origin);
  const credentials = { name: '生活费玩家', email: 'funds@01player.test', password: randomUUID() };
  const { user } = await me('community/register', credentials);
  await peer('community/register', { ...credentials, email: 'peer@01player.test' });
  const state = (client) => client(p + 'state', undefined, { view: 'compact' });
  assert.equal((await state(me)).supplyReport, null);
  await me(p + 'personal/supplies', { available: '486.50', daily: 35, version: 0 });
  const normal = await state(me);
  assert.deepEqual(normal.supplyReport, (await me(p + 'personal/supplies')).report);
  assert.equal(normal.supplyReport.availableCents, 48650);
  assert.equal(normal.attention.funds, null);
  await me(p + 'personal/supplies', { available: 0, daily: 35, version: 1 });
  const empty = await state(me);
  assert.equal(empty.supplyReport.availableCents, 0);
  assert.equal(empty.supplyReport.version, 2);
  assert.deepEqual(empty.attention.funds, empty.supplyReport);
  const old = new Date(Date.now() - 8 * 86400000).toISOString();
  suite.db.prepare('UPDATE supply_reports SET recorded_at=? WHERE owner_id=? AND version=2').run(old, user.id);
  const stale = await state(me);
  assert.equal(stale.supplyReport.recordedAt, old);
  assert.equal(stale.attention.funds, null);
  assert.equal((await state(peer)).supplyReport, null);
  assert.equal((await peer(p + 'personal/supplies')).report, null);
});

test('账本写入返回当前月份快照，跨设备重放保留最新余额和流水，不合法月份不提交', async t => {
  const { origin } = await setup(t);
  const first = browser(origin), second = browser(origin);
  await first('community/register', credentials);
  await second('community/login', credentials);
  const month = '2024-03', oldMonth = '2024-02';
  const body = { kind: 'expense', category: '餐饮', localDate: month + '-11', amount: 12 };
  const route = p + 'ledger/save?month=' + month, key = randomUUID();
  await first(p + 'personal/supplies?month=invalid', { available: 300, daily: 10, version: 0 }, { status: 400 });
  assert.equal((await first(p + 'personal/supplies')).report, null);
  const opening = await first(p + 'personal/supplies?month=' + month, { available: 300, daily: 10, version: 0 });
  assert.equal(opening.ledger.report.version, 1);
  assert.equal(opening.ledger.statement.version, 1);
  const saved = await first(route, body, { key });
  assert.equal(saved.ledger.statement.rows[0].id, saved.id);
  await second(route, { kind: 'income', category: '兼职', localDate: month + '-09', amount: 20 });
  const replay = await first(route, body, { key });
  assert.equal(replay.replayed, true);
  assert.equal(replay.ledger.report.availableCents, 30800);
  assert.equal(replay.ledger.statement.count, 2);
  assert.equal(replay.ledger.statement.version, 3);
  const moved = await first(route, { ...body, id: saved.id, version: 1, localDate: oldMonth + '-29' });
  assert.equal(moved.ledger.statement.expenseCents, 0);
  const removed = await second(p + 'ledger/delete?month=' + oldMonth, { id: saved.id, version: 2 });
  assert.equal(removed.ledger.statement.count, 0);
  assert.equal(removed.ledger.report.availableCents, 32000);
  const peer = browser(origin);
  await peer('community/register', { ...credentials, email: 'separate-ledger@01player.test' });
  assert.equal((await peer(p + 'ledger?month=' + month)).version, 0);
});
test('DSH 原生执行器按勾选读取专注与生活费，关闭授权会排除上轮状态', async t => {
  const { origin } = await setup(t);
  const fixture = await shadowProvider(t), me = browser(origin);
  await me('community/login', { email:'admin@01player.test', password:'example-admin-testing-only' });
  const { id } = await me(p + 'providers/save', { name:'测试', baseURL:fixture.url + '/v1', protocol:'responses',
    path:'/responses', models:['shadow-fixture'], apiKey:'fixture-shadow-token' });
  await me(p + 'providers/select', { id, model:'shadow-fixture' });
  const goal = await me(p + 'domains/goal.save', { title:'整理街区观察手册' });
  await me(p + 'personal/focus.start', { minutes:25, goalId:goal.id });
  await me(p + 'personal/supplies', { available:61, daily:30, version:0 });
  const { config } = await me(p + 'state');
  const send = (after, text, scopes) => me(p + 'shadow/send', { after, text, scopes, mode:'model', providerRevision:config.providerRevision });
  const first = await send(0, '我的专注与余量', ['wellbeing']);
  assert.match(first.turn.answer, /整理街区观察手册，登记余额 61 元/);
  await send(1, '新的问题', []);
  const request = fixture.requests.at(-1).body;
  assert.ok(!request.tools?.some(t => t.name === 'read_player_status'));
  assert.doesNotMatch(JSON.stringify(request.input), /登记余额 61 元|我的专注与余量|整理街区观察手册/);
});

test('个人模型按账号优先，账号之间隔离，取消个人选择恢复原共享服务', async (t) => {
  const { suite, origin } = await setup(t);
  const admin = browser(origin), a = browser(origin), b = browser(origin);
  await admin('community/login', { email: 'admin@01player.test', password: 'example-admin-testing-only' });
  const { user: alice } = await a('community/register', credentials);
  await b('community/register', { ...credentials, email: 'another-person@example.test' });
  const form = { name: '我的模型', baseURL: 'https://api.01yapi.com', models: ['my-model'], protocol: 'chat', apiKey: 'personal-fixture-key' };
  const shared = await admin(p+'providers/save?scope=shared', { ...form, name: '全站服务', models: ['shared-model'], apiKey: 'shared-fixture-key' });
  const personal = await a(p+'providers/save?scope=personal', { ...form, owner: 'somebody-else' });
  const { providers: [mine] } = await a(p+'providers/list');
  assert.equal(mine.baseURL, 'https://api.01yapi.com/v1');
  assert.equal(mine.hasKey, true);
  assert.ok(!JSON.stringify(mine).includes(form.apiKey));
  const cipher = suite.db.prepare('SELECT owner_id,secret FROM model_providers WHERE id=?').get(personal.id);
  assert.equal(cipher.owner_id, alice.id);
  assert.ok(!cipher.secret.includes(form.apiKey));
  assert.deepEqual(await b(p+'providers/list?scope=personal'), { providers: [], selected: null, inheritedModel: 'shared-model' });
  assert.equal((await admin(p+'providers/list?scope=personal')).providers.length, 0);
  assert.equal((await admin(p+'providers/list?scope=shared')).providers.length, 1);
  assert.equal((await a(p+'state')).config.providerSource, 'personal');
  assert.equal((await b(p+'state')).config.providerSource, 'shared');
  assert.equal((await b(p+'state')).config.defaultModel, 'shared-model');
  await b(p+'providers/select', {id: personal.id, model: 'my-model'}, {status:404});
  await a(p+'providers/select', {id: shared.id, model: 'shared-model'}, {status:404});
  await b(p+'providers/save', {...form,id:personal.id,revision:mine.revision}, {status:404});
  await b(p+'providers/remove', {id:personal.id,revision:mine.revision}, {status:404});
  await b(p+'providers/models', {id:personal.id}, {status:404});
  await b(p+'providers/check', {id:personal.id,model:'my-model',kind:'connection'}, {status:404});
  await b(p+'providers/save?scope=shared', form, {status:403});
  await b(p+'providers/save', {...form,baseURL:'https://127.0.0.1'}, {status:403});
  assert.ok(!JSON.stringify(await a(p+'export')).includes(form.apiKey));

  // Intercept only this test's provider requests. The player API still traverses HTTP.
  const originalFetch = globalThis.fetch;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (new URL(url).hostname !== 'api.01yapi.com') return originalFetch(url, opts);
    const token = new Headers(opts.headers).get('authorization');
    const payload = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ path: new URL(url).pathname, token, model: payload?.model, dispatcher: !!opts.dispatcher });
    if (!payload) return Response.json({data:[{id:'my-model'}]});
    let text = 'OK';
    if (payload.response_format) {
      const evidence = JSON.parse(payload.messages.at(-1).content).evidence;
      text = JSON.stringify({ summary:'核验', citations:[evidence[0].id] });
    }
    return Response.json({id:'fixture',object:'chat.completion',created:1,model:payload.model,choices:[{index:0,message:{role:'assistant',content:text},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}});
  });
  assert.deepEqual((await a(p+'providers/models', {id:personal.id})).models, ['my-model']);
  assert.equal(calls.at(-1).path, '/v1/models');
  await a(p+'providers/check', {id:personal.id,model:'my-model',kind:'connection'});
  assert.equal(calls.at(-1).path, '/v1/chat/completions');
  for (const [client, token, model, shared] of [[a,form.apiKey,'my-model',false],[b,'shared-fixture-key','shared-model',true]]) {
    const config = (await client(p+'state')).config;
    await client(p+'shadow/send',{text:'问好',mode:'model',providerRevision:config.providerRevision,after:0,scopes:[]});
    assert.equal(calls.at(-1).token,'Bearer ' + token);
    assert.equal(calls.at(-1).model, model);
    assert.equal(calls.at(-1).dispatcher, !shared);
    await client(p+'health/log', log);
    const analysis = await client(p+'ai/analyze',{kind:'week',from:'2026-11-20',to:'2026-11-22',categories:['health'],consent:true});
    assert.equal(analysis.mode,'model');
    assert.equal(calls.at(-1).token,'Bearer ' + token);
  }
  await a(p+'providers/select?scope=personal', {id:null});
  assert.equal((await a(p+'state')).config.providerSource, 'shared');
  assert.equal((await a(p+'providers/list')).providers[0].id, personal.id);
  await a(p+'providers/save?scope=personal', {...form, id:personal.id, revision:mine.revision, name:'个人接口'});
  assert.equal((await a(p+'state')).config.providerSource, 'shared', '修改密钥或名称应保留玩家主动选回的站点默认');
  const revised = (await a(p+'providers/list')).providers[0];
  await a(p+'providers/remove', {id:personal.id, revision:revised.revision});
  assert.equal((await a(p+'providers/list')).providers.length, 0);
});

test('个人模型校验实际连接地址，VPN 合成地址仅供指定的 01Y TLS 接口', () => {
  const tunnel = { address: '198.18.1.229', family: 4 };
  const ipv6 = { address: '2001:2::287', family: 6 };
  assert.deepEqual(modelSocketAddresses([ipv6, tunnel], 'api.01yapi.com', true), [tunnel]);
  assert.deepEqual(modelSocketAddresses([ipv6], 'api.01yapi.com', true), []);
  assert.deepEqual(modelSocketAddresses([tunnel, {address:'::1',family:6}], 'api.01yapi.com', true), []);
  assert.deepEqual(modelSocketAddresses([tunnel, ipv6], 'other.example', true), []);
  assert.equal(allowedModelAddress('198.18.1.229','api.01yapi.com',true),true);
  assert.equal(allowedModelAddress('198.18.1.229','api.01yapi.com',false),false);
  assert.equal(allowedModelAddress('198.18.1.229','other.example',true),false);
  for (const address of ['127.0.0.1','169.254.169.254','10.0.0.2','::1','::ffff:127.0.0.1','fd00::1'])
    assert.equal(allowedModelAddress(address,'api.01yapi.com',true),false);
});


test('预装方法支持显式调用与 DSH 按需加载，保持资料和写入授权', async t => {
  const { origin, suite } = await setup(t);
  const me = browser(origin), fixture = await shadowProvider(t);
  await me('community/login', { email: 'admin@01player.test', password: 'example-admin-testing-only' });
  const { id } = await me(p + 'providers/save', { name: '技能测试', baseURL: fixture.url + '/v1',
    protocol: 'chat', models: ['shadow-fixture'], apiKey: 'fixture-shadow-token' });
  await me(p + 'providers/select', { id, model: 'shadow-fixture' });
  await me(p + 'shadow/preferences', { revision: 0, patch: {
    skills: [{ name: '私人指令', prompt: '自定义保密内容' }], memoryEnabled: true, memory: '保密的个人记忆',
  } });
  const { config } = await me(p + 'state');
  let after = 0;
  const send = (text, options) => me(p + 'shadow/send', { text, after: after++, mode: 'model',
    providerRevision: config.providerRevision, scopes: [], useHistory: false, useMemory: false, ...options });
  for (const [name, step] of [
    ['毛选方法', '主要矛盾'], ['哲学决策', '反例'], ['主动学习', '迁移'], ['主线复盘', '对照产出'],
  ]) {
    const task = '两个计划都难以坚持';
    const { turn } = await send('/' + name + ' ' + task);
    assert.equal(turn.prompt, '/' + name + ' ' + task);
    const body = fixture.requests.at(-1).body;
    assert.equal(body.messages.at(-1).content, task);
    assert.ok(body.messages.find(m => m.role === 'system').content.includes(step));
    assert.equal(body.tools?.length || 0, 0);
    assert.doesNotMatch(JSON.stringify(body), /自定义保密内容|保密的个人记忆/);
    const unconfigured = await me(p + 'shadow/send', {
      text: '/' + name + ' 新建待办：练习题目', after, scopes: ['agenda', 'decisions', 'knowledge'], allowWrite: true,
    }, { status: 409 });
    assert.equal(unconfigured.reason, 'model_required');
  }
  const { turn } = await send('合上书就想不起来，应该怎样练习？');
  assert.match(turn.answer, /迁移与复习/);
  assert.deepEqual(turn.attachments.usedSkills, ['主动学习']);
  const requests = fixture.requests.slice(-2).map(r => r.body);
  assert.ok(requests[0].tools.some(t => t.function.name === 'load_skill'));
  assert.doesNotMatch(JSON.stringify(requests[0]), /迁移与复习|自定义保密内容|保密的个人记忆/);
  assert.match(requests[1].messages.find(m => m.role === 'tool').content, /先回忆/);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n, 0);
});

test('自然对话仅加载本账号的已安装技能，成功调用后在历史中留下技能名', async t => {
  const { origin, suite } = await setup(t);
  const requests = [];
  const review = '我刚刚读完第一章，想整理自己的理解和下一次从哪里继续。';
  const outline = '请按我习惯的提纲方法整理这段观察。';
  const endpoint = await serve(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const prompt = body.messages.findLast(message => message.role === 'user')?.content;
    const output = body.messages.findLast(message => message.role === 'tool');
    const name = new Map([[review, '专注阅读复盘'], [outline, 'a17'], ['核对同名技能', '毛选方法'],
      ['核对内置别名', '内置·毛选方法']]).get(prompt);
    const message = name && !output ? { role: 'assistant', content: null, tool_calls: [{ id: 'load', type: 'function',
      function: { name: 'load_skill', arguments: JSON.stringify({ name }) } }] } : { role: 'assistant', content: '继续整理。' };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }] }));
  });
  const admin = browser(origin), first = browser(origin), second = browser(origin);
  await admin('community/login', { email:'admin@01player.test', password:'example-admin-testing-only' });
  const { id } = await admin(p + 'providers/save?scope=shared', { name:'技能测试站点', baseURL:endpoint,
    protocol:'chat', models:['fixture'] });
  await admin(p + 'providers/select?scope=shared', { id, model: 'fixture' });
  await first('community/register', credentials);
  const { user } = await second('community/register', { ...credentials, email:'skill-isolation@01player.test' });
  const { name, prompt } = parseSkillFile(readFileSync(new URL('../shared/skills/shadow-reading-review/SKILL.md', import.meta.url), 'utf8'), 'SKILL.md');
  const recommended = { name, prompt };
  const imported = parseSkillFile('---\nname: a17\ndescription: >-\n  整理场地踏勘的观察提纲。\n  提炼可检查的证据。\n---\n只用导入技能的完整指令处理：{{输入}}', 'SKILL.md');
  await first(p + 'shadow/preferences', { revision:0, patch:{ skills:[recommended, imported] } });
  assert.equal((await first(p + 'state')).shadow.skills[1].description, '整理场地踏勘的观察提纲。 提炼可检查的证据。');
  await second(p + 'profile/save', { preferences:{ bio:'已有技能档案' } });
  suite.db.prepare('INSERT INTO shadow_preferences VALUES(?,?,?)').run(user.id, 1,
    JSON.stringify({ skills:[{ name:'毛选方法', prompt:'玩家原有的同名技能。' }] }));

  const { config } = await first(p + 'state');
  const send = (client, text, options) => client(p + 'shadow/send', { conversationId: randomUUID(),
    text, after:0, providerRevision:config.providerRevision, scopes:[], ...options });
  const offered = request => request.tools?.find(tool => tool.function.name === 'load_skill');
  const instructions = request => request.messages.find(message => message.role === 'tool')?.content;
  const reading = await send(first, review);
  assert.deepEqual(reading.turn.attachments.usedSkills, ['专注阅读复盘']);
  assert.ok(offered(requests.at(-2)).function.parameters.properties.name.enum.includes('专注阅读复盘'));
  assert.match(offered(requests.at(-2)).function.description, /可复述的理解/);
  assert.doesNotMatch(JSON.stringify(requests.at(-2)), /可用的专注记录只说明时间/);
  assert.match(instructions(requests.at(-1)), /可用的专注记录只说明时间/);
  assert.equal(reading.turn.attachments.focus, undefined);
  assert.equal(reading.turn.attachments.task, undefined);
  assert.deepEqual((await first(p + 'shadow/history?conversationId=' + reading.turn.conversationId)).turns[0].attachments.usedSkills,
    ['专注阅读复盘']);

  const custom = await send(first, outline);
  assert.deepEqual(custom.turn.attachments.usedSkills, ['a17']);
  assert.match(offered(requests.at(-2)).function.description, /整理场地踏勘的观察提纲/);
  assert.doesNotMatch(JSON.stringify(requests.at(-2)), /只用导入技能的完整指令/);
  assert.match(instructions(requests.at(-1)), /只用导入技能的完整指令处理：请按我习惯的提纲方法整理这段观察/);
  assert.ok(!requests.at(-1).tools.some(tool => ['read_agenda','prepare_task'].includes(tool.function.name)));

  const denied = await send(second, review);
  assert.equal(denied.turn.attachments.usedSkills, undefined);
  assert.doesNotMatch(JSON.stringify(requests.slice(-2)), /可用的专注记录只说明时间|整理场地踏勘的观察提纲/);
  assert.ok(!offered(requests.at(-2)).function.parameters.properties.name.enum.includes('专注阅读复盘'));
  for (const [prompt, name, hint] of [['核对同名技能','毛选方法',/玩家原有的同名技能/], ['核对内置别名','内置·毛选方法',/主要矛盾/]]) {
    const result = await send(second, prompt);
    assert.deepEqual(result.turn.attachments.usedSkills, [name]);
    assert.match(instructions(requests.at(-1)), hint);
  }
  const ordinary = await send(first, '你好');
  assert.equal(ordinary.turn.attachments.usedSkills, undefined);
  const optOut = await send(first, '这轮不要使用任何技能，帮我安排一下今天');
  assert.equal(optOut.turn.attachments.usedSkills, undefined);
  assert.equal(offered(requests.at(-1)), undefined);
  const privateExcerpt = await send(first, '讨论我刚才贴入的私人摘录', { feishuExcerpt:true });
  assert.equal(privateExcerpt.turn.attachments.usedSkills, undefined);
  assert.equal(offered(requests.at(-1)), undefined);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n, 0);
});

test('删除和恢复原任务由幂等回执跟踪，重放已确认的聊天提案不会复活或覆盖', async t => {
  const {origin,suite} = await setup(t);
  const me = browser(origin), other = browser(origin);
  await me('community/register',credentials);
  await other('community/register',{...credentials,email:'other-trash@example.test'});
  const conversationId=randomUUID();
  const {turn} = await me(p+'shadow/send',{mode:'local',text:'新建今天待办：核对验收材料',conversationId,after:0,scopes:['agenda'],allowWrite:false});
  const confirmation = {seq:turn.seq,conversationId};
  const original = await me(p+'shadow/accept',confirmation);
  const move = {id:original.id,expectedUpdatedAt:original.updatedAt};
  const plan = (await me(p+'shadow/send',{mode:'local',text:'改到明天',conversationId,after:turn.seq,taskId:original.id,scopes:['agenda']})).turn;
  const deleteKey = randomUUID();
  const removed = await me(p+'domains/task.delete',move,{key:deleteKey});
  assert.equal(removed.deletedAt,removed.updatedAt);
  assert.ok(removed.traceId);
  const lookupOptions = {key:deleteKey,headers:{'X-Player-Operation':'domains/task.delete'}};
  assert.equal((await me(p+'tasks/receipt',undefined,lookupOptions)).receipt.updatedAt,removed.updatedAt);
  assert.equal((await other(p+'tasks/receipt',undefined,lookupOptions)).receipt,null);
  const replay = await me(p+'shadow/accept',confirmation);
  assert.deepEqual([replay.id,replay.updatedAt,replay.alreadyAccepted],[original.id,original.updatedAt,true]);
  await me(p+'shadow/accept',{seq:plan.seq,conversationId}, {status:409});
  const history = (await me(p+'shadow/history?conversationId='+conversationId)).turns;
  assert.equal(history.find(item=>item.seq===turn.seq).attachments.task.id,original.id);
  await me(p+'shadow/task?id='+original.id,undefined,{status:404});
  assert.deepEqual((await me(p+'export')).records.tasks,[]);
  const [trash] = (await me(p+'tasks?view=deleted')).groups;
  assert.deepEqual(trash.items.map(r=>r.id),[original.id]);
  const restoreBody={id:original.id,expectedUpdatedAt:removed.updatedAt};
  const restoreKey=randomUUID();
  const restored=await me(p+'domains/task.restore',restoreBody,{key:restoreKey});
  assert.equal(restored.deletedAt,null);
  const {receipt}=await me(p+'tasks/receipt',undefined,{key:restoreKey,headers:{'X-Player-Operation':'domains/task.restore'}});
  assert.deepEqual([receipt.updatedAt,receipt.deletedAt],[restored.updatedAt,null]);
  assert.equal((await me(p+'domains/task.restore',restoreBody,{key:restoreKey})).replayed,true);
  assert.equal((await me(p+'domains/task.delete',move,{key:deleteKey})).deletedAt,removed.deletedAt);
  await me(p+'domains/task.save',{...move,title:'用旧版本编辑'},{status:409});
  await me(p+'shadow/accept',{seq:plan.seq,conversationId}, {status:409});
  assert.equal((await me(p+'shadow/task?id='+original.id)).updatedAt,restored.updatedAt);
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
});

test('手工待办提交前后断连只读核对原回执，跨账号隔离，诊断日志故障不影响事务', async t => {
  const events = [];
  let phase = 'before';
  const log = t.mock.method(console, 'info', (prefix, line) => {
    if (prefix === '[player:task]') events.push(JSON.parse(line));
  });
  const { origin, suite } = await setup(t, undefined, { PLAYER_TASK_DIAGNOSTICS:'1' }, (req, res) => {
    if (!req.url.endsWith('domains/task.save')) return;
    if (phase === 'before') { res.destroy(); return true; }
    if (phase === 'after') res.end = () => res.destroy();
  });
  const author = browser(origin), other = browser(origin);
  const { user } = await author('community/register', credentials);
  await other('community/register', { ...credentials, name:'核对玩家', email:'check-task-receipt@example.test' });
  const operation = p + 'domains/task.save', lookup = p + 'tasks/receipt';
  const key = 'private-key-' + randomUUID(), traceId = randomUUID();
  const opts = { key, headers:{ 'X-Player-Trace': traceId, 'X-Player-Operation':'domains/task.save' } };
  const privateTitle = '私人测试标题（进程日志不得保留）';
  const today = (await author(p + 'state')).taskSummary.today;
  const body = { title:privateTitle, dueDate:today };
  await assert.rejects(author(operation, body, opts));
  assert.equal((await author(lookup, undefined, opts)).receipt, null);

  phase = 'after';
  await assert.rejects(author(operation, body, opts));
  phase = 'normal';
  const { receipt } = await author(lookup, undefined, opts);
  assert.ok(receipt.id && receipt.updatedAt);
  assert.equal(receipt.traceId, traceId);
  assert.equal(receipt.operation, 'domains/task.save');
  const headers = [];
  const onResponse = res => headers.push(res.headers.get('X-Player-Request-Id'));
  const replay = await author(operation, body, {key,onResponse});
  assert.equal(replay.updatedAt, receipt.updatedAt);
  assert.equal(replay.traceId, traceId);
  assert.equal(replay.replayed, true);
  const saved = await author(p + 'shadow/task?id=' + receipt.id, undefined, {onResponse});
  assert.equal(saved.title, privateTitle);
  assert.equal(saved.updatedAt, receipt.updatedAt);
  assert.equal(new Set(headers).size,2);
  assert.ok(headers.every(Boolean));
  assert.equal((await author(p + 'state')).taskSummary.todayCount, 1);
  const [group] = (await author(p + 'tasks?view=today&group=today')).groups;
  assert.deepEqual(group.items.map(t => t.id), [receipt.id]);
  const timeline = await author(p + 'tasks/timeline?start=' + today);
  assert.deepEqual(timeline.days[0], {date:today, count:1, items:group.items});
  assert.deepEqual((await author(p + 'tasks/day?date=' + today)).items, group.items);
  assert.equal((await other(p + 'tasks/day?date=' + today)).count, 0);
  const searchPath = p + 'tasks/search?' + new URLSearchParams({ q: '测试标题（' });
  assert.deepEqual((await author(searchPath)).items, group.items);
  assert.equal((await other(searchPath)).count, 0);
  await author(operation, {...body,title:'另一设备使用原编号提交不同内容'}, {...opts,status:409});
  const oldKey = randomUUID();
  suite.db.prepare('INSERT INTO command_receipts VALUES(?,?,?,?)').run(user.id,oldKey,'historical','{"id":"legacy"}');
  assert.equal((await author(lookup, undefined, {key:oldKey})).receipt,null);
  assert.equal((await other(lookup, undefined, opts)).receipt, null);
  assert.equal((await author(lookup, undefined, {key,headers:{'X-Player-Operation':'shadow/accept'}})).receipt, null);
  await other(p + 'shadow/task?id=' + receipt.id, undefined, {status:404});
  await other(lookup, undefined, {...opts,status:401,displayedOwner:user.id});
  await author(operation, { id:receipt.id, expectedUpdatedAt:'old', status:'done' }, { status:409 });
  assert.equal(suite.db.prepare('SELECT count(*) AS n FROM tasks').get().n,1);
  const sameTrace = events.filter(e => e.traceId === traceId);
  assert.ok(sameTrace.some(e => e.outcome === 'task_committed'));
  assert.ok(sameTrace.some(e => e.outcome === 'receipt_replayed'));
  assert.ok(sameTrace.some(e => e.reason === 'response_interrupted'));
  assert.ok(events.some(e => e.reason === 'task_version_conflict'));
  const allowed = new Set(['at','version','traceId','requestId','route','stage','outcome','status','reason','elapsedMs']);
  assert.ok(events.every(event => Object.keys(event).every(k => allowed.has(k))));
  for (const secret of [key, privateTitle, user.id, credentials.password, credentials.email])
    assert.ok(!JSON.stringify(events).includes(secret));
  const badTrace = 'fake-trace-bearing-private-content';
  await author(p + 'tasks',undefined,{ headers:{ 'X-Player-Trace':badTrace } });
  assert.ok(!JSON.stringify(events).includes(badTrace));
  for (const secret of [user.id,randomUUID()]) {
    await author(p + 'tasks',undefined,{key:secret, headers:{ 'X-Player-Trace':secret }});
    assert.ok(!JSON.stringify(events).includes(secret));
  }
  await author(p + 'tasks',undefined,{ headers:{ 'X-Player-Trace':user.id }});
  assert.ok(!JSON.stringify(events).includes(user.id));
  log.mock.mockImplementation(() => { throw new Error('log writer closed'); });
  const done = await author(operation, { id:saved.id, expectedUpdatedAt:saved.updatedAt, status:'done' });
  assert.ok(done.updatedAt > saved.updatedAt);
  assert.equal((await author(p + 'state')).taskSummary.todayDoneCount,1);
});

test('对话提案、异端确认和两种回执按原诊断编号与提交版本核对', async t => {
  const logs = [];
  t.mock.method(console, 'info', (prefix, line) => {
    if (prefix === '[player:task]') logs.push(JSON.parse(line));
  });
  const { origin, suite } = await setup(t, undefined, { PLAYER_TASK_DIAGNOSTICS:'1' });
  const phone = browser(origin), laptop = browser(origin);
  const { user } = await phone('community/register', credentials);
  await laptop('community/login', {email:credentials.email,password:credentials.password});
  const traceId = randomUUID();
  const sendKey = randomUUID();
  const send = { mode:'local', text:'新建明天待办：私人项目文本', scopes:['agenda'], after:0, allowWrite:false };
  const { turn } = await phone(p + 'shadow/send', send, { key:sendKey, headers:{'X-Player-Trace':traceId} });
  assert.equal(turn.attachments.traceId,traceId);
  assert.ok(turn.attachments.proposal);
  const lookup = (key, operation) => laptop(p + 'tasks/receipt',undefined, {key,headers:{'X-Player-Operation':operation}});
  const { receipt:proposed } = await lookup(sendKey,'shadow/send');
  assert.equal(proposed.seq,turn.seq);
  assert.equal(proposed.conversationId,turn.conversationId);
  assert.equal(proposed.traceId,traceId);
  assert.equal(proposed.kind,'proposal');
  assert.equal(proposed.id,undefined);
  const count = () => suite.db.prepare('SELECT count(*) n FROM tasks WHERE owner_id=?').get(user.id).n;
  assert.equal(count(),0);
  const acceptKey = randomUUID();
  const body = { seq:turn.seq, conversationId:turn.conversationId };
  const saved = await laptop(p + 'shadow/accept', body, { key:acceptKey, headers:{'X-Player-Trace':randomUUID()} });
  assert.equal(saved.traceId,traceId);
  const { receipt } = await lookup(acceptKey,'shadow/accept');
  assert.equal(receipt.id,saved.id);
  assert.equal(receipt.updatedAt,saved.updatedAt);
  assert.equal(receipt.traceId,traceId);
  assert.equal(receipt.conversationId,turn.conversationId);
  assert.equal(count(),1);
  const replay = await phone(p + 'shadow/accept',body,{key:acceptKey});
  assert.equal(replay.updatedAt,saved.updatedAt);
  assert.equal(replay.replayed,true);
  assert.deepEqual((await lookup(sendKey,'shadow/send')).receipt,proposed);
  assert.equal((await lookup(acceptKey,'shadow/send')).receipt,null);
  assert.equal(count(),1);
  const same = logs.filter(e => e.traceId === traceId);
  for (const outcome of ['proposal_saved','task_committed','receipt_replayed']) assert.ok(same.some(e => e.outcome === outcome));
  for (const term of [send.text, credentials.email, sendKey, acceptKey, user.id]) assert.ok(!JSON.stringify(logs).includes(term));
});

test('模型超时流式响应记录业务错误码，无待办和轮次落库', async t => {
  const logs = [];
  t.mock.method(console,'info',(prefix,line) => { if (prefix === '[player:task]') logs.push(JSON.parse(line)); });
  const upstream = await serve(t, (_req,res) => { res.writeHead(504); res.end(); });
  const { origin,suite } = await setup(t, undefined, { PLAYER_TASK_DIAGNOSTICS:'1' });
  const admin = browser(origin), player = browser(origin);
  await admin('community/login', {email:'admin@01player.test',password:'example-admin-testing-only'});
  const {user} = await player('community/register',credentials);
  await admin(p + 'providers/save', {name:'timeout',protocol:'chat',baseURL:upstream,models:['task-timeout']});
  const {config} = await player(p + 'state');
  const key = randomUUID(), trace = randomUUID(), text = '请参考笔记，拟一项我的私人安排';
  const error = await player(p + 'shadow/send', { mode:'model', providerRevision:config.providerRevision,
    after:0, conversationId:randomUUID(), scopes:['agenda'], text }, {
    key, accept:'application/x-ndjson', headers:{'X-Player-Trace':trace}, onResponse:res => {
      assert.equal(res.status,200);
      assert.equal(res.headers.get('content-type'),'application/x-ndjson; charset=utf-8');
      assert.equal(res.headers.get('x-player-trace'),trace);
      assert.ok(res.headers.get('x-player-request-id'));
    },
  });
  assert.equal(error.status,504);
  assert.equal(error.reason,'model_timeout');
  for (const table of ['tasks','shadow_turns','command_receipts'])
    assert.equal(suite.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE owner_id=?').get(user.id).n,0);
  assert.ok(logs.some(e => e.traceId === trace && e.status === 504 && e.reason === 'model_timeout'));
  for (const secret of [text,key,user.id]) assert.ok(!JSON.stringify(logs).includes(secret));
});
