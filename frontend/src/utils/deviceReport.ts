import { supportAPI } from '../services/api';

/**
 * Each browser that uses InVenTO (a billing counter, a phone, a tablet) reports device facts to its own
 * store server, which passes them to InvyoX support in the heartbeat — so support can see that "only
 * counter 2" has a camera permission problem. No business data is involved.
 */

const ID_KEY = 'invento_device_id';
const LABEL_KEY = 'invento_device_label';

export const deviceId = (): string => {
  try {
    let id = localStorage.getItem(ID_KEY);
    if (!id || !/^[\w-]{6,80}$/.test(id)) {
      id = `cl_${(crypto.randomUUID?.() || `${Date.now()}${Math.random()}`).replace(/[^a-zA-Z0-9]/g, '').slice(0, 32)}`;
      localStorage.setItem(ID_KEY, id);
    }
    return id;
  } catch { return ''; }
};

export const deviceLabel = (): string => { try { return localStorage.getItem(LABEL_KEY) || ''; } catch { return ''; } };
export const setDeviceLabel = (label: string) => { try { localStorage.setItem(LABEL_KEY, label.slice(0, 60)); } catch { /* private mode */ } };

export const deviceKind = (): 'counter' | 'phone' | 'tablet' => {
  const ua = navigator.userAgent;
  const touch = navigator.maxTouchPoints > 0;
  const short = Math.min(window.screen?.width || 0, window.screen?.height || 0);
  if (/iPad|Tablet/i.test(ua) || (touch && short >= 600 && /Android|Macintosh/i.test(ua))) return 'tablet';
  if (/Mobi|Android|iPhone/i.test(ua)) return 'phone';
  return 'counter';
};

export const browserName = (): string => {
  const ua = navigator.userAgent;
  const m = /(Edg|OPR|SamsungBrowser|Firefox|Chrome|Safari)\/(\d+)/.exec(ua);
  if (!m) return 'Browser';
  const names: Record<string, string> = { Edg: 'Edge', OPR: 'Opera', SamsungBrowser: 'Samsung Internet' };
  return `${names[m[1]] || m[1]} ${m[2]}`;
};

const permissionState = async (name: string) => {
  try { return (await navigator.permissions.query({ name: name as PermissionName })).state; } catch { return 'unsupported'; }
};

/** Report this device (once per page load, after sign-in). Never throws. */
export const reportDevice = async (appVersion = '') => {
  try {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string }; bluetooth?: unknown; usb?: unknown; serial?: unknown };
    await supportAPI.device({
      device_id: deviceId(), kind: deviceKind(), label: deviceLabel(), browser: browserName(), app_version: appVersion,
      platform: String(nav.userAgentData?.platform || navigator.platform || '').slice(0, 40),
      capabilities: {
        camera: Boolean(navigator.mediaDevices?.getUserMedia), microphone: Boolean(navigator.mediaDevices?.getUserMedia),
        bluetooth: 'bluetooth' in nav, usb: 'usb' in nav, serial: 'serial' in nav, printing: typeof window.print === 'function', touch: navigator.maxTouchPoints > 0,
      },
      permissions: { camera: await permissionState('camera'), microphone: await permissionState('microphone') },
    });
  } catch { /* the device report is best effort */ }
};

let capturing = false;

/** Send uncaught browser errors (message + screen only) to the store's diagnostics, at most 10 per page load. */
export const installErrorCapture = () => {
  if (capturing) return;
  capturing = true;
  let sent = 0;
  const send = (message: string) => {
    if (!message || sent >= 10) return;
    sent++;
    supportAPI.clientError({ message: message.slice(0, 300), page: window.location.pathname.slice(0, 80) }).catch(() => undefined);
  };
  window.addEventListener('error', e => send(e.message || String(e.error || '')));
  window.addEventListener('unhandledrejection', e => send(String((e.reason as { message?: string } | undefined)?.message || e.reason || 'Unhandled promise rejection')));
};
