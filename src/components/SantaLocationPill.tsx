import type { SantaLocation } from "../lib/types";

type Props = {
  location: SantaLocation;
  className?: string;
};

export function SantaLocationPill({ location, className }: Props) {
  const human = location === "human_world";
  const label = human ? "HUMAN WORLD" : "NORTH POLE";
  const classes = ["santa-location", human ? "human-world" : "north-pole", className].filter(Boolean).join(" ");

  return (
    <p className={classes} aria-label={`Santa location: ${human ? "Human World" : "North Pole"}`}>
      <span className="santa-location-dot" aria-hidden="true" />
      {label}
    </p>
  );
}