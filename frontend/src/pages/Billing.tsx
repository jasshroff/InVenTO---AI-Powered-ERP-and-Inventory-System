import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Topbar from '../components/Layout/Topbar';
import { billingAPI, inventoryAPI, customerAPI } from '../services/api';
import { Plus, Search, Printer, Receipt, Eye, ArrowRightLeft, RotateCcw, FileCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export default function Billing() {
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [billingFilter, setBillingFilter] = useState<string>('');
  const [showCreate, setShowCreate] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [inventoryItems, setInventoryItems] = useState<any[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState('');
  const [billItems, setBillItems] = useState<any[]>([]);
  const [discount, setDiscount] = useState(0);
  const [paymentMode, setPaymentMode] = useState('cash');
  const [billingType, setBillingType] = useState<'sale' | 'approval'>('sale');
  const navigate = useNavigate();

  useEffect(() => { loadInvoices(); }, [search, billingFilter]);

  const loadInvoices = async () => {
    setLoading(true);
    try {
      const params: any = { search };
      if (billingFilter) params.billing_type = billingFilter;
      const res = await billingAPI.list(params);
      setInvoices(res.data.invoices);
    } catch {
      setInvoices([]);
    } finally { setLoading(false); }
  };

  const openCreateInvoice = async () => {
    try {
      const [custRes, invRes] = await Promise.all([
        customerAPI.list(), inventoryAPI.list({ is_sold: false }),
      ]);
      setCustomers(custRes.data.customers);
      setInventoryItems(invRes.data.items);
    } catch {
      setCustomers([]);
      setInventoryItems([]);
    }
    setBillItems([]);
    setDiscount(0);
    setSelectedCustomer('');
    setBillingType('sale');
    setShowCreate(true);
  };

  const addItemToBill = (item: any) => {
    if (billItems.find(b => b.inventory_id === (item._id || item.id))) return;
    const id = item._id || item.id;
    const metalValue = item.net_weight * item.metal_rate;
    // Default making charge is 0 until user enters a percentage
    setBillItems([...billItems, {
      inventory_id: id, item_name: item.item_name, category: item.category,
      huid: item.huid, purity: item.purity, gross_weight: item.gross_weight,
      net_weight: item.net_weight, stone_weight: item.stone_weight || 0,
      stone_value: item.stone_value || 0, metal_rate: item.metal_rate,
      metal_value: metalValue, making_charge_pct: 0, making_charge: 0,
      cost_price: 0, selling_price: metalValue + (item.stone_value || 0),
      item_total: metalValue + (item.stone_value || 0),
    }]);
  };

  const updateItemField = (idx: number, field: string, value: string) => {
    const updated = [...billItems];
    const item = updated[idx];
    const numValue = Number(value);
    
    if (field === 'making_charge_pct') {
      item.making_charge_pct = numValue;
      item.making_charge = Math.round(item.metal_value * (numValue / 100));
      item.item_total = item.metal_value + item.making_charge + (item.stone_value || 0);
      item.selling_price = item.item_total; // Default selling price updates automatically unless overwritten
    } else if (field === 'cost_price') {
      item.cost_price = numValue;
    } else if (field === 'selling_price') {
      item.selling_price = numValue;
      item.item_total = numValue; // Override total with custom selling price
    }
    
    setBillItems(updated);
  };

  const removeFromBill = (idx: number) => setBillItems(billItems.filter((_, i) => i !== idx));

  const subtotal = billItems.reduce((sum, i) => sum + i.item_total, 0);
  const taxable = subtotal - discount;
  const cgst = parseFloat((taxable * 0.015).toFixed(2));
  const sgst = parseFloat((taxable * 0.015).toFixed(2));
  const grandTotal = Math.round(taxable + cgst + sgst);
  const goldSubtotal = billItems.filter(i => i.category === 'gold' || i.category === 'diamond').reduce((s, i) => s + i.item_total, 0);
  const silverSubtotal = billItems.filter(i => i.category === 'silver').reduce((s, i) => s + i.item_total, 0);

  const handleCreateInvoice = async () => {
    try {
      const res = await billingAPI.create({
        customer_id: selectedCustomer || null,
        items: billItems,
        discount,
        payment_mode: paymentMode,
        billing_type: billingType,
      });
      setShowCreate(false);
      loadInvoices();
      if (billingType === 'sale') navigate(`/invoice/${res.data.invoice._id}`);
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to create invoice');
    }
  };

  const handleConvert = async (id: string) => {
    if (!confirm('Convert this approval to a sale invoice?')) return;
    try {
      await billingAPI.convert(id, { payment_mode: 'cash' });
      loadInvoices();
    } catch (err: any) { alert(err.response?.data?.error || 'Failed'); }
  };

  const handleReturn = async (id: string) => {
    if (!confirm('Return all items from this approval?')) return;
    try {
      await billingAPI.returnApproval(id);
      loadInvoices();
    } catch (err: any) { alert(err.response?.data?.error || 'Failed'); }
  };

  const formatCurrency = (val: number) => `₹${Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;

  return (
    <>
      <Topbar title="Billing" />
      <div className="page-container">
        <div className="filter-bar">
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input className="form-input" placeholder="Search invoices..." style={{ paddingLeft: 32, width: 280 }} value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <button className={`filter-chip ${billingFilter === '' ? 'active' : ''}`} onClick={() => setBillingFilter('')}>All</button>
          <button className={`filter-chip ${billingFilter === 'sale' ? 'active' : ''}`} onClick={() => setBillingFilter('sale')}>
            <FileCheck size={12} /> Sale Invoices
          </button>
          <button className={`filter-chip ${billingFilter === 'approval' ? 'active' : ''}`} onClick={() => setBillingFilter('approval')}>
            <Receipt size={12} /> Approval Notes
          </button>
          <div style={{ flex: 1 }} />
          <button className="btn btn-primary" onClick={openCreateInvoice}><Plus size={16} /> New Invoice</button>
        </div>

        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Invoice No</th><th>Date</th><th>Customer</th><th>Type</th>
                <th>Gold</th><th>Silver</th><th>CGST</th><th>SGST</th><th>Total</th>
                <th>Payment</th><th>Status</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? Array.from({ length: 3 }).map((_, i) => (
                <tr key={i}><td colSpan={12}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
              )) : invoices.length === 0 ? (
                <tr><td colSpan={12}>
                  <div className="empty-state"><Receipt className="empty-icon" /><h3>No Invoices</h3><p>Create your first invoice</p></div>
                </td></tr>
              ) : invoices.map(inv => (
                <tr key={inv._id || inv.id}>
                  <td style={{ fontWeight: 600, color: 'var(--text-gold)', fontFamily: 'monospace' }}>{inv.invoice_number}</td>
                  <td>{new Date(inv.invoice_date).toLocaleDateString('en-IN')}</td>
                  <td style={{ fontWeight: 500 }}>{inv.customer_name || 'Walk-in'}</td>
                  <td>
                    <span className={`badge ${inv.billing_type === 'approval' ? 'badge-warning' : 'badge-success'}`}>
                      {inv.billing_type === 'approval' ? '📋 Approval' : '🧾 Sale'}
                    </span>
                  </td>
                  <td>{inv.gold_subtotal > 0 ? formatCurrency(inv.gold_subtotal) : '—'}</td>
                  <td>{inv.silver_subtotal > 0 ? formatCurrency(inv.silver_subtotal) : '—'}</td>
                  <td>{formatCurrency(inv.cgst_amount)}</td>
                  <td>{formatCurrency(inv.sgst_amount)}</td>
                  <td style={{ fontWeight: 700, fontSize: '0.9rem' }}>{formatCurrency(inv.grand_total)}</td>
                  <td><span className="badge badge-info" style={{ textTransform: 'uppercase' }}>{inv.payment_mode}</span></td>
                  <td>
                    <span className={`badge ${inv.payment_status === 'paid' ? 'badge-success' : inv.payment_status === 'approval' ? 'badge-warning' : inv.payment_status === 'partial' ? 'badge-info' : 'badge-error'}`}>
                      {inv.payment_status}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="btn btn-ghost btn-sm btn-icon" onClick={() => navigate(`/invoice/${inv._id || inv.id}`)} title="View"><Eye size={14} /></button>
                      {inv.billing_type === 'sale' && (
                        <button className="btn btn-ghost btn-sm btn-icon" onClick={() => navigate(`/invoice/${inv._id || inv.id}`)} title="Print"><Printer size={14} /></button>
                      )}
                      {inv.billing_type === 'approval' && inv.approval_status === 'pending' && (
                        <>
                          <button className="btn btn-ghost btn-sm btn-icon" onClick={() => handleConvert(inv._id || inv.id)} title="Convert to Sale" style={{ color: 'var(--success)' }}><ArrowRightLeft size={14} /></button>
                          <button className="btn btn-ghost btn-sm btn-icon" onClick={() => handleReturn(inv._id || inv.id)} title="Return Items" style={{ color: 'var(--error)' }}><RotateCcw size={14} /></button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Create Invoice Modal */}
        {showCreate && createPortal(
          <div className="modal-overlay" onClick={() => setShowCreate(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 950 }}>
              <div className="modal-header">
                <h2>Create {billingType === 'approval' ? 'Approval Note' : 'Sale Invoice'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowCreate(false)}>✕</button>
              </div>
              <div className="modal-body">
                {/* Billing Type Toggle */}
                <div className="form-group" style={{ marginBottom: 20 }}>
                  <label className="form-label">Billing Type</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button className={`btn ${billingType === 'sale' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setBillingType('sale')}>
                      🧾 Sale Invoice (with GST)
                    </button>
                    <button className={`btn ${billingType === 'approval' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setBillingType('approval')}>
                      📋 Approval Note
                    </button>
                  </div>
                  {billingType === 'approval' && (
                    <div style={{ fontSize: '0.78rem', color: 'var(--gold-400)', marginTop: 6, padding: '8px 12px', background: 'rgba(212,175,55,0.08)', borderRadius: 8, border: '1px solid rgba(212,175,55,0.15)' }}>
                      ℹ️ Approval notes track items given to customers for review. They can be converted to sale invoices later or returned.
                    </div>
                  )}
                </div>

                <div className="form-row form-grid-2">
                  <div className="form-group">
                    <label className="form-label">Customer</label>
                    <select className="form-select" value={selectedCustomer} onChange={e => setSelectedCustomer(e.target.value)}>
                      <option value="">Walk-in Customer</option>
                      {customers.map(c => <option key={c._id || c.id} value={c._id || c.id}>{c.full_name} ({c.customer_code})</option>)}
                    </select>
                  </div>
                  {billingType === 'sale' && (
                    <div className="form-group">
                      <label className="form-label">Payment Mode</label>
                      <select className="form-select" value={paymentMode} onChange={e => setPaymentMode(e.target.value)}>
                        <option value="cash">Cash</option><option value="card">Card</option>
                        <option value="upi">UPI</option><option value="bank_transfer">Bank Transfer</option>
                        <option value="cheque">Cheque</option>
                      </select>
                    </div>
                  )}
                </div>

                <div className="form-group">
                  <label className="form-label">Add Items from Inventory</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {inventoryItems.map(item => (
                      <button key={item._id || item.id} className={`btn btn-sm ${billItems.find(b => b.inventory_id === (item._id || item.id)) ? 'btn-primary' : 'btn-secondary'}`} onClick={() => addItemToBill(item)}>
                        {item.item_code} — {item.item_name}
                      </button>
                    ))}
                  </div>
                </div>

                {billItems.length > 0 && (
                  <div className="data-table-container" style={{ marginTop: 16, marginBottom: 16, overflowX: 'auto' }}>
                    <table className="data-table" style={{ minWidth: 900 }}>
                      <thead>
                        <tr><th>Item</th><th>Cat</th><th>Purity</th><th>Net Wt</th><th>Rate/g</th><th>Metal Val</th><th>Making (%)</th><th>Making (₹)</th><th>Cost (₹)</th><th>Selling (₹)</th><th></th></tr>
                      </thead>
                      <tbody>
                        {billItems.map((item, idx) => (
                          <tr key={idx}>
                            <td>{item.item_name}</td>
                            <td><span className={`cell-category ${item.category}`}>{item.category}</span></td>
                            <td>{item.purity}</td><td>{item.net_weight}g</td><td>₹{item.metal_rate}</td>
                            <td>{formatCurrency(item.metal_value)}</td>
                            <td>
                              <input type="number" className="form-input" style={{ width: 60, padding: '4px 8px' }} placeholder="%" value={item.making_charge_pct || ''} onChange={e => updateItemField(idx, 'making_charge_pct', e.target.value)} />
                            </td>
                            <td>{formatCurrency(item.making_charge)}</td>
                            <td>
                              <input type="number" className="form-input" style={{ width: 80, padding: '4px 8px' }} value={item.cost_price || ''} onChange={e => updateItemField(idx, 'cost_price', e.target.value)} />
                            </td>
                            <td>
                              <input type="number" className="form-input" style={{ width: 90, padding: '4px 8px', fontWeight: 700, color: 'var(--text-gold)' }} value={item.selling_price || ''} onChange={e => updateItemField(idx, 'selling_price', e.target.value)} />
                            </td>
                            <td><button className="btn btn-danger btn-sm" onClick={() => removeFromBill(idx)}>✕</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {billItems.length > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <div style={{ width: 320 }}>
                      {goldSubtotal > 0 && (<div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', color: 'var(--gold-300)' }}><span>Gold Subtotal:</span><span>{formatCurrency(goldSubtotal)}</span></div>)}
                      {silverSubtotal > 0 && (<div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', color: '#c0c0c0' }}><span>Silver Subtotal:</span><span>{formatCurrency(silverSubtotal)}</span></div>)}
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid var(--border-default)' }}><span>Subtotal:</span><span>{formatCurrency(subtotal)}</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', alignItems: 'center' }}>
                        <span>Discount:</span>
                        <input className="form-input" type="number" style={{ width: 100, padding: '4px 8px', textAlign: 'right' }} value={discount} onChange={e => setDiscount(Number(e.target.value))} />
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0' }}><span>CGST (1.5%):</span><span>{formatCurrency(cgst)}</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0' }}><span>SGST (1.5%):</span><span>{formatCurrency(sgst)}</span></div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderTop: '2px solid var(--gold-400)', marginTop: 6, fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-gold)' }}>
                        <span>Grand Total:</span><span>{formatCurrency(grandTotal)}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowCreate(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleCreateInvoice} disabled={billItems.length === 0}>
                  <Receipt size={16} /> {billingType === 'approval' ? 'Create Approval Note' : 'Generate Invoice'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>
    </>
  );
}
