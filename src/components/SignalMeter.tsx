type Props = {
  signal: number;
};

export function SignalMeter({ signal }: Props) {
  const pct = Math.round(Math.min(100, Math.max(0, signal)));
  const segs = 12;
  const lit = Math.round((pct / 100) * segs);

  return (
    <div className="meter" aria-label={`Signal strength ${pct} percent`}>
      <div className="meter-head">
        <span>SIGNAL</span>
        <strong>{pct}%</strong>
      </div>
      <div className="meter-track">
        {Array.from({ length: segs }, (_, i) => (
          <span key={i} className={`meter-seg ${i < lit ? "on" : ""} ${pct >= 80 ? "hot" : pct >= 55 ? "warm" : ""}`} />
        ))}
      </div>
    </div>
  );
}
