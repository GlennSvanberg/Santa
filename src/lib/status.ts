import type { LiveState, StatusCopy } from "./types";

export function easeIn(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return Math.pow(x, 1.35);
}

export function interpolateSignal(state: LiveState, now = Date.now(), clockOffset = 0): number {
  if (!state.active || state.startedAt == null || state.durationMs <= 0) return 0;
  const serverNow = now + clockOffset;
  const elapsed = serverNow - state.startedAt;
  if (elapsed <= 0) return 0;
  const t = Math.min(1, elapsed / state.durationMs);
  if (t >= 1) return 100;
  return easeIn(t) * 100;
}

export function statusFor(active: boolean, signal: number): StatusCopy {
  if (!active || signal < 1) {
    return { label: "SÖKER SIGNAL…", detail: "Ingen tomtesignal än", band: "standby" };
  }
  if (signal >= 100) {
    return { label: "TOMTEN ÄR HÄR!", detail: "God jul — han knackar på!", band: "here" };
  }
  if (signal >= 80) {
    return { label: "MYCKET NÄRA!", detail: "Han är precis utanför!", band: "very-near" };
  }
  if (signal >= 55) {
    return { label: "NÄRA!", detail: "Hör du bjällrorna?", band: "near" };
  }
  if (signal >= 25) {
    return { label: "NÄRMAR SIG", detail: "Slädsignal registrerad", band: "approaching" };
  }
  return { label: "SVAG SIGNAL", detail: "Spår långt borta i norr", band: "weak" };
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
