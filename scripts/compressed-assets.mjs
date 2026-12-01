import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const brotli = promisify(brotliCompress);
const zip = promisify(gzip);

// Read the emitted bytes after Vite has finalized imports and replaced asset hashes.
export function compressedAssets() {
  return {
    name: 'player-compressed-assets',
    apply: 'build',
    async writeBundle({ dir }, bundle) {
      const paths = Object.keys(bundle).filter(name => /^assets\/[^/]+-[\w-]{8}\.(?:m?js|css)$/.test(name));
      await Promise.all(paths.map(async name => {
        const file = join(dir, name);
        const input = await readFile(file);
        if (input.length < 1024) return;
        const [br, gz] = await Promise.all([
          brotli(input, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
          zip(input, { level: 6 }),
        ]);
        await Promise.all([writeFile(file + '.br', br), writeFile(file + '.gz', gz)]);
      }));
    },
  };
}
