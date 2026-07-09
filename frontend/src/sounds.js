// Synthesized table sounds — no audio assets, just short Web Audio tones.
let ctx = null;
let muted = typeof localStorage !== 'undefined' && localStorage.getItem('nrc-muted') === '1';

function ensureCtx() {
  try {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

export const isMuted = () => muted;
export function setMuted(m) {
  muted = m;
  localStorage.setItem('nrc-muted', m ? '1' : '0');
  if (!m) ensureCtx();
}

function tone(freq, { start = 0, dur = 0.12, type = 'sine', gain = 0.07 } = {}) {
  const c = ensureCtx();
  if (!c || muted) return;
  const t0 = c.currentTime + start;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

export const sounds = {
  deal() {
    tone(660, { dur: 0.055, type: 'triangle', gain: 0.05 });
    tone(880, { start: 0.06, dur: 0.05, type: 'triangle', gain: 0.04 });
  },
  chips() {
    tone(1400, { dur: 0.035, type: 'square', gain: 0.025 });
    tone(1150, { start: 0.045, dur: 0.045, type: 'square', gain: 0.025 });
  },
  turn() {
    tone(523, { dur: 0.11, gain: 0.06 });
    tone(784, { start: 0.1, dur: 0.16, gain: 0.06 });
  },
  win() {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, { start: i * 0.09, dur: 0.14, gain: 0.05 }));
  },
};

// Browsers unlock audio on the first gesture.
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => !muted && ensureCtx(), { once: true });
}
