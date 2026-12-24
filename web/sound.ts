// Every sound the machine makes, synthesized with WebAudio. No audio files.

import type { AlarmStyle } from "../core/types.ts";

// ── alarm (WebAudio) ────────────────────────────────────────────
let audioCtx: AudioContext | null = null;
let mute: OfflineAudioContext | null = null;
/** The one place the context is created — and, every time, nudged out of
 *  `suspended`. This matters because the FIRST sound the app makes may be an alarm
 *  fired by the tick with no user gesture on the stack (reopen the page onto an
 *  already-running countdown and let it hit zero). A context born that way starts
 *  suspended, and since it is cached in a module-level `let`, every later click,
 *  latch, print and flip stayed silent for the rest of the session.
 *  Before the first gesture browsers refuse to play and complain about being asked, so
 *  until then sounds go to a context nobody hears. A ringing alarm repeats, so it is heard
 *  as soon as it can be. */
function ac(): BaseAudioContext {
  if (!audioCtx && navigator.userActivation && !navigator.userActivation.hasBeenActive)
    return mute ??= new OfflineAudioContext(1, 1, 44100);
  if (!audioCtx) audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  return audioCtx;
}
function beep(freq: number, durMs: number, when = 0) {
  const ctx = ac();
  const t0 = ctx.currentTime + when;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = freq; osc.type = "sine";
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(0.3, t0 + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durMs / 1000);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t0); osc.stop(t0 + durMs / 1000 + 0.02);
}
export function playAlarm(style: AlarmStyle) {
  switch (style) {
    case "silent": return;
    case "blip": beep(880, 90); return;
    case "digital":   // digital-watch double beep-beep
      for (const w of [0, 0.15, 0.45, 0.6]) beep(2093, 60, w);
      return;
    case "bell": bellAlarm(); return;
    case "melody":    // the rice-cooker idiom: a bright little arpeggio
      [523, 659, 784, 1047, 784, 659, 523].forEach((f, i) => beep(f, 130, i * 0.15));
      return;
    default:          // chime — three rising tones
      beep(660, 180, 0); beep(880, 180, 0.2); beep(1175, 320, 0.42);
  }
}
// a struck bell: inharmonic partials with a long metallic decay
function bellAlarm() {
  const c = ac(), t = c.currentTime;
  const partials: Array<[number, number]> = [[1568, 0.22], [2489, 0.12], [3951, 0.06]];
  for (const [f, g0] of partials) {
    const o = c.createOscillator(), g = c.createGain();
    o.type = "sine"; o.frequency.value = f;
    g.gain.setValueAtTime(g0, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 1.25);
  }
}
// ── printer sounds (from the mock): key click, dot-matrix chatter, tear ──
function tone(freq: number, dur: number, type: OscillatorType = "square", gain = 0.18, slideTo?: number) {
  const c = ac(), t = c.currentTime, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.02);
}
function noiseClick(dur = 0.03, gain = 0.25) {
  const c = ac(), n = c.createBufferSource(), buf = c.createBuffer(1, c.sampleRate * dur, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  n.buffer = buf;
  const g = c.createGain(); g.gain.value = gain;
  const f = c.createBiquadFilter(); f.type = "highpass"; f.frequency.value = 1400;
  n.connect(f).connect(g).connect(c.destination); n.start();
}
export const sndClick = () => { noiseClick(0.025, 0.22); tone(220, 0.04, "square", 0.12); };
export const sndDome = () => { noiseClick(0.03, 0.2); tone(140, 0.08, "sine", 0.26, 90); };   // the big dome: deeper travel
export const sndTick = () => tone(1200, 0.015, "square", 0.08);                               // small ui tick (from the mock)
export function sndLatch() { // the lock: a two-stage click-CLACK
  noiseClick(0.02, 0.2); tone(320, 0.03, "square", 0.1);
  setTimeout(() => { noiseClick(0.025, 0.24); tone(210, 0.045, "square", 0.14); }, 80);
}
export function sndBank() { // finish: key click + a bright "banked" confirmation tick
  sndClick();
  setTimeout(() => beep(1319, 90), 100);
}
export function sndDenied() { // poking a LOCKED control: a short low buzz that says "no"
  tone(150, 0.08, "sawtooth", 0.16);
  setTimeout(() => tone(120, 0.09, "sawtooth", 0.14), 55);
}
export const sndThunk = () => { tone(150, 0.16, "sine", 0.3, 60); noiseClick(0.04, 0.15); };   // card insert
export const sndEject = () => tone(90, 0.2, "sine", 0.25, 200);
export function sndPrint() { // dot-matrix printer chatter
  let t = 0;
  const iv = setInterval(() => {
    tone(900 + Math.random() * 400, 0.02, "square", 0.06); noiseClick(0.012, 0.08);
    if (++t > 16) clearInterval(iv);
  }, 38);
}
export function sndCut() { noiseClick(0.06, 0.28); tone(2600, 0.05, "sawtooth", 0.12, 600); noiseClick(0.05, 0.2); }
// card FLIP — a short PAPER turn: low thock + swept-noise whoosh + settle snap (from the mock)
export function sndFlip() {
  const c = ac(), t = c.currentTime;
  const j = 1 + (Math.random() * 0.16 - 0.08);   // ±8% jitter so flips don't sound canned
  tone(95 * j, 0.05, "sine", 0.09);
  const n = c.createBufferSource(), dur = 0.12 * j;
  const buf = c.createBuffer(1, c.sampleRate * dur, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  n.buffer = buf;
  const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 0.8;
  bp.frequency.setValueAtTime(700, t); bp.frequency.exponentialRampToValueAtTime(2800, t + 0.09);
  const g = c.createGain(); g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.16, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 6000;   // keep it papery
  n.connect(bp).connect(g).connect(lp).connect(c.destination); n.start(t); n.stop(t + dur + 0.02);
  setTimeout(() => { noiseClick(0.012, 0.13); tone(3100 * j, 0.015, "sine", 0.08); }, 300);
}
// SHEET — an index card sliding across the desk: a soft band-swept paper hiss,
// with a settle tap when it arrives (dir 1 = pulled up, -1 = tossed away).
export function sndSheet(dir: 1 | -1 = 1) {
  const c = ac(), t = c.currentTime, dur = 0.3;
  const n = c.createBufferSource();
  const buf = c.createBuffer(1, c.sampleRate * dur, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  n.buffer = buf;
  const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 0.7;
  bp.frequency.setValueAtTime(dir === 1 ? 700 : 2400, t);
  bp.frequency.exponentialRampToValueAtTime(dir === 1 ? 2400 : 600, t + dur * 0.9);
  const g = c.createGain(); g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.14, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  n.connect(bp).connect(g).connect(c.destination); n.start(t); n.stop(t + dur + 0.02);
  if (dir === 1) setTimeout(() => { noiseClick(0.015, 0.12); tone(120, 0.04, "sine", 0.1); }, 340);
}
/** The reader's beep. Doubled and high, so a tap is recognisable without looking. */
export function sndReader() {
  tone(2350, 0.055, "square", 0.05); tone(120, 0.12, "sine", 0.3, 55); noiseClick(0.02, 0.16);
  setTimeout(() => tone(3140, 0.07, "square", 0.045), 62);
}
/** Browsers only let audio resume from a real gesture; app.ts calls this from each one. */
export function wakeAudio() { ac(); }
/** Starting the browser's audio service can freeze the first touch for a tenth of a second.
 *  Asking which devices exist starts it in the background: no prompt, no context, no sound. */
export function prepareAudio() { navigator.mediaDevices?.enumerateDevices?.().catch(() => {}); }
/** Coming back to the tab is not a gesture, so it may resume audio but never start it. */
export function resumeAudio() { audioCtx?.resume().catch(() => {}); }
