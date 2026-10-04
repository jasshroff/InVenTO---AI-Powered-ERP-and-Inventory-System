import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, X, SwitchCamera } from 'lucide-react';
import { cameraUnavailableReason, secureUrl } from '../utils/scanFeedback';

/**
 * Scan tag barcodes with a phone / tablet / laptop camera.
 * Uses the browser's built-in BarcodeDetector when present (Chrome, Android), otherwise ZXing
 * (iPad / iPhone Safari, Firefox). Cameras need HTTPS or localhost — explained when blocked.
 */
const FORMATS = ['code_128', 'code_39', 'ean_13', 'ean_8', 'qr_code', 'upc_a', 'itf'];

export default function CameraScanner({ onScan, onClose, continuous = false, title = 'Scan a tag' }: {
  onScan: (code: string) => void;
  onClose: () => void;
  continuous?: boolean; // stock counts keep scanning; billing closes after one
  title?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(cameraUnavailableReason());
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [last, setLast] = useState('');
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onScanRef.current = onScan; onCloseRef.current = onClose; }, [onScan, onClose]);

  useEffect(() => {
    if (cameraUnavailableReason()) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    let timer: number | undefined;
    let zxingControls: { stop: () => void } | null = null;
    let lastCode = '';
    let lastAt = 0;

    const hit = (code: string) => {
      const now = Date.now();
      // The same tag stays in view for a while — count it once every 2.5 s at most
      if (code === lastCode && now - lastAt < 2500) return;
      lastCode = code; lastAt = now;
      setLast(code);
      onScanRef.current(code);
      if (!continuous) { stopped = true; onCloseRef.current(); }
    };

    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();

        const Native = (window as any).BarcodeDetector;
        const supported: string[] = Native ? await Native.getSupportedFormats?.().catch(() => []) ?? [] : [];
        if (Native && supported.some(f => FORMATS.includes(f))) {
          const detector = new Native({ formats: FORMATS.filter(f => supported.includes(f)) });
          const tick = async () => {
            if (stopped || !video.current) return;
            try {
              const codes = await detector.detect(video.current);
              if (codes[0]?.rawValue) hit(String(codes[0].rawValue).trim());
            } catch { /* frame not ready */ }
            timer = window.setTimeout(tick, 180);
          };
          tick();
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          const reader = new BrowserMultiFormatReader();
          zxingControls = await reader.decodeFromVideoElement(video.current, (result) => {
            if (result && !stopped) hit(result.getText().trim());
          });
        }
      } catch (err: any) {
        setError(err?.name === 'NotAllowedError' ? 'Camera permission was denied. Allow it in the browser to scan.' : err?.name === 'NotFoundError' ? 'No camera found on this device.' : 'Could not start the camera.');
      }
    };
    start();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      zxingControls?.stop();
      stream?.getTracks().forEach(t => t.stop());
    };
  }, [facing, continuous]);

  return createPortal(
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal camera-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="modal-header">
          <h2><Camera size={18} /> {title}</h2>
          <div style={{ display: 'flex', gap: 6 }}>
            {!error && <button className="btn btn-ghost btn-sm btn-icon" title="Switch camera" onClick={() => setFacing(f => (f === 'environment' ? 'user' : 'environment'))}><SwitchCamera size={16} /></button>}
            <button className="btn btn-ghost btn-icon" title="Close" onClick={onClose}><X size={16} /></button>
          </div>
        </div>
        <div className="modal-body">
          {error ? (
            <>
              <div className="alert-banner warning">{error}</div>
              {!window.isSecureContext && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
                  <a className="btn btn-primary btn-sm" href={secureUrl()}>Open secure InVenTO</a>
                  <a className="btn btn-secondary btn-sm" href="/secure.html">Set up this phone (one time)</a>
                </div>
              )}
            </>
          ) : (
            <div className="camera-frame">
              <video ref={video} playsInline muted />
              <div className="camera-guide" aria-hidden />
            </div>
          )}
          {!error && <p className="field-hint" style={{ marginTop: 10 }}>
            {last ? <>Last read: <strong style={{ fontFamily: 'monospace' }}>{last}</strong>{continuous ? ' — keep going' : ''}</> : 'Hold the tag barcode inside the frame.'}
          </p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}
