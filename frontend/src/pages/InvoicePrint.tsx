import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { billingAPI, apiError } from '../services/api';
import { useSettings } from '../hooks/useSettings';
import InvoiceDocument from '../components/InvoiceDocument';
import PageSize from '../components/PageSize';

export default function InvoicePrint() {
  const { id } = useParams();
  const navigate = useNavigate();
  const store = useSettings()!;
  const [invoice, setInvoice] = useState<any>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    billingAPI.get(id!)
      .then(res => setInvoice(res.data.invoice))
      .catch(err => setError(apiError(err, 'Invoice not found.')));
  }, [id]);

  useEffect(() => {
    if (invoice) document.title = `${invoice.invoice_number.replace(/\//g, '-')} · ${store.business_name}`;
    return () => { document.title = `${store.business_name} · InVenTO`; };
  }, [invoice, store.business_name]);

  if (error) {
    return (
      <div className="page-container">
        <div className="empty-state">
          <h3>{error}</h3>
          <button className="btn btn-secondary" style={{ marginTop: 12 }} onClick={() => navigate('/billing')}>← Back to billing</button>
        </div>
      </div>
    );
  }
  if (!invoice) return <div style={{ padding: 40, textAlign: 'center' }}><div className="suspense-spinner" style={{ margin: '0 auto' }} /></div>;

  const isApproval = invoice.billing_type === 'approval';
  const format = store.invoice_format;
  // Approval notes are a single copy; tax invoices print as many copies as the owner chose
  const copies = isApproval ? 1 : Math.max(1, format.copies || 1);
  const labels = copies > 1 ? format.copy_labels.slice(0, copies) : [undefined];

  return (
    <div className="page-container">
      <PageSize paper={format.template === 'thermal' ? 'thermal80' : format.paper} />
      <div className="no-print" style={{ marginBottom: 16, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button className="btn btn-primary" onClick={() => window.print()}>🖨️ Print {isApproval ? 'approval note' : copies > 1 ? `invoice (${copies} copies)` : 'invoice'}</button>
        <button className="btn btn-secondary" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/billing'))}>← Back</button>
      </div>
      {labels.map((label, i) => (
        <div key={i} className="inv-copy-page">
          <InvoiceDocument invoice={invoice} store={store} format={format} copyLabel={label} />
        </div>
      ))}
    </div>
  );
}
