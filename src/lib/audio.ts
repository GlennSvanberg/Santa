type AudioHandle = {
  unlock: () => Promise<void>;
  setMuted: (muted: boolean) => void;
  setSignal: (signal: number, mode: { active: boolean; teaser: boolean }) => void;
  dispose: () => void;
};

function midiToHz(m: number) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

export function createRadarAudio(): AudioHandle {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let muted = false;
  let signal = 0;
  let active = false;
  let teaser = false;
  let pingTimer: number | null = null;
  let bellTimer: number | null = null;
  let lastHere = false;
  let unlocked = false;

  const ensure = async () => {
    if (!ctx) {
      ctx = new AudioContext();
      master = ctx.createGain();
      master.gain.value = 0.18;
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") await ctx.resume();
    unlocked = true;
  };

  const ping = () => {
    if (!ctx || !master || muted || !unlocked) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const level = Math.min(1, signal / 100);
    const freq = teaser && !active ? 540 + level * 180 : 620 + level * 380;
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.72, t + 0.18);
    gain.gain.setValueAtTime(0.0001, t);
    const amp = teaser && !active ? 0.28 + level * 0.18 : 0.55 + level * 0.25;
    gain.gain.exponentialRampToValueAtTime(amp, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t);
    osc.stop(t + 0.24);

    if (typeof navigator !== "undefined" && navigator.vibrate && active && signal >= 25) {
      const pulse = signal >= 80 ? 28 : signal >= 55 ? 18 : 10;
      navigator.vibrate(pulse);
    }
  };

  const bell = (freq: number, when: number, dur: number, amp: number) => {
    if (!ctx || !master) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, when);
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(amp, when + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(when);
    osc.stop(when + dur + 0.02);
  };

  const chime = () => {
    if (!ctx || muted || !unlocked || !active) return;
    const t = ctx.currentTime;
    const notes = signal >= 80 ? [76, 79, 83] : [72, 76];
    notes.forEach((n, i) => bell(midiToHz(n), t + i * 0.07, 0.45, 0.12));
  };

  const hereChord = () => {
    if (!ctx || muted || !unlocked) return;
    const t = ctx.currentTime;
    [60, 64, 67, 72, 76].forEach((n, i) => bell(midiToHz(n), t + i * 0.05, 1.1, 0.16));
    if (typeof navigator !== "undefined" && navigator.vibrate) {
      navigator.vibrate([30, 40, 30, 40, 50]);
    }
  };

  const schedulePing = () => {
    if (pingTimer != null) window.clearTimeout(pingTimer);
    const level = active ? Math.min(1, signal / 100) : teaser ? Math.min(1, signal / 100) : 0;
    const interval = active ? 2200 - level * 1650 : teaser ? 1600 : 3200;
    pingTimer = window.setTimeout(() => {
      ping();
      schedulePing();
    }, interval);
  };

  const scheduleBell = () => {
    if (bellTimer != null) window.clearTimeout(bellTimer);
    if (!active || signal < 55) return;
    const interval = signal >= 80 ? 1400 : 2200;
    bellTimer = window.setTimeout(() => {
      chime();
      scheduleBell();
    }, interval);
  };

  return {
    async unlock() {
      await ensure();
      if (master) master.gain.value = muted ? 0 : 0.18;
      schedulePing();
      scheduleBell();
    },
    setMuted(next: boolean) {
      muted = next;
      if (master) master.gain.value = next ? 0 : 0.18;
      if (!next && unlocked) {
        schedulePing();
        scheduleBell();
      }
    },
    setSignal(nextSignal: number, mode: { active: boolean; teaser: boolean }) {
      signal = nextSignal;
      active = mode.active;
      teaser = mode.teaser;
      if (mode.active && nextSignal >= 100 && !lastHere) {
        lastHere = true;
        hereChord();
      }
      if (!mode.active || nextSignal < 100) lastHere = false;
      if (unlocked && !muted) {
        schedulePing();
        scheduleBell();
      }
    },
    dispose() {
      if (pingTimer != null) window.clearTimeout(pingTimer);
      if (bellTimer != null) window.clearTimeout(bellTimer);
      void ctx?.close();
      ctx = null;
    },
  };
}
