import { useEffect, useRef, useState } from "react";
import { RadarScope } from "../components/RadarScope";
import { SignalMeter } from "../components/SignalMeter";
import { Snowfall } from "../components/Snowfall";
import { useLiveState } from "../hooks/useLiveState";
import { createRadarAudio } from "../lib/audio";
import { statusFor } from "../lib/status";

export function KidPage() {
  const { server, signal } = useLiveState();
  const status = statusFor(server.active, server.teaser || (!server.active && signal >= 12), signal);
  const audioRef = useRef<ReturnType<typeof createRadarAudio> | null>(null);
  const soundOnRef = useRef(true);
  const [soundOn, setSoundOn] = useState(true);

  useEffect(() => {
    audioRef.current = createRadarAudio();
    return () => audioRef.current?.dispose();
  }, []);

  useEffect(() => {
    audioRef.current?.setSignal(signal, { active: server.active, teaser: server.teaser });
  }, [signal, server.active, server.teaser]);

  useEffect(() => {
    soundOnRef.current = soundOn;
  }, [soundOn]);

  useEffect(() => {
    const unlock = () => {
      if (!soundOnRef.current) return;
      void audioRef.current?.unlock();
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  const onToggleSound = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = !soundOn;
    setSoundOn(next);
    if (next) {
      await audio.unlock();
      audio.setMuted(false);
    } else {
      audio.setMuted(true);
    }
  };

  return (
    <div className={`kid-shell band-${status.band}`}>
      <Snowfall />
      <div className="starlight" aria-hidden="true" />
      <button
        type="button"
        className={`sound-pill ${soundOn ? "on" : ""}`}
        onClick={() => void onToggleSound()}
        aria-pressed={soundOn}
      >
        {soundOn ? "Sound On" : "Sound Off"}
      </button>
      <header className="kid-header">
        <p className="eyebrow">NORTH POLE LAB</p>
        <h1>SANTA RADAR</h1>
        <p className="model">MODEL NP-2026 • ACTIVE</p>
      </header>

      <main className="kid-main">
        <RadarScope signal={signal} active={server.active} teaser={server.teaser} />
        <SignalMeter signal={signal} />
        <section className="status-block" aria-live="polite">
          <p className="status-label">{status.label}</p>
          <p className="status-detail">{status.detail}</p>
        </section>
      </main>

      <footer className="kid-footer">© 2026 North Pole Lab</footer>
    </div>
  );
}
