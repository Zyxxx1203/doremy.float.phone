import { getStudioSampleRoot, getStudioSampleRoots, loadStudioSample } from "@/lib/music-studio-samples";

export type StudioInstrument = "piano" | "drums" | "synth" | "guitar" | "violin";

export type StudioNoteEvent = {
  id: string;
  instrument: StudioInstrument;
  pitch: number;
  velocity: number;
  startBeat: number;
  durationBeats: number;
};

export type StudioTrack = {
  id: string;
  name: string;
  instrument: StudioInstrument;
  events: StudioNoteEvent[];
  muted: boolean;
  solo: boolean;
  volume: number;
};

export const STUDIO_INSTRUMENTS: Array<{ id: StudioInstrument; name: string; description: string }> = [
  { id: "piano", name: "钢琴", description: "清晰的锤击音色" },
  { id: "drums", name: "架子鼓", description: "底鼓、军鼓与踩镲" },
  { id: "synth", name: "合成器", description: "可塑造的电子音色" },
  { id: "guitar", name: "吉他", description: "拨弦与自然衰减" },
  { id: "violin", name: "小提琴", description: "持续拉奏的弦乐音色" },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export class MusicStudioEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private active = new Map<string, { nodes: AudioNode[]; stop: () => void }>();
  private scheduled: number[] = [];
  private sampleBuffers = new Map<StudioInstrument, Map<number, AudioBuffer>>();

  async unlock(): Promise<void> {
    if (typeof window === "undefined") return;
    if (!this.context) {
      const AudioContextCtor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) throw new Error("当前浏览器不支持 Web Audio");
      this.context = new AudioContextCtor();
      this.master = this.context.createGain();
      this.master.gain.value = 0.72;
      this.master.connect(this.context.destination);
    }
    if (this.context.state === "suspended") await this.context.resume();
  }

  setVolume(value: number): void {
    if (this.master && this.context) this.master.gain.setTargetAtTime(clamp(value, 0, 1), this.context.currentTime, 0.02);
  }

  private get audio(): AudioContext {
    if (!this.context || !this.master) throw new Error("请先点击乐器键盘启动声音");
    return this.context;
  }

  async preloadInstrument(instrument: StudioInstrument): Promise<boolean> {
    const roots = getStudioSampleRoots(instrument);
    if (!roots.length) return false;
    const cached = this.sampleBuffers.get(instrument);
    if (cached && cached.size === roots.length) return true;
    const ctx = this.audio;
    const loaded = await Promise.all(roots.map((root) => loadStudioSample(ctx, instrument, root.midi)));
    const buffers = new Map<number, AudioBuffer>();
    loaded.forEach((sample) => { if (sample) buffers.set(sample.rootMidi, sample.buffer); });
    if (buffers.size) this.sampleBuffers.set(instrument, buffers);
    return buffers.size > 0;
  }

  play(instrument: StudioInstrument, pitch: number, velocity = 0.8, duration = 0.32, key = `note-${Math.random()}`, scheduledAt?: number): void {
    const ctx = this.audio;
    this.stop(key);
    const now = Math.max(ctx.currentTime, scheduledAt ?? ctx.currentTime);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(clamp(velocity, 0.02, 1) * 0.22, now + 0.012);
    gain.connect(this.master!);
    const nodes: AudioNode[] = [gain];
    let stop: () => void = () => {};
    const sampleRoot = getStudioSampleRoot(instrument, pitch);
    const sampleBuffer = sampleRoot ? this.sampleBuffers.get(instrument)?.get(sampleRoot.midi) : undefined;

    if (sampleBuffer && sampleRoot) {
      const source = ctx.createBufferSource();
      source.buffer = sampleBuffer;
      source.playbackRate.setValueAtTime(Math.pow(2, (pitch - sampleRoot.midi) / 12), now);
      source.connect(gain);
      source.start(now);
      if (instrument === "violin") {
        const noteLength = Math.max(duration, 0.35);
        gain.gain.setTargetAtTime(0.0001, now + noteLength, 0.12);
        try { source.stop(now + noteLength + 0.55); } catch { /* source already stopped */ }
      }
      nodes.push(source);
      stop = () => {
        const t = ctx.currentTime;
        gain.gain.cancelScheduledValues(t);
        gain.gain.setTargetAtTime(0.0001, t, 0.018);
        try { source.stop(t + 0.12); } catch { /* source already stopped */ }
      };
    } else if (instrument === "drums") {
      const noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.22), ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = pitch === 36 ? "lowpass" : pitch === 42 ? "highpass" : "bandpass";
      filter.frequency.value = pitch === 36 ? 130 : pitch === 42 ? 8500 : 1800;
      const drumGain = ctx.createGain();
      drumGain.gain.setValueAtTime(pitch === 36 ? 0.9 : 0.55, now);
      drumGain.gain.exponentialRampToValueAtTime(0.001, now + (pitch === 36 ? 0.18 : 0.13));
      noise.connect(filter).connect(drumGain).connect(gain);
      noise.start(now);
      noise.stop(now + 0.23);
      if (pitch === 36) {
        const osc = ctx.createOscillator();
        const body = ctx.createGain();
        osc.frequency.setValueAtTime(125, now);
        osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
        body.gain.setValueAtTime(0.75, now);
        body.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
        osc.connect(body).connect(gain);
        osc.start(now);
        osc.stop(now + 0.16);
        nodes.push(osc, body);
      }
      nodes.push(noise, filter, drumGain);
      stop = () => { try { noise.stop(); } catch { /* already stopped */ } };
    } else {
      const osc = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const osc3 = ctx.createOscillator();
      const partialGain = ctx.createGain();
      const toneFilter = ctx.createBiquadFilter();
      const envelope = ctx.createGain();
      const hz = 440 * Math.pow(2, (pitch - 69) / 12);
      osc.frequency.value = hz;
      osc2.frequency.value = hz * (instrument === "piano" ? 2.001 : 1.005);
      osc3.frequency.value = hz * (instrument === "piano" ? 3.98 : 3.01);
      osc.type = instrument === "guitar" ? "triangle" : instrument === "violin" ? "sawtooth" : instrument === "synth" ? "square" : "sine";
      osc2.type = instrument === "piano" ? "sine" : "triangle";
      osc3.type = instrument === "violin" ? "sawtooth" : "sine";
      partialGain.gain.value = instrument === "piano" ? 0.12 : instrument === "guitar" ? 0.2 : instrument === "violin" ? 0.16 : 0.04;
      toneFilter.type = "lowpass";
      toneFilter.frequency.value = instrument === "violin" ? 3600 : instrument === "synth" ? 5200 : instrument === "guitar" ? 3000 : 2400;
      toneFilter.Q.value = instrument === "synth" ? 1.2 : 0.5;
      envelope.gain.setValueAtTime(0.0001, now);
      envelope.gain.linearRampToValueAtTime(1, now + (instrument === "violin" ? 0.09 : instrument === "guitar" ? 0.004 : 0.008));
      const release = instrument === "violin" ? Math.max(duration, 0.4) : duration;
      envelope.gain.setTargetAtTime(0.0001, now + release, instrument === "violin" ? 0.12 : instrument === "guitar" ? 0.08 : instrument === "piano" ? 0.16 : 0.045);
      osc.connect(toneFilter);
      osc2.connect(toneFilter);
      osc3.connect(partialGain).connect(toneFilter);
      toneFilter.connect(envelope).connect(gain);
      osc.start(now);
      osc2.start(now);
      osc3.start(now);
      const endAt = now + release + 0.5;
      osc.stop(endAt);
      osc2.stop(endAt);
      osc3.stop(endAt);
      const vibrato = instrument === "violin" ? ctx.createOscillator() : null;
      const vibratoDepth = instrument === "violin" ? ctx.createGain() : null;
      if (vibrato && vibratoDepth) {
        vibrato.frequency.value = 5.2;
        vibratoDepth.gain.value = 7;
        vibrato.connect(vibratoDepth).connect(osc.detune);
        vibrato.start(now + 0.12);
        vibrato.stop(endAt);
        nodes.push(vibrato, vibratoDepth);
      }
      nodes.push(osc, osc2, osc3, partialGain, toneFilter, envelope);
      stop = () => {
        const t = ctx.currentTime;
        envelope.gain.cancelScheduledValues(t);
        envelope.gain.setTargetAtTime(0.0001, t, 0.018);
        try { osc.stop(t + 0.12); osc2.stop(t + 0.12); osc3.stop(t + 0.12); } catch { /* already stopped */ }
        if (vibrato) { try { vibrato.stop(t + 0.12); } catch { /* already stopped */ } }
      };
    }

    if (!sampleBuffer) gain.gain.setTargetAtTime(0.0001, now + Math.max(0.08, duration) + 0.5, 0.12);
    this.active.set(key, { nodes, stop });
    for (const node of nodes) {
      if (node instanceof AudioScheduledSourceNode) {
        node.addEventListener("ended", () => {
          const current = this.active.get(key);
          if (current?.nodes === nodes) this.active.delete(key);
        }, { once: true });
      }
    }
  }

  metronomeTick(accent = false): void {
    const ctx = this.audio;
    const now = ctx.currentTime;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(accent ? 1320 : 880, now);
    gain.gain.setValueAtTime(accent ? 0.16 : 0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    oscillator.connect(gain).connect(this.master!);
    oscillator.start(now);
    oscillator.stop(now + 0.05);
  }

  stop(key: string): void {
    const entry = this.active.get(key);
    if (!entry) return;
    entry.stop();
    this.active.delete(key);
  }

  stopAll(): void {
    for (const key of this.active.keys()) this.stop(key);
    for (const timer of this.scheduled) window.clearTimeout(timer);
    this.scheduled = [];
  }

  async playSequence(events: StudioNoteEvent[], bpm: number, onDone?: () => void): Promise<void> {
    this.stopAll();
    const sampledInstruments = [...new Set(events.map((event) => event.instrument).filter((item) => item === "piano" || item === "guitar" || item === "violin"))];
    await Promise.all(sampledInstruments.map((item) => this.preloadInstrument(item)));
    const ctx = this.audio;
    const beatSeconds = 60 / clamp(bpm, 40, 220);
    const startAt = ctx.currentTime + 0.08;
    const ordered = [...events].sort((a, b) => a.startBeat - b.startBeat);
    let lastSeconds = 0;
    for (const event of ordered) {
      const at = event.startBeat * beatSeconds;
      lastSeconds = Math.max(lastSeconds, at + event.durationBeats * beatSeconds);
      // Schedule oscillators/envelopes against the AudioContext clock, not JS timers.
      this.play(event.instrument, event.pitch, event.velocity, event.durationBeats * beatSeconds, event.id, startAt + at);
    }
    const timer = window.setTimeout(() => {
      this.scheduled = [];
      onDone?.();
    }, (lastSeconds + 0.3) * 1000);
    this.scheduled.push(timer);
  }

  dispose(): void {
    this.stopAll();
    void this.context?.close();
    this.context = null;
    this.master = null;
  }
}
