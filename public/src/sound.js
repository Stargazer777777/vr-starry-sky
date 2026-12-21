// Low-level wind and scattered field crickets. No remote audio or loop restart.
export function startSound() {
  const ctx = new AudioContext();
  // resume() can stay pending until a user gesture. Keep the mute switch
  // usable and resume this same context before the Enter VR click handler.
  const unlock = new AbortController();
  if (ctx.state === 'suspended') {
    const resume = () => {
      if (ctx.state === 'suspended') ctx.resume().catch(() => { /* Retry on interaction. */ });
    };
    for (const type of ['pointerdown','pointerup','keydown','click']) {
      window.addEventListener(type, resume, {capture:true,signal:unlock.signal});
    }
    ctx.addEventListener('statechange', () => {
      if (ctx.state === 'running') unlock.abort();
    }, {signal:unlock.signal});
    resume();
  }
  const master = ctx.createGain();
  master.gain.setValueAtTime(0, ctx.currentTime);
  master.gain.linearRampToValueAtTime(.34, ctx.currentTime+1.6);
  master.connect(ctx.destination);
  const buf = ctx.createBuffer(2, ctx.sampleRate*11, ctx.sampleRate);
  for (let ch=0; ch<2; ch++) {
    const v = buf.getChannelData(ch);
    let sum = 0;
    for (let i=0; i<v.length; i++) {
      sum = .96*sum + (Math.random()-.5)*.09;
      v[i] = sum * (.64 + .19*Math.sin(i/v.length*12.56637+ch));
    }
  }
  const wind = ctx.createBufferSource();
  wind.buffer = buf;
  wind.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 590;
  wind.connect(filter).connect(master);
  wind.start();
  const chirp = () => {
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.random()*1.8-.9;
    pan.connect(master);
    const voice = ctx.createOscillator(), gain = ctx.createGain();
    voice.connect(gain).connect(pan);
    voice.frequency.value = 3270 + Math.random()*1150;
    const t = ctx.currentTime+.05;
    voice.start(t);
    gain.gain.value = 0;
    const amplitude = .003+Math.random()*.009;
    for (let i=0; i<4; i++) {
      const at = t+i*.048;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(amplitude, at+.011);
      gain.gain.linearRampToValueAtTime(0, at+.037);
    }
    voice.stop(t+.22);
    voice.onended = () => pan.disconnect();
  };
  const timer = setInterval(() => { if (ctx.state === 'running' && Math.random()<.33) chirp(); }, 423);
  return () => {
    unlock.abort();
    clearInterval(timer);
    if (ctx.state !== 'running') { ctx.close(); return; }
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setTargetAtTime(0, ctx.currentTime, .1);
    setTimeout(() => ctx.close(), 550);
  };
}
