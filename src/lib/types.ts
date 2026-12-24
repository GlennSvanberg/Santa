export type RadarPhase = "scanning" | "teaser" | "ramp" | "hold";

export type SantaLocation = "north_pole" | "human_world";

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

export type StatusCopy = {
  label: string;
  detail: string;
  band: "standby" | "weak" | "approaching" | "near" | "very-near" | "here";
};
