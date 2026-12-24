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

export type StatusCopy = {
  label: string;
  detail: string;
  band: "standby" | "weak" | "approaching" | "near" | "very-near" | "here";
};
