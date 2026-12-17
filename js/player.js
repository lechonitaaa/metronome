// Audio engine. Clicks are scheduled on the Web Audio clock a little ahead of time, so they stay
// perfectly regular even if the page is busy. The screen is updated when each click is actually heard.

const LOOKAHEAD = 0.35; // seconds of clicks scheduled in advance (opts.lookahead overrides it)
const TICK_MS = 25;

export const PITCH = { strong: 1760, medium: 1320, weak: 1000, change: 2349 };

/**
 * Schedule one click: a short, bright triangle-wave "tick" (triangle carries well on phone speakers).
 * Exported so the sound can be checked offline.
 */
export function scheduleClick(ctx, destination, when, freq, peak = 1) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(peak, when + 0.001);
  gain.gain.exponentialRampToValueAtTime(0.001, when + 0.09);
  osc.connect(gain).connect(destination);
  osc.start(when);
  osc.stop(when + 0.11);
  return osc;
}

/** One second of silence as a WAV file. */
function silentWavUrl() {
  const rate = 8000;
  const buffer = new ArrayBuffer(44 + rate);
  const view = new DataView(buffer);
  const text = (offset, s) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + rate, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, "data");
  view.setUint32(40, rate, true);
  new Uint8Array(buffer, 44).fill(128);
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

export class Player {
  /**
   * @param {{onBeat: (ev: object) => void, onEnd: () => void, onBlocked: () => void}} handlers
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.volume = 0.9;
    this.running = false;
    this.token = 0;
    this.sources = new Set();
    this.queue = [];
    this.ctx = null;
    this.keepAliveEl = null;
  }

  /** Create the audio context. Must be called from a tap (browsers block sound before that). */
  async unlock() {
    if (this.ctx === null) {
      const Ctx = window.AudioContext ?? window.webkitAudioContext;
      this.ctx = new Ctx({ latencyHint: "interactive" });
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      // iOS pauses the context when the app is interrupted; resume it as soon as we are allowed to.
      this.ctx.onstatechange = () => {
        if (this.running && this.ctx.state !== "running") this.handlers.onBlocked();
      };
    }
    // iPhone: without this the silent switch mutes Web Audio.
    if (navigator.audioSession !== undefined) navigator.audioSession.type = "playback";
    else this.keepAlive(true);
    if (this.ctx.state !== "running") await this.ctx.resume();
    this.master.gain.value = this.volume;
    // Older iPhones need a real (silent) sound played from the tap to open the audio output.
    const silent = this.ctx.createBufferSource();
    silent.buffer = this.ctx.createBuffer(1, 1, 22050);
    silent.connect(this.ctx.destination);
    silent.start(0);
    return this.ctx.state === "running";
  }

  /** A silent looping <audio> makes older iOS treat the page as "playing media", so the mute switch is ignored. */
  keepAlive(on) {
    if (on) {
      if (this.keepAliveEl === null) {
        this.keepAliveEl = new Audio(silentWavUrl());
        this.keepAliveEl.loop = true;
        this.keepAliveEl.setAttribute("playsinline", "");
      }
      this.keepAliveEl.play().catch(() => {});
    } else if (this.keepAliveEl !== null) {
      this.keepAliveEl.pause();
    }
  }

  setVolume(volume) {
    this.volume = volume;
    if (this.ctx !== null) this.master.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.01);
  }

  /** Play three clicks so the sound can be checked. Resolves to true if the audio is running. */
  async test() {
    const ok = await this.unlock();
    const now = this.ctx.currentTime + 0.05;
    [PITCH.strong, PITCH.weak, PITCH.weak].forEach((f, i) => scheduleClick(this.ctx, this.master, now + i * 0.5, f));
    if (!this.running) setTimeout(() => this.keepAlive(false), 2000);
    return ok;
  }

  /**
   * Start playing the clicks of `gen` (a generator from timeline.js). `opts` is the object the generator
   * reads, so it may be changed while playing. `opts.markChange` makes the first click of a section higher,
   * `opts.lookahead` overrides how far ahead clicks are scheduled.
   */
  async start(gen, opts) {
    this.stop();
    const token = ++this.token;
    const ok = await this.unlock();
    if (token !== this.token) return;
    if (!ok) this.handlers.onBlocked();
    this.opts = opts;
    this.gen = gen;
    this.pending = null;
    this.t0 = this.ctx.currentTime + 0.1;
    this.running = true;
    this.timer = setInterval(() => this.pump(), TICK_MS);
    this.pump();
    this.raf = requestAnimationFrame(() => this.frame());
  }

  stop() {
    this.token++;
    this.running = false;
    clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    }
    this.sources.clear();
    this.queue = [];
    this.pending = null;
    this.keepAlive(false);
  }

  /** Schedule every click that falls inside the look-ahead window. */
  pump() {
    const horizon = this.ctx.currentTime + (this.opts.lookahead ?? LOOKAHEAD);
    for (;;) {
      if (this.pending === null) {
        const next = this.gen.next();
        if (next.done === true) return;
        this.pending = next.value;
      }
      const when = this.t0 + this.pending.t;
      if (when > horizon) return;
      if (this.pending.kind === "beat") this.click(this.pending, when);
      this.queue.push({ when, ev: this.pending });
      this.pending = null;
    }
  }

  click(ev, when) {
    const markChange = this.opts.markChange === true && ev.sectionStart && ev.section >= 0;
    const freq = markChange ? PITCH.change : PITCH[ev.accent];
    const peak = ev.accent === "weak" ? 0.7 : 1;
    const osc = scheduleClick(this.ctx, this.master, when, freq, peak);
    this.sources.add(osc);
    osc.onended = () => this.sources.delete(osc);
  }

  /** Fire the screen updates for clicks that are being heard right now. */
  frame() {
    if (!this.running) return;
    const heard = this.ctx.currentTime - (this.ctx.outputLatency ?? this.ctx.baseLatency ?? 0);
    while (this.queue.length > 0 && this.queue[0].when <= heard) {
      const { ev } = this.queue.shift();
      if (ev.kind === "end") {
        this.stop();
        this.handlers.onEnd();
        return;
      }
      this.handlers.onBeat(ev);
    }
    this.raf = requestAnimationFrame(() => this.frame());
  }
}
