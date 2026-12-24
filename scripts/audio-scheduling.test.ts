/**
 * Verifies setSignal() on a 250 ms SSE cadence does not reset/cancel the ping loop.
 */
import { createRadarAudio } from "../src/lib/audio.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

class MockGain {
  gain = { value: 0 };
  connect() {}
}

class MockAudioContext {
  state: AudioContextState = "running";
  currentTime = 0;
  destination = {};
  async resume() {
    this.state = "running";
    return this;
  }
  createGain() {
    return new MockGain();
  }
  createOscillator() {
    return {
      type: "sine",
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      start() {},
      stop() {},
    };
  }
  createBuffer() {
    return {};
  }
  createBufferSource() {
    return { buffer: null as unknown, connect() {}, start() {} };
  }
  async close() {}
}

function main() {
  const originalCtx = globalThis.AudioContext;
  const timeouts = new Map<number, () => void>();
  let nextId = 1;
  let pingClears = 0;
  let pingSchedules = 0;
  let activePingTimer: number | null = null;

  globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;
  const mockWindow = {
    AudioContext: MockAudioContext,
    setTimeout(fn: () => void) {
      const id = nextId++;
      timeouts.set(id, fn);
      pingSchedules++;
      activePingTimer = id;
      return id;
    },
    clearTimeout(id: number) {
      if (id === activePingTimer) {
        pingClears++;
        activePingTimer = null;
      }
      timeouts.delete(id);
    },
  };
  Object.defineProperty(globalThis, "window", {
    value: mockWindow,
    writable: true,
    configurable: true,
  });

  try {
    const audio = createRadarAudio();
    audio.unlock();
    const schedulesAfterUnlock = pingSchedules;
    assert(schedulesAfterUnlock >= 1, "unlock should schedule at least one ping timeout");

    pingClears = 0;
    for (let i = 0; i < 12; i++) {
      audio.setSignal(4 + (i % 3), { active: false, teaser: false });
    }
    assert(pingClears === 0, `setSignal must not cancel ping timers (cleared ${pingClears} times)`);
    assert(pingSchedules === schedulesAfterUnlock, "setSignal must not reschedule ping while loop runs");

    audio.dispose();
    console.log("audio-scheduling: ok");
  } finally {
    globalThis.AudioContext = originalCtx;
  }
}

main();