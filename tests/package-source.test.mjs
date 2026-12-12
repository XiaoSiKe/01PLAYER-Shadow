import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';

test('换机源码包保留示例与启动脚本，排除个人导出、私有配置和实例数据', t => {
  const temp = mkdtempSync(join(tmpdir(), 'shadow-package-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const player = join(temp, '换机 测试');
  mkdirSync(join(player, 'scripts'), { recursive: true });
  for (const name of ['.gitignore', '.nvmrc', 'AGENTS.md', 'README.md', 'SOURCE_OF_TRUTH.md', '开发交接.md'])
    writeFileSync(join(player, name), '');
  writeFileSync(join(player, 'package.json'), '{}');
  mkdirSync(join(player, '设计'));
  writeFileSync(join(player, '设计/现行规格.md'), 'current design');
  writeFileSync(join(player, '设计/退役设计.zip'), 'excluded');
  writeFileSync(join(player, '其他恢复快照.zip'), 'excluded');

  const script = join(player, 'scripts', 'package-source.mjs');
  copyFileSync(new URL('../scripts/package-source.mjs', import.meta.url), script);
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(player, 'node_modules'), 'junction');
  for (const file of ['01player-export.json', '01player-export (1).json', '.env.local'])
    writeFileSync(join(player, file), 'private fixture');
  writeFileSync(join(player, '我的记录.json'), JSON.stringify({ records: {}, format: '01player-personal-v1' }));
  writeFileSync(join(player, '飞书摘录.json'), JSON.stringify({format:'01player-feishu-document-v1',text:'私人摘录'}));
  writeFileSync(join(player, '旧版文件.json'), JSON.stringify({id:'1',title:'题目',text:'私人摘录',spaceName:'自己',importedAt:'2026-11-30'}));
  writeFileSync(join(player, '格式说明.json'), JSON.stringify({ formats: ['01player-personal-v1'] }));
  for (const name of ['private', '.private']) {
    mkdirSync(join(player, name));
    writeFileSync(join(player, name, 'notes.txt'), 'private fixture');
  }
  mkdirSync(join(player, '本机存档'));
  writeFileSync(join(player, '本机存档', 'community.json'), '{}');
  writeFileSync(join(player, '本机存档', 'other.txt'), 'private fixture');
  for (const marker of ['operations.sqlite','metrics-token','grafana-admin-password','admin-password']) {
    const dir=join(player,'独立运维资料',marker+'-dir');
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,marker),'private fixture');
    writeFileSync(join(dir,'config.json'),'private fixture');
  }
  writeFileSync(join(player, 'scripts', 'run.sh'), '#!/bin/sh\n');
  mkdirSync(join(player, '.figma', 'make'), { recursive: true });
  writeFileSync(join(player, '.figma', 'entity_refs.json'), '{"sources":{}}');
  writeFileSync(join(player, '.figma', 'make', 'dev'), '#!/bin/sh\n');
  for (const dir of ['mobile/ios', 'mobile/android/app', 'mobile/android/gradle/wrapper'])
    mkdirSync(join(player, dir), {recursive:true});
  const rules = ['mobile/android/.gitignore', 'mobile/ios/.gitignore'];
  for (const name of rules) writeFileSync(join(player, name), '# ' + name + '\n');
  const xcodeEnv = 'mobile/ios/.xcode.env';
  writeFileSync(join(player, xcodeEnv), 'export LOCAL_SETTING=fixture\n');
  for (const name of ['mobile/ios/.xcode.env.local', 'mobile/ios/.xcode.env.updates',
    'scripts/.xcode.env', 'mobile/android/app/debug.keystore'])
    writeFileSync(join(player, name), 'private fixture');
  for (const name of ['gradlew', 'gradlew.bat', 'gradle/wrapper/gradle-wrapper.jar', 'gradle/wrapper/gradle-wrapper.properties'])
    writeFileSync(join(player, 'mobile/android', name), name);

  execFileSync(process.execPath, [script]);
  const bytes = readFileSync(join(player, '.local/exports/零一玩家-Shadow-开发源码.zip'));
  const files = unzipSync(bytes);
  assert.ok(Object.hasOwn(files, '01PLAYER/AGENTS.md'));
  assert.ok(Object.hasOwn(files, '01PLAYER/SOURCE_OF_TRUTH.md'));
  const prefix = '01PLAYER/';
  assert.deepEqual(Object.keys(files).filter(path => path.startsWith(prefix) && !['AGENTS.md','SOURCE_OF_TRUTH.md','README.md','.gitignore','.nvmrc','开发交接.md','package.json'].includes(path.slice(prefix.length))).sort(), [
    prefix + 'scripts/package-source.mjs', prefix + 'scripts/run.sh', prefix + '格式说明.json',
    prefix + '设计/现行规格.md',
  ]);
  assert.ok(!Object.keys(files).some(path => path.includes('/.figma/')));
  execFileSync(process.execPath, [script, '--dsh-candidate', '--output-directory', temp]);
  const candidate = unzipSync(readFileSync(join(temp, '零一玩家-Shadow-开发源码.zip')));
  assert.deepEqual(Object.keys(candidate).sort(), [...Object.keys(files), ...rules.map(name => prefix + name)].sort());
  for (const name of rules) assert.equal(Buffer.from(candidate[prefix + name]).toString(), '# ' + name + '\n');
  mkdirSync(join(player, 'community/server'), {recursive:true});
  writeFileSync(join(player, 'community/server/identity.mjs'), 'export const identity = true;');
  const profile = join(temp, 'fixture-profile');
  const mockProfile = join(temp, 'profile.cjs');
  writeFileSync(mockProfile, `require('node:os').homedir = () => ${JSON.stringify(profile)}; require('node:module').syncBuiltinESMExports();`);
  for (const [base, name, value] of [
    [join(player, '.agents/skills'), '01-rd-layout', 'project'],
    [join(profile, '.agents/skills'), '01-rd-layout', 'agents'],
    [join(profile, '.codex/skills'), '01-rd-layout', 'codex'],
    [join(profile, '.codex/skills'), 'spatial-design-coach', 'codex'],
    [join(profile, '.codex/skills'), 'unrelated', 'unrelated'],
  ]) {
    const dir = join(base, name);
    mkdirSync(dir, {recursive:true});
    writeFileSync(join(dir, 'SKILL.md'), value);
  }

  execFileSync(process.execPath, ['--require', mockProfile, script, '--handoff']);
  const handoffZip = '.local/exports/零一玩家-Shadow-跨机开发移交.zip';
  const archive = unzipSync(readFileSync(join(player, handoffZip)));
  for (const name of ['community/server/identity.mjs', '.agents/skills/spatial-design-coach/SKILL.md', 'SOURCE_OF_TRUTH.md'])
    assert.ok(Object.hasOwn(archive, '01PLAYER/' + name), name);
  assert.equal(Buffer.from(archive['01PLAYER/.agents/skills/01-rd-layout/SKILL.md']).toString(), 'project');
  assert.equal(Buffer.from(archive['01PLAYER/.agents/skills/spatial-design-coach/SKILL.md']).toString(), 'codex');
  assert.ok(!Object.keys(archive).some(path => path.includes('/skills/unrelated/')));
  assert.equal(Buffer.from(archive[prefix + xcodeEnv]).toString(), 'export NODE_BINARY=$(command -v node)\n');
  for (const name of ['mobile/ios/.xcode.env.local', 'mobile/ios/.xcode.env.updates',
    'scripts/.xcode.env', 'mobile/android/app/debug.keystore'])
    assert.ok(!Object.hasOwn(archive, prefix + name), name);
  for (const name of ['gradlew', 'gradlew.bat', 'gradle/wrapper/gradle-wrapper.jar', 'gradle/wrapper/gradle-wrapper.properties'])
    assert.ok(Object.hasOwn(archive, prefix + 'mobile/android/' + name), name);
  assert.equal(Buffer.from(archive[prefix + '设计/现行规格.md']).toString(), 'current design');
  assert.ok(!Object.keys(archive).some(path => path.endsWith('.zip') || path.includes('/.figma/')));
  const sums = Buffer.from(archive['01PLAYER/SHA256SUMS']).toString().trimEnd().split('\n');
  assert.equal(sums.length, Object.keys(archive).length - 1);
  for (const line of sums) {
    const [, hash, name] = /^([a-f0-9]{64})  (.+)$/.exec(line);
    assert.equal(createHash('sha256').update(archive['01PLAYER/' + name]).digest('hex'), hash);
  }

  const unpacked = join(temp, '原电脑');
  for (const [name, data] of Object.entries(archive)) {
    const path = join(unpacked, name.slice(prefix.length));
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, data);
  }
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(unpacked, 'node_modules'), 'junction');
  execFileSync(process.execPath, ['--require', mockProfile, join(unpacked, 'scripts/package-source.mjs'), '--handoff']);
  assert.deepEqual(unzipSync(readFileSync(join(unpacked, handoffZip))), archive);
});

test('DSH 候选不跟随原生工程链接，也不递归收集伪装成排除规则的目录', t => {
  const temp = mkdtempSync(join(tmpdir(), 'shadow-dsh-boundary-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const player = join(temp, 'source');
  const external = join(temp, 'external');
  const android = join(player, 'mobile/android');
  const script = join(player, 'scripts/package-source.mjs');
  for (const folder of [external, dirname(android), dirname(script)]) mkdirSync(folder, { recursive: true });
  copyFileSync(new URL('../scripts/package-source.mjs', import.meta.url), script);
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(player, 'node_modules'), 'junction');
  writeFileSync(join(external, '.gitignore'), 'private fixture');
  const run = () => execFileSync(process.execPath, [script, '--dsh-candidate', '--output-directory', temp], { stdio: 'pipe' });
  symlinkSync(external, android, 'junction');
  assert.throws(run, /原生工程须为普通目录/);
  rmSync(android);
  mkdirSync(join(android, '.gitignore'), { recursive: true });
  assert.throws(run, /候选排除规则须为普通文件/);
});
