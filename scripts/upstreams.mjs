import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import semver from 'semver';
import { planDsh } from './dsh-release.mjs';
import { lockDirectory } from '../server/directory-lock.mjs';
import { upstreamPaths } from './upstream-paths.mjs';

const { sourceRoot: root, output, receiptDirectories } = upstreamPaths(process.env);
const player = '.';
const skip = new Set(['node_modules', 'dist', 'build', 'Pods', 'coverage', 'backups', 'test-results', '验收数据']);
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const github = 'https://api.github.com/repos/';
const run = promisify(execFile);
let githubLimit;

function* files(dir) {
  const entries = readdirSync(dir, { withFileTypes: true });
  // A self-hosted instance or its monitoring stack can be placed inside the
  // checkout under a custom name. Its contents are never dependency sources.
  if (entries.some(entry=>['player.sqlite','community.json','operations.sqlite','metrics-token','grafana-admin-password'].includes(entry.name))) return;
  for (const entry of entries) {
    if (entry.name.startsWith('.') || skip.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory() && resolve(path) !== output) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

export function npmSources(manifest, lock, module) {
  const direct = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies };
  const entries = [];
  for (const [path, dep] of Object.entries(lock.packages)) {
    if (!path || dep.link) continue;
    const alias = path.split('node_modules/').at(-1);
    const name = dep.name || alias;
    const local = dep.version || '(未锁定)';
    const directUse = path === 'node_modules/' + alias && Object.hasOwn(direct, alias);
    const usage = { module, local, direct: directUse, ...(directUse && { declared: direct[alias] }) };
    if (!/^https:\/\/registry\.(?:npmjs\.org|npmmirror\.com)\//.test(dep.resolved || '')) {
      entries.push({ id: 'local:' + module + '/' + path, type: 'manual', name, uses: [usage] });
      continue;
    }
    entries.push({ id: 'npm:' + name, type: 'npm', name, uses: [usage] });
  }
  return entries;
}

export function inventory(base = root) {
  const items = new Map();
  const sources = json(join(base, player, 'scripts/upstream-sources.json'));
  const repos = new Set(sources.filter(s => s.repo && ['dsh','commit','release'].includes(s.type)).map(s => s.repo.toLowerCase()));
  for (const s of sources) {
    if (s.optionalFile && !existsSync(join(base, s.file))) {
      items.set(s.name, {id:s.name, name:s.name, type:'manual', uses:[{module:s.file, local:'原生工程未生成',direct:true}]});
      continue;
    }
    const local = readFileSync(join(base, s.file), 'utf8').match(new RegExp(s.pattern))?.[1];
    if (!local) throw Error('无法从实际来源读取基线：' + s.file + ' / ' + s.name);
    items.set(s.name, { ...s, id: s.name, uses: [{ module: s.file, local, direct: true }] });
  }
  const voice = player + '/server/voice/install.py';
  for (const [, name, local] of readFileSync(join(base, voice), 'utf8').matchAll(/"([a-z0-9-]+)==([\w.]+)"/g)) {
    items.set('pypi:' + name, { id: 'pypi:' + name, type: 'python', repo: name, name, uses: [{ module: voice, local, direct: true }] });
  }
  for (const path of files(base)) {
    const file = relative(base, path);
    if (basename(path) === 'package-lock.json') {
      const manifest = json(join(dirname(path), 'package.json'));
      for (const item of npmSources(manifest, json(path), relative(base, dirname(path)))) {
        const existing = items.get(item.id);
        if (!existing) items.set(item.id, item);
        else if (!existing.uses.some(u => u.module === item.uses[0].module && u.local === item.uses[0].local && u.direct === item.uses[0].direct))
          existing.uses.push(...item.uses);
      }
    }
    if (!/^(?:src|server|shared|scripts|community|mobile|deploy|设计)\//.test(file) || !/\.(?:md|js|jsx|mjs|py|txt)$/.test(file) || file.includes('/tests/') || file.endsWith('/scripts/upstreams.mjs')) continue;
    for (const match of readFileSync(path, 'utf8').matchAll(/https:\/\/(?:github\.com|raw\.githubusercontent\.com)\/([\w.-]+\/[\w.-]+)/g)) {
      const repo = match[1].replace(/\.git$/, '');
      if (repos.has(repo.toLowerCase())) continue;
      const id = 'github:' + repo.toLowerCase();
      if (!items.has(id)) items.set(id, { id, repo, name: repo, type: 'reference', uses: [{ module: file, direct: false }] });
    }
  }
  return [...items.values()].sort((a,b) => a.id.localeCompare(b.id));
}

async function request(url, method = 'GET') {
  const headers = { 'User-Agent': '01PLAYER-upstream-monitor' };
  if (new URL(url).origin === 'https://api.github.com' && process.env.UPSTREAM_GITHUB_TOKEN)
    headers.Authorization = 'Bearer ' + process.env.UPSTREAM_GITHUB_TOKEN;
  const response = await fetch(url, { method, headers, signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    await response.body?.cancel();
    if (new URL(url).origin === 'https://api.github.com' && [403,429].includes(response.status) &&
        response.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(response.headers.get('x-ratelimit-reset'));
      githubLimit = 'GitHub API 配额已用完' + (reset > 0 ? '，重置时间 ' + new Date(reset*1000).toISOString() : '');
    }
    throw Error('HTTP ' + response.status + ' · ' + new URL(url).host);
  }
  return response;
}
async function get(url) {
  if (!url.startsWith(github)) return (await request(url)).json();
  if (!githubLimit) {
    try { return await (await request(url)).json(); }
    catch (error) { if (!githubLimit) throw error; }
  }
  // An authenticated GitHub CLI uses its own keyring. No token is read or
  // copied into this process or into the maintenance report.
  try {
    const path = new URL(url);
    const {stdout} = await run('gh',['api','--hostname','github.com',path.pathname+path.search],
      {timeout:20000,maxBuffer:8*1024*1024,encoding:'utf8'});
    return JSON.parse(stdout);
  } catch {
    throw Error(githubLimit + '。可配置已登录的 gh 或 UPSTREAM_GITHUB_TOKEN。');
  }
}

export async function observe(s) {
  if (s.type === 'npm') {
    const tags = await get('https://registry.npmjs.org/-/package/' + encodeURIComponent(s.name) + '/dist-tags');
    const channels = s.name.startsWith('@deepseek-ai/')
      ? Object.fromEntries(Object.entries(tags).sort(([a],[b])=>a.localeCompare(b))) : { latest: tags.latest };
    const candidates = Object.values(channels).filter(v => semver.valid(v));
    return { latest: candidates.sort(semver.rcompare)[0], channels, url: 'https://www.npmjs.com/package/' + s.name };
  }
  if (s.type === 'release' || s.type === 'dsh') {
    const upstream = 'https://github.com/' + s.repo;
    if (s.type === 'dsh') {
      const [refs, [head]] = await Promise.all([
        get(github + s.repo + '/git/matching-refs/tags/dsh-v'),
        get(github + s.repo + '/commits?per_page=1'),
      ]);
      const versions = refs.map(t => t.ref.replace(/^refs\/tags\/dsh-v/, '')).filter(v => semver.valid(v)).sort(semver.rcompare);
      if (!versions.length) throw Error('未找到 DSH 发行标签');
      if (!head?.sha) throw Error('未找到 DSH 默认分支提交');
      const channels = { head:head.sha };
      for (const version of versions) {
        const channel = String(semver.prerelease(version)?.[0] ?? 'stable');
        if (!Object.hasOwn(channels,channel)) channels[channel] = version;
      }
      return { latest: versions[0], channels, url: upstream + '/releases/tag/dsh-v' + versions[0] };
    }
    const release = await get(github + s.repo + '/releases/latest');
    return { latest: release.tag_name?.replace(/^v(?=\d)/, ''), url: release.html_url };
  }
  if (s.type === 'commit' || s.type === 'reference') {
    const [head] = await get(github + s.repo + '/commits?per_page=1');
    return { latest: head?.sha, url: head?.html_url };
  }
  if (s.type === 'model') {
    const model = await get('https://huggingface.co/api/models/' + s.repo);
    return { latest: model.sha, url: 'https://huggingface.co/' + s.repo + '/commits/main' };
  }
  if (s.type === 'python') {
    const pkg = await get('https://pypi.org/pypi/' + s.repo + '/json');
    return { latest: pkg.info?.version, url: 'https://pypi.org/project/' + s.repo + '/' };
  }
  if (s.type === 'maven') {
    const url = 'https://repo.maven.apache.org/maven2/' + s.repo + '/maven-metadata.xml';
    const xml = await (await request(url)).text();
    return { latest: xml.match(/<release>([^<]+)<\/release>/)?.[1], url };
  }
  if (s.type === 'node') {
    const versions = await get('https://nodejs.org/dist/index.json');
    const series = semver.major(s.uses[0].local);
    const latest = versions.find(r => semver.major(r.version) === series)?.version.slice(1);
    return { latest, channels: { current: versions[0].version, sameMajor: latest }, url: 'https://nodejs.org/en/download/releases' };
  }
  if (s.type === 'gradle') {
    const data = await get('https://services.gradle.org/versions/current');
    return { latest: data.version, url: 'https://gradle.org/releases/' };
  }
  if (s.type === 'dataset') {
    const date = (await request(s.url, 'HEAD')).headers.get('last-modified');
    if (!date || !Number.isFinite(Date.parse(date))) throw Error('上游未提供修改日期');
    return { latest: new Date(date).toISOString().slice(0, 10), url: s.url };
  }
  return { manual: true };
}

export function status(source, latest) {
  const vs = source.uses.map(u => u.local).filter(Boolean);
  if (!vs.length) return '观察';
  if (vs.every(v => v === latest)) return '一致';
  if (semver.valid(latest) && vs.every(v => semver.valid(v)))
    return vs.some(v => semver.gt(latest, v)) ? '待评估' : '本地领先';
  return '需核对';
}

export async function check(sources, previous, read = observe) {
  const rows = Array(sources.length);
  let index = 0;
  async function worker() {
    while (index < sources.length) {
      const i = index++;
      const s = sources[i], prior = previous.get(s.id);
      const row = { id:s.id, name:s.name, type:s.type, uses:s.uses };
      try {
        let result;
        try { result = await read(s); }
        catch { result = await read(s); }
        if (!result.manual && !result.latest) throw Error('上游未返回版本');
        rows[i] = { ...row, ...result, status: result.manual ? '人工核对' : status(s, result.latest),
          changed: Boolean(prior && (prior.latest !== result.latest || JSON.stringify(prior.channels || {}) !== JSON.stringify(result.channels || {}))) };
      } catch (e) {
        rows[i] = { ...row, status:'查询失败', error:e.message,
          ...(prior?.latest && { latest: prior.latest, channels: prior.channels, url: prior.url, lastKnown: true }) };
      }
    }
  }
  await Promise.all(Array.from({length: 8}, worker));
  return rows;
}

export function differences(previous, rows) {
  if (!previous.length) return [];
  const prior = new Map(previous.map(row => [row.id, row]));
  const changes = [];
  for (const row of rows) {
    const old = prior.get(row.id);
    if (!old) changes.push({id:row.id, reason:'新增来源'});
    else if (row.error !== old.error || row.changed || row.status !== old.status) {
      const reason = row.error ? '查询失败' : old.error ? '查询恢复' : row.changed ? '上游变化' : '基线变化';
      changes.push({id:row.id, reason, from:old.latest, to:row.latest});
    } else if (JSON.stringify(row.uses) !== JSON.stringify(old.uses)) {
      changes.push({id:row.id, reason:'项目基线变化'});
    }
    prior.delete(row.id);
  }
  for (const id of prior.keys()) changes.push({id, reason:'移出监测'});
  return changes;
}

export function dshDifference(before, after) {
  if (!before) return [];
  function signal(plan) {
    return JSON.stringify([plan.target, plan.cordis, plan.missing, plan.incompatible, plan.error, plan.migrations,
      plan.verification?.sourceArchiveSha256, plan.verification?.candidateLockSha256,
      plan.attempt?.status,plan.attempt?.checkedAt,
      (plan.candidates ?? []).map(c=>[c.target,c.attempt?.status,c.attempt?.checkedAt,c.verification?.checkedAt])]);
  }
  if (signal(before) === signal(after)) return [];
  return [{id:'DeepSeek Harness',reason:'整组兼容性或候选验证变化',from:before.target,to:after.target}];
}

export function candidateReceipts(directories,target) {
  const candidates=new Map();
  for (const dir of new Set(directories.filter(Boolean))) {
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir,{withFileTypes:true})) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue;
      const version=file.name.replace(/(?:\.attempt)?\.json$/u,'');
      if (!semver.valid(version) || semver.valid(version)!==version) continue;
      const entry=json(join(dir,file.name));
      if (entry.target!==version || !Number.isFinite(Date.parse(entry.checkedAt))) throw Error('DSH 候选回执格式无效：'+file.name);
      const field=file.name.endsWith('.attempt.json') ? 'attempt' : 'verification';
      const row=candidates.get(version) ?? {target:version};
      if (!row[field] || Date.parse(entry.checkedAt)>Date.parse(row[field].checkedAt)) row[field]=entry;
      candidates.set(version,row);
    }
  }
  const current=candidates.get(target) ?? {};
  return {...(current.verification && {verification:current.verification}),...(current.attempt && {attempt:current.attempt}),
    candidates:[...candidates.values()].sort((a,b)=>semver.rcompare(a.target,b.target))};
}

export function markdown(time, rows, changes = [], dsh = {}) {
  const counts = Object.entries(rows.reduce((all,r) => {all[r.status] = (all[r.status] || 0) + 1; return all;}, {}));
  const lines = ['# 零一玩家上游维护报告', '', time + ' · ' + counts.map(([k,v]) => k + ' ' + v).join(' · '), '',
    '版本来自发行渠道；兼容性须在候选版本上运行项目回归。完整传递依赖、使用模块和各渠道版本在同目录 report.json。', ''];
  if (dsh.target) {
    const issues = [...(dsh.missing || []).map(name => name + ' 缺少对应版本'), ...(dsh.incompatible || [])];
    lines.push('**DSH ' + dsh.target + ' 整组预检**　' + (dsh.error || (issues.length ? issues.join('；') :
      '全部直接依赖可解析，等待候选副本回归。')), '');
    if (dsh.cordis) lines.push('对应的 Cordis 版本为 ' + dsh.cordis + '。', '');
    for (const m of dsh.migrations || []) lines.push('候选副本会迁移 ' + m.from + ' → ' + m.to + '，并调整 Markdown 模块路径。', '');
    if (dsh.verification) lines.push('历史成功记录：' + dsh.verification.checkedAt +
      ' 通过 ' + dsh.verification.passed.join('、') + '。该次验证仅对应 JSON 里所列的源码包和候选锁文件；后续源码改动需要另行复测。', '');
    if (dsh.attempt?.status === 'failed') lines.push('最近一次候选验证失败，发生于 ' + dsh.attempt.checkedAt + '。', '');
    if (dsh.verification?.patch) lines.push('[查看此候选的完整变更](dsh/' + dsh.verification.patch + ')', '');
  }
  if (changes.length) {
    lines.push('## 本次变化', '');
    for (const c of changes) lines.push('- ' + c.reason + ' · ' + c.id + (c.from && c.to && c.from !== c.to ? ' · ' + c.from + ' → ' + c.to : ''));
    lines.push('');
  }
  for (const [heading, list] of [
    ['DeepSeek Harness', rows.filter(r => r.type === 'dsh' || r.name.startsWith('@deepseek-ai/dsh-') && r.uses.some(u=>u.direct))],
    ['需要处理的查询', rows.filter(r => r.error || r.manual)],
    ['直接依赖、工具与资产', rows.filter(r => r.type !== 'dsh' && !r.name.startsWith('@deepseek-ai/dsh-') && r.uses.some(u=>u.direct))],
    ['其他引用仓库', rows.filter(r => r.type === 'reference')],
  ]) {
    if (!list.length) continue;
    lines.push('## ' + heading, '', '| 来源 | 项目基线 | 上游 | 状态 |', '| --- | --- | --- | --- |');
    for (const r of list) {
      const local = [...new Set(r.uses.map(u=>u.local).filter(Boolean))].join(' / ') || '跟踪默认分支';
      const latest = r.url ? '[' + r.latest + '](' + r.url + ')' : (r.latest || '—');
      lines.push('| ' + r.name + ' | ' + local + ' | ' + latest + ' | ' + (r.error || r.status) +
        (r.lastKnown ? '（上次成功值）' : '') + (r.changed ? ' · 上游有变化' : '') + ' |');
    }
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

function replace(path, content) {
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary, content, {mode: 0o600});
  renameSync(temporary, path);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  // When a service worker loses its parent it must give up the scanner lock.
  const onDisconnect = () => process.exit(1);
  if (process.connected) process.once('disconnect', onDisconnect);
  const release = lockDirectory(output);
  try {
    const reportPath = join(output, 'report.json');
    const priorReport = existsSync(reportPath) ? json(reportPath) : {};
    const previous = priorReport.rows ?? [];
    const rows = await check(inventory(), new Map(previous.map(r=>[r.id,r])));
    const time = new Date().toISOString(), changes = differences(previous, rows);
    const dshRow=rows.find(r=>r.type==='dsh'), latest=dshRow?.latest;
    let dsh = {};
    if (latest) {
      try {
        dsh = dshRow.error ? {target:latest,error:'本次未能核对 DSH 上游版本。',lastKnown:true}
          : await planDsh(json(join(root, player, 'package.json')).dependencies, latest);
      }
      catch (e) { dsh = { target:latest, error:e.message }; }
    }
    try {
      Object.assign(dsh,candidateReceipts(receiptDirectories(),latest));
    } catch (error) { dsh.error=[dsh.error,error.message].filter(Boolean).join(' / '); }
    changes.push(...dshDifference(priorReport.dsh,dsh));
    const report = {schemaVersion:1, checkedAt:time, ...(process.env.PLAYER_UPSTREAM_RUN_ID && {runId:process.env.PLAYER_UPSTREAM_RUN_ID}), changes, dsh, rows};
    replace(join(output, 'report.md'), markdown(time, rows, changes, dsh));
    replace(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.log('共核对 %d 个来源，变化 %d 项，待评估 %d 个，查询失败 %d 个。\n%s', rows.length,
      changes.length, rows.filter(r=>r.status==='待评估').length, rows.filter(r=>r.error).length, join(output, 'report.md'));
    if (rows.some(r=>r.error) || dsh.error) process.exitCode = 2;
    else if (dsh.missing?.length || dsh.incompatible?.length || dsh.attempt?.status === 'failed') process.exitCode = 3;
  } finally {
    release();
    process.removeListener('disconnect', onDisconnect);
    if (process.connected) process.disconnect();
  }
}
