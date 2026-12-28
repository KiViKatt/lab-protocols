let audio: AudioContext | undefined;

/**
 * Browsers only allow sound after a touch on the page, and suspend it again when the page
 * goes to the background. Called on every touch, so the next alert has the best chance.
 */
export function unlockAudio(): void {
  try {
    audio ??= new AudioContext();
    if (audio.state !== 'running') void audio.resume().catch(() => undefined);
  } catch {
    audio = undefined;
  }
}

function beep(context: AudioContext): void {
  const start = context.currentTime;
  for (let i = 0; i < 3; i++) {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, start + i * 0.3);
    gain.gain.exponentialRampToValueAtTime(0.3, start + i * 0.3 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.3 + 0.2);
    osc.connect(gain).connect(context.destination);
    osc.start(start + i * 0.3);
    osc.stop(start + i * 0.3 + 0.22);
  }
}

/**
 * Phone-side "timer finished" signal: three short beeps and a vibration. Best effort only:
 * with the phone locked, or when the app was opened from the glasses and the page never
 * touched, there is usually no sound, and iOS has no vibration from a web page. The
 * glasses' own pulsing line is the signal that always works.
 */
export function alertUser(): void {
  try {
    navigator.vibrate?.([200, 100, 200, 100, 200]);
  } catch {
    /* vibration not available */
  }
  const context = audio;
  if (!context) return;
  try {
    if (context.state === 'running') beep(context);
    else void context.resume().then(() => beep(context)).catch(() => undefined);
  } catch {
    /* sound is best-effort */
  }
}
