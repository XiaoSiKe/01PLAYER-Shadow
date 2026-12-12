import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputArgument = process.argv.indexOf('--output-directory');
const exportDirectory = outputArgument < 0 ? resolve(root, '.local/exports')
  : resolve(process.argv[outputArgument + 1]);
const handoff = process.argv.includes('--handoff');
const dshCandidate = process.argv.includes('--dsh-candidate');
if (handoff && dshCandidate) throw Error('DSH 候选与换机移交不能同时导出。');
const destination = join(exportDirectory, handoff ? '零一玩家-Shadow-跨机开发移交.zip' : '零一玩家-Shadow-开发源码.zip');
// An extracted handoff contains its old manifest. Recompute it from this export.
const inputs = readdirSync(root).filter(name => name !== 'SHA256SUMS').sort();
const generated = new Set(handoff ? [] : ['mobile/android', 'mobile/ios']);
const skipNames = new Set([
  '.git', '.local', '.private', 'private', 'node_modules', 'dist', 'build', 'backups', 'artifacts', '.artifacts',
  '.expo', '.figma', '.gradle', '.cxx', '.cache', '.workbuddy', '__pycache__', 'coverage', 'test-results',
  'playwright-report', 'output', 'tmp', '.DS_Store', '__MACOSX', '.idea', '.vscode',
  'project.private.config.json', 'local.properties', '.npmrc', 'admin.local.json', 'keys.bin',
  'preview-password', 'admin-password.txt', 'Pods', 'DerivedData', 'xcuserdata', '.xcode.env.local',
  '.kotlin', 'captures', '.build', '.swiftpm', '.venv', 'venv',
]);
const privateStoreFiles = new Set(['player.sqlite', 'community.json', 'cms.sqlite', 'keys.bin', 'payload.key',
  'operations.sqlite', 'metrics-token', 'grafana-admin-password', 'admin-password']);
const excludedFile = /(?:\.(?:zip|tgz|apk|aab|ipa|sqlite3?|db|pem|p12|pfx|jks|keystore|key|bak|tsbuildinfo|pyc|log)|\.(?:sqlite3?|db)-(?:shm|wal)|~)$/i;
const playerExportName = /^01player-export(?: ?\(\d+\)| \d+)?\.json$/i;
const files = Object.create(null);
const mtime = new Date(2000, 0, 1);
const xcodeEnv = 'mobile/ios/.xcode.env';
// SHA-256 of package/ios/.xcode.env from the pinned expo/template.tgz, with LF newlines.
const expoXcodeEnvHash = '3c02dca07775b31ce4e77dfb3bb660d7c6e577474d65a6216f1ea9bef54e1ca6';

function collect(relative, path = join(root, relative)) {
  const name = basename(relative);
  if ((!dshCandidate && generated.has(relative)) || skipNames.has(name) || name.startsWith('.next')
    || name.startsWith('._') || excludedFile.test(name) || playerExportName.test(name)
    || name.startsWith('.xcode.env.')
    || (relative !== xcodeEnv && (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) && !name.endsWith('.example'))) return;
  const stat = lstatSync(path);
  if (generated.has(relative) && !stat.isDirectory()) throw Error('原生工程须为普通目录：' + relative);
  if (stat.isDirectory()) {
    const children = readdirSync(path).sort();
    if (children.some(child => privateStoreFiles.has(child))) {
      return;
    }
    // The DSH candidate runs the Git boundary test without native projects.
    if (generated.has(relative)) {
      const ignore = join(path, '.gitignore');
      if (!lstatSync(ignore).isFile()) throw Error('候选排除规则须为普通文件：' + relative + '/.gitignore');
      return collect(relative + '/.gitignore', ignore);
    }
    for (const child of children) collect(relative + '/' + child, join(path, child));
    return;
  }
  if (!stat.isFile()) throw Error('源码包只接收普通文件，请检查 ' + relative);
  let data = readFileSync(path);
  if (relative === xcodeEnv && createHash('sha256').update(data.toString('utf8').replace(/\r\n/g, '\n')).digest('hex') !== expoXcodeEnvHash)
    data = Buffer.from('export NODE_BINARY=$(command -v node)\n');
  // A downloaded player archive may have been renamed before being moved into the project.
  if (/\.json$/i.test(name) && (data.includes('01player-personal-v1') || data.includes('01player-feishu-document-v1') ||
      (data.includes('"spaceName"') && data.includes('"importedAt"')))) {
    const json=JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''));
    if (['01player-personal-v1','01player-feishu-document-v1'].includes(json?.format) ||
        ['id','title','text','spaceName','importedAt'].every(key=>typeof json?.[key]==='string')) return;
  }
  if (!data.includes(0) && /sk-[a-zA-Z0-9_-]{32,}|-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/.test(data.toString('utf8')))
    throw Error('文件疑似包含凭据，请检查 ' + relative);
  // Windows and some ZIP extractors discard POSIX mode bits. Preserve executable entry scripts.
  const executable = (stat.mode & 0o111) !== 0 || data.toString('ascii', 0, 2) === '#!';
  files['01PLAYER/' + relative] = [data, {
    mtime, os: 3, attrs: ((0o100000 | (executable ? 0o755 : 0o644)) << 16) >>> 0,
    level: /\.(?:png|webp|jpe?g|mp4|woff2)$/i.test(name) ? 0 : 6,
  }];
}

if (inputs.some(path => privateStoreFiles.has(path))) throw Error('项目根目录混有运行数据，请移入私有实例目录。');
for (const path of inputs) collect(path);
if (handoff) {
  for (const name of ['01-rd-layout', 'spatial-design-coach']) {
    const relative = '.agents/skills/' + name;
    if (existsSync(join(root, relative))) continue;
    const source = [join(homedir(), relative), join(homedir(), '.codex/skills', name)].find(existsSync);
    if (source) collect(relative, realpathSync(source));
    else console.warn('本机未提供附带技能：' + name);
  }
  const manifest = Object.keys(files).sort().map(path => {
    const digest = createHash('sha256').update(files[path][0]).digest('hex');
    return digest + '  ' + path.slice('01PLAYER/'.length);
  }).join('\n') + '\n';
  files['01PLAYER/SHA256SUMS'] = [Buffer.from(manifest), { mtime, level: 6 }];
}
const data = zipSync(files);
mkdirSync(exportDirectory, { recursive: true, mode: 0o700 });
const temp = destination + '.' + randomUUID() + '.tmp';
try {
  writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
  renameSync(temp, destination);
} finally {
  rmSync(temp, { force: true });
}
const checksum = createHash('sha256').update(data).digest('hex');
writeFileSync(destination + '.sha256', checksum + '  ' + basename(destination) + '\n', { mode: 0o600 });
console.log(destination);
console.log(Object.keys(files).length + ' 个文件，' + (data.length / 1024 ** 2).toFixed(1) + ' MiB');
console.log('SHA-256 ' + checksum);
