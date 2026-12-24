type Props = {
  signal: number;
  active: boolean;
};

export function RadarScope({ signal, active }: Props) {
  const level = Math.min(1, Math.max(0, signal / 100));
  const searching = !active || signal < 1;
  const dist = searching ? 86 : 18 + (1 - level) * 78;
  const angle = -38 + level * 22;
  const rad = (angle * Math.PI) / 180;
  const bx = 150 + Math.cos(rad) * dist;
  const by = 150 + Math.sin(rad) * dist;
  const blip = searching ? 3.2 : 4.5 + level * 9;
  const glow = searching ? 0.15 : 0.35 + level * 0.65;
  const sweepSec = active ? Math.max(1.15, 3.1 - level * 1.7) : 4.4;

  return (
    <div className="radar-bezel">
      <div className="radar-scope" style={{ ["--sweep-sec" as string]: `${sweepSec}s` }}>
        <svg viewBox="0 0 300 300" className="radar-svg" role="img" aria-label="Radarskärm">
          <defs>
            <radialGradient id="scopeFill" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#123524" />
              <stop offset="70%" stopColor="#0a1c14" />
              <stop offset="100%" stopColor="#06110c" />
            </radialGradient>
            <filter id="blipGlow" x="-80%" y="-80%" width="260%" height="260%">
              <feGaussianBlur stdDeviation={2 + level * 4} result="b" />
              <feMerge>
                <feMergeNode in="b" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <circle cx="150" cy="150" r="142" fill="url(#scopeFill)" stroke="#c9a227" strokeOpacity="0.45" strokeWidth="2" />
          {[36, 68, 100, 128].map((r) => (
            <circle key={r} cx="150" cy="150" r={r} fill="none" stroke="#2f7a52" strokeOpacity="0.45" strokeWidth="1" />
          ))}
          <line x1="150" y1="18" x2="150" y2="282" stroke="#2f7a52" strokeOpacity="0.28" />
          <line x1="18" y1="150" x2="282" y2="150" stroke="#2f7a52" strokeOpacity="0.28" />
          <text x="150" y="16" textAnchor="middle" className="cardinal">
            N
          </text>
          <text x="288" y="154" textAnchor="middle" className="cardinal">
            O
          </text>
          <text x="150" y="296" textAnchor="middle" className="cardinal">
            S
          </text>
          <text x="12" y="154" textAnchor="middle" className="cardinal">
            V
          </text>
          {!searching && (
            <g filter="url(#blipGlow)" className="santa-blip">
              <circle cx={bx} cy={by} r={blip + 7} fill="#c41e3a" opacity={0.18 + glow * 0.2} />
              <circle cx={bx} cy={by} r={blip} fill="#ff4d4d" opacity={0.55 + glow * 0.45} />
              <circle cx={bx} cy={by} r={Math.max(1.6, blip * 0.35)} fill="#ffe9a0" />
            </g>
          )}
          <circle cx="150" cy="150" r="3.2" fill="#e8c547" />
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
