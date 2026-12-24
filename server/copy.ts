export type RadarPhase = "scanning" | "teaser" | "ramp" | "hold";

export function phaseFor(active: boolean, teaser: boolean, signal: number): RadarPhase {
  if (active && signal >= 100) return "hold";
  if (active) return "ramp";
  if (teaser) return "teaser";
  return "scanning";
}

export function labelFor(active: boolean, teaser: boolean, signal: number): string {
  if (active && signal >= 100) return "SANTA IS HERE!";
  if (active && signal >= 80) return "VERY CLOSE";
  if (active && signal >= 25) return "NEARBY";
  if (active && signal >= 10) return "FAINT SIGNAL";
  if (teaser && signal >= 32) return "NEARBY?";
  if (teaser && signal >= 12) return "FAINT SIGNAL";
  return "SCANNING...";
}
