import { useEffect, useRef } from "react";
import { NotifyToggle } from "../components/NotifyToggle";
import { RadarScope } from "../components/RadarScope";
import { SantaLocationPill } from "../components/SantaLocationPill";
import { SignalMeter } from "../components/SignalMeter";
import { Snowfall } from "../components/Snowfall";
import { useLiveState } from "../hooks/useLiveState";
import { createRadarAudio } from "../lib/audio";
import { hasActivePushSubscription, registerPushWorker, showForegroundAlert } from "../lib/push";
import { statusFor } from "../lib/status";

export function KidPage() {
  const { server, signal } = useLiveState();
  const status = statusFor(server.active, server.teaser || (!server.active && signal >= 8), signal);
  const audioRef = useRef<ReturnType<typeof createRadarAudio> | null>(null);
  const localAlertStartedAt = useRef<number | null>(null);

  useEffect(() => {
    audioRef.current = createRadarAudio();
    audioRef.current.unlock();
    void registerPushWorker();
    return () => audioRef.current?.dispose();
  }, []);

  useEffect(() => {
    if (!server.active || server.startedAt == null || signal <= 20) return;
    if (localAlertStartedAt.current === server.startedAt) return;
    localAlertStartedAt.current = server.startedAt;
    void (async () => {
      if (await hasActivePushSubscription()) return;
      showForegroundAlert(
        "Santa Signal Detected!",
        "Signal just crossed 20% — Santa may be getting close!",
        "santa-alert-20",
      );
    })();
  }, [server.active, server.startedAt, signal]);

  useEffect(() => {
    audioRef.current?.setSignal(signal, { active: server.active, teaser: server.teaser });
  }, [signal, server.active, server.teaser]);

  useEffect(() => {
    const unlock = () => {
      audioRef.current?.unlock();
    };
    const opts: AddEventListenerOptions = { passive: true, capture: true };
    window.addEventListener("pointerdown", unlock, opts);
    window.addEventListener("touchstart", unlock, opts);
    window.addEventListener("touchend", unlock, opts);
    window.addEventListener("click", unlock, opts);
    window.addEventListener("keydown", unlock, opts);
    return () => {
      window.removeEventListener("pointerdown", unlock, opts);
      window.removeEventListener("touchstart", unlock, opts);
      window.removeEventListener("touchend", unlock, opts);
      window.removeEventListener("click", unlock, opts);
      window.removeEventListener("keydown", unlock, opts);
    };
  }, []);

  const upperScaleAlert = signal >= 65;

  return (
    <div className={`kid-shell band-${status.band}${upperScaleAlert ? " upper-alert" : ""}`}>
      {upperScaleAlert && <div className="screen-alert-flash" aria-hidden="true" />}
      <Snowfall />
      <div className="starlight" aria-hidden="true" />
      <header className="kid-header">
        <p className="eyebrow">NORTH POLE LAB</p>
        <h1>SANTA RADAR</h1>
        <p className="model">MODEL NP-2026 • ACTIVE</p>
        <SantaLocationPill location={server.location} />
      </header>

      <main className="kid-main">
        <RadarScope signal={signal} active={server.active} teaser={server.teaser} />
        <SignalMeter signal={signal} />
        <section className="status-block" aria-live="polite">
          <p className="status-label">{status.label}</p>
          <p className="status-detail">{status.detail}</p>
        </section>
      </main>

      <NotifyToggle />
      <footer className="kid-footer">© 2026 North Pole Lab</footer>
    </div>
  );
}