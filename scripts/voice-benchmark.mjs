// Replay six checksum-pinned Google FLEURS recordings through the real browser interface.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const run = promisify(execFile);
const journey = fileURLToPath(new URL('./voice-browser-latency.mjs', import.meta.url));
const corpus = process.argv[2] || join(homedir(), '.cache/01player-shadow/asr/fleurs');
// First voiced sample (ms) from independent Silero v6.2 VAD; see the speech test notes.
const samples = [
  ['15119654797764315030', 862, '7029eafa1b9a46916d1ba75c744a9c3283443dd5d00d48cb0d647992217a9cb0'],
  ['8462371175358088591', 1470, 'b320f3d558317f92df286d6cd9a76840a408034451b6cca1af735a4cda896acf', 'date', '周二'],
  ['1041347348625117196', 1470, '6ab1a9c5fd4295b721b85be297ca57b93165d7db2ba9cccec85b29b7eb4d00b4', 'date', '1767年'],
  ['6189548066414278978', 3326, '9f80c6269ea9769d5dd644116400f4678cd4801b0eb24e10bfea1ab7d2b7c2a5', 'negation', '没有'],
  ['14938177512279672265', 1278, '10b176a4f7c952b187468172fc2dd825de3268da11d943a780abe2baaaf9854c', 'negation', '不要'],
  ['3810895784297489793', 3838, 'bf5849cc079ffbe3a23fa7dd8291cea1835b563a8c7fb9493792aaea997630ac', 'negation', '不是'],
];
const checksum = data => createHash('sha256').update(data).digest('hex');
const labels = await readFile(join(corpus, 'dev.tsv'));
assert.equal(checksum(labels), '6b4efd804b543048feb278db06f3b58b5ea171cdd4ba072e328ad630ca25384b');
const reference = new Map(labels.toString().split('\n').map(line => line.split('\t').slice(1, 3)));
const normalize = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replaceAll('一七六七年', '1767年');
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) {
      next[j + 1] = Math.min(next[j] + 1, row[j + 1] + 1, row[j] + Number(a[i] !== b[j]));
    }
    row = next;
  }
  return row.at(-1);
}
function p95(values) { return values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]; }


const results = new Map();
for (const ms of ['480', '160']) {
  results.set(ms, { ms, errors: 0, chars: 0, fields: {}, first: [], voiced: [], finish: [], network: [] });
}
for (const [id, onsetMs, hash, group, field] of samples) {
  const file = join(corpus, 'dev', id + '.wav');
  assert.equal(checksum(await readFile(file)), hash);
  for (const [ms, stats] of results) {
    const {stdout} = await run(process.execPath, [journey, file, '1'], {
      env: { ...process.env, PLAYER_ASR_CHUNK_MS: ms },
    });
    const [warm, measured, summary] = stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(warm.trial, 'warmup');
    assert.equal(measured.trial, 1);
    assert.ok(measured.transcript && measured.firstMs > 0 && measured.finalMs > 0);
    const fromSpeechMs = measured.firstFromPlayMs - onsetMs;
    assert.ok(Number.isFinite(fromSpeechMs), '缺少同次播放起点或字幕时刻');
    console.log(JSON.stringify({id, ms, vadOnsetMs: onsetMs, fromSpeechMs, ...measured}));
    const expected = normalize(reference.get(id + '.wav'));
    const actual = normalize(measured.transcript);
    stats.browser = summary.browser;
    stats.network.push(summary.loopbackHttpP95Ms);
    stats.errors += distance(expected, actual);
    stats.chars += expected.length;
    if (group) {
      stats.fields[group] ??= [0, 0];
      stats.fields[group][0] += Number(actual.includes(field));
      stats.fields[group][1]++;
    }
    stats.first.push(measured.firstMs);
    stats.voiced.push(fromSpeechMs);
    stats.finish.push(measured.finalMs);
  }
}
for (const {first, voiced, finish, network, ...stats} of results.values()) {
  console.log(JSON.stringify({...stats, maxLoopbackHttpP95: Math.max(...network), firstP95: p95(first), speechFirstP95: p95(voiced), finishP95: p95(finish)}));
}
