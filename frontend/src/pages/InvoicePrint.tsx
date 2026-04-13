import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { billingAPI } from '../services/api';

export default function InvoicePrint() {
  const { id } = useParams();
  const [invoice, setInvoice] = useState<any>(null);
  const [items, setItems] = useState<any[]>([]);

  useEffect(() => { loadInvoice(); }, [id]);

  const loadInvoice = async () => {
    try {
      const res = await billingAPI.get(id!);
      setInvoice(res.data.invoice);
      setItems(res.data.items);
    } catch {
      // Demo
      setInvoice({
        invoice_number: 'SGVJ/2603/0001', invoice_date: '2026-03-15',
        customer_name: 'Ramesh Patel', customer_phone: '9876543210',
        customer_address: '123, Diamond Market, Lal Darwaja', customer_city: 'Ahmedabad',
        customer_state: '', customer_pincode: '380001',
        customer_gst: '24AABCU9603R1ZM',
        billing_type: 'gold', gold_subtotal: 290000, silver_subtotal: 0,
        subtotal: 290000, discount: 5000, cgst_rate: 1.5, cgst_amount: 4275,
        sgst_rate: 1.5, sgst_amount: 4275, total_tax: 8550, round_off: 0.50,
        grand_total: 293550, amount_paid: 293550, payment_mode: 'upi', payment_status: 'paid',
        created_by: 'Admin User'
      });
      setItems([
        { item_name: 'Traditional Gold Necklace', category: 'gold', huid: 'HU12345678', purity: '22K', gross_weight: 45.5, net_weight: 42.3, metal_rate: 6250, metal_value: 264375, making_charge: 25625, stone_value: 0, item_total: 290000 },
      ]);
    }
  };

  const formatCurrency = (val: number) => `₹${Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

  const numberToWords = (num: number): string => {
    const ones = ['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
    const tens = ['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
    if (num === 0) return 'Zero';
    const convert = (n: number): string => {
      if (n < 20) return ones[n];
      if (n < 100) return tens[Math.floor(n/10)] + (n%10 ? ' ' + ones[n%10] : '');
      if (n < 1000) return ones[Math.floor(n/100)] + ' Hundred' + (n%100 ? ' and ' + convert(n%100) : '');
      if (n < 100000) return convert(Math.floor(n/1000)) + ' Thousand' + (n%1000 ? ' ' + convert(n%1000) : '');
      if (n < 10000000) return convert(Math.floor(n/100000)) + ' Lakh' + (n%100000 ? ' ' + convert(n%100000) : '');
      return convert(Math.floor(n/10000000)) + ' Crore' + (n%10000000 ? ' ' + convert(n%10000000) : '');
    };
    return convert(Math.round(num)) + ' Rupees Only';
  };

  if (!invoice) return <div style={{ padding: 40, textAlign: 'center' }}>Loading...</div>;

  return (
    <div className="page-container">
      <div className="no-print" style={{ marginBottom: 16, display: 'flex', gap: 10 }}>
        <button className="btn btn-primary" onClick={() => window.print()}>🖨️ Print Invoice</button>
        <button className="btn btn-secondary" onClick={() => window.history.back()}>← Back</button>
      </div>

      <div className="invoice-print">
        {/* Header */}
        <div className="inv-header">
          <div className="store-info">
            <h1>Shree Gopaldas Vallabhdas Jewellers</h1>
            <p>GST No: 24XXXXX1234X1ZX | PAN: AXXXXX1234X</p>
            <p>Shop No. 1, Jewellers Market, Lal Darwaja, Ahmedabad - 380001</p>
            <p>Phone: +91 79 2550 1234 | Email: info@sgvjewellers.com</p>
          </div>
          <div className="inv-logo">SGVJ</div>
        </div>

        <div style={{ textAlign: 'center', fontSize: '12pt', fontWeight: 700, color: '#6d430d', margin: '8px 0', borderBottom: '1px solid #e0d8c0', paddingBottom: 8 }}>
          TAX INVOICE
        </div>

        {/* Meta */}
        <div className="inv-meta">
          <div className="meta-block">
            <h4>Bill To</h4>
            <p style={{ fontWeight: 600 }}>{invoice.customer_name || 'Walk-in Customer'}</p>
            {invoice.customer_address && <p>{invoice.customer_address}</p>}
            {invoice.customer_city && <p>{invoice.customer_city}, {invoice.customer_state} - {invoice.customer_pincode}</p>}
            {invoice.customer_phone && <p>Phone: {invoice.customer_phone}</p>}
            {invoice.customer_gst && <p>GSTIN: {invoice.customer_gst}</p>}
          </div>
          <div className="meta-block">
            <h4>Invoice Details</h4>
            <p><strong>Invoice No:</strong> {invoice.invoice_number}</p>
            <p><strong>Date:</strong> {new Date(invoice.invoice_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' })}</p>
            <p><strong>Type:</strong> {invoice.billing_type?.toUpperCase()}</p>
            <p><strong>Payment:</strong> {invoice.payment_mode?.toUpperCase()}</p>
          </div>
        </div>

        {/* Items Table */}
        <table>
          <thead>
            <tr>
              <th>#</th><th>Description</th><th>HUID</th><th>Purity</th>
              <th>Gr. Wt(g)</th><th>Net Wt(g)</th><th>Rate/g</th>
              <th>Metal Value</th><th>Making</th><th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, idx) => (
              <tr key={idx}>
                <td>{idx + 1}</td>
                <td style={{ fontWeight: 500 }}>{item.item_name}</td>
                <td style={{ fontFamily: 'monospace', fontSize: '8pt' }}>{item.huid || '—'}</td>
                <td>{item.purity}</td>
                <td>{Number(item.gross_weight).toFixed(3)}</td>
                <td>{Number(item.net_weight).toFixed(3)}</td>
                <td>₹{Number(item.metal_rate).toLocaleString('en-IN')}</td>
                <td>{formatCurrency(item.metal_value)}</td>
                <td>{formatCurrency(item.making_charge)}{item.making_charge_pct ? ` (${item.making_charge_pct}%)` : ''}</td>
                <td style={{ fontWeight: 600 }}>{formatCurrency(item.item_total)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Totals */}
        <div className="inv-totals">
          <div className="totals-table">
            {invoice.gold_subtotal > 0 && (
              <div className="total-row"><span>Gold Subtotal:</span><span>{formatCurrency(invoice.gold_subtotal)}</span></div>
            )}
            {invoice.silver_subtotal > 0 && (
              <div className="total-row"><span>Silver Subtotal:</span><span>{formatCurrency(invoice.silver_subtotal)}</span></div>
            )}
            <div className="total-row"><span>Subtotal:</span><span>{formatCurrency(invoice.subtotal)}</span></div>
            {invoice.discount > 0 && (
              <div className="total-row"><span>Discount:</span><span>- {formatCurrency(invoice.discount)}</span></div>
            )}
            <div className="total-row"><span>CGST ({invoice.cgst_rate}%):</span><span>{formatCurrency(invoice.cgst_amount)}</span></div>
            <div className="total-row"><span>SGST ({invoice.sgst_rate}%):</span><span>{formatCurrency(invoice.sgst_amount)}</span></div>
            {invoice.round_off !== 0 && (
              <div className="total-row"><span>Round Off:</span><span>{invoice.round_off > 0 ? '+' : ''}{invoice.round_off}</span></div>
            )}
            <div className="total-row grand"><span>Grand Total:</span><span>{formatCurrency(invoice.grand_total)}</span></div>
          </div>
        </div>

        <div style={{ fontSize: '8pt', color: '#555', margin: '10px 0', fontStyle: 'italic' }}>
          Amount in words: <strong>{numberToWords(invoice.grand_total)}</strong>
        </div>

        {/* Footer */}
        <div className="inv-footer">
          <div className="terms">
            <h4>Terms & Conditions</h4>
            <p>1. Goods once sold will not be returned.</p>
            <p>2. Gold / Silver rate applicable as on date of purchase.</p>
            <p>3. Certificate of purity is provided with hallmarked jewellery.</p>
            <p>4. Making charges are non-refundable.</p>
            <p>5. Subject to Ahmedabad jurisdiction only.</p>
          </div>
          <div className="signature">
            <div className="sig-line">
              For Shree Gopaldas Vallabhdas Jewellers<br/>
              Authorized Signatory
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
