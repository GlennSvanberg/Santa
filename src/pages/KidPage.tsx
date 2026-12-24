import { useEffect, useRef, useState } from "react";
import { RadarScope } from "../components/RadarScope";
import { SignalMeter } from "../components/SignalMeter";
import { Snowfall } from "../components/Snowfall";
import { useLiveState } from "../hooks/useLiveState";
import { createRadarAudio } from "../lib/audio";
import { statusFor } from "../lib/status";

export function KidPage() {
  const { server, signal } = useLiveState();
  const status = statusFor(server.active, signal);
  const audioRef = useRef<ReturnType<typeof createRadarAudio> | null>(null);
  const [armed, setArmed] = useState(false);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    audioRef.current = createRadarAudio();
    return () => audioRef.current?.dispose();
  }, []);

  useEffect(() => {
    audioRef.current?.setSignal(signal, server.active);
  }, [signal, server.active]);

  const onToggleAudio = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!armed) {
      await audio.unlock();
      setArmed(true);
      setMuted(false);
      return;
    }
    const next = !muted;
    audio.setMuted(next);
    setMuted(next);
  };

  const buttonLabel = !armed ? "Aktivera" : muted ? "Ljud av" : "Ljud på";

  return (
    <div className={`kid-shell band-${status.band}`}>
      <Snowfall />
      <div className="starlight" aria-hidden="true" />
      <header className="kid-header">
        <p className="eyebrow">NORDPOLEN LAB</p>
        <h1>TOMTERADARN</h1>
        <p className="model">MODELL NP-2026 • AKTIV</p>
      </header>

      <main className="kid-main">
        <RadarScope signal={signal} active={server.active} />
        <SignalMeter signal={server.active ? signal : 0} />
        <section className="status-block" aria-live="polite">
          <p className="status-label">{status.label}</p>
          <p className="status-detail">{status.detail}</p>
        </section>
        <button type="button" className={`hw-btn ${armed && !muted ? "live" : ""}`} onClick={() => void onToggleAudio()}>
          <span className="hw-led" />
          {buttonLabel}
        </button>
      </main>

      <footer className="kid-footer">© 2026 Nordpolen Lab</footer>
    </div>
  );
}
