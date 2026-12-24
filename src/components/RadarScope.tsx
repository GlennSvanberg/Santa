type Props = {
  signal: number;
  active: boolean;
  teaser?: boolean;
};

export function RadarScope({ signal, active, teaser = false }: Props) {
  const level = Math.min(1, Math.max(0, signal / 100));
  const showBlip = teaser || active || signal >= 12;
  const dist = showBlip ? 18 + (1 - Math.min(1, signal / 48)) * 78 : 86;
  const angle = -38 + level * 22;
  const rad = (angle * Math.PI) / 180;
  const bx = 150 + Math.cos(rad) * dist;
  const by = 150 + Math.sin(rad) * dist;
  const blip = showBlip ? 4.5 + level * 9 : 3.2;
  const glow = showBlip ? 0.35 + level * 0.65 : 0.15;
  const sweepSec = active ? Math.max(1.15, 3.1 - level * 1.7) : teaser ? 2.4 : 3.4;

  return (
    <div className="radar-bezel">
      <div className="radar-scope" style={{ ["--sweep-sec" as string]: `${sweepSec}s` }}>
        <svg viewBox="0 0 300 300" className="radar-svg" role="img" aria-label="Radar scope">
          <defs>
            <radialGradient id="scopeFill" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#4a1018" />
              <stop offset="70%" stopColor="#2c0b12" />
              <stop offset="100%" stopColor="#120407" />
            </radialGradient>
            <filter id="blipGlow" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation={2 + level * 4} result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <circle cx="150" cy="150" r="142" fill="url(#scopeFill)" stroke="#f4c95d" strokeOpacity="0.5" strokeWidth="2" />
          {[36, 68, 100, 128].map((r) => (
            <circle key={r} cx="150" cy="150" r={r} fill="none" stroke="#e63946" strokeOpacity="0.42" strokeWidth="1" />
          ))}
          <line x1="150" y1="18" x2="150" y2="282" stroke="#dc2626" strokeOpacity="0.28" />
          <line x1="18" y1="150" x2="282" y2="150" stroke="#dc2626" strokeOpacity="0.28" />
          <text x="150" y="16" textAnchor="middle" className="cardinal">
            N
          </text>
          <text x="288" y="154" textAnchor="middle" className="cardinal">
            E
          </text>
          <text x="150" y="296" textAnchor="middle" className="cardinal">
            S
          </text>
          <text x="12" y="154" textAnchor="middle" className="cardinal">
            W
          </text>
          {showBlip && (
            <g filter="url(#blipGlow)" className="santa-blip">
              <circle cx={bx} cy={by} r={blip + 7} fill="#e63946" opacity={0.18 + glow * 0.2} />
              <circle cx={bx} cy={by} r={blip} fill="#ff4d5a" opacity={0.55 + glow * 0.45} />
              <circle cx={bx} cy={by} r={Math.max(1.6, blip * 0.35)} fill="#f4c95d" />
            </g>
          )}
          <circle cx="150" cy="150" r="3.2" fill="#f4c95d" />
        </svg>
        <div className="radar-sweep" />
        <div className="radar-glass" />
      </div>
      <div className="radar-screws" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  );
}
