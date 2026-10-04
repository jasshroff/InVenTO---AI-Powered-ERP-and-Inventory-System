import { Plus, X, Wand2 } from 'lucide-react';
import { formatINR } from '../utils/business';

import { cashTotal, paymentsTotal } from '../utils/payments';
import { useBillingRules } from '../hooks/useSettings';
import UpiQrButton from './UpiQr';
import type { PaymentRow } from '../utils/payments';

/** Split payment entry: cash + UPI + card … with a one-click "fill the rest". */
export default function PaymentsEditor({ rows, onChange, payable, allowCredit, creditBlockedReason }: {
  rows: PaymentRow[];
  onChange: (rows: PaymentRow[]) => void;
  payable: number;
  allowCredit: boolean;
  creditBlockedReason?: string;
}) {
  const { modes, cashLimit } = useBillingRules();
  const paid = paymentsTotal(rows);
  const remaining = Math.round((payable - paid) * 100) / 100;
  const cash = cashTotal(rows);

  const update = (i: number, patch: Partial<PaymentRow>) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const fillRest = (i: number) => update(i, { amount: String(Math.max(0, (Number(rows[i].amount) || 0) + remaining)) });
  const usedModes = rows.map(r => r.mode);

  return (
    <div className="payments-editor">
      {rows.map((r, i) => (
        <div key={i} className="payment-row">
          <select className="form-select" value={r.mode} onChange={e => update(i, { mode: e.target.value })}>
            {modes.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <input className="form-input" type="number" min={0} placeholder="Amount" value={r.amount} onChange={e => update(i, { amount: e.target.value })} />
          {r.mode !== 'cash' && (
            <input className="form-input" placeholder={r.mode === 'cheque' ? 'Cheque no.' : 'Txn / ref no.'} value={r.reference} onChange={e => update(i, { reference: e.target.value })} />
          )}
          {r.mode === 'upi' && <UpiQrButton compact amount={Number(r.amount) || 0} note="Jewellery bill" />}
          {remaining > 0 && <button type="button" className="btn btn-ghost btn-sm" title="Fill remaining amount" onClick={() => fillRest(i)}><Wand2 size={14} /></button>}
          {rows.length > 1 && <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => onChange(rows.filter((_, idx) => idx !== i))}><X size={14} /></button>}
        </div>
      ))}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange([...rows, { mode: modes.find(m => !usedModes.includes(m.id))?.id || modes[0].id, amount: remaining > 0 ? String(remaining) : '', reference: '' }])}>
        <Plus size={14} /> Split payment
      </button>

      <div className="payment-status">
        {remaining > 0.009 ? (
          allowCredit
            ? <span className="warn">Balance due (credit / udhaar): <strong>{formatINR(remaining)}</strong></span>
            : <span className="err">{formatINR(remaining)} still to be received{creditBlockedReason ? ` — ${creditBlockedReason}` : ''}</span>
        ) : remaining < -0.009 ? (
          <span className="err">Received {formatINR(-remaining)} more than the bill</span>
        ) : (
          <span className="ok">Fully paid</span>
        )}
        {cash >= cashLimit && <span className="err">Cash of {formatINR(cashLimit, 0)} or more is not allowed (Sec 269ST)</span>}
      </div>
    </div>
  );
}
