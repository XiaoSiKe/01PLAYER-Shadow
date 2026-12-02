import {readFile} from 'node:fs/promises';

// Substitute only the microphone source. The application's worklet, transport and recognizer stay live.
export async function installWavMicrophone(page, path) {
  const wav = (await readFile(path)).toString('base64');
  await page.addInitScript(base64 => {
    // Keep the patched wrapper alive when WebKit releases its DOM wrappers between tasks.
    const devices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
    devices.getUserMedia = async () => {
      const context = new AudioContext(), dest = context.createMediaStreamDestination();
      const source = context.createBufferSource();
      source.buffer = await context.decodeAudioData(Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer);
      source.connect(dest);
      await context.resume();
      const stats = window.measurement = {};
      window.playSpeech = () => {
        source.onended = () => { stats.played = true; };
        // Schedule slightly ahead to anchor model-independent sample offsets to the page clock.
        const now = context.currentTime;
        const start = now + 0.1;
        stats.playStarted = performance.now() + (start - now) * 1000;
        source.start(start);
      };
      const track = dest.stream.getAudioTracks()[0], stop = track.stop.bind(track);
      track.stop = () => { stop(); if (context.state !== 'closed') void context.close(); };
      return dest.stream;
    };
  }, wav);
}
