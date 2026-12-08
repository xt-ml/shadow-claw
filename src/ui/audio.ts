import { getSharedAudioHost } from "../utils/audio.js";

/**
 * Get or create the shared AudioContext
 */
export function getAudioContext(): AudioContext {
  const host = getSharedAudioHost();
  const ctx = host.getContext({ create: true });
  if (!ctx) {
    const AudioContextCtor =
      window.AudioContext || window["webkitAudioContext"];
    return new AudioContextCtor();
  }
  return ctx;
}

/**
 * Resume AudioContext on user gesture.
 * Only sets the unlock flag and resumes an existing context — does NOT
 * eagerly construct a new AudioContext, avoiding Chrome's autoplay warning.
 */
export function resumeAudioContext() {
  const host = getSharedAudioHost();
  void host.resume({ create: false }).catch((err) => {
    console.warn("Failed to resume AudioContext:", err);
  });
}

/**
 * Play notification chime
 */
export function playNotificationChime() {
  try {
    const host = getSharedAudioHost();
    // Browsers block Web Audio until a user gesture has occurred.
    // Skip chime requests until the unlock gesture handler runs.
    if (!host.unlocked.get()) {
      return;
    }

    const ctx = getAudioContext();
    const now = ctx.currentTime;

    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }

    const destination = host.getBus("system").getInputNode() ?? ctx.destination;

    // Two-tone chime: C5 → E5
    const frequencies = [523.25, 659.25];
    for (let i = 0; i < frequencies.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.value = frequencies[i];

      gain.gain.setValueAtTime(0.3, now + i * 0.15);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.15 + 0.4);

      osc.connect(gain);
      gain.connect(destination);

      osc.start(now + i * 0.15);
      osc.stop(now + i * 0.15 + 0.4);
    }
  } catch (err) {
    console.warn("Audio chime failed:", err);
  }
}
