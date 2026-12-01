import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export function upstreamPaths(env, sourceRoot = env.PLAYER_UPSTREAM_SOURCE_ROOT || projectRoot) {
  sourceRoot = resolve(sourceRoot);
  const defaultOutput = join(sourceRoot, '.local', 'maintenance');
  const output = resolve(env.PLAYER_UPSTREAM_OUTPUT_DIR || defaultOutput);
  const receipts = resolve(env.PLAYER_UPSTREAM_RECEIPTS_DIR || join(output, 'dsh'));
  // Read previous snapshots' patches as well as the current CLI writer's output.
  function receiptDirectories(instanceOutput = output) {
    const directories = [
      env.PLAYER_UPSTREAM_RECEIPTS_DIR && receipts,
      env.PLAYER_UPSTREAM_OUTPUT_DIR && join(output, 'dsh'),
      join(instanceOutput, 'dsh'),
      join(defaultOutput, 'dsh'),
    ];
    return [...new Set(directories.filter(Boolean))];
  }
  return { sourceRoot, output, receipts, receiptDirectories };
}
