export type TeaserMode = "far" | "close" | "high" | "extra_high";

export type TeaserConfig = {
  idleMinMs: number;
  idleMaxMs: number;
  pulseMinMs: number;
  pulseMaxMs: number;
  peakMin: number;
  peakMax: number;
};

export type TeaserSnapshot = {
  teaser: boolean;
  signal: number;
  teaserStartedAt: number | null;
  teaserDurationMs: number;
  teaserPeak: number;
  teaserFadeMs: number;
  nextTeaserAt: number | null;
};

type Pulse = {
  start: number;
  durationMs: number;
  peak: number;
  fadeMs: number;
};

export const DEFAULTS: TeaserConfig = {
  idleMinMs: 8_000,
  idleMaxMs: 18_000,
  pulseMinMs: 4_500,
  pulseMaxMs: 7_500,
  peakMin: 11,
  peakMax: 19,
};

export const CLOSE_DEFAULTS: TeaserConfig = {
  idleMinMs: 6_000,
  idleMaxMs: 14_000,
  pulseMinMs: 5_000,
  pulseMaxMs: 8_000,
  peakMin: 18,
  peakMax: 45,
};

export const HIGH_FLOOR = 30;
export const HIGH_CEILING = 60;
export const EXTRA_HIGH_FLOOR = 50;
export const EXTRA_HIGH_CEILING = 80;

export function isContinuousStandby(mode: TeaserMode): boolean {
  return mode === "high" || mode === "extra_high";
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function withEnvTiming(defaults: TeaserConfig): TeaserConfig {
  const idleMinMs = envNumber("TEASER_IDLE_MIN_MS", defaults.idleMinMs);
  const idleMaxMs = Math.max(idleMinMs, envNumber("TEASER_IDLE_MAX_MS", defaults.idleMaxMs));
  const pulseMinMs = envNumber("TEASER_PULSE_MIN_MS", defaults.pulseMinMs);
  const pulseMaxMs = Math.max(pulseMinMs, envNumber("TEASER_PULSE_MAX_MS", defaults.pulseMaxMs));
  return {
    idleMinMs,
    idleMaxMs,
    pulseMinMs,
    pulseMaxMs,
    peakMin: defaults.peakMin,
    peakMax: defaults.peakMax,
  };
}

export function loadTeaserConfig(mode: TeaserMode = "far"): TeaserConfig {
  return withEnvTiming(mode === "close" ? CLOSE_DEFAULTS : DEFAULTS);
}

function lerp(min: number, max: number, t: number): number {
  return min + (max - min) * t;
}

function smoothstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

function clampHigh(value: number): number {
  return Math.min(HIGH_CEILING, Math.max(HIGH_FLOOR, Math.round(value * 10) / 10));
}

function clampExtraHigh(value: number): number {
  return Math.min(EXTRA_HIGH_CEILING, Math.max(EXTRA_HIGH_FLOOR, Math.round(value * 10) / 10));
}

/** Quiet scanning wobbles gently near 0% between teaser blips. */
export function idleSignal(now: number, mode: TeaserMode = "far"): number {
  if (mode === "high") return highStandbySignal(now);
  if (mode === "extra_high") return extraHighStandbySignal(now);
  const wobble = 0.5 + 0.5 * Math.sin(now / 1700);
  const amplitude = mode === "close" ? 7.6 : 2.8;
  return Math.round(wobble * amplitude * 10) / 10;
}

/**
 * Continuous high standby: organic breathing between 30–60%, with occasional
 * surges that peak near 50–60% and ease back toward 30–38%.
 */
export function highStandbySignal(now: number, origin = 0): number {
  const t = Math.max(0, now - origin);
  const breath = 0.5 + 0.5 * Math.sin((t / 4800) * Math.PI * 2);
  const wobble = 0.5 + 0.5 * Math.sin((t / 1700) * Math.PI * 2 + 1.1);
  const drift = 0.5 + 0.5 * Math.sin((t / 11_300) * Math.PI * 2 + 0.4);

  const cycle = 8_600;
  const phase = (t % cycle) / cycle;
  let surge = 0;
  if (phase > 0.42 && phase < 0.78) {
    const u = (phase - 0.42) / 0.36;
    surge = smoothstep(Math.sin(u * Math.PI));
  }

  let value = 31.2 + breath * 8.4 + wobble * 3.6 + drift * 2.2;
  const surgePeak = 54 + drift * 5;
  value += surge * Math.max(0, surgePeak - value);
  return clampHigh(value);
}

/**
 * Continuous extra-high standby: the same organic high-standby breathing,
 * remapped so the signal stays strictly inside 50–80%.
 */
export function extraHighStandbySignal(now: number, origin = 0): number {
  return clampExtraHigh(EXTRA_HIGH_FLOOR + (highStandbySignal(now, origin) - HIGH_FLOOR));
}

export function pulseEnvelope(pulse: Pulse, now: number): number {
  const t = now - pulse.start;
  if (t <= 0) return 0;
  if (t >= pulse.durationMs) return 0;
  if (t < pulse.fadeMs) return pulse.peak * smoothstep(t / pulse.fadeMs);
  if (t > pulse.durationMs - pulse.fadeMs) {
    return pulse.peak * smoothstep((pulse.durationMs - t) / pulse.fadeMs);
  }
  return pulse.peak;
}

export class TeaserEngine {
  private idleUntil: number;
  private pulse: Pulse | null = null;
  private mode: TeaserMode;
  private config: TeaserConfig;
  private highOrigin: number;
  private readonly overrideConfig: TeaserConfig | null;

  constructor(
    config?: TeaserConfig,
    now = Date.now(),
    private readonly rng: () => number = Math.random,
    mode: TeaserMode = "far",
  ) {
    this.mode = mode;
    this.overrideConfig = config ?? null;
    this.config = config ?? loadTeaserConfig(mode);
    this.highOrigin = now;
    this.idleUntil = now + Math.round(lerp(5_000, 10_000, this.rng()));
  }

  getMode(): TeaserMode {
    return this.mode;
  }

  setMode(mode: TeaserMode, now = Date.now()) {
    if (mode !== "far" && mode !== "close" && mode !== "high" && mode !== "extra_high") return;
    const previous = this.mode;
    this.mode = mode;
    if (!this.overrideConfig) {
      this.config = loadTeaserConfig(mode);
    } else if (mode === "close") {
      this.config = { ...CLOSE_DEFAULTS, idleMinMs: this.overrideConfig.idleMinMs, idleMaxMs: this.overrideConfig.idleMaxMs, pulseMinMs: this.overrideConfig.pulseMinMs, pulseMaxMs: this.overrideConfig.pulseMaxMs };
    } else {
      this.config = this.overrideConfig;
    }
    this.pulse = null;
    if (isContinuousStandby(mode)) {
      this.highOrigin = now;
      return;
    }
    if (previous !== "close" && mode === "close") {
      this.idleUntil = now + Math.round(lerp(2_000, 5_000, this.rng()));
      return;
    }
    this.idleUntil = now + this.nextIdleMs();
  }

  cancel(now = Date.now()) {
    this.pulse = null;
    if (isContinuousStandby(this.mode)) {
      this.highOrigin = now;
      return;
    }
    this.idleUntil = now + this.nextIdleMs();
  }

  snapshot(now = Date.now()): TeaserSnapshot {
    if (isContinuousStandby(this.mode)) {
      return {
        teaser: true,
        signal:
          this.mode === "extra_high"
            ? extraHighStandbySignal(now, this.highOrigin)
            : highStandbySignal(now, this.highOrigin),
        teaserStartedAt: null,
        teaserDurationMs: 0,
        teaserPeak: 0,
        teaserFadeMs: 0,
        nextTeaserAt: null,
      };
    }

    if (this.pulse && now >= this.pulse.start + this.pulse.durationMs) {
      this.pulse = null;
      this.idleUntil = now + this.nextIdleMs();
    }

    if (!this.pulse && now >= this.idleUntil) {
      this.pulse = this.beginPulse(now);
    }

    if (this.pulse) {
      const signal = Math.min(this.config.peakMax, Math.round(pulseEnvelope(this.pulse, now) * 10) / 10);
      return {
        teaser: signal >= 8,
        signal,
        teaserStartedAt: this.pulse.start,
        teaserDurationMs: this.pulse.durationMs,
        teaserPeak: this.pulse.peak,
        teaserFadeMs: this.pulse.fadeMs,
        nextTeaserAt: null,
      };
    }

    return {
      teaser: false,
      signal: idleSignal(now, this.mode),
      teaserStartedAt: null,
      teaserDurationMs: 0,
      teaserPeak: 0,
      teaserFadeMs: 0,
      nextTeaserAt: this.idleUntil,
    };
  }

  private beginPulse(now: number): Pulse {
    const durationMs = Math.round(lerp(this.config.pulseMinMs, this.config.pulseMaxMs, this.rng()));
    const fadeMs = Math.max(400, Math.min(Math.round(durationMs * 0.28), Math.floor(durationMs / 3)));
    const peak = Math.min(
      this.config.peakMax,
      Math.round(lerp(this.config.peakMin, this.config.peakMax, this.rng()) * 10) / 10,
    );
    return { start: now, durationMs, peak, fadeMs };
  }

  private nextIdleMs(): number {
    return Math.round(lerp(this.config.idleMinMs, this.config.idleMaxMs, this.rng()));
  }
}
