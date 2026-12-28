let audio: AudioContext | undefined;

/** Browsers only allow sound after a user gesture; call this from the first tap. */
export function unlockAudio(): void {
  try {
    audio ??= new AudioContext();
    void audio.resume();
  } catch {
    audio = undefined;
  }
}

/** Phone-side "timer finished" signal: three short beeps and a vibration, where available. */
export function alertUser(): void {
  try {
    navigator.vibrate?.([200, 100, 200, 100, 200]);
  } catch {
    /* vibration not available */
  }
  if (!audio || audio.state !== 'running') return;
  try {
    const start = audio.currentTime;
    for (let i = 0; i < 3; i++) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, start + i * 0.3);
      gain.gain.exponentialRampToValueAtTime(0.3, start + i * 0.3 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.3 + 0.2);
      osc.connect(gain).connect(audio.destination);
      osc.start(start + i * 0.3);
      osc.stop(start + i * 0.3 + 0.22);
    }
  } catch {
    /* sound is best-effort */
  }
}
