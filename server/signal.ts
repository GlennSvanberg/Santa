import { labelFor, phaseFor, type RadarPhase } from "./copy.js";
import type { TeaserSnapshot } from "./teaser.js";

export type TeaserMode = "far" | "close";

export type TrackerRow = {
  active: boolean;
  startedAt: number | null;
  durationMs: number;
  updatedAt: number;
  teaserMode?: TeaserMode;
};

export function normalizeTeaserMode(value: unknown): TeaserMode | null {
  if (value === "far" || value === "close") return value;
  return null;
}

export type SantaLocation = "north_pole" | "human_world";

/** Public kids-facing location — derived only from standby vs ramp and admin teaser mode. */
export function deriveSantaLocation(active: boolean, teaserMode: TeaserMode = "far"): SantaLocation {
  if (active) return "human_world";
  return teaserMode === "close" ? "human_world" : "north_pole";
}

export type LiveState = {
  active: boolean;
  teaser: boolean;
  signal: number;
  phase: RadarPhase;
  label: string;
  startedAt: number | null;
  durationMs: number;
  elapsedMs: number;
  remainingMs: number;
  serverTime: number;
  connected: number;
  teaserStartedAt: number | null;
  teaserDurationMs: number;
  teaserPeak: number;
  teaserFadeMs: number;
  nextTeaserAt: number | null;
  location: SantaLocation;
};

/** Slight ease-in: early seconds stay suspenseful, the finish feels quicker. */
export function easeIn(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return Math.pow(x, 1.35);
}

export function computeProgress(row: TrackerRow, now = Date.now()): number {
  if (!row.active || row.startedAt == null || row.durationMs <= 0) return 0;
  const elapsed = now - row.startedAt;
  if (elapsed <= 0) return 0;
  return Math.min(1, elapsed / row.durationMs);
}

/** Live ramp signal 0..100, deterministic from SQLite timestamps. */
export function computeSignal(row: TrackerRow, now = Date.now()): number {
  if (!row.active) return 0;
  const progress = computeProgress(row, now);
  if (progress >= 1) return 100;
  return Math.round(easeIn(progress) * 1000) / 10;
}

export function computeElapsedMs(row: TrackerRow, now = Date.now()): number {
  if (!row.active || row.startedAt == null) return 0;
  return Math.max(0, now - row.startedAt);
}

export function computeRemainingMs(row: TrackerRow, now = Date.now()): number {
  if (!row.active || row.startedAt == null) return 0;
  return Math.max(0, row.durationMs - (now - row.startedAt));
}

const IDLE_TEASER: TeaserSnapshot = {
  teaser: false,
  signal: 0,
  teaserStartedAt: null,
  teaserDurationMs: 0,
  teaserPeak: 0,
  teaserFadeMs: 0,
  nextTeaserAt: null,
};

export function toLiveState(
  row: TrackerRow,
  connected: number,
  now = Date.now(),
  teaserSnap: TeaserSnapshot = IDLE_TEASER,
): LiveState {
  const active = row.active;
  const teaser = !active && teaserSnap.teaser;
  const signal = active ? computeSignal(row, now) : teaserSnap.signal;
  return {
    active,
    teaser,
    signal,
    phase: phaseFor(active, teaser, signal),
    label: labelFor(active, teaser, signal),
    startedAt: row.startedAt,
    durationMs: row.durationMs,
    elapsedMs: computeElapsedMs(row, now),
    remainingMs: computeRemainingMs(row, now),
    serverTime: now,
    connected,
    teaserStartedAt: active ? null : teaserSnap.teaserStartedAt,
    teaserDurationMs: active ? 0 : teaserSnap.teaserDurationMs,
    teaserPeak: active ? 0 : teaserSnap.teaserPeak,
    teaserFadeMs: active ? 0 : teaserSnap.teaserFadeMs,
    nextTeaserAt: active ? null : teaserSnap.nextTeaserAt,
    location: deriveSantaLocation(active, row.teaserMode ?? "far"),
  };
}

export const DEFAULT_DURATION_MS = 60_000;
export const ALLOWED_DURATIONS_MS = [30_000, 60_000, 120_000, 180_000] as const;

export function normalizeDurationMs(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (ALLOWED_DURATIONS_MS.includes(n as (typeof ALLOWED_DURATIONS_MS)[number])) {
    return n;
  }
  return DEFAULT_DURATION_MS;
}
