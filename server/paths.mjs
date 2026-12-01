import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export function paths(env = process.env) {
  const demo = env.PLAYER_DEMO === '1';
  const dir = resolve(env.PLAYER_DATA_DIR || join(root, '.local', demo ? 'demo' : 'personal'));
  return {
    demo,
    dir,
    identity: join(dir, 'community.json'),
    database: join(dir, 'player.sqlite'),
    backupRoot: join(dirname(dir), 'backups'),
  };
}

export const playerBuild = join(root, 'dist');
export const websiteBuild = resolve(root, 'community/dist');
export const officialSource = resolve(root, 'community/src');
export const frontendFiles = ['src', 'shared', 'public', 'node_modules', 'index.html'].map(name => join(root, name));
const publicDirectories = [playerBuild, websiteBuild, join(root, 'public'), resolve(root, 'community/public')];

export function within(dir, path) {
  const rel = relative(dir, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

// Resolve existing ancestors too, so new destinations below symlinks are checked.
function physicalPath(path) {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = dirname(path);
    return join(physicalPath(parent), relative(parent, path));
  }
}

export function checkStorageLocation(directory, exposed = publicDirectories) {
  const dest = physicalPath(resolve(directory));
  if (exposed.some(dir => within(physicalPath(dir), dest)))
    throw Error('玩家数据及备份目录必须位于网站公开目录之外。');
}

export function checkAssetCacheLocation(directory, instance = paths()) {
  const cache = physicalPath(resolve(directory));
  for (const privateDir of [instance.dir, instance.backupRoot]) {
    const target = physicalPath(resolve(privateDir));
    if (within(cache, target) || within(target, cache))
      throw Error('公共资源缓存必须位于私人实例与备份目录之外。');
  }
}
