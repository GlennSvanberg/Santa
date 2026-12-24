import type { LiveState, StatusCopy } from "./types";

export function easeIn(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return Math.pow(x, 1.35);
}

function smoothstep(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

export function interpolateSignal(state: LiveState, now = Date.now(), clockOffset = 0): number {
  const serverNow = now + clockOffset;
  if (state.active && state.startedAt != null && state.durationMs > 0) {
    const elapsed = serverNow - state.startedAt;
    if (elapsed <= 0) return 0;
    const t = Math.min(1, elapsed / state.durationMs);
    if (t >= 1) return 100;
    return easeIn(t) * 100;
  }

  if (state.teaserStartedAt != null && state.teaserDurationMs > 0 && state.teaserPeak > 0) {
    const t = serverNow - state.teaserStartedAt;
    const fade = Math.max(1, state.teaserFadeMs);
    if (t <= 0 || t >= state.teaserDurationMs) return state.signal;
    let envelope = state.teaserPeak;
    if (t < fade) envelope = state.teaserPeak * smoothstep(t / fade);
    else if (t > state.teaserDurationMs - fade) {
      envelope = state.teaserPeak * smoothstep((state.teaserDurationMs - t) / fade);
    }
    return Math.min(state.teaserPeak || 60, envelope);
  }

  return state.signal;
}

export function statusFor(active: boolean, teaser: boolean, signal: number): StatusCopy {
  if (active && signal >= 100) {
    return { label: "SANTA IS HERE!", detail: "Merry Christmas — he's at the door!", band: "here" };
  }
  if (active && signal >= 80) {
    return { label: "VERY CLOSE", detail: "He's just outside!", band: "very-near" };
  }
  if (active && signal >= 55) {
    return { label: "NEARBY", detail: "Can you hear the sleigh bells?", band: "near" };
  }
  if (active && signal >= 25) {
    return { label: "NEARBY", detail: "Sleigh signal locked in", band: "approaching" };
  }
  if (active && signal >= 10) {
    return { label: "FAINT SIGNAL", detail: "A distant trace from the north", band: "weak" };
  }
  if (teaser && signal >= 16) {
    return { label: "NEARBY?", detail: "Was that Santa on the scope?", band: "approaching" };
  }
  if (teaser && signal >= 8) {
    return { label: "FAINT SIGNAL", detail: "Something just flickered in the north", band: "weak" };
  }
  return { label: "SCANNING...", detail: "Listening for Santa's sleigh", band: "standby" };
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
