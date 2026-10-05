import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import QRCode from 'qrcode';
import type { InvoiceFormat, StoreSettings } from '../store/slices/settingsSlice';
import { formatINR, initialsOf, stateCodeOf, storeAddressLines } from '../utils/business';
import {
  BILL_METAL_LABEL, COLUMN_LABELS, MODE_LABEL, billMetalOfInvoice, hsnFor, metalPurity, numberToWords, paymentKinds, typeCode,
} from '../utils/invoice';
import { qrAmountForInvoice, upiLink } from '../utils/upi';

const useQr = (text: string) => {
  const [qr, setQr] = useState<{ text: string; url: string }>({ text: '', url: '' });
  useEffect(() => {
    if (!text) return;
    let alive = true;
    QRCode.toDataURL(text, { margin: 1, width: 180 })
      .then(url => { if (alive) setQr({ text, url }); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [text]);
  return text && qr.text === text ? qr.url : '';
};

interface Props {
  invoice: any;
  store: StoreSettings;
  format: InvoiceFormat;
  copyLabel?: string;
}

const PAYMENT_KINDS = ['Cash', 'UPI / Card', 'Cheque', 'Credit', 'Advance'];

/** One printed copy of a tax invoice / approval note, laid out per the owner's invoice design. */
export default function InvoiceDocument({ invoice, store, format: f, copyLabel }: Props) {
  const show = (k: string) => f.show?.[k] !== false;
  const col = (k: string) => f.columns?.[k] !== false;
  const isApproval = invoice.billing_type === 'approval';
  const isCancelled = invoice.status === 'cancelled';
  const hasVA = invoice.items.some((i: any) => i.wastage_pct > 0);
  const hasStoneWt = invoice.items.some((i: any) => i.stone_weight > 0);
  const payments = invoice.payments || [];
  const received = payments.reduce((s: number, p: any) => s + p.amount, 0);
  const isInter = invoice.igst_amount > 0;
  const address = storeAddressLines(store);
  const legal = store.legal_name || store.business_name;
  const customerCity = [invoice.customer_city, invoice.customer_state].filter(Boolean).join(', ') + (invoice.customer_pincode ? ` - ${invoice.customer_pincode}` : '');
  const customerStateCode = invoice.customer_gst ? invoice.customer_gst.slice(0, 2) : stateCodeOf(invoice.customer_state || invoice.place_of_supply || store.state);
  const wt = (n: number) => Number(n || 0).toFixed(f.weight_decimals || 3);
  const thermal = f.template === 'thermal' || f.paper === 'thermal80';
  const due = isCancelled ? 0 : invoice.balance_due || 0;
  // The printed QR always carries the amount, so the customer's UPI app opens ready to pay
  const qrAmount = qrAmountForInvoice(invoice);
  const upiText = upiLink(store.upi_id || '', legal, qrAmount, `Bill ${invoice.invoice_number}`);
  const qr = useQr(show('upi_qr') && !isApproval ? upiText : '');
  const kinds = paymentKinds(invoice);

  const columns = [
    col('type') && 'type', col('item_code') && 'item_code', col('hsn') && 'hsn', col('huid') && 'huid', col('purity') && 'purity',
    col('gross_wt') && 'gross_wt', col('net_wt') && 'net_wt', col('pcs') && 'pcs', col('va') && hasVA && 'va', col('rate') && 'rate',
    col('metal_value') && 'metal_value', col('stone_wt') && hasStoneWt && 'stone_wt', col('making') && 'making', col('stone') && 'stone',
  ].filter(Boolean) as string[];

  // Making shown as % of metal value (default) or ₹ per gram, under the amount
  const makingRate = (item: any) => {
    if (f.making_style === 'per_gram') return item.net_weight > 0 ? `@ ${formatINR(item.making_charge / item.net_weight, 2)}/g` : '';
    const pct = item.metal_value > 0 ? item.making_charge / item.metal_value * 100 : 0;
    return pct > 0 ? `@ ${pct.toFixed(2).replace(/\.?0+$/, '')}%` : '';
  };

  const cell = (item: any, key: string) => {
    switch (key) {
      case 'type': return <strong>{typeCode(item.category)}</strong>;
      case 'item_code': return item.item_code || '—';
      case 'hsn': return hsnFor(item.sub_category, (store as { item_types?: { id: string; name: string; hsn: string }[] }).item_types, item.hsn);
      case 'huid': return <span style={{ fontFamily: 'monospace', fontSize: '0.9em' }}>{item.huid || '—'}</span>;
      case 'purity': return metalPurity(item);
      case 'gross_wt': return wt(item.gross_weight);
      case 'stone_wt': return item.stone_weight ? Number(item.stone_weight).toFixed(2) : '—';
      case 'net_wt': return wt(item.net_weight);
      case 'pcs': return item.pieces || 1;
      case 'va': return `${item.wastage_pct || 0}%`;
      case 'rate': return formatINR(item.metal_rate, 2);
      case 'metal_value': return formatINR(item.metal_value);
      case 'making': return (
        <>
          {formatINR(item.making_charge)}
          {show('making_rate') && makingRate(item) && <div className="inv-sub">{makingRate(item)}</div>}
        </>
      );
      case 'stone': return item.stone_value ? formatINR(item.stone_value) : '—';
      default: return '';
    }
  };

  // Totals row under the items: pieces and weights, like "Sil Wt: 22.500"
  const sum = (k: string) => invoice.items.reduce((s: number, i: any) => s + (Number(i[k]) || 0), 0);
  const byMetal = ['G', 'S', 'D', 'P'].map(code => ({
    code, name: { G: 'Gold', S: 'Silver', D: 'Diamond', P: 'Platinum' }[code as 'G'],
    net: invoice.items.filter((i: any) => typeCode(i.category) === code).reduce((s: number, i: any) => s + (Number(i.net_weight) || 0), 0),
  })).filter(m => m.net > 0);
  const totalCell = (key: string) => {
    switch (key) {
      case 'gross_wt': return wt(sum('gross_weight'));
      case 'net_wt': return wt(sum('net_weight'));
      case 'pcs': return invoice.items.reduce((s: number, i: any) => s + (i.pieces || 1), 0);
      case 'stone_wt': return sum('stone_weight') ? Number(sum('stone_weight')).toFixed(2) : '';
      case 'metal_value': return formatINR(sum('metal_value'));
      case 'making': return formatINR(sum('making_charge'));
      case 'stone': return sum('stone_value') ? formatINR(sum('stone_value')) : '';
      default: return '';
    }
  };

  const style = { '--inv-accent': f.accent_color || '#6d430d', '--inv-paper': f.paper_color || '#ffffff' } as CSSProperties;
  const cls = `invoice-print tpl-${thermal ? 'thermal' : f.template} paper-${f.paper} font-${f.font} align-${f.header_align}`;
  const title = isApproval ? f.title_approval : f.title_sale;
  const metal = billMetalOfInvoice(invoice);
  const mobiles = [store.phone, store.alt_phone].filter(Boolean).join(', ');

  const logo = show('logo') && (
    <div className="inv-logo" style={store.logo ? { background: 'none', padding: 0, border: 'none' } : undefined}>
      {store.logo ? <img src={store.logo} alt="" /> : initialsOf(store.business_name)}
    </div>
  );
  const hallmark = show('hallmark_logo') && store.hallmark_logo && (
    <img className="inv-hallmark" src={store.hallmark_logo} alt="Hallmark" />
  );

  const totals = (
    <div className="totals-table">
      <div className="total-row"><span>Subtotal</span><span>{formatINR(invoice.subtotal)}</span></div>
      {invoice.discount > 0 && <div className="total-row"><span>Discount</span><span>- {formatINR(invoice.discount)}</span></div>}
      <div className="total-row"><span>Taxable value</span><span>{formatINR(invoice.taxable_amount)}</span></div>
      {show('tax_breakup') ? (isInter ? (
        <div className="total-row"><span>IGST ({invoice.igst_rate}%)</span><span>{formatINR(invoice.igst_amount)}</span></div>
      ) : (
        <>
          <div className="total-row"><span>CGST ({invoice.cgst_rate}%)</span><span>{formatINR(invoice.cgst_amount)}</span></div>
          <div className="total-row"><span>SGST ({invoice.sgst_rate}%)</span><span>{formatINR(invoice.sgst_amount)}</span></div>
        </>
      )) : (
        <div className="total-row"><span>GST</span><span>{formatINR((invoice.cgst_amount || 0) + (invoice.sgst_amount || 0) + (invoice.igst_amount || 0))}</span></div>
      )}
      {invoice.round_off !== 0 && <div className="total-row"><span>Round off</span><span>{invoice.round_off > 0 ? '+' : ''}{Number(invoice.round_off).toFixed(2)}</span></div>}
      <div className="total-row grand"><span>Total amount with tax</span><span>{formatINR(invoice.grand_total)}</span></div>
      {!isApproval && (
        <>
          {show('old_gold') && (invoice.old_gold || []).map((o: any, i: number) => (
            <div className="total-row" key={`og${i}`}><span>Less old {o.metal} ({wt(o.gross_weight)}g @ {o.purity_pct}%{o.deduction_pct ? `, less ${o.deduction_pct}%` : ''} = {wt(o.fine_weight)}g fine)</span><span>- {formatINR(o.amount)}</span></div>
          ))}
          {show('payments') && payments.map((p: any, i: number) => (
            <div className="total-row" key={`p${i}`}><span>{p.mode === 'scheme' || p.mode === 'advance' ? 'Adjusted' : 'Received'} — {MODE_LABEL[p.mode] || p.mode}{p.source_no ? ` ${p.source_no}` : ''}{p.reference ? ` (${p.reference})` : ''}{new Date(p.date).toDateString() !== new Date(invoice.invoice_date).toDateString() ? ` · ${new Date(p.date).toLocaleDateString('en-IN')}` : ''}</span><span>- {formatINR(p.amount)}</span></div>
          ))}
          {(show('payments') || show('old_gold')) && (payments.length > 0 || invoice.old_gold_value > 0) && (
            <div className="total-row grand" style={{ color: due > 0 ? '#b45309' : undefined }}>
              <span>{due > 0 ? 'Balance due' : 'Balance'}</span><span>{formatINR(due)}</span>
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className={cls} style={style}>
      {show('watermark') && store.logo && <img className="inv-watermark" src={store.logo} alt="" aria-hidden />}
      {isCancelled && (
        <div className="cancel-stamp">
          CANCELLED
          <small>Credit note {invoice.credit_note_number} · {invoice.cancelled_at ? new Date(invoice.cancelled_at).toLocaleDateString('en-IN') : ''} · {invoice.cancel_reason}</small>
        </div>
      )}
      {(copyLabel || f.header_note) && (
        <div className="inv-topline">
          <span>{f.header_note}</span>
          {copyLabel && <span className="inv-copy">{copyLabel}</span>}
        </div>
      )}

      <div className="inv-header">
        {f.header_align === 'logo-left' && logo}
        <div className="store-info">
          <h1>{store.business_name}</h1>
          {show('tagline') && store.tagline && <p style={{ fontStyle: 'italic' }}>{store.tagline}</p>}
          {address.map(line => <p key={line}>{line}</p>)}
          {show('contact') && (
            <p>
              {store.landline && <><strong>Tel (S):</strong> {store.landline} &nbsp;</>}
              <strong>{store.landline ? 'Mob:' : 'Phone:'}</strong> {mobiles}
              {store.email ? ` | ${store.email}` : ''}{store.website ? ` | ${store.website}` : ''}
            </p>
          )}
          {(show('tax_ids') || show('bis')) && (
            <p>
              {show('tax_ids') && store.gstin && <><strong>GSTIN:</strong> {store.gstin} &nbsp;</>}
              {show('tax_ids') && store.pan && <><strong>PAN:</strong> {store.pan} &nbsp;</>}
              {show('bis') && store.bis_license && <><strong>BIS Reg.:</strong> {store.bis_license}</>}
            </p>
          )}
        </div>
        <div className="inv-header-right">
          {f.header_align !== 'logo-left' && logo}
          {hallmark}
          {show('payment_type') && !isApproval && (
            <div className="inv-paytype">
              {PAYMENT_KINDS.map(k => <span key={k} className={kinds.includes(k) ? 'on' : ''}>{k}</span>)}
            </div>
          )}
        </div>
      </div>

      <div className="inv-title">{title}<span className="inv-metal">{BILL_METAL_LABEL[metal]}{metal === 'silver' ? ' articles & jewellery' : metal === 'gold' ? ' jewellery' : ''}</span></div>

      <div className="inv-meta">
        <div className="meta-block">
          <h4>Bill to</h4>
          <p style={{ fontWeight: 600 }}>{invoice.customer_name || 'Walk-in Customer'}</p>
          {show('customer_address') && invoice.customer_address && <p>{invoice.customer_address}</p>}
          {show('customer_address') && customerCity.trim() && <p>{customerCity}</p>}
          {show('customer_phone') && invoice.customer_phone && <p>Phone: {invoice.customer_phone}</p>}
          {show('state_code') && (invoice.customer_state || invoice.place_of_supply || store.state) && (
            <p><strong>State:</strong> {invoice.customer_state || invoice.place_of_supply || store.state}{customerStateCode ? <> &nbsp;<strong>Code:</strong> {customerStateCode}</> : null}</p>
          )}
          {invoice.customer_gst && <p>GSTIN: {invoice.customer_gst}</p>}
        </div>
        <div className="meta-block">
          <h4>{isApproval ? 'Approval details' : 'Invoice details'}</h4>
          <p><strong>{isApproval ? 'Note no:' : 'Bill no:'}</strong> {invoice.invoice_number}</p>
          <p><strong>Date:</strong> {new Date(invoice.invoice_date).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' })}</p>
          {!isApproval && show('place_of_supply') && <p><strong>Place of supply:</strong> {invoice.place_of_supply || store.state}{show('state_code') && customerStateCode ? ` (${customerStateCode})` : ''}</p>}
          {invoice.customer_pan && <p><strong>Customer PAN:</strong> {invoice.customer_pan}</p>}
          {isApproval && <p><strong>Status:</strong> {String(invoice.approval_status || 'pending').toUpperCase()}</p>}
          {show('billed_by') && <p><strong>Billed by:</strong> {invoice.created_by_name}</p>}
        </div>
      </div>

      {thermal ? (
        <div className="inv-lines">
          {invoice.items.map((item: any, idx: number) => (
            <div className="inv-line" key={idx}>
              <div className="inv-line-top"><span>{idx + 1}. {item.item_name}</span><strong>{formatINR(item.item_total)}</strong></div>
              <div className="inv-line-sub">
                {[col('purity') && metalPurity(item), col('net_wt') && `${wt(item.net_weight)}g`, col('rate') && `@${formatINR(item.metal_rate, 0)}/g`,
                  col('making') && `MC ${formatINR(item.making_charge, 0)}`, col('huid') && item.huid && `HUID ${item.huid}`, col('hsn') && `HSN ${hsnFor(item.sub_category, (store as { item_types?: { id: string; name: string; hsn: string }[] }).item_types, item.hsn)}`]
                  .filter(Boolean).join(' · ')}
              </div>
            </div>
          ))}
          {show('weight_totals') && <div className="inv-line-sub" style={{ paddingTop: 4 }}>{byMetal.map(m => `${m.name} wt: ${wt(m.net)} g`).join(' · ')}</div>}
        </div>
      ) : (
        <table className={columns.length >= 9 ? 'dense' : undefined}>
          <thead>
            <tr>
              <th>#</th><th>Description</th>
              {columns.map(c => <th key={c}>{c === 'va' ? 'VA %' : COLUMN_LABELS[c]}</th>)}
              <th>Amount (₹)</th>
            </tr>
          </thead>
          <tbody>
            {invoice.items.map((item: any, idx: number) => (
              <tr key={idx}>
                <td>{idx + 1}</td>
                <td style={{ fontWeight: 500 }}>{item.item_name}{!col('item_code') && item.item_code && <div className="inv-sub">{item.item_code}</div>}</td>
                {columns.map(c => <td key={c}>{cell(item, c)}</td>)}
                <td style={{ fontWeight: 600 }}>{formatINR(item.item_total)}</td>
              </tr>
            ))}
          </tbody>
          {show('weight_totals') && (
            <tfoot>
              <tr className="inv-total-row">
                <td></td>
                <td>Total{byMetal.length > 0 && <div className="inv-sub">{byMetal.map(m => `${m.name} wt: ${wt(m.net)} g`).join(' · ')}</div>}</td>
                {columns.map(c => <td key={c}>{totalCell(c)}</td>)}
                <td>{formatINR(invoice.subtotal)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      )}

      <div className="inv-totals">{totals}</div>

      {show('amount_words') && (
        <div className="inv-words">
          Amount in words: <strong>Rs. {numberToWords(invoice.grand_total)}</strong>
          {received > 0 && invoice.balance_due > 0 && <> · Received so far {formatINR(received + (invoice.old_gold_value || 0))}</>}
        </div>
      )}
      {show('notes') && invoice.notes && <div className="inv-words"><strong>Notes:</strong> {invoice.notes}</div>}

      <div className="inv-footer">
        <div className="terms">
          {show('terms') && store.invoice_terms?.length > 0 && (
            <>
              <h4>Terms & conditions</h4>
              {store.invoice_terms.map((t, i) => <p key={i}>{i + 1}. {t}</p>)}
            </>
          )}
          {f.declaration && <p className="inv-declaration">{f.declaration}</p>}
          {show('eoe') && <p className="inv-eoe">E.&amp;O.E.</p>}
        </div>
        <div className="signature">
          {(qr || (show('bank') && (store.bank_name || store.upi_id))) && (
            <div className="inv-pay-box">
              {qr && (
                <div className="inv-qr">
                  <span>UPI QR code</span>
                  <img src={qr} alt="UPI QR" />
                  <span>Scan to pay {formatINR(qrAmount)}</span>
                </div>
              )}
              {show('bank') && (store.bank_name || store.upi_id) && (
                <div className="inv-bank">
                  {store.bank_name && <p><strong>{store.bank_name}</strong>{store.bank_branch ? `, ${store.bank_branch}` : ''}</p>}
                  {store.bank_account_number && <p>A/c No. {store.bank_account_number}</p>}
                  {store.bank_ifsc && <p>IFSC: {store.bank_ifsc}</p>}
                  {store.bank_name && store.bank_account_name && <p>{store.bank_account_name}</p>}
                  {store.upi_id && !qr && <p>UPI: {store.upi_id}</p>}
                </div>
              )}
            </div>
          )}
          <div className="sig-row">
            {show('customer_signature') && <div className="sig-line">{f.customer_signature_label}</div>}
            <div className="sig-line">
              For {legal}<br />
              {f.signature_label}
            </div>
          </div>
        </div>
      </div>
      {show('footer') && store.invoice_footer && <div className="inv-foot-note">{store.invoice_footer}</div>}
    </div>
  );
}
