import { exportTurnImages, readTurnImage, removeTurnImage } from './shadow-media.mjs';
import { shadowTurn, shadowHistory, shadowExcerpt, acceptProposal, changePlanSource, dismissProposal } from './shadow.mjs';
import { createVoiceGateway, voiceOwner } from './voice.mjs';
import { taskDay, taskPage, taskRow, taskSearch, taskTimeline } from './planning.mjs';
import { checkLampSimulatorAccess, lampAction, lampOutput, lampState } from './lamp-device.mjs';
import { lampLinkState, createLampPairLimiter, issueLampPairCode, lampDeviceRequest, resetLampConnections } from './lamp-link.mjs';
import { changeLampSchedule, lampScheduleState, startLampScheduler } from './lamp-schedules.mjs';
import { taskDiagnostics } from './task-diagnostics.mjs';
import { taskChangeRoutes } from '../shared/task-operations.js';
import { createShadowJobs } from './shadow-jobs.mjs';
import { planScheduleTask, schedulePlanRevision } from './shadow-schedule-plan.mjs';
import { manageConversations, shadowConversations } from './shadow-conversations.mjs';
import { providerList, saveProvider, removeProvider, selectModel } from './model-providers.mjs';
import { providerOperation } from './shadow-protocol.mjs';
import { isDeepStrictEqual } from 'node:util';
import { networkAction } from './shadow-network.mjs';
import { saveSocialSiteSettings } from './social-privacy.mjs';
import { shadowPreferences, saveShadowPreferences } from './shadow-preferences.mjs';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createCommunityApi } from '../community/server/community-api.mjs';
import { sameOriginSubmission } from '../community/server/community-input.mjs';
import { clientAddress } from '../community/server/community-rate-limits.mjs';
import { createTrafficControl, playerBodyLimit, releaseAfterResponse } from './traffic.mjs';
import { command, committedCommand, ensurePlayer, openStore, problem, taskReceipt } from './db.mjs';
import { healthAction, healthView, timelinePage } from './health.mjs';
import { healthEvidence } from './health-evidence.mjs';
import { changeRhythm, purgeExpiredRhythm, rhythmExport, rhythmSettings, rhythmState } from './rhythm.mjs';
import { readRhythmWeather, searchRhythmRegions } from './rhythm-weather.mjs';
import { localDay } from './domain-common.mjs';
import { uploadRunChunk, prepareRunFinish, finishRun, listRuns, runRoute, runSplits } from './runs.mjs';
import { personalAction, knowledgePage, knowledgeDocument, previewKnowledge } from './personal-modules.mjs';
import { readPlayerState } from './player-state.mjs';
import { createPlayerPresence, friendDirectory, searchPlayers, socialActions, socialProfile, squarePage, squarePopulation } from './domain-social.mjs';
import { postComments, visiblePost } from './social-reactions.mjs';
import { pendingSocialReports, reviewSocialContent } from './social-reports.mjs';
import { domainAction, domainView, practiceDetail } from './domains.mjs';
import { weeklyCourses } from './domain-calendar.mjs';
import { acknowledgeReward, rewardPulse } from './rewards.mjs';
import { changeFundEntry, readFundPage, validateFundMonth } from './funds-ledger.mjs';
import { saveSupplies, supplyReport } from './survival.mjs';
import { analyze, citation, probe } from './ai.mjs';
import { decisionEvidence } from './decision-evidence.mjs';
import { createWhoop } from './whoop.mjs';
import { hevyAction } from './hevy.mjs';
import { createFeishu, exportFeishu } from './feishu.mjs';
import { createWecom } from './wecom.mjs';
import { createSpatialCoach } from './spatial-coach.mjs';
import {
  loadKey,
  publicProfile,
  saveModel,
  saveProfile,
  validateZone,
} from './settings.mjs';
import { backupBeforeUpgrade, bootstrap, lockDirectory, verifyConnectionKey } from './storage.mjs';
import { paths, root, checkStorageLocation } from './paths.mjs';
import { createOperations } from './operations.mjs';
import { createOpsHost } from './ops-host.mjs';
import { mayScrape } from './ops-external.mjs';

function send(res, status, result) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(result));
}
async function input(req, limit = playerBodyLimit, tooLarge) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) problem(413, tooLarge || (limit === playerBodyLimit ? '文件过大，请拆成小于 5 MB 的批次。' : '音频块过大。'));
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  problem(400, '请求必须包含有效的 JSON 对象。');
}
// These short authenticated routes can absorb a shared school's arrival burst
// while uploads, upstream calls and anonymous traffic retain the fixed budgets.
const shortReads = new Set([
  '/api/community/session', '/api/player/v1/state', '/api/player/v1/square', '/api/player/v1/square/count', '/api/player/v1/friends',
  '/api/player/v1/social/search', '/api/player/v1/social/profile', '/api/player/v1/social/comments',
]);
const domainPrefix = '/api/player/v1/domains/';
function socialEntry(req, path) {
  if (req.method === 'GET') return shortReads.has(path);
  const size = Number(req.headers['content-length']);
  if (req.method !== 'POST' || !Number.isSafeInteger(size) || size < 0 || size > 16 * 1024) return false;
  return path === '/api/player/v1/rewards/pulse' ||
    (path.startsWith(domainPrefix) && socialActions.has(path.slice(domainPrefix.length)));
}

function originCheck(req, secure) {
  if (req.headers['x-player-request'] !== '1' || !sameOriginSubmission(req, secure))
    problem(403, '请从玩家页面提交操作。');
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''))
    problem(415, '需要 JSON 格式的请求。');
}
function exportData(db, user) {
  const domains = domainView(db, user.id, { full: true });
  const records = {};
  records.lamp = lampState(db, user.id, Date.now(), { fullHistory: true });
  records.lamp.schedules = records.lamp.device
    ? lampScheduleState(db, user.id, records.lamp.device.id, { fullHistory: true }).history : [];
  // A future credential or moderation table must never silently become exportable.
  const publicFacts = `SELECT a.id FROM activities a JOIN activities root ON root.owner_id=a.owner_id
    AND root.id=COALESCE(a.merged_into,a.id) JOIN activity_inputs i ON i.activity_id=a.id
    WHERE a.owner_id=? AND root.deleted_at IS NULL AND i.withdrawn_at IS NULL`;
  records.activities = db
    .prepare('SELECT * FROM activities WHERE id IN (' + publicFacts + ')')
    .all(user.id);
  for (const name of [
    'activity_inputs',
    'activity_sources',
    'health_observations',
    'workout_exercises',
    'workout_sets',
    'trip_entries',
    'run_sessions',
    'run_track_chunks',
    'reading_entries',
    'practice_reviews',
    'journals',
    'shared_contributions',
  ]) {
    records[name] = db
      .prepare(
        'SELECT * FROM ' + name + ' WHERE owner_id=? AND activity_id IN (' + publicFacts + ')',
      )
      .all(user.id, user.id);
  }
  for (const name of [
    'goal_revisions',
    'goals',
    'tasks',
    'reflections',
    'courses',
    'vehicles',
    'books',
    'excerpts',
    'skills',
    'practices',
    'achievements',
    'training_imports',
    'knowledge_documents',
    'personal_checkins',
    'focus_sessions',
    'supply_reports',
    'fund_entries',
    'coach_delegations',
    'shadow_conversations',
    'shadow_turns',
    'shadow_preferences',
    'square_posts',
    'square_comments',
    'square_likes',
  ]) {
    records[name] = db.prepare('SELECT * FROM ' + (name === 'tasks' ? 'active_tasks' : name) + ' WHERE owner_id=?').all(user.id);
  }
  records.decisions = db.prepare(`SELECT d.* FROM decisions d LEFT JOIN activities a ON a.id=d.activity_id
    WHERE d.owner_id=? AND (d.activity_id IS NULL OR (a.deleted_at IS NULL AND a.merged_into IS NULL))`).all(user.id);
  records.decision_evidence = domains.decisions.filter(d => d.hasEvidence).flatMap(d =>
    decisionEvidence(db, user.id, d.id).map(row => ({ decision_id: d.id, reference: row.id }))
  );
  records.reward_unlocks = db
    .prepare(
      'SELECT achievement_id,unlocked_at FROM reward_unlocks WHERE owner_id=? ORDER BY unlocked_at,achievement_id',
    )
    .all(user.id);
  records.encountered_events = db
    .prepare(
      "SELECT event_id,created_at FROM reward_deliveries WHERE owner_id=? AND kind='event' ORDER BY created_at,id",
    )
    .all(user.id);
  return {
    format: '01player-personal-v1',
    exportedAt: new Date().toISOString(),
    player: publicProfile(db, user),
    records,
    domains,
  };
}
export function createSuite({ env = process.env, transport, whoopFetch, feishuAdapters, wecomAdapters, opsOptions } = {}) {
  const traffic = createTrafficControl(env);
  const limitLampPairs = createLampPairLimiter();
  const p = paths(env);
  checkStorageLocation(p.dir);
  checkStorageLocation(p.backupRoot);
  const release = lockDirectory(p.dir);
  let db, community, key, shadowJobs, whoop;
  const operations = createOpsHost(() => createOperations(p,env,db,opsOptions), opsOptions?.retryMs);
  const ops = operations.get;
  const stopOperations = operations.stop;
  const voice = createVoiceGateway(env);
  let rhythmCleanup, lampTimer;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(rhythmCleanup);
    clearInterval(lampTimer);
    const stopped = stopOperations();
    voice.close();
    whoop?.close();
    try {
      shadowJobs?.close();
      db?.close();
    } finally {
      try {
        community?.close();
      } finally {
        release();
      }
    }
    return stopped;
  }
  try {
    if (existsSync(p.database) && (!existsSync(p.identity) || !existsSync(join(p.dir, 'keys.bin'))))
      throw Error('玩家库已有数据，身份文件或密钥缺失，请从对应备份恢复。');
    const setup = bootstrap(p, env);
    community = createCommunityApi({
      dataFile: p.identity,
      demo: p.demo,
      secure: env.PLAYER_HTTPS === '1',
      publicRoot: join(root, 'community/public'),
      staffSecret: env.COMMUNITY_STAFF_BRIDGE_SECRET,
      adminEmail: env.COMMUNITY_ADMIN_EMAIL,
      adminPassword: env.COMMUNITY_ADMIN_PASSWORD,
      ...setup,
    });
    backupBeforeUpgrade(p);
    key = loadKey(p.dir);
    db = openStore(p.database, { instanceId: community.instanceId, demo: p.demo });
    verifyConnectionKey(db, key, { sample: true });
    whoop = createWhoop({ db, key, env, demo: p.demo, transport: whoopFetch, accountRevision: community.activeAccountRevision });
    purgeExpiredRhythm(db);
    rhythmCleanup = setInterval(() => purgeExpiredRhythm(db), 60_000).unref();
    resetLampConnections(db);
    lampTimer = startLampScheduler(db);
    shadowJobs = createShadowJobs({
      db, key, accountRevision: community.activeAccountRevision, plan: planScheduleTask, calendarRevision: schedulePlanRevision,
      reserveCapacity: mode => traffic.enterShadowUpstream({ mode, text: '' }),
    });
  } catch (e) {
    close();
    throw e;
  }
  const context = { db, key, demo: p.demo, transport, pendingHevy: new Map() };
  const feishu = createFeishu({ db, key, env, demo: p.demo, adapters: feishuAdapters });
  const coach = createSpatialCoach(db, env);
  const wecom = createWecom({ db, key, env, demo: p.demo, readTask: feishu.readTask, fetchWebhook: wecomAdapters?.fetchWebhook });
  const pendingShadow = new Map();
  const presence = createPlayerPresence();
  const handle = async (req, res, next) => {
    const prefix = '/api/player/v1/';
    let release, releaseCostly, releaseBody, releaseShadowUpstream, controller, diagnostic, url;
    let executingCommand = false;
    const abortOnClose = () => {
      if (!res.writableFinished) controller?.abort();
    };
    try {
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        problem(400, '接口地址格式不正确。');
      }
      if (!url.pathname.startsWith('/api/')) return next();
      try { operations.peek()?.measure(url.pathname,res,req.method); }
      catch { /* Business requests are independent of monitoring availability. */ }
      if (url.pathname.startsWith(prefix))
        diagnostic = taskDiagnostics(req, res, url.pathname.slice(prefix.length), env.PLAYER_TASK_DIAGNOSTICS === '1');
      const peer = clientAddress(req, env.PLAYER_HTTPS === '1');
      const visitor = socialEntry(req, url.pathname) && community.resolveUser(req);
      if (visitor) {
        await traffic.checkPeer(peer);
        release = await traffic.enterSocial(peer, visitor.id, res);
      } else {
        release = traffic.enter(peer);
        await traffic.checkPeer(peer);
      }
      if (url.pathname.startsWith('/api/lamp/v1/')) {
        if (req.method !== 'POST') problem(405,'请用 POST 提交设备请求。');
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) problem(415,'设备请求需要 JSON。');
        const deviceAction = url.pathname.slice('/api/lamp/v1/'.length);
        if (deviceAction === 'pair') await limitLampPairs(peer);
        releaseBody = traffic.reserveBody(req.headers['content-length']);
        const body = await input(req,2048,'设备请求过大。');
        return send(res,200,lampDeviceRequest(db,deviceAction,req.headers.authorization,body));
      }
      if (!url.pathname.startsWith(prefix)) {
        if (visitor && community.resolveUser(req)?.id === visitor.id) presence.touch(visitor.id);
        return await community(req, res, next);
      }
      if (req.method === 'GET' && url.pathname === prefix + 'square/count') {
        if (visitor && community.resolveUser(req)?.id === visitor.id) presence.touch(visitor.id);
        return send(res, 200, { ...squarePopulation(db), onlineCount: presence.count() });
      }
      if (url.pathname === prefix+'ops/metrics') {
        if (!mayScrape(join(p.dir,'operations'),env,req.headers.authorization)) problem(401,'抓取指标需要实例授权。');
        return await ops().scrape(req,res);
      }
      if (req.method === 'GET' && url.pathname === prefix + 'voice/ready') {
        const voiceStatus = voice.readiness();
        return send(res, voiceStatus.status === 'ready' ? 200 : 503, voiceStatus);
      }
      const user = community.resolveUser(req);
      diagnostic?.exclude(user?.id);
      if (url.pathname.startsWith(prefix + 'voice/')) {
        if (req.method !== 'POST') problem(405, '请使用 POST 提交音频。');
        const action = url.pathname.slice((prefix + 'voice/').length);
        if (!['start', 'chunk', 'finish', 'cancel'].includes(action)) problem(404, '语音操作不存在。');
        const secure = env.PLAYER_HTTPS === '1';
        originCheck(req, secure);
        const owner = voiceOwner(user, req, res, secure);
        releaseBody = traffic.reserveBody(req.headers['content-length']);
        const body = await input(req, 24 * 1024);
        const checkAccount = () => {
          if (community.resolveUser(req)?.id !== user?.id) problem(401, '当前登录已变更。');
        };
        checkAccount();
        const response = await voice.handle(action, owner, peer, body);
        checkAccount();
        return send(res, 200, response);
      }
      const oauthSession = () => createHash('sha256')
        .update((req.headers.cookie || '').match(/(?:^|;\s*)lingyi_session=([^;]+)/)?.[1] || '').digest('hex');
      if (req.method === 'GET' && url.pathname === prefix + 'whoop/callback') {
        const result = user ? await whoop.callback(user.id, oauthSession(), url.searchParams,
          () => { if (community.resolveUser(req)?.id !== user.id) problem(401, '登录已失效。'); },
          () => ensurePlayer(db, user.id, { name: user.name })) : 'invalid';
        res.writeHead(303, { Location: '/player/?whoop=' + result + '#interconnect-whoop', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (req.method === 'GET' && url.pathname === prefix + 'feishu/callback') {
        const {result, returnPage} = user ? await feishu.callback(user.id, oauthSession(), url.searchParams,
          () => { if (community.resolveUser(req)?.id !== user.id) problem(401, '登录已失效。'); },
          () => ensurePlayer(db, user.id, { name: user.name }), { includeReturnPage:true }) : {result:'invalid', returnPage:'connections'};
        res.writeHead(303, { Location: '/player/?feishu=' + result + '#' + returnPage, 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (!user) problem(401, '登录后可以保存到你的玩家档案。');
      // Another tab may have switched the shared website cookie since this
      // screen loaded. Its displayed owner's draft must stay with that owner.
      const displayedOwner = req.headers['x-player-identity'];
      if (displayedOwner && displayedOwner !== user.id)
        problem(401, '当前登录账号已变更，请重新打开玩家档案。');
      let route;
      try {
        route = decodeURIComponent(url.pathname.slice(prefix.length));
      } catch {
        problem(400, '接口地址格式不正确。');
      }
      if (!diagnostic && url.pathname !== prefix + route) {
        diagnostic = taskDiagnostics(req, res, route, env.PLAYER_TASK_DIAGNOSTICS === '1');
        diagnostic?.exclude(user.id);
      }
      const [group, action, extra] = route.split('/');
      const modelSettings = group === 'providers' || (group === 'ai' && ['config', 'test'].includes(action));
      const scope = url.searchParams.get('scope') ?? (user.role === 'admin' ? 'shared' : 'personal');
      if (modelSettings && !['shared', 'personal'].includes(scope)) problem(400, '请选择个人或全站配置。');
      const providerOwner = scope === 'personal' ? user.id : null;
      const requireCurrentUser = () => {
        const current = community.resolveUser(req);
        if (current?.id !== user.id) problem(401, '登录已失效。');
        if (group === 'ops' && current.role !== 'admin') problem(403,'仅社区管理员可进入运营后台。');
        if (modelSettings && providerOwner === null && current.role !== 'admin')
          problem(403, '仅管理员可以修改全站模型配置。');
        if ((route === 'social/reports' || route === 'social/review') && current.role !== 'admin')
          problem(403, '仅管理员可以审核举报。');
        if (route === 'social/site' && current.role !== 'admin') problem(403, '仅管理员可以修改全站社交设置。');
      };
      const accountRevision = () => {
        const revision = community.activeAccountRevision(user.id);
        if (revision === undefined) problem(403, '玩家账号已停用。');
        return revision;
      };
      const deviceZone = validateZone(req.headers['x-player-timezone'] || 'Asia/Shanghai');
      requireCurrentUser();
      presence.touch(user.id);
      if (req.method === 'GET') {
        if (group === 'ops') {
          if (extra !== undefined) problem(404,'运营接口不存在。');
          if (action === 'patch') {
            const name=url.searchParams.get('file');
            const patch=ops().downloadPatch(name);
            res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':patch.length,
              'Content-Disposition':'attachment; filename="'+name+'"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
            res.end(patch);
            return;
          }
          const result = await ops().read(action,url.searchParams);
          requireCurrentUser();
          return send(res,200,result);
        }
        if (route === 'coach/jobs') return send(res,200,coach.list(user.id,url.searchParams.get('conversationId'),url.searchParams.get('before')));
        if (route === 'rhythm/state') {
          const { timezone } = publicProfile(db,user,deviceZone);
          return send(res,200,rhythmState(db,user.id,timezone,{accountRevision:accountRevision(),
            wake:url.searchParams.get('wake') ?? 'nearest'}));
        }
        if (route === 'rhythm/regions') return send(res,200,{regions:searchRhythmRegions(url.searchParams.get('q'))});
        if (route === 'rhythm/weather') {
          controller = new AbortController();
          res.once('close', abortOnClose);
          if (res.destroyed) controller.abort();
          const { signal } = controller;
          const { timezone } = publicProfile(db,user,deviceZone);
          const saved = rhythmSettings(db,user.id);
          const day = localDay(Date.now(),timezone);
          const regionKey = saved.enabled ? saved.regionKey : '';
          const weather = regionKey ? await readRhythmWeather({regionKey,day,timezone,signal}) : null;
          requireCurrentUser();
          if (rhythmSettings(db,user.id).version !== saved.version || publicProfile(db,user,deviceZone).timezone !== timezone ||
              localDay(Date.now(),timezone) !== day) problem(409, '作息设置、日期或时区已更新，请刷新。');
          return send(res,200,{weather,regionKey,day});
        }
        if (route === 'lamp/state') return send(res, 200, lampState(db, user.id));
        if (route === 'lamp/schedule') return send(res, 200, lampScheduleState(db, user.id, url.searchParams.get('deviceId')));
        if (route === 'lamp/output') return send(res, 200, lampOutput(db, user.id, url.searchParams.get('deviceId')));
        if (route === 'interconnect/status') {
          const label = status => status.setup ? 'setup' : status.state;
          const device = db.prepare('SELECT id FROM lamp_devices WHERE owner_id=?').get(user.id);
          return send(res, 200, { whoop: label(whoop.summary(user.id)), feishu: label(feishu.summary(user.id)),
            lamp: !device ? 'disconnected' : lampLinkState(db,user.id,device.id,Date.now()).paired ? 'paired' : 'virtual' });
        }
        if (route === 'whoop/previous') return send(res, 200, whoop.previousCopy(user.id,url.searchParams.get('id')));
        if (route === 'whoop/status') return send(res, 200, whoop.status(user.id));
        if (route === 'feishu/status') return send(res, 200, feishu.status(user.id));
        if (route === 'wecom/status') return send(res, 200, wecom.status(user.id));
        if (route === 'feishu/document') return send(res, 200, feishu.localDocument(user.id, url.searchParams.get('id')));
        if (route === 'providers/list') return send(res, 200, providerList(db, key, providerOwner, url.searchParams.get('scope') === 'personal'));
        if (route === 'shadow/jobs') return send(res, 200, shadowJobs.list(user.id, url.searchParams.get('before')));
        if (route === 'shadow/job') return send(res, 200, shadowJobs.get(user.id, url.searchParams.get('id')));
        if (route === 'shadow/conversations')
          return send(res, 200, shadowConversations(db, user.id, url.searchParams.get('before'), url.searchParams.get('q')));
        if (route === 'shadow/history')
          return send(
            res,
            200,
            shadowHistory(db, user.id, url.searchParams.get('before'), url.searchParams.get('conversationId')),
          );
        if (route === 'shadow/image') return send(res, 200, readTurnImage(db,key,user.id,url.searchParams.get('seq')));
        if (route === 'shadow/excerpt')
          return send(
            res,
            200,
            shadowExcerpt(db, user.id, url.searchParams.get('id'), url.searchParams.get('conversationId')),
          );
        if (route === 'tasks/receipt') {
          const receipt = taskReceipt(db, user.id, req.headers['idempotency-key'], req.headers['x-player-operation']);
          diagnostic?.bind(receipt?.traceId);
          diagnostic?.event('lookup', receipt ? 'found' : 'unknown', 200);
          return send(res, 200, { receipt });
        }
        if (route === 'tasks/search') return send(res, 200, taskSearch(db, user.id, {
          q: url.searchParams.get('q'), goalId: url.searchParams.get('goalId'), cursor: url.searchParams.get('cursor'),
        }, { zone: deviceZone }));
        if (route === 'tasks/timeline') return send(res, 200, taskTimeline(db, user.id, {
          start: url.searchParams.get('start'), goalId: url.searchParams.get('goalId'),
        }, { zone: deviceZone }));
        if (route === 'tasks/day') return send(res, 200, taskDay(db, user.id, {
          date: url.searchParams.get('date'), goalId: url.searchParams.get('goalId'), cursor: url.searchParams.get('cursor'),
        }, { zone: deviceZone }));
        if (route === 'tasks') {
          const page = taskPage(db, user.id, {
            view: url.searchParams.get('view') ?? 'today', group: url.searchParams.get('group'),
            cursor: url.searchParams.get('cursor'), goalId: url.searchParams.get('goalId'),
          }, { zone: deviceZone });
          return send(res, 200, page);
        }
        if (route === 'practice') return send(res, 200, practiceDetail(db, user.id, url.searchParams.get('id')));
        if (route === 'shadow/task-source') {
          const task = taskRow(db, user.id, url.searchParams.get('id'));
          if (!task) problem(404, '待办不存在或已移入回收站。');
          return send(res, 200, { source: shadowJobs.taskSource(user.id, task.id) });
        }
        if (route === 'shadow/task') {
          const task = taskRow(db, user.id, url.searchParams.get('id'));
          if (!task) problem(404, '待办不存在或已移入回收站。');
          task.goalTitle = task.goalId ? db.prepare('SELECT title FROM goals WHERE owner_id=? AND id=?').get(user.id, task.goalId)?.title : null;
          task.courseTitle = task.courseId ? db.prepare('SELECT title FROM courses WHERE owner_id=? AND id=?').get(user.id, task.courseId)?.title : null;
          task.practiceTitle = task.practiceId ? db.prepare('SELECT title FROM practices WHERE owner_id=? AND id=?').get(user.id, task.practiceId)?.title : null;
          const source = db.prepare('SELECT id FROM shadow_jobs WHERE owner_id=? AND task_id=? AND agenda_grant=1').get(user.id, task.id);
          return send(res, 200, source && shadowJobs.get(user.id, source.id).state === 'saved' ? { ...task, sourceJobId: source.id } : task);
        }
        if (route === 'shadow/decision') {
          const row = db
            .prepare(
              `SELECT d.id,d.title,d.choice,d.reason,d.result FROM decisions d LEFT JOIN activities a ON a.id=d.activity_id WHERE d.owner_id=? AND d.id=? AND (d.activity_id IS NULL OR (a.deleted_at IS NULL AND a.merged_into IS NULL))`,
            )
            .get(user.id, url.searchParams.get('id'));
          if (!row) problem(404, '决定不存在。');
          return send(res, 200, row);
        }
        const compact = req.headers['x-player-view'] === 'compact';
        if (route === 'state' || route === 'timeline') res.setHeader('Vary', 'X-Player-View');
        if (route === 'state') {
          const state = readPlayerState(db, user, deviceZone, p.demo, Date.now(), { compact });
          return send(res, 200, { ...state, whoopNotice:whoop.notice(user.id,state.player.timezone) });
        }
        if (route === 'ledger') return send(res, 200, readFundPage(db, user.id, url.searchParams.get('month'), {
          cursor: url.searchParams.get('cursor'), version: url.searchParams.get('version'),
        }));
        if (route === 'personal/supplies') return send(res, 200, { report: supplyReport(db, user.id) });
        if (route === 'health/evidence')
          return send(
            res,
            200,
            healthEvidence(db, user.id, {
              metric: url.searchParams.get('metric'),
              cursor: url.searchParams.get('cursor'),
              limit: Number(url.searchParams.get('limit') ?? 20),
            }),
          );
        if (route === 'square')
          return send(res, 200, { ...squarePage(db, user.id, url.searchParams.get('cursor'), url.searchParams.get('audience') ?? 'square'), onlineCount: presence.count() });
        if (route === 'social/reports') return send(res, 200, pendingSocialReports(db));
        if (route === 'social/search') return send(res, 200, searchPlayers(db, user.id, url.searchParams.get('q')));
        if (route === 'social/comments')
          return send(res, 200, postComments(db, user.id, url.searchParams.get('id'), url.searchParams.get('cursor')));
        if (route === 'social/profile') return send(res, 200, socialProfile(db, user.id, url.searchParams.get('id'), url.searchParams.get('cursor')));
        if (route === 'friends')
          return send(
            res,
            200,
            friendDirectory(db, user.id, {
              section: url.searchParams.get('section') ?? 'relationships',
              cursor: url.searchParams.get('cursor'),
              playerId: url.searchParams.get('playerId'),
              status: url.searchParams.get('status'),
            }),
          );
        if (route === 'timeline') {
          const read = compact ? timelinePage : healthView;
          return send(res, 200, read(db, user.id, {
            cursor: url.searchParams.get('cursor') || undefined,
            limit: Number(url.searchParams.get('limit') || 40),
          }));
        }
        if (route === 'courses/week') {
          const { timezone } = publicProfile(db, user, deviceZone);
          return send(res, 200, weeklyCourses(db, user.id, timezone, url.searchParams.get('date')));
        }
        if (route === 'decisions/evidence')
          return send(res, 200, { records: decisionEvidence(db, user.id, url.searchParams.get('id')) });
        if (route === 'runs')
          return send(res, 200, listRuns(db, user.id, {
            cursor: url.searchParams.get('cursor'), limit: Number(url.searchParams.get('limit') ?? 20),
          }));
        if (route === 'runs/splits') {
          releaseCostly = await traffic.enterCostly('GET', route, user.id);
          const check = () => {
            if (res.destroyed) problem(499, '请求已结束。');
            requireCurrentUser();
          };
          check();
          const result = await runSplits(db, user.id, url.searchParams.get('id'), check);
          check();
          return send(res, 200, result);
        }
        if (route === 'runs/route')
          return send(res, 200, runRoute(db, user.id, {
            id: url.searchParams.get('id'), cursor: url.searchParams.get('cursor'),
          }));
        if (route === 'personal/knowledge')
          return send(res, 200, knowledgePage(db, user.id, url.searchParams.get('cursor')));
        if (route === 'personal/document')
          return send(res, 200, knowledgeDocument(db, user.id, url.searchParams.get('id')));
        if (group === 'citations' && action && extra === undefined)
          return send(res, 200, citation(db, user.id, route.slice('citations/'.length)));
        if (route === 'export') {
          releaseCostly = await traffic.enterCostly('GET', route, user.id);
          requireCurrentUser();
          res.setHeader('Content-Disposition', 'attachment; filename="01player-export.json"');
          const data = exportData(db, user);
          data.records.shadow_saved_images = exportTurnImages(db,key,user.id);
          data.records.rhythm = rhythmExport(db,user.id,accountRevision());
          data.records.whoop = whoop.copy(user.id);
          data.records.whoop_previous = whoop.exportPrevious(user.id);
          data.records.feishu_documents = exportFeishu(db, key, user.id);
          data.records.feishu_publications = db.prepare(`SELECT note_id AS noteId,space_id AS spaceId,node_token AS nodeToken,
            block_id AS blockId,published_at AS publishedAt FROM feishu_publications WHERE owner_id=? AND block_id IS NOT NULL`).all(user.id);
          data.records.shadow_jobs = db.prepare('SELECT id FROM shadow_jobs WHERE owner_id=? ORDER BY created_at,id')
            .all(user.id).map(({ id }) => shadowJobs.get(user.id, id));
          return send(res, 200, data);
        }
        problem(404, '接口不存在。');
      }
      if (req.method !== 'POST') problem(405, '请求方式不正确。');
      if (!group || !action || extra !== undefined) problem(404, '操作不存在。');
      originCheck(req, env.PLAYER_HTTPS === '1');
      const reqKey = String(req.headers['idempotency-key'] || '');
      if (!reqKey || reqKey.length > 160) problem(400, '缺少有效的操作编号。');
      if ((group === 'providers' || (group === 'ai' && action === 'config')) && p.demo) problem(403, '请在个人模式下配置模型。');
      if (route === 'domains/achievement.define' || route === 'domains/achievement.claim')
        problem(410, '成就由系统依据记录自动解锁。');
      releaseCostly = await traffic.enterCostly('POST', route, user.id);
      releaseBody = traffic.reserveBody(req.headers['content-length']);
      const body = await input(req,group === 'ops' ? 4096 : playerBodyLimit);
      requireCurrentUser();
      if (group === 'ops') {
        const actorId=createHash('sha256').update(community.instanceId+'\0'+user.id).digest('hex');
        const result=await ops().write(action,body,{actorId,requestKey:reqKey});
        requireCurrentUser();
        return send(res,action === 'scan' ? 202 : 200,result);
      }
      if (group === 'lamp') checkLampSimulatorAccess(db,user.id,action,body.deviceId);
      if (route === 'lamp/pair-code') return send(res,200,issueLampPairCode(db,key,user.id,reqKey,body));
      if (['shadow/send','providers/models','providers/check','shadow/network','connections/connect', 'connections/sync', 'ai/test', 'ai/analyze', 'runs/finish'].includes(route)) {
        controller = new AbortController();
        res.once('close', abortOnClose);
        if (res.destroyed) controller.abort();
        controller.signal.throwIfAborted();
      }
      if (group === 'whoop') {
        const result = await whoop.action(action, user.id, oauthSession(), body, requireCurrentUser);
        requireCurrentUser();
        return send(res, 200, result);
      }
      if (group === 'feishu') {
        const result = await feishu.action({ action, owner: user.id, session: oauthSession(), body, reqKey, check: requireCurrentUser });
        requireCurrentUser();
        return send(res, 200, result);
      }
      if (route === 'wecom/preview' || route === 'wecom/send') {
        const result = action === 'preview'
          ? await wecom.preview(user.id, body, requireCurrentUser)
          : await wecom.send(user.id, body, reqKey, requireCurrentUser);
        requireCurrentUser();
        return send(res, 200, result);
      }
      if (route === 'rewards/pulse') return send(res, 200, rewardPulse(db, user.id, reqKey, body));
      if (route === 'rewards/ack') {
        if (!db.prepare('SELECT 1 FROM players WHERE id=?').get(user.id))
          problem(404, '通知不存在。');
        return send(
          res,
          200,
          command(db, user.id, reqKey, { route, body }, () =>
            acknowledgeReward(db, user.id, body.id),
          ),
        );
      }
      // Establish the player only inside the first successful write transaction.
      // Network-backed commands may return after a concurrent profile change.
      const ensureProfile = () =>
        ensurePlayer(db, user.id, {
          name: user.name,
          timezone: publicProfile(db, user, deviceZone).timezone,
        });
      if (group === 'coach') {
        const result = await coach.action(user.id,action,body,reqKey,requireCurrentUser,ensureProfile);
        return send(res,200,result);
      }
      if (route === 'shadow/network') {
        const prefs = shadowPreferences(db, user.id);
        if (body.query !== undefined && !(['web', 'docsMcp'].includes(body.service) && prefs[body.service]))
          problem(403, '请先启用这项检索服务。');
        const result = await networkAction(body.service, body.query, controller.signal);
        requireCurrentUser();
        return send(res, 200, result);
      }
      if (route === 'shadow/send') {
        diagnostic?.bind(taskReceipt(db, user.id, reqKey, route)?.traceId);
        releaseShadowUpstream = traffic.enterShadowUpstream(body);
        const stream = req.headers.accept === 'application/x-ndjson';
        if (stream)
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Accel-Buffering': 'no',
            'X-Content-Type-Options': 'nosniff',
          });
        const emit = (event) => {
          if (!res.destroyed) res.write(JSON.stringify(event) + '\n');
        };
        try {
          const threadKey = JSON.stringify([user.id, 'chat', body.conversationId ?? null]);
          const attemptKey = JSON.stringify([user.id, 'request', reqKey]);
          const pending = pendingShadow.get(attemptKey) || pendingShadow.get(threadKey);
          if (
            pending &&
            (pending.key !== reqKey || !isDeepStrictEqual(pending.body, body))
          )
            problem(409, '这段对话还在回复，请稍后再发。');
          let job = pending?.job;
          if (!job) {
            job = shadowTurn({
              db,
              key,
              user,
              zone: publicProfile(db, user, deviceZone).timezone,
              reqKey,
              traceId: diagnostic?.traceId,
              body,
              ensureProfile,
              authorize: () => {
                requireCurrentUser();
                if (body.whoopRefs !== undefined) {
                  if (!Array.isArray(body.whoopRefs) || body.whoopRefs.length > 8) problem(400,'WHOOP 指标引用无效。');
                  for (const ref of body.whoopRefs) whoop.excerpt(user.id, ref, 'model');
                }
              },
              signal: controller.signal,
              onProgress: stream ? (tool) => emit({ tool }) : undefined,
            }).finally(() => {
              pendingShadow.delete(threadKey);
              pendingShadow.delete(attemptKey);
            });
            const entry = { key: reqKey, body, job };
            pendingShadow.set(threadKey, entry);
            pendingShadow.set(attemptKey, entry);
          }
          const result = await job;
          requireCurrentUser();
          const attachments = result.turn?.attachments;
          diagnostic?.bind(attachments?.traceId);
          diagnostic?.event('transaction', result.replayed || pending ? 'receipt_replayed' : attachments?.task
            ? 'task_committed' : attachments?.proposal ? 'proposal_saved' : 'turn_saved', 200);
          if (!stream) return send(res, 200, result);
          emit({ result });
        } catch (e) {
          if (!stream) throw e;
          const reason = diagnostic?.failure(e);
          emit({
            reason,
            error: e.status ? e.message : '本轮处理未完成，请重试。',
            status: e.status || 500,
          });
        }
        return res.end();
      }
      if (group === 'providers' && ['models', 'check'].includes(action))
        return send(
          res,
          200,
          await providerOperation(
            db,
            key,
            body,
            action,
            requireCurrentUser,
            controller.signal,
            providerOwner,
          ),
        );
      if (route === 'runs/finish') {
        const payload = { route, body };
        const receipt = committedCommand(db, user.id, reqKey, payload);
        if (receipt) return send(res, 200, receipt);
        const prepared = await prepareRunFinish(db, user.id, body, controller.signal);
        controller.signal.throwIfAborted();
        requireCurrentUser();
        return send(res, 200, command(db, user.id, reqKey, payload, () => {
          ensureProfile();
          return finishRun(db, user.id, prepared);
        }));
      }
      if (route === 'runs/chunk') return send(res, 200, uploadRunChunk(db, user.id, body, ensureProfile));
      if (route === 'personal/preview') return send(res, 200, previewKnowledge(db, user.id, body));
      if (group === 'connections')
        return send(
          res,
          200,
          await hevyAction(
            context, user, action, body, reqKey, requireCurrentUser, ensureProfile, controller?.signal,
          ),
        );
      if (group === 'ai' && ['test', 'analyze'].includes(action)) {
        let result;
        try {
          result =
            action === 'test'
              ? await probe(db, key, body.kind, controller.signal, requireCurrentUser, providerOwner)
              : await analyze(db, key, user.id, body, controller.signal, requireCurrentUser);
        } finally {
          requireCurrentUser();
        }
        return send(res, 200, result);
      }
      if (group === 'health' && action === 'preview')
        return send(
          res,
          200,
          healthAction(db, user.id, action, {
            ...body,
            timezone: body.timezone ?? publicProfile(db, user, deviceZone).timezone,
          }),
        );
      if (group === 'domains' && action === 'course-preview')
        return send(
          res,
          200,
          domainAction(db, user.id, action, {
            ...body,
            previewZone: publicProfile(db, user, deviceZone).timezone,
          }),
        );
      if (route === 'shadow/accept' && Number.isSafeInteger(body.seq) && (body.conversationId === undefined || typeof body.conversationId === 'string')) {
        const row = db.prepare(`SELECT json_extract(attachments,'$.traceId') AS traceId FROM shadow_turns
          WHERE owner_id=? AND seq=? AND (? IS NULL OR conversation_id=?)`)
          .get(user.id, body.seq, body.conversationId ?? null, body.conversationId ?? null);
        diagnostic?.bind(row?.traceId);
      }
      if (route !== 'domains/task.save' && body.projectId && !community.canLinkProject(body.projectId, user))
        problem(404, '社区项目不存在或未开放。');
      // Store only a fingerprint of API-key changes in the idempotency layer.
      const fingerprint = Object.hasOwn(body, 'apiKey')
        ? { ...body, apiKey: createHash('sha256').update(String(body.apiKey)).digest('hex') }
        : body;
      const payload = { route, body: fingerprint, ...(modelSettings && providerOwner ? { scope: 'personal' } : {}) };
      const ledgerMonth = ['ledger/save', 'ledger/delete', 'personal/supplies'].includes(route) && url.searchParams.has('month')
        ? validateFundMonth(url.searchParams.get('month')) : null;
      executingCommand = true;
      const result = command(db, user.id, reqKey, payload, () => {
        ensureProfile();
        if (group === 'rhythm') return changeRhythm(db,user.id,action,body,{accountRevision:accountRevision()});
        if (route === 'lamp/schedule' || route === 'lamp/cancel-schedule')
          return changeLampSchedule(db,user.id,action,body,{accountRevision:accountRevision()});
        if (group === 'lamp') return lampAction(db, user.id, action, body);
        if (route === 'social/review') {
          requireCurrentUser();
          return reviewSocialContent(db, user.id, body);
        }
        if (route === 'ledger/save' || route === 'ledger/delete') return changeFundEntry(db, user.id, action, body);
        if (route === 'personal/supplies') return saveSupplies(db, user.id, body);
        if (group === 'personal') return personalAction(db, user.id, action, body);
        if (group === 'health' && action !== 'sync-import')
          return healthAction(db, user.id, action, body);
        if (taskChangeRoutes.includes(route)) {
          if (action === 'task.save' && body.projectId && !community.canLinkProject(body.projectId, user))
            problem(404, '社区项目不存在或未开放。');
          return { ...domainAction(db, user.id, action, body), traceId: diagnostic?.traceId };
        }
        if (route === 'domains/square.publish' && body.whoopRef) {
          if (body.audience !== 'friends') problem(403, 'WHOOP 分享只面向已确认的好友。');
          whoop.excerpt(user.id, body.whoopRef, 'friends');
        }
        if (group === 'domains') return domainAction(db, user.id, action, body);
        if (route === 'profile/save') return saveProfile(db, user, body);
        if (route === 'social/site') return saveSocialSiteSettings(db, body);
        if (route === 'shadow/remove-image') return removeTurnImage(db,user.id,body.seq);
        if (route === 'shadow/manage-conversations') return manageConversations(db, user.id, body);
        if (route === 'shadow/preferences') return saveShadowPreferences(db, user.id, body);
        if (group === 'shadow' && (action === 'delegate' || action.startsWith('job-')))
          return shadowJobs.change(user.id, action, body);
        if (route === 'shadow/dismiss') return dismissProposal(db,user.id,body);
        if (route === 'shadow/source') return changePlanSource(db,user.id,body);
        if (route === 'shadow/accept') {
          const saved = acceptProposal(db,user.id,body.seq,body.conversationId,body);
          return { ...saved, traceId: saved.traceId || diagnostic?.traceId };
        }
        if (route === 'providers/save') return saveProvider(db, key, body, { owner: providerOwner });
        if (route === 'providers/remove') return removeProvider(db, body, providerOwner);
        if (route === 'providers/select') return selectModel(db, body.id, body.model, providerOwner);
        if (route === 'ai/config') return saveModel(db, key, body, providerOwner);
        problem(404, '操作不存在。');
      });
      executingCommand = false;
      if (taskChangeRoutes.includes(route) || route === 'shadow/accept') {
        diagnostic?.bind(result.traceId);
        diagnostic?.event('transaction', result.replayed || result.alreadyAccepted ? 'receipt_replayed' : 'task_committed', 200);
      }
      if (result.replayed && (route === 'domains/square.like' || route === 'domains/square.comment'))
        visiblePost(db, user.id, body.id);
      if (ledgerMonth)
        return send(res, 200, { ...result, ledger: readFundPage(db, user.id, ledgerMonth, { receipt: true }) });
      send(res, 200, result);
    } catch (error) {
      const e = url?.pathname.startsWith(prefix+'ops/') ? operations.error(error) : error;
      const status = e.status || 500;
      try { operations.peek()?.errorStatus(status); } catch { /* Preserve the API result if monitoring storage is unavailable. */ }
      const reason = diagnostic?.failure(e, executingCommand);
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
      if (!req.complete) res.setHeader('Connection', 'close');
      if (status === 500 && !diagnostic)
        console.error(
          '[player]',
          e.name,
          e.code || 'unexpected',
          e.stack?.split('\n').slice(1, 3).join('\n'),
        );
      send(res, status, {
        error: status === 500 ? '操作暂未完成，请稍后重试。' : e.message,
        ...(reason && { reason }),
        ...(e.lampCode && { code: e.lampCode }),
        ...(e.current ? { current: e.current } : {}),
      });
    } finally {
      if (controller) res.off('close', abortOnClose);
      releaseBody?.();
      releaseAfterResponse(res, release, releaseCostly, releaseShadowUpstream);
    }
  };
  return { handle, close, startOperations:operations.start, stopOperations, prewarmVoice: voice.prewarm, paths: p, db, community, traffic };
}
