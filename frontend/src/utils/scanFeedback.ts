/** Counter-friendly sounds: a short beep for a good scan, a low double buzz for a problem. */
let ctx: AudioContext | null = null;

const tone = (freq: number, start: number, duration: number, type: OscillatorType = 'sine', volume = 0.15) => {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.value = volume;
  osc.connect(gain).connect(ctx.destination);
  osc.start(ctx.currentTime + start);
  osc.stop(ctx.currentTime + start + duration);
};

export const scanSound = (kind: 'ok' | 'warn' | 'error') => {
  try {
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    ctx = ctx || new AC();
    if (ctx.state === 'suspended') ctx.resume();
    if (kind === 'ok') tone(1650, 0, 0.09);
    else if (kind === 'warn') { tone(880, 0, 0.1); tone(880, 0.14, 0.1); }
    else { tone(220, 0, 0.14, 'square', 0.08); tone(180, 0.18, 0.18, 'square', 0.08); }
    if (kind !== 'ok' && 'vibrate' in navigator) navigator.vibrate?.(kind === 'error' ? [80, 60, 80] : 60);
  } catch { /* sound is a nicety */ }
};

/** Why the camera can't be used here, or '' when it can. */
export const cameraUnavailableReason = (): string => {
  if (typeof window === 'undefined') return 'Not available';
  if (!window.isSecureContext) return 'Browsers only allow the camera on a secure (HTTPS) connection. Open InVenTO securely — the first time on this phone, set it up (takes a minute). USB / Bluetooth scanners work without this.';
  if (!navigator.mediaDevices?.getUserMedia) return 'This browser cannot use the camera.';
  return '';
};

/** The same page on InVenTO's HTTPS port (see scripts/setup-https.sh). */
export const secureUrl = () => `https://${window.location.hostname}:5443${window.location.pathname}${window.location.search}`;
