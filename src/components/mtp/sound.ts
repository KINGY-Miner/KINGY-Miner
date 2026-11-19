import type { SoundKind } from "./notify-diff";

const KEY = "mtp_sound_off";
let ctx: AudioContext | null = null;

export function isSoundOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "1";
  } catch {
    return true;
  }
}

export function setSoundOn(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "1");
  } catch {
    /* storage can be unavailable in some webviews */
  }
}

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  return ctx;
}

/** Browsers only allow audio after a tap; call this from a user gesture. */
export function unlockAudio(): void {
  const c = getCtx();
  if (c && c.state === "suspended") void c.resume().catch(() => undefined);
}

// Notes (Hz) per event, so each kind of notification sounds different.
const SEQUENCE: Record<SoundKind, number[]> = {
  claim: [880],
  task: [988, 1319],
  daily: [784, 1047],
  referral: [1047, 1319],
  deposit: [659, 880, 1319],
  withdraw: [587],
  payout: [880, 1175, 1568],
  reject: [392, 294],
  level: [523, 659, 784, 1047],
};

// A bell is a few inharmonic partials that fade out.
const PARTIALS: [number, number][] = [
  [1, 1],
  [2.76, 0.35],
  [5.4, 0.15],
];

function ring(c: AudioContext, freq: number, at: number): void {
  const master = c.createGain();
  master.gain.value = 0.22;
  master.connect(c.destination);
  for (const [ratio, level] of PARTIALS) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = "sine";
    osc.frequency.value = freq * ratio;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.4);
    osc.connect(gain);
    gain.connect(master);
    osc.start(at);
    osc.stop(at + 1.5);
  }
}

export function playBell(kind: SoundKind): void {
  if (!isSoundOn()) return;
  const c = getCtx();
  if (!c) return;
  void c.resume().catch(() => undefined);
  const start = c.currentTime + 0.02;
  SEQUENCE[kind].forEach((freq, i) => ring(c, freq, start + i * 0.14));
}
