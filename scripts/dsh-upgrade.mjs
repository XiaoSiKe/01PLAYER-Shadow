import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import { planDsh } from './dsh-release.mjs';
import { observe } from './upstreams.mjs';
import { projectRoot as base, upstreamPaths } from './upstream-paths.mjs';

const player = '.';
const { receipts: receiptDirectory } = upstreamPaths(process.env, base);
const source = JSON.parse(readFileSync(join(base, player, 'package.json')));

export function candidatePatch(before, stage, paths) {
  const work = mkdtempSync(join(tmpdir(),'shadow-dsh-diff-'));
  try {
    for (const path of paths) {
      for (const [side, bytes] of [['a',before['01PLAYER/'+path]], ['b',readFileSync(join(stage,path))]]) {
        const dest = join(work,side,path);
        mkdirSync(dirname(dest),{recursive:true});
        writeFileSync(dest,bytes);
      }
    }
    const diff = spawnSync('git',['-c','core.quotePath=false','diff','--no-index','--no-prefix','--no-renames','--no-ext-diff','--','a','b'],
      {cwd:work,encoding:'utf8',maxBuffer:16*1024*1024});
    if (diff.error?.code === 'ENOENT' || diff.status === 0) return null;
    if (diff.status !== 1) throw Error('生成候选变更失败：' + (diff.error?.message || diff.stderr));
    return diff.stdout;
  } finally {
    rmSync(work,{recursive:true,force:true});
  }
}

export function applyKnownMigration(dir, plan) {
  if (!plan.migrations.length) return [];
  // These imports and package names were verified against alpha.3 in an isolated
  // build. Stop if local adaptations have changed either integration point.
  const edits = [
    ['server/shadow-harness.mjs', [["import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'",
      "import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'"],
      ['ToolRuntime, NativeToolExecutor, AgentRegistry', 'ToolRuntime, NativeToolRegistry, AgentRegistry']]],
    ['src/ShadowAnswer.jsx', [['dsh-client-ui-primitives/src/markdown/cjkFriendlyStrong.ts',
      'dsh-client-ui-primitives/src/client/markdown/cjkFriendlyStrong.ts']]],
  ];
  for (const [path, replacements] of edits) {
    let text = readFileSync(join(dir, path), 'utf8');
    for (const [before, after] of replacements) {
      if (text.split(before).length !== 2) throw Error('请人工核对已改变的 DSH 适配位置：' + path);
      text = text.replace(before, after);
    }
    writeFileSync(join(dir, path), text);
  }
  const manifestPath = join(dir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath));
  for (const m of plan.migrations) delete manifest.dependencies[m.from];
  for (const name of plan.names) manifest.dependencies[name] = plan.target;
  manifest.dependencies['@deepseek-ai/cordis'] = plan.cordis;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  // The retired executor has an exact peer on the older tools package. It must
  // leave the candidate's lock before npm resolves the replacement peer group.
  const lockPath = join(dir,'package-lock.json');
  const lock = JSON.parse(readFileSync(lockPath));
  lock.packages[''].dependencies = { ...manifest.dependencies };
  for (const path of Object.keys(lock.packages)) {
    if (/(?:^|\/)node_modules\/@deepseek-ai\//.test(path)) delete lock.packages[path];
  }
  writeFileSync(lockPath, JSON.stringify(lock,null,2) + '\n');
  return edits.map(([path]) => path);
}

function candidate(dir, plan) {
  const stage = join(realpathSync(dirname(resolve(dir))), basename(resolve(dir))), inside = relative(realpathSync(base), stage);
  if (!inside || (!isAbsolute(inside) && inside.split(sep)[0] !== '..') || existsSync(stage))
    throw Error('候选目录须是项目以外的全新路径。');
  const temp = mkdtempSync(join(tmpdir(), 'shadow-dsh-source-'));
  let contents, sourceArchiveSha256;
  try {
    execFileSync(process.execPath, [join(base, player, 'scripts/package-source.mjs'), '--dsh-candidate', '--output-directory', temp], {stdio:'inherit'});
    const archive = readFileSync(join(temp, '零一玩家-Shadow-开发源码.zip'));
    sourceArchiveSha256 = createHash('sha256').update(archive).digest('hex');
    contents = unzipSync(archive);
  } finally {
    rmSync(temp, {recursive:true, force:true});
  }
  mkdirSync(stage);
  for (const [key, bytes] of Object.entries(contents)) {
    const parts = key.split('/');
    if (parts.shift() !== '01PLAYER' || parts.some(s => !s || s === '.' || s === '..' || s.includes('\\') || s.includes(':')))
      throw Error('源码包路径异常：' + key);
    const path = join(stage, ...parts);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, bytes, {flag:'wx', mode: bytes[0] === 35 && bytes[1] === 33 ? 0o755 : 0o644});
  }
  console.log('候选目录：' + stage);
  const updated = applyKnownMigration(join(stage, player), plan);
  // Use the same Node/npm installation that is running this command.
  const npm = process.env.npm_execpath;
  const run = (args, cwd) => npm ? execFileSync(process.execPath, [npm, ...args], {cwd,stdio:'inherit'})
    : execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {cwd,stdio:'inherit'});
  run(['install','--save-exact','--no-audit','--no-fund','--strict-peer-deps',
    ...plan.names.map(n=>n+'@'+plan.target), '@deepseek-ai/cordis@'+plan.cordis], join(stage, player));
  run(['run','setup'], stage);
  run(['test'], stage);
  run(['run','build'], stage);
  const receipt = {
    target:plan.target, cordis:plan.cordis, checkedAt:new Date().toISOString(), node:process.version,
    changedFiles:['package.json','package-lock.json',...updated],
    sourceArchiveSha256,
    candidateLockSha256:createHash('sha256').update(readFileSync(join(stage,player,'package-lock.json'))).digest('hex'),
    passed:['npm run setup','npm test','npm run build'],
  };
  const receipts = receiptDirectory;
  mkdirSync(receipts, { recursive:true });
  const patch = candidatePatch(contents,stage,receipt.changedFiles);
  if (patch) {
    const digest = createHash('sha256').update(patch).digest('hex').slice(0,16);
    receipt.patch = plan.target + '-' + digest + '.patch';
    const scratch = join(receipts,randomUUID()+'.tmp');
    writeFileSync(scratch,patch,{mode:0o600});
    renameSync(scratch, join(receipts,receipt.patch));
    writeFileSync(join(stage,receipt.patch),patch);
  }
  writeFileSync(join(stage,'DSH-upgrade-result.json'), JSON.stringify(receipt,null,2) + '\n');
  const temporary = join(receipts, randomUUID() + '.tmp');
  writeFileSync(temporary, JSON.stringify(receipt,null,2) + '\n', {mode:0o600});
  renameSync(temporary, join(receipts, plan.target + '.json'));
  console.log('候选版本已通过单元/服务测试和构建。浏览器、语音和真机验证见维护手册。');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const args = process.argv.slice(2);
    const target = args[0] && !args[0].startsWith('--') ? args.shift() :
      (await observe({type:'dsh',repo:'deepseek-ai/deepseek-harness'})).latest;
    if (args.length && (args.length !== 2 || args[0] !== '--stage' || !args[1])) throw Error('用法：npm run upstream:dsh -- [准确版本] [--stage 全新目录]');
    const plan = await planDsh(source.dependencies, target);
    console.log('DSH 候选 %s · %d 个直接依赖 · Cordis %s', target, plan.names.length, plan.cordis || '需协调');
    for (const m of plan.migrations) console.log('候选副本将迁移 ' + m.from + ' → ' + m.to + '，并更新 Markdown 导入路径。');
    if (plan.missing.length) console.log('该版本未发布的既有包（需核对上游迁移）：' + plan.missing.join('、'));
    for (const issue of plan.incompatible) console.log(issue);
    if (plan.missing.length || plan.incompatible.length) process.exitCode = 2;
    else if (args[1]) {
      let status = 'failed';
      try {
        candidate(args[1], plan);
        status = 'passed';
      } finally {
        const dir = receiptDirectory;
        mkdirSync(dir,{recursive:true});
        const temp = join(dir,randomUUID()+'.tmp');
        writeFileSync(temp,JSON.stringify({target,status,checkedAt:new Date().toISOString()})+'\n',{mode:0o600});
        renameSync(temp,join(dir,target+'.attempt.json'));
      }
    }
    else console.log('整组 npm 元数据可解析。使用 --stage 在独立副本安装并验证。');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
