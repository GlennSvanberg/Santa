type AudioHandle = {
  unlock: () => void;
  setSignal: (signal: number, mode: { active: boolean; teaser: boolean }) => void;
  dispose: () => void;
};

function midiToHz(m: number) {
  return 440 * Math.pow(2, (m - 69) / 12);
}

function createContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  return new AC();
}

export function createRadarAudio(): AudioHandle {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let signal = 0;
  let active = false;
  let teaser = false;
  let pingTimer: number | null = null;
  let bellTimer: number | null = null;
  let lastHere = false;
  let lastActive = false;
  let lastTeaser = false;
  let unlocked = false;

  const pingInterval = () => {
    const level = active ? Math.min(1, signal / 100) : teaser ? Math.min(1, signal / 100) : 0;
    if (active) return 2200 - level * 1650;
    if (teaser) return 1600;
    return 3200;
  };

  const bellInterval = () => (signal >= 80 ? 1400 : 2200);

  const markUnlockedIfRunning = () => {
    if (ctx?.state === "running") {
      unlocked = true;
      schedulePing();
    } else {
      unlocked = false;
    }
  };

  const playSilentUnlockBuffer = () => {
    if (!ctx) return;
    try {
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch {
      /* ignore */
    }
  };

  const ensureContext = () => {
    if (!ctx) {
      ctx = createContext();
      if (!ctx) return;
      master = ctx.createGain();
      master.gain.value = 0.42;
      master.connect(ctx.destination);
    }
  };

  const ping = () => {
    if (!ctx || !master || !unlocked) return;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const level = Math.min(1, signal / 100);
    const freq = teaser && !active ? 540 + level * 180 : 620 + level * 380;
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.72, t + 0.18);
    gain.gain.setValueAtTime(0.0001, t);
    const amp =
      teaser && !active ? 0.34 + level * 0.22 : active ? 0.62 + level * 0.28 : 0.22 + level * 0.12;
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
    if (!ctx || !unlocked || !active) return;
    const t = ctx.currentTime;
    const notes = signal >= 80 ? [76, 79, 83] : [72, 76];
    const bellAmp = signal >= 80 ? 0.16 : 0.14;
    notes.forEach((n, i) => bell(midiToHz(n), t + i * 0.07, 0.45, bellAmp));
  };

  const hereChord = () => {
    if (!ctx || !unlocked) return;
    const t = ctx.currentTime;
    [60, 64, 67, 72, 76].forEach((n, i) => bell(midiToHz(n), t + i * 0.05, 1.1, 0.2));
    if (typeof navigator !== "undefined" && navigator.vibrate) {
      navigator.vibrate([30, 40, 30, 40, 50]);
    }
  };

  const schedulePing = () => {
    if (typeof window === "undefined" || pingTimer != null) return;
    const delay = pingInterval();
    pingTimer = window.setTimeout(() => {
      pingTimer = null;
      ping();
      schedulePing();
    }, delay);
  };

  const stopBellLoop = () => {
    if (bellTimer == null || typeof window === "undefined") return;
    window.clearTimeout(bellTimer);
    bellTimer = null;
  };

  const startBellLoop = () => {
    if (typeof window === "undefined" || bellTimer != null || !active || signal < 55) return;
    const tick = () => {
      chime();
      if (!active || signal < 55) {
        bellTimer = null;
        return;
      }
      bellTimer = window.setTimeout(() => {
        bellTimer = null;
        tick();
      }, bellInterval());
    };
    bellTimer = window.setTimeout(() => {
      bellTimer = null;
      tick();
    }, bellInterval());
  };

  return {
    unlock() {
      try {
        const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
        if (session) session.type = "playback";
      } catch {
        /* iOS audioSession optional */
      }

      ensureContext();
      if (!ctx) return;

      void ctx.resume();
      playSilentUnlockBuffer();
      markUnlockedIfRunning();

      void ctx.resume().then(() => {
        playSilentUnlockBuffer();
        markUnlockedIfRunning();
      });
    },
    setSignal(nextSignal: number, mode: { active: boolean; teaser: boolean }) {
      const wasActive = lastActive;
      const wasTeaser = lastTeaser;

      signal = nextSignal;
      active = mode.active;
      teaser = mode.teaser;
      lastActive = mode.active;
      lastTeaser = mode.teaser;

      if (mode.active && nextSignal >= 100 && !lastHere) {
        lastHere = true;
        hereChord();
      }
      if (!mode.active || nextSignal < 100) lastHere = false;

      if (unlocked) {
        if (mode.active && !wasActive) ping();
        if (mode.teaser && !wasTeaser) ping();
      }

      if (active && signal >= 55) startBellLoop();
      else stopBellLoop();
    },
    dispose() {
      if (pingTimer != null && typeof window !== "undefined") window.clearTimeout(pingTimer);
      if (bellTimer != null && typeof window !== "undefined") window.clearTimeout(bellTimer);
      pingTimer = null;
      bellTimer = null;
      void ctx?.close();
      ctx = null;
      master = null;
      unlocked = false;
    },
  };
}