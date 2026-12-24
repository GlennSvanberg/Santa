export type TrackerRow = {
  active: boolean;
  startedAt: number | null;
  durationMs: number;
  updatedAt: number;
};

export type LiveState = {
  active: boolean;
  signal: number;
  startedAt: number | null;
  durationMs: number;
  elapsedMs: number;
  remainingMs: number;
  serverTime: number;
  connected: number;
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

/** Live signal 0..100, deterministic from SQLite timestamps. */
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

export function toLiveState(row: TrackerRow, connected: number, now = Date.now()): LiveState {
  return {
    active: row.active,
    signal: computeSignal(row, now),
    startedAt: row.startedAt,
    durationMs: row.durationMs,
    elapsedMs: computeElapsedMs(row, now),
    remainingMs: computeRemainingMs(row, now),
    serverTime: now,
    connected,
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
