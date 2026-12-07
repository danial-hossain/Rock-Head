// Tiny synthesized sound effects (no audio files needed).
let ctx = null;
let muted = false;

function ac() {
  if (typeof document !== 'undefined' && document.hidden) return null;
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (C) ctx = new C();
  }
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden && ctx.state === 'running') ctx.suspend().catch(() => {});
  });
}

function tone(freq, dur, { type = 'sine', vol = 0.2, when = 0, to = null } = {}) {
  const c = ac();
  if (!c || muted) return;
  const t0 = c.currentTime + when;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(c.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

function noise(dur, { vol = 0.3, when = 0, cutoff = 600 } = {}) {
  const c = ac();
  if (!c || muted) return;
  const t0 = c.currentTime + when;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  src.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = cutoff;
  const g = c.createGain();
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(f).connect(g).connect(c.destination);
  src.start(t0);
}

export const sfx = {
  unlock: () => ac(),
  setMuted: (m) => { muted = m; },
  isMuted: () => muted,
  click: () => tone(520, 0.06, { type: 'triangle', vol: 0.12 }),
  tick: () => tone(880, 0.07, { type: 'square', vol: 0.08 }),
  thud: () => {
    noise(0.14, { vol: 0.5, cutoff: 700 });
    tone(110, 0.18, { vol: 0.4, to: 45 });
  },
  runs: () => tone(660, 0.1, { type: 'triangle', vol: 0.15 }),
  four: () => { tone(520, 0.12, { type: 'triangle' }); tone(780, 0.18, { type: 'triangle', when: 0.1 }); },
  six: () => { [520, 660, 880].forEach((f, i) => tone(f, 0.16, { type: 'triangle', when: i * 0.09 })); },
  wicket: () => { tone(300, 0.35, { type: 'sawtooth', vol: 0.18, to: 70 }); noise(0.25, { vol: 0.3, cutoff: 1200 }); },
  win: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.22, { type: 'triangle', when: i * 0.14, vol: 0.2 })); },
  lose: () => { [392, 330, 262].forEach((f, i) => tone(f, 0.28, { type: 'sine', when: i * 0.2, vol: 0.18 })); },
};
