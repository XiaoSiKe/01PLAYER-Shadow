// The microphone may run at 44.1 or 48 kHz. Carry the fractional input position across render quanta.
class VoicePCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.position = 0;
    this.sum = 0;
    this.frame = new Int16Array(640);
    this.used = 0;
    this.running = true;
    this.port.onmessage = () => {
      this.running = false;
      this.flush();
      this.port.postMessage({ drained: true });
    };
  }
  flush() {
    if (!this.used) return;
    const pcm = this.frame.slice(0, this.used);
    this.port.postMessage({ pcm }, [pcm.buffer]);
    this.used = 0;
  }
  process(inputs) {
    if (!this.running) return false;
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    const step = 16000 / sampleRate;
    for (const value of channel) {
      let remaining = step;
      while (remaining > 1e-10) {
        const take = Math.min(remaining, 1 - this.position);
        this.sum += value * take;
        this.position += take;
        remaining -= take;
        if (this.position >= 1 - 1e-10) {
          this.frame[this.used++] = Math.round(Math.max(-1, Math.min(1, this.sum)) * 32767);
          if (this.used === this.frame.length) this.flush();
          this.position = 0;
          this.sum = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('shadow-pcm', VoicePCM);
