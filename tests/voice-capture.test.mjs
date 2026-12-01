import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/voice-pcm.worklet.js', import.meta.url), 'utf8');
test('麦克风常见采样率和低采样率在任意块边界下保留时长与振幅', () => {
  for (const sampleRate of [8000, 16000, 44100, 48000]) {
    const samples = [];
    let processor;
    const port = { postMessage: ({pcm}) => { if (pcm) samples.push(...pcm); } };
    runInNewContext(source, { sampleRate, AudioWorkletProcessor: class { port = port; },
      registerProcessor: (_, ctor) => { processor = new ctor(); } });
    for (let i = 0; i < sampleRate; i += 128)
      processor.process([[new Float32Array(Math.min(128, sampleRate - i)).fill(.5)]]);
    port.onmessage();
    assert.equal(samples.length, 16000, String(sampleRate));
    assert.ok(samples.every(sample => Math.abs(sample - 16384) <= 1));
  }
});
