import { useMemo } from "react";

export function Snowfall() {
  const flakes = useMemo(
    () =>
      Array.from({ length: 32 }, (_, i) => ({
        id: i,
        left: (i * 37) % 100,
        delay: (i * 0.47) % 8,
        duration: 9 + (i % 7),
        size: 1.4 + (i % 4) * 0.6,
        opacity: 0.18 + (i % 5) * 0.06,
        warm: i % 3 === 0,
      })),
    [],
  );

  return (
    <div className="snowfall" aria-hidden="true">
      {flakes.map((f) => (
        <span
          key={f.id}
          className={`flake ${f.warm ? "spark" : ""}`}
          style={{
            left: `${f.left}%`,
            width: f.size,
            height: f.size,
            opacity: f.opacity,
            animationDelay: `${f.delay}s`,
            animationDuration: `${f.duration}s`,
          }}
        />
      ))}
    </div>
  );
}
