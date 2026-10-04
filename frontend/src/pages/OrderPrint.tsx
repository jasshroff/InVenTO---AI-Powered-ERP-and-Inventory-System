import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import PageSize from '../components/PageSize';
import { ordersAPI, apiError } from '../services/api';
import { useSettings } from '../hooks/useSettings';
import { formatINR, initialsOf, storeAddressLines } from '../utils/business';

const MODE: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', cheque: 'Cheque' };
const fmt = (d?: string) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

/** Repair intake receipt / custom-order booking slip, or the repair tax invoice once delivered. */
export default function OrderPrint() {
  const { id } = useParams();
  const store = useSettings()!;
  const f = store.invoice_format;
  const navigate = useNavigate();
  const [o, setO] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(() => { ordersAPI.get(id!).then(r => setO(r.data.order)).catch(e => setError(apiError(e, 'Order not found.'))); }, [id]);

  if (error) return <div className="page-container"><div className="empty-state"><h3>{error}</h3></div></div>;
  if (!o) return <div style={{ padding: 40 }}><div className="suspense-spinner" style={{ margin: '0 auto' }} /></div>;

  const isInvoice = o.order_type === 'repair' && o.status === 'delivered';
  const title = isInvoice ? 'TAX INVOICE — REPAIR SERVICES' : o.order_type === 'repair' ? 'REPAIR RECEIPT / JOB CARD' : 'ORDER BOOKING SLIP';
  const inter = o.igst_amount > 0;

  return (
    <div className="page-container">
      <PageSize paper={f.template === 'thermal' ? 'thermal80' : f.paper} />
      <div className="no-print" style={{ marginBottom: 16, display: 'flex', gap: 10 }}>
        <button className="btn btn-primary" onClick={() => window.print()}>🖨️ Print</button>
        <button className="btn btn-secondary" onClick={() => (window.opener ? window.close() : navigate('/orders'))}>← Back to orders</button>
      </div>
      <div className={`invoice-print tpl-${f.template === 'thermal' ? 'thermal' : f.template} paper-${f.paper} font-${f.font} align-${f.header_align}`} style={{ ['--inv-accent' as any]: f.accent_color }}>
        {f.header_note && <div className="inv-topline"><span>{f.header_note}</span></div>}
        <div className="inv-header">
          <div className="store-info">
            <h1>{store.business_name}</h1>
            {storeAddressLines(store).map(l => <p key={l}>{l}</p>)}
            <p>Phone: {store.phone}{store.email ? ` | ${store.email}` : ''}</p>
            {store.gstin && <p><strong>GSTIN:</strong> {store.gstin}</p>}
          </div>
          {f.show.logo !== false && (
            <div className="inv-logo" style={store.logo ? { background: 'none', padding: 0, border: 'none' } : undefined}>
              {store.logo ? <img src={store.logo} alt="" /> : initialsOf(store.business_name)}
            </div>
          )}
        </div>
        <div className="inv-title">{title}</div>

        <div className="inv-meta">
          <div className="meta-block">
            <h4>Customer</h4>
            <p style={{ fontWeight: 600 }}>{o.customer_name}</p>
            <p>Phone: {o.customer_phone}</p>
            {o.customer_gst && <p>GSTIN: {o.customer_gst}</p>}
          </div>
          <div className="meta-block">
            <h4>Details</h4>
            <p><strong>{isInvoice ? 'Invoice no:' : 'Order no:'}</strong> {isInvoice ? o.invoice_number : o.order_no}</p>
            {isInvoice && <p><strong>Order ref:</strong> {o.order_no}</p>}
            <p><strong>Date:</strong> {fmt(isInvoice ? o.delivered_at : o.createdAt)}</p>
            {!isInvoice && o.promised_date && <p><strong>Promised by:</strong> {fmt(o.promised_date)}</p>}
            {isInvoice && <p><strong>Place of supply:</strong> {o.place_of_supply}</p>}
          </div>
        </div>

        <table>
          <thead><tr><th>Description</th><th>{isInvoice ? 'SAC / HSN' : 'Metal'}</th><th>{o.order_type === 'repair' ? 'Weight in' : 'Approx. weight'}</th>{isInvoice && <th>Weight out</th>}<th>Amount</th></tr></thead>
          <tbody>
            <tr>
              <td><strong>{o.item_description}</strong>{o.work_description && <div style={{ fontSize: '8pt', color: '#666' }}>{o.work_description}</div>}</td>
              <td>{isInvoice ? '998729' : `${o.metal} ${o.purity}`}</td>
              <td>{o.order_type === 'repair' ? `${Number(o.gross_weight_in).toFixed(3)} g` : `${o.estimated_weight || '—'} g`}</td>
              {isInvoice && <td>{Number(o.gross_weight_out).toFixed(3)} g</td>}
              <td>{isInvoice ? formatINR(o.service_charge) : o.estimated_cost ? `Est. ${formatINR(o.estimated_cost, 0)}` : '—'}</td>
            </tr>
            {isInvoice && o.material_value > 0 && (
              <tr><td>Metal added ({o.material_weight} g @ {formatINR(o.material_rate, 0)}/g)</td><td>7113</td><td></td><td></td><td>{formatINR(o.material_value)}</td></tr>
            )}
          </tbody>
        </table>

        <div className="inv-totals">
          <div className="totals-table">
            {isInvoice ? (
              <>
                <div className="total-row"><span>Taxable value:</span><span>{formatINR(o.taxable_amount)}</span></div>
                {inter
                  ? <div className="total-row"><span>IGST:</span><span>{formatINR(o.igst_amount)}</span></div>
                  : <><div className="total-row"><span>CGST:</span><span>{formatINR(o.cgst_amount)}</span></div><div className="total-row"><span>SGST:</span><span>{formatINR(o.sgst_amount)}</span></div></>}
                {o.round_off !== 0 && <div className="total-row"><span>Round off:</span><span>{Number(o.round_off).toFixed(2)}</span></div>}
                <div className="total-row grand"><span>Total:</span><span>{formatINR(o.grand_total)}</span></div>
                {o.advance_used > 0 && <div className="total-row"><span>Less advance:</span><span>- {formatINR(o.advance_used)}</span></div>}
                {o.delivery_payments.map((p: any, i: number) => <div className="total-row" key={i}><span>Received — {MODE[p.mode] || p.mode}:</span><span>- {formatINR(p.amount)}</span></div>)}
                <div className="total-row grand"><span>Balance:</span><span>₹0.00</span></div>
                <p style={{ fontSize: '7.5pt', color: '#777', marginTop: 6 }}>GST on repair service @ {o.service_gst_rate}%{o.material_value > 0 ? `; on metal added @ ${store.gst_rate}%` : ''}.</p>
              </>
            ) : (
              <>
                {o.rate_locked > 0 && <div className="total-row"><span>Gold rate booked:</span><span>{formatINR(o.rate_locked, 0)}/g</span></div>}
                {o.advances.map((a: any, i: number) => <div className="total-row" key={i}><span>Advance {fmt(a.date)} — {MODE[a.mode] || a.mode} ({a.receipt_no}):</span><span>{formatINR(a.amount)}</span></div>)}
                <div className="total-row grand"><span>Total advance:</span><span>{formatINR(o.advance_total || 0)}</span></div>
              </>
            )}
          </div>
        </div>

        <div className="inv-footer">
          <div className="terms">
            <h4>Terms</h4>
            {o.order_type === 'repair' ? (
              <>
                <p>1. Please bring this receipt when collecting. Weight received is recorded above.</p>
                <p>2. Minor weight loss can occur during soldering and polishing.</p>
                <p>3. Items not collected within 90 days of the promised date are held at the owner's risk.</p>
              </>
            ) : (
              <>
                <p>1. Final price is based on actual weight, {o.rate_locked ? 'the booked gold rate' : 'the gold rate on the billing date'}, making charges and GST.</p>
                <p>2. The advance is adjusted in the final bill. Cancellation is subject to store policy.</p>
              </>
            )}
            <p>Subject to {store.jurisdiction || store.city} jurisdiction.</p>
          </div>
          <div className="signature"><div className="sig-line">For {store.legal_name || store.business_name}<br />Authorised signatory</div></div>
        </div>
      </div>
    </div>
  );
}
