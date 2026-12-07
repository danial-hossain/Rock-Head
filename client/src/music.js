// Generative background music (no audio files): a slow pad + soft arpeggio + gentle beat.
// Shares nothing with sfx so each can be toggled separately.
let ctx = null;
let master = null;
let timer = null;
let on = false;
let ducked = false;
let step = 0;
let nextTime = 0;

const ROOTS = [57, 53, 48, 55]; // Am - F - C - G feel
const mid = (n) => 440 * 2 ** ((n - 69) / 12);
const CHORDS = [[0, 3, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]];
const MINOR = [[0, 3, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]];
const VOL_FULL = 0.6;
const VOL_DUCK = 0.22;

function ac() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    ctx = new C();
    master = ctx.createGain();
    master.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2200;
    master.connect(lp).connect(ctx.destination);
  }
  if (ctx.state === 'suspended' && !(typeof document !== 'undefined' && document.hidden)) {
    ctx.resume().catch(() => {});
  }
  return ctx;
}

function voice(freq, t, dur, type, vol) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.08, dur / 3));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function kick(t) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.setValueAtTime(120, t);
  o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
  g.gain.setValueAtTime(0.3, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + 0.25);
}

const BEAT = 0.5; // seconds per eighth-note-ish step (≈ 120 steps/min)

function schedule() {
  if (!on || !ctx || (typeof document !== 'undefined' && document.hidden)) return;
  while (nextTime < ctx.currentTime + 0.6) {
    const bar = Math.floor(step / 8) % 4;
    const s = step % 8;
    const root = ROOTS[bar];
    const chord = (bar === 0 ? MINOR : CHORDS)[bar];
    if (s === 0) chord.forEach((iv) => voice(mid(root + iv), nextTime, BEAT * 8, 'sine', 0.045));
    if (s === 0) voice(mid(root - 12), nextTime, BEAT * 4, 'triangle', 0.08);
    const arp = chord[(s * 3) % chord.length] + (s % 4 === 3 ? 12 : 0);
    if (s % 2 === 0) voice(mid(root + 12 + arp), nextTime, BEAT * 1.6, 'triangle', 0.04);
    if (s % 4 === 0) kick(nextTime);
    nextTime += BEAT;
    step += 1;
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) {
      clearInterval(timer);
      timer = null;
      if (ctx.state === 'running') ctx.suspend().catch(() => {});
    } else if (on) {
      ctx.resume().then(() => {
        if (!on || document.hidden) return;
        nextTime = ctx.currentTime + 0.1;
        clearInterval(timer);
        timer = setInterval(schedule, 200);
        schedule();
      }).catch(() => {});
    }
  });
}

export const music = {
  start() {
    if (on) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!ac()) return;
    on = true;
    nextTime = ctx.currentTime + 0.1;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.linearRampToValueAtTime(ducked ? VOL_DUCK : VOL_FULL, ctx.currentTime + 1.5);
    clearInterval(timer);
    timer = setInterval(schedule, 200);
    schedule();
  },
  stop() {
    if (!on) return;
    on = false;
    clearInterval(timer);
    timer = null;
    if (master && ctx) {
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.6);
    }
  },
  // quieter during a match so the sound effects stay clear
  duck(low) {
    ducked = low;
    if (master && ctx && on) master.gain.linearRampToValueAtTime(low ? VOL_DUCK : VOL_FULL, ctx.currentTime + 0.6);
  },
  isOn: () => on,
};
