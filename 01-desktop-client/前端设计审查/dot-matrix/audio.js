let audioCtx = null;
export let soundEnabled = true;

export function ensureAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!audioCtx && Ctx) audioCtx = new Ctx();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  } catch {}
}

export function playGlassClick(idx) {
  if (!soundEnabled) return;
  ensureAudio();
  if (!audioCtx) return;
  try {
    const now = audioCtx.currentTime;
    const len = Math.floor(audioCtx.sampleRate * 0.016);
    const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.17));
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime([2850, 3200, 3550][idx] || 3200, now);
    filter.Q.setValueAtTime(2.8, now);
    const snapGain = audioCtx.createGain();
    snapGain.gain.setValueAtTime(0.14, now);
    snapGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.015);
    src.connect(filter); filter.connect(snapGain); snapGain.connect(audioCtx.destination);
    src.start(now);

    const bodyOsc = audioCtx.createOscillator();
    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime([180, 200, 220][idx] || 200, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(68, now + 0.04);
    const bodyGain = audioCtx.createGain();
    bodyGain.gain.setValueAtTime(0.095, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.042);
    bodyOsc.connect(bodyGain); bodyGain.connect(audioCtx.destination);
    bodyOsc.start(now); bodyOsc.stop(now + 0.045);

    const pingOsc = audioCtx.createOscillator();
    pingOsc.type = 'sine';
    pingOsc.frequency.setValueAtTime([1180, 1360, 1560][idx] || 1360, now + 0.003);
    const pingGain = audioCtx.createGain();
    pingGain.gain.setValueAtTime(0.0001, now);
    pingGain.gain.linearRampToValueAtTime(0.018, now + 0.008);
    pingGain.gain.exponentialRampToValueAtTime(0.0005, now + 0.075);
    pingOsc.connect(pingGain); pingGain.connect(audioCtx.destination);
    pingOsc.start(now); pingOsc.stop(now + 0.08);
  } catch {}
}

export function toggleGlassSound() {
  soundEnabled = !soundEnabled;
}
