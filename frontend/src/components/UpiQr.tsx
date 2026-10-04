import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import { QrCode, X } from 'lucide-react';
import { useSettings } from '../hooks/useSettings';
import { formatINR } from '../utils/business';
import { upiLink } from '../utils/upi';

/** Renders a UPI QR (data URL) for a payment link; '' while generating or when there's no link. */
const useUpiQr = (link: string, size = 220) => {
  const [qr, setQr] = useState<{ link: string; url: string }>({ link: '', url: '' });
  useEffect(() => {
    if (!link) return;
    let alive = true;
    QRCode.toDataURL(link, { margin: 1, width: size }).then(url => { if (alive) setQr({ link, url }); }).catch(() => undefined);
    return () => { alive = false; };
  }, [link, size]);
  return link && qr.link === link ? qr.url : '';
};

/**
 * "Show QR" for the counter: a big scan-to-pay code with the exact amount filled in, so the
 * customer's UPI app opens ready to pay — nobody types the amount.
 */
export default function UpiQrButton({ amount, note, compact = false }: { amount: number; note: string; compact?: boolean }) {
  const store = useSettings();
  const [open, setOpen] = useState(false);
  const payee = store?.legal_name || store?.business_name || '';
  const link = upiLink(store?.upi_id || '', payee, amount, note);
  const qr = useUpiQr(open ? link : '', 320);

  if (!store?.upi_id || !(amount > 0)) return null;

  return (
    <>
      <button type="button" className={`btn btn-secondary ${compact ? 'btn-sm' : ''}`} onClick={() => setOpen(true)} title="Show a UPI QR with this amount for the customer to scan">
        <QrCode size={14} /> {compact ? 'QR' : `QR for ${formatINR(amount, 0)}`}
      </button>
      {open && createPortal(
        <div className="modal-overlay" onClick={() => setOpen(false)}>
          <div className="modal upi-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Scan to pay">
            <div className="modal-header">
              <h2>Scan to pay</h2>
              <button className="btn btn-ghost btn-icon" onClick={() => setOpen(false)} aria-label="Close"><X size={16} /></button>
            </div>
            <div className="modal-body" style={{ textAlign: 'center' }}>
              <div className="upi-amount">{formatINR(amount)}</div>
              <div className="upi-qr-box">{qr ? <img src={qr} alt={`UPI QR for ${formatINR(amount)}`} /> : <div className="suspense-spinner" />}</div>
              <p className="field-hint">Pay to <strong>{store.upi_id}</strong> · {payee}</p>
              <p className="field-hint">The amount fills in automatically in GPay, PhonePe, Paytm or BHIM. Check the payment arrived before saving the bill.</p>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
