import semver from 'semver';

const registry = 'https://registry.npmjs.org/';

async function metadata(name, version) {
  const url = registry + encodeURIComponent(name) + (version ? '/' + encodeURIComponent(version) : '');
  const response = await fetch(url, {signal: AbortSignal.timeout(20000)});
  if (response.status === 404) { await response.body?.cancel(); return null; }
  if (!response.ok) throw Error('npm 元数据查询失败：' + name + ' HTTP ' + response.status);
  return response.json();
}

export async function planDsh(deps, target, read = metadata) {
  if (!semver.valid(target) || target !== semver.valid(target)) throw Error('需要完整的准确版本，例如 0.2.2-rc.5。');
  const oldExecutor = '@deepseek-ai/dsh-tool-executor-native';
  const registry = '@deepseek-ai/dsh-tool-registry-native';
  const migrations = target === '0.2.3-alpha.3' && Object.hasOwn(deps, oldExecutor)
    ? [{ from: oldExecutor, to: registry }] : [];
  const names = Object.keys(deps).filter(n => n.startsWith('@deepseek-ai/dsh-'))
    .map(n => migrations.find(m=>m.from===n)?.to ?? n).sort();
  if (!names.length) throw Error('当前清单没有 DSH 依赖。');
  const missing = [], incompatible = [], cordisRanges = new Set();
  await Promise.all(names.map(async name => {
    const pkg = await read(name, target);
    if (!pkg) { missing.push(name); return; }
    if (pkg.version !== target || pkg.name !== name) throw Error('npm 返回了不匹配的包或版本：' + name);
    for (const [peer, range] of Object.entries(pkg.peerDependencies || {})) {
      if (peer === '@deepseek-ai/cordis') cordisRanges.add(range);
      if (names.includes(peer) && !semver.satisfies(target, range)) incompatible.push(name + ' 需要 ' + peer + '@' + range);
    }
  }));
  let cordis = deps['@deepseek-ai/cordis'];
  if (![...cordisRanges].every(range => semver.satisfies(cordis, range))) {
    const all = await read('@deepseek-ai/cordis');
    cordis = Object.keys(all?.versions || {}).filter(v => semver.valid(v) && [...cordisRanges].every(range => semver.satisfies(v, range))).sort(semver.rcompare)[0];
    if (!cordis) incompatible.push('Cordis 无共同版本：' + [...cordisRanges].sort().join('、'));
  }
  return { target, names, cordis, migrations, missing: missing.sort(), incompatible: incompatible.sort() };
}
