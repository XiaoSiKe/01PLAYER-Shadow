import { validEditions, validReportTime, validReportTopics } from '../shared/daily-report.js';
import { bioLimit, shortBio } from '../shared/profile-bio.js';
export { loadKey, seal, unseal } from './secrets.mjs';
import { effectiveProvider, providerRevision, saveProvider } from './model-providers.mjs';
import { problem } from './domain-common.mjs';
import { academicFields } from '../shared/academic-profile.js';
import { resolveNoticeFocus } from '../shared/home-notice-preferences.js';

export function publicProfile(db, user, fallbackZone = 'Asia/Shanghai') {
  const row = db
    .prepare(
      'SELECT p.timezone,s.avatar,s.preferences,s.version FROM players p LEFT JOIN player_settings s ON s.owner_id=p.id WHERE p.id=?',
    )
    .get(user.id);
  const savedAvatar = JSON.parse(row?.avatar || '{}');
  const avatar = savedAvatar && typeof savedAvatar === 'object' && !Array.isArray(savedAvatar) ? savedAvatar : {};
  if (typeof avatar.nickname !== 'string') delete avatar.nickname;
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    persisted: !!row,
    version: row?.version || 0,
    timezone: row?.timezone || fallbackZone,
    avatar,
    preferences: JSON.parse(row?.preferences || '{}'),
  };
}
export function validateZone(zone) {
  if (typeof zone !== 'string' || zone.length > 100) problem(400, '请提供有效的时区。');
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    problem(400, '无法识别时区。');
  }
  return zone;
}
export function assertProfileChangesEnabled(body) {
  if (body.avatar && ['outfit', 'headwear'].some(field => Object.hasOwn(body.avatar, field)))
    problem(410, '衣橱功能已下线。');
}

export function saveProfile(db, user, body) {
  assertProfileChangesEnabled(body);
  const {bio, lifeDirection} = body.preferences || {};
  if (bio !== undefined && (typeof bio !== 'string' || shortBio(bio) !== bio))
    problem(400, '个人简介最多 ' + bioLimit + ' 个字。');
  if (lifeDirection !== undefined && (typeof lifeDirection !== 'string' || lifeDirection.length > 500))
    problem(400, '人生方向最多 500 个字符。');
  const previous = publicProfile(db, user);
  if (body.version !== undefined && body.version !== previous.version)
    problem(409, '档案已在另一台设备修改，请刷新后核对。');
  if (body.timezone !== undefined)
    db.prepare('UPDATE players SET timezone=? WHERE id=?').run(
      validateZone(body.timezone),
      user.id,
    );
  function merged(field) {
    const patch = body[field];
    if (patch === undefined) return JSON.stringify(previous[field]);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch))
      problem(400, '请检查档案设置。');
    const settings = { ...previous[field], ...patch };
    if (field === 'avatar' && Object.hasOwn(patch, 'nickname')) {
      if (typeof patch.nickname !== 'string' || patch.nickname.trim().length > 36)
        problem(400, '玩家昵称应为不超过 36 个字符的文字。');
      settings.nickname = patch.nickname.trim();
    }
    if (field === 'preferences') {
      for (const key of ['notifications','background']) {
        if (Object.hasOwn(patch,key) && typeof patch[key] !== 'boolean') problem(400, '请选择有效的开关状态。');
      }
      if (Object.hasOwn(patch,'reportEditions') && !validEditions(patch.reportEditions))
        problem(400,'请填写每份日报的有效名称、时间与提示词。');
      if (Object.hasOwn(patch, 'reportTime') && !validReportTime(patch.reportTime))
        problem(400, '请选择有效的日报送达时间。');
      if (Object.hasOwn(patch, 'reportTopics') && !validReportTopics(patch.reportTopics))
        problem(400, '请选择有效的日报内容。');
      if (Object.hasOwn(patch, 'noticeFocus') && resolveNoticeFocus(patch.noticeFocus) !== patch.noticeFocus)
        problem(400, '请选择有效的首页通知关注模块。');
      if (Object.hasOwn(patch, 'handedness') && !['right', 'left'].includes(patch.handedness))
        problem(400, '请选择左手或右手。');
      for (const { key, label, maxLength } of academicFields) {
        if (!Object.hasOwn(patch, key)) continue;
        if (typeof patch[key] !== 'string' || patch[key].trim().length > maxLength)
          problem(400, label + '应为不超过 ' + maxLength + ' 个字符的文字。');
        settings[key] = patch[key].trim();
      }
    }
    // Edition count and field lengths are bounded by validEditions, independently of other preferences.
    const size = value => JSON.stringify(field === 'preferences' ? { ...value, reportEditions: undefined } : value).length;
    if (size(settings) > Math.max(4000, size(previous[field]))) problem(400, '档案设置过长，请缩短内容。');
    return JSON.stringify(settings);
  }
  db.prepare(
    'INSERT INTO player_settings(owner_id,avatar,preferences) VALUES(?,?,?) ON CONFLICT(owner_id) DO UPDATE SET avatar=excluded.avatar,preferences=excluded.preferences,version=player_settings.version+1',
  ).run(
    user.id,
    merged('avatar'),
    merged('preferences'),
  );
  return publicProfile(db, user);
}
export function publicConfig(db, user, demo) {
  const config = effectiveProvider(db, user.id);
  const personalCount = db.prepare('SELECT count(*) AS n FROM model_providers WHERE owner_id=?').get(user.id).n;
  const connection = db
    .prepare('SELECT last_success FROM hevy_connections WHERE owner_id=?')
    .get(user.id);
  return {
    demo,
    aiConfigured: !!config,
    defaultModel: config?.model ?? null,
    providerCount: personalCount,
    personalProviderCount: personalCount,
    providerSource: config ? (config.owner_id ? 'personal' : 'shared') : null,
    providerName: config?.name ?? null,
    providerRevision: providerRevision(config),
    hevyAvailable: !demo,
    hevyConnected: !!connection,
    hevyLastSync: connection?.last_success || null,
    ...(config && (config.owner_id === user.id || user.role === 'admin') ? { baseURL: config.base_url, model: config.model } : {}),
  };
}
export function saveModel(db, key, body, owner = null) {
  if (body.clear === true) {
    if (owner) {
      db.prepare('DELETE FROM personal_model_default WHERE owner_id=?').run(owner);
      db.prepare('DELETE FROM model_providers WHERE id=? AND owner_id=?').run('legacy:' + owner, owner);
    } else db.exec("DELETE FROM model_default; DELETE FROM model_providers WHERE id='legacy'");
    return { configured: false };
  }
  return saveProvider(
    db,
    key,
    { ...body, name: '原有模型服务', protocol: 'chat', models: [body.model] },
    { legacy: true, owner },
  );
}
