import { useEffect, useRef } from 'react';

/**
 * USB / Bluetooth barcode scanners behave like a keyboard that types very fast and presses Enter.
 * This hook picks those bursts up anywhere on the page — no need to click into a box first.
 *
 * If the cursor happens to be in some other field (say, making charge) when a tag is scanned,
 * the field is put back as it was and the scan is handled instead. Fields that *want* scans
 * (marked `data-scan-input`) handle Enter themselves and are left alone.
 */
const MIN_LENGTH = 3;
const MAX_AVG_GAP_MS = 40;   // scanners send a key every ~5–30 ms; people type 100 ms+ apart
const MAX_GAP_MS = 120;

type TextField = HTMLInputElement | HTMLTextAreaElement;

const textField = (el: Element | null): TextField | null => {
  if (!el) return null;
  if (el.tagName === 'TEXTAREA') return el as HTMLTextAreaElement;
  if (el.tagName !== 'INPUT') return null;
  const type = (el as HTMLInputElement).type;
  return ['button', 'checkbox', 'radio', 'submit', 'reset', 'file', 'color', 'range'].includes(type) ? null : el as HTMLInputElement;
};

/** Set a React-controlled field's value so React sees the change. */
const restoreValue = (field: TextField, value: string) => {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
};

export const useBarcodeScanner = (onScan: (code: string) => void, enabled = true) => {
  const handler = useRef(onScan);
  useEffect(() => { handler.current = onScan; }, [onScan]);

  useEffect(() => {
    if (!enabled) return;
    let chars = '';
    let times: number[] = [];
    let field: TextField | null = null;
    let before = '';

    const reset = () => { chars = ''; times = []; field = null; before = ''; };

    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) { reset(); return; }
      const active = document.activeElement as HTMLElement | null;
      if (active?.closest('[data-scan-input]') || active?.tagName === 'SELECT' || active?.isContentEditable) { reset(); return; }

      const now = e.timeStamp || performance.now();
      if (times.length && now - times[times.length - 1] > MAX_GAP_MS) reset();

      if (e.key === 'Enter' || e.key === 'Tab') {
        const gaps = times.slice(1).map((t, i) => t - times[i]);
        const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : Infinity;
        const heldKey = chars.length > 1 && new Set(chars).size === 1; // key auto-repeat, not a scan
        if (chars.length >= MIN_LENGTH && avg <= MAX_AVG_GAP_MS && !heldKey) {
          e.preventDefault();   // don't submit a form or press a focused button
          e.stopPropagation();
          const code = chars;
          if (field) restoreValue(field, before);
          reset();
          handler.current(code);
          return;
        }
        reset();
        return;
      }
      if (e.key.length === 1) {
        if (!chars) { field = textField(active); before = field?.value ?? ''; } // snapshot before the burst lands
        chars += e.key;
        times.push(now);
        if (chars.length > 64) reset();
      }
    };

    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled]);
};
