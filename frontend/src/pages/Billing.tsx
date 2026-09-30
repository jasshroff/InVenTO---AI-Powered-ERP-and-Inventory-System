import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import Topbar from '../components/Layout/Topbar';
import PaymentsEditor from '../components/PaymentsEditor';
import UpiQrButton from '../components/UpiQr';
import { PAYMENT_MODES, cashTotal, paymentsTotal } from '../utils/payments';
import type { PaymentRow } from '../utils/payments';
import { billingAPI, inventoryAPI, customerAPI, schemesAPI, ordersAPI, apiError } from '../services/api';
import { useSettings, useCurrentUser, useCan, useModules, useBillingRules } from '../hooks/useSettings';
import { useLiveVersion } from '../hooks/useLive';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import CameraScanner from '../components/CameraScanner';
import { scanSound } from '../utils/scanFeedback';
import { BILL_METAL_LABEL, billMetalOfInvoice } from '../utils/invoice';

type BillMetal = 'gold' | 'silver';
/** Diamond and platinum pieces go on the gold bill; silver has its own bill and number series. */
const metalOfItem = (item: any): BillMetal => (item?.category === 'silver' ? 'silver' : 'gold');
import { PAN_RE, PHONE_RE, formatINR, makingFor, normalizePhone, rateFor, splitGst } from '../utils/business';
import { Plus, Search, Printer, Receipt, Eye, ArrowRightLeft, RotateCcw, FileCheck, X, IndianRupee, Ban, UserPlus, Coins, ScanLine } from 'lucide-react';

const round2 = (n: number) => Math.round(n * 100) / 100;

const PURITY_PRESETS: Record<string, { label: string; pct: number }[]> = {
  gold: [{ label: '24K', pct: 99.9 }, { label: '22K', pct: 91.6 }, { label: '20K', pct: 83.3 }, { label: '18K', pct: 75 }, { label: '14K', pct: 58.5 }],
  silver: [{ label: '999', pct: 99.9 }, { label: '925', pct: 92.5 }, { label: '80%', pct: 80 }, { label: '70%', pct: 70 }],
};

interface OldGoldRow { metal: string; description: string; gross_weight: string; purity_pct: string; deduction_pct: string; rate: string }

const blankPayment = (mode = 'cash'): PaymentRow => ({ mode, amount: '', reference: '' });

export default function Billing() {
  const settings = useSettings()!;
  const user = useCurrentUser();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const billingVersion = useLiveVersion('billing');
  const isOwner = user?.role === 'admin';
  const can = useCan();
  const moduleOn = useModules();
  const rules = useBillingRules();
  // Gold and silver on separate bills (Settings → Billing rules), when the store sells both
  const sellsGold = settings.categories.some(c => c !== 'silver');
  const sellsSilver = settings.categories.includes('silver');
  const separateMetals = settings.billing_rules?.separate_metal_bills !== false && sellsGold && sellsSilver;
  const defaultMetal: BillMetal = sellsGold ? 'gold' : 'silver';
  const [billMetal, setBillMetal] = useState<BillMetal>(defaultMetal);
  const discountLimit = isOwner ? 100 : user?.role === 'manager' ? settings.max_discount_pct_manager : settings.max_discount_pct_salesperson;

  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [billingFilter, setBillingFilter] = useState<string>(params.get('filter') || '');
  const [metalFilter, setMetalFilter] = useState<'' | BillMetal>('');

  // New bill
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [customers, setCustomers] = useState<any[]>([]);
  const [inventoryItems, setInventoryItems] = useState<any[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState('');
  const [billItems, setBillItems] = useState<any[]>([]);
  const [discount, setDiscount] = useState('');
  const [billingType, setBillingType] = useState<'sale' | 'approval'>('sale');
  const [notes, setNotes] = useState('');
  const [payments, setPayments] = useState<PaymentRow[]>([blankPayment(rules.defaultMode)]);
  const [oldGold, setOldGold] = useState<OldGoldRow[]>([]);
  const [pan, setPan] = useState('');
  const [paymentsTouched, setPaymentsTouched] = useState(false);
  // Customer credits usable against this bill: matured / running gold schemes and order advances
  const [credits, setCredits] = useState<{ schemes: any[]; orders: any[] }>({ schemes: [], orders: [] });
  const [applied, setApplied] = useState<string[]>([]);
  const [quickCustomer, setQuickCustomer] = useState<{ full_name: string; phone: string } | null>(null);

  // Row actions
  const [convertTarget, setConvertTarget] = useState<any>(null);
  const [convertPayments, setConvertPayments] = useState<PaymentRow[]>([blankPayment(rules.defaultMode)]);
  const [receiveTarget, setReceiveTarget] = useState<any>(null);
  const [receive, setReceive] = useState({ mode: rules.defaultMode, amount: '', reference: '' });
  const [cancelTarget, setCancelTarget] = useState<any>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cancelForm, setCancelForm] = useState({ reason: '', refund_mode: 'cash' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => { loadInvoices(); }, [debounced, billingFilter, metalFilter, billingVersion]);

  // Stock list in an open bill stays fresh while other counters sell
  useEffect(() => {
    if (!showCreate) return;
    inventoryAPI.list({ status: 'available', limit: 500 }).then(res => {
      setInventoryItems(res.data.items);
      const available = new Set(res.data.items.map((i: any) => i.id));
      setBillItems(prev => {
        const gone = prev.filter(l => !available.has(l.item.id));
        if (gone.length) toast.error(`${gone.map(g => g.item.item_name).join(', ')} was just sold at another counter`);
        return prev.filter(l => available.has(l.item.id));
      });
    }).catch(() => undefined);
  }, [billingVersion]);

  const loadInvoices = async () => {
    setLoading(true);
    try {
      const q: any = { limit: 200 };
      if (debounced) q.search = debounced;
      if (billingFilter === 'pending') { q.billing_type = 'approval'; q.approval_status = 'pending'; }
      else if (billingFilter === 'due' || billingFilter === 'cancelled') q.status = billingFilter;
      else if (billingFilter) q.billing_type = billingFilter;
      if (metalFilter) q.metal = metalFilter;
      const res = await billingAPI.list(q);
      setInvoices(res.data.invoices);
    } catch (err) {
      toast.error(apiError(err, 'Could not load bills.'));
      setInvoices([]);
    } finally { setLoading(false); }
  };

  const openCreateInvoice = async (preset?: { customer?: string; item?: string; apply?: string[]; code?: string }) => {
    let invRes: any;
    try {
      const [custRes, stockRes] = await Promise.all([
        customerAPI.list({ limit: 1000 }), inventoryAPI.list({ status: 'available', limit: 500 }),
      ]);
      invRes = stockRes;
      setCustomers(custRes.data.customers);
      setInventoryItems(invRes.data.items);
    } catch (err) {
      toast.error(apiError(err, 'Could not load customers and stock.'));
      return;
    }
    setBillItems([]); setDiscount(''); setSelectedCustomer(''); setBillingType('sale'); setNotes(''); setBillMetal(defaultMetal);
    setItemSearch(''); setPayments([blankPayment(rules.defaultMode)]); setOldGold([]); setPan(''); setQuickCustomer(null); setPaymentsTouched(false);
    setApplied(preset?.apply || []);
    if (preset?.customer) setSelectedCustomer(preset.customer);
    if (preset?.item) {
      try {
        const item = (await inventoryAPI.get(preset.item)).data.item;
        setBillItems([lineFromItem(item)]);
        setBillMetal(metalOfItem(item));
      } catch { toast.error('That piece is no longer available'); }
    }
    setShowCreate(true);
    if (preset?.code) scanIntoBill(preset.code, invRes.data.items, []);
  };

  // Opened from Schemes ("redeem") or Orders ("bill to customer")
  useEffect(() => {
    const customer = params.get('customer');
    if (!customer) return;
    const apply = [params.get('scheme'), params.get('order')].filter(Boolean) as string[];
    openCreateInvoice({ customer, item: params.get('item') || undefined, apply });
  }, []);

  useEffect(() => {
    if (!showCreate || billingType !== 'sale' || !selectedCustomer || (!moduleOn('schemes') && !moduleOn('orders'))) { setCredits({ schemes: [], orders: [] }); return; }
    // Each source loads on its own, so one switched-off module doesn't hide the other's credits
    const none = { data: { enrollments: [], orders: [] } } as any;
    Promise.all([
      moduleOn('schemes') ? schemesAPI.enrollments({ customer_id: selectedCustomer, status: '' }).catch(() => none) : none,
      moduleOn('orders') ? ordersAPI.list({ customer_id: selectedCustomer, status: 'open' }).catch(() => none) : none,
    ]).then(([s, o]) => setCredits({
      schemes: (s.data.enrollments || []).filter((e: any) => ['active', 'matured'].includes(e.status) && e.total_paid > 0),
      orders: (o.data.orders || []).filter((x: any) => x.advance_available > 0),
    }));
  }, [selectedCustomer, showCreate, billingType]);

  const saveQuickCustomer = async () => {
    if (!quickCustomer) return;
    const phone = normalizePhone(quickCustomer.phone);
    if (!quickCustomer.full_name.trim() || !PHONE_RE.test(phone)) { toast.error('Enter name and a valid 10-digit mobile'); return; }
    try {
      const res = await customerAPI.create({ full_name: quickCustomer.full_name, phone, state: settings.state, city: settings.city });
      const c = res.data.customer;
      setCustomers(prev => [c, ...prev]);
      setSelectedCustomer(c.id);
      setQuickCustomer(null);
      toast.success(`Added ${c.full_name}`);
    } catch (err) { toast.error(apiError(err, 'Could not add customer.')); }
  };

  const lineFromItem = (item: any) => {
    const rate = rateFor(settings.metal_rates, item.category, item.purity);
    const metal = round2(item.net_weight * (1 + (item.wastage_pct || 0) / 100) * rate);
    return { item, metal_rate: rate ? String(rate) : '', making_charge: String(makingFor(item, metal)) };
  };

  const toggleItem = (item: any) => {
    if (billItems.find(b => b.item.id === item.id)) setBillItems(billItems.filter(b => b.item.id !== item.id));
    else setBillItems([...billItems, lineFromItem(item)]);
  };

  const updateLine = (idx: number, field: 'metal_rate' | 'making_charge' | 'making_pct', value: string) => {
    setBillItems(prev => prev.map((l, i) => {
      if (i !== idx) return l;
      const next = { ...l, [field]: value };
      const metalAt = (r: number) => round2(l.item.net_weight * (1 + (l.item.wastage_pct || 0) / 100) * r);
      if (field === 'metal_rate') {
        // A making % typed at the counter stays a %, so a new rate re-prices it
        next.making_charge = l.making_pct !== undefined && l.making_pct !== ''
          ? String(round2(metalAt(Number(value) || 0) * (Number(l.making_pct) || 0) / 100))
          : String(makingFor(l.item, metalAt(Number(value) || 0)));
      }
      if (field === 'making_pct') next.making_charge = String(round2(metalAt(Number(l.metal_rate) || 0) * (Number(value) || 0) / 100));
      if (field === 'making_charge') delete next.making_pct;
      return next;
    }));
  };

  const priced = billItems.map(l => {
    const rate = Number(l.metal_rate) || 0;
    const metal = round2(l.item.net_weight * (1 + (l.item.wastage_pct || 0) / 100) * rate);
    const making = round2(Number(l.making_charge) || 0);
    const stone = round2(l.item.stone_value || 0);
    return { ...l, rate, metal, making, stone, total: round2(metal + making + stone) };
  });

  const customer = customers.find(c => c.id === selectedCustomer) || null;
  const subtotal = round2(priced.reduce((s, l) => s + l.total, 0));
  const discountNum = Math.min(Math.max(Number(discount) || 0, 0), subtotal);
  const discountPct = subtotal > 0 ? discountNum / subtotal * 100 : 0;
  const taxable = round2(subtotal - discountNum);
  const gst = splitGst(taxable, settings, customer);
  const exact = taxable + gst.total;
  const grandTotal = rules.roundTotal(exact);
  const missingRate = priced.some(l => !(l.rate > 0));

  const oldGoldValued = oldGold.map(o => {
    const rate = o.rate !== '' ? Number(o.rate) : (o.metal === 'silver' ? settings.metal_rates.silver : settings.metal_rates.gold_24k);
    const fine = Math.round((Number(o.gross_weight) || 0) * (Number(o.purity_pct) || 0) / 100 * 1000) / 1000;
    const value = Math.round(fine * (rate || 0) * (1 - (Number(o.deduction_pct) || 0) / 100));
    return { ...o, rateNum: rate || 0, fine, value };
  });
  const oldGoldValue = oldGoldValued.reduce((s, o) => s + o.value, 0);
  // Schemes are redeemed in full; advances fill whatever remains
  const appliedCredits = (() => {
    let room = Math.max(0, grandTotal - oldGoldValue);
    const out: { mode: 'scheme' | 'advance'; source_id: string; label: string; amount: number; over?: boolean }[] = [];
    for (const e of credits.schemes.filter(x => applied.includes(x.id))) {
      out.push({ mode: 'scheme', source_id: e.id, label: `${e.enrollment_no} ${e.status === 'matured' ? '(matured)' : '(pre-closure, no bonus)'}`, amount: e.redemption.value, over: e.redemption.value > room });
      room -= e.redemption.value;
    }
    for (const o of credits.orders.filter(x => applied.includes(x.id))) {
      const amt = Math.max(0, Math.min(o.advance_available, room));
      out.push({ mode: 'advance', source_id: o.id, label: `Advance on ${o.order_no}`, amount: amt });
      room -= amt;
    }
    return out;
  })();
  const creditValue = appliedCredits.reduce((s, c) => s + c.amount, 0);
  const payable = Math.max(0, grandTotal - oldGoldValue - creditValue);
  const needsPan = billingType === 'sale' && grandTotal > rules.panThreshold;

  // Until the cashier edits payments, a single row tracks the full amount payable
  useEffect(() => {
    if (paymentsTouched) return;
    setPayments(prev => [{ mode: prev[0]?.mode || 'cash', amount: payable > 0 ? String(payable) : '', reference: prev[0]?.reference || '' }]);
  }, [payable, paymentsTouched]);
  const editPayments = (rows: PaymentRow[]) => { setPaymentsTouched(rows.length > 1 || rows[0]?.amount !== String(payable)); setPayments(rows); };
  const customerHasId = customer && (customer.pan_number || customer.aadhar_number);
  const creditBlocked = !customer ? 'select a customer to allow credit' : settings.allow_credit_sales === false ? 'credit sales are off in Settings' : '';

  const filteredStock = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    const ofMetal = separateMetals ? inventoryItems.filter(i => metalOfItem(i) === billMetal) : inventoryItems;
    if (!q) return ofMetal;
    return ofMetal.filter(i => [i.item_code, i.item_name, i.huid, i.sub_category, i.barcode].some(v => String(v || '').toLowerCase().includes(q)));
  }, [inventoryItems, itemSearch, separateMetals, billMetal]);

  /**
   * Add a scanned / typed code (barcode, item code, HUID or tag number) to the bill.
   * Anything that can't be billed says why, with a distinct sound, so the counter notices.
   */
  const scanIntoBill = async (raw: string, stock = inventoryItems, inBill = billItems) => {
    const code = raw.trim();
    if (!code) return;
    const up = code.toUpperCase();
    const same = (v: any) => String(v || '').toUpperCase() === up;
    const add = (item: any) => {
      if (inBill.some(b => b.item.id === item.id)) { scanSound('warn'); toast(`${item.item_name} is already in this bill`, { icon: '⚠️', id: 'scan' }); return; }
      const metal = metalOfItem(item);
      if (separateMetals && metal !== billMetal) {
        if (inBill.length === 0) {
          setBillMetal(metal); // empty bill: follow the first piece scanned
          toast(`Switched to a ${metal} bill`, { icon: metal === 'silver' ? '⚪' : '🟡' });
        } else {
          scanSound('error');
          toast.error(`${item.item_name} is ${metal} — this is a ${billMetal} bill. Finish this bill, then bill the ${metal} piece on a ${metal} bill.`, { id: 'scan', duration: 6000 });
          return;
        }
      }
      setBillItems(prev => (prev.some(b => b.item.id === item.id) ? prev : [...prev, lineFromItem(item)]));
      scanSound('ok');
      toast.success(`Added ${item.item_name} · ${Number(item.net_weight).toFixed(3)} g`, { id: 'scan' });
    };
    const local = stock.find(i => same(i.item_code) || same(i.barcode) || same(i.huid));
    if (local) { add(local); return; }
    try {
      const { item, state, detail } = (await inventoryAPI.lookup(code)).data;
      if (state === 'available') {
        setInventoryItems(prev => (prev.some(i => i.id === item.id) ? prev : [item, ...prev]));
        add(item);
      } else {
        scanSound('error');
        toast.error(`${item.item_name} (${item.item_code}) can't be billed — ${detail}${state === 'on_approval' ? '. Convert the approval note instead.' : '.'}`, { id: 'scan', duration: 6000 });
      }
    } catch (err: any) {
      scanSound('error');
      toast.error(err?.response?.status === 404 ? `No piece found for “${code}”. Check the tag.` : apiError(err, 'Could not look up that code.'), { id: 'scan' });
    }
  };

  // The search box: an exact code adds that piece; a name that matches one piece adds it
  const onItemSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = itemSearch.trim();
    if (!text) return;
    setItemSearch('');
    const up = text.toUpperCase();
    const exact = inventoryItems.some(i => [i.item_code, i.barcode, i.huid].some(v => String(v || '').toUpperCase() === up));
    if (!exact && filteredStock.length === 1) { scanIntoBill(filteredStock[0].item_code); return; }
    scanIntoBill(text);
  };

  // A USB / Bluetooth scanner works anywhere on this page: it adds to the open bill, or starts one
  const otherModalOpen = Boolean(receiveTarget || cancelTarget || convertTarget || quickCustomer || cameraOpen);
  useBarcodeScanner(code => {
    if (showCreate) scanIntoBill(code);
    else openCreateInvoice({ code });
  }, !otherModalOpen);

  const handleCreateInvoice = async () => {
    if (billingType === 'approval' && !selectedCustomer) { toast.error('Choose the customer taking the items on approval'); return; }
    if (missingRate) { toast.error("Enter today's rate for every item"); return; }
    if (billingType === 'sale') {
      if (discountPct > discountLimit + 1e-9) { toast.error(`Discount ${discountPct.toFixed(2)}% is above your ${discountLimit}% limit`); return; }
      if (oldGoldValue > grandTotal) { toast.error('Old gold value is more than the bill'); return; }
      if (needsPan && !customer) { toast.error('Bills above ₹2 lakh need a registered customer (PAN rule)'); return; }
      if (needsPan && !customerHasId && !PAN_RE.test(pan.toUpperCase())) { toast.error("Enter the customer's PAN (required above ₹2 lakh)"); return; }
      if (cashTotal(payments) >= rules.cashLimit) { toast.error(`Cash of ${formatINR(rules.cashLimit, 0)} or more is not allowed — take the rest by UPI/card/bank`); return; }
      if (!selectedCustomer && rules.walkInLimit > 0 && grandTotal > rules.walkInLimit) { toast.error(`Bills above ${formatINR(rules.walkInLimit, 0)} need the customer's details — select or add the customer`); return; }
      const remaining = payable - paymentsTotal(payments);
      if (remaining < -0.009) { toast.error('Payments are more than the amount payable'); return; }
      if (remaining > 0.009 && creditBlocked) { toast.error(`Collect ${formatINR(remaining)} more, or ${creditBlocked}`); return; }
    }
    setCreating(true);
    try {
      const body: any = {
        customer_id: selectedCustomer || null,
        items: priced.map(l => ({ inventory_id: l.item.id, metal_rate: l.rate, making_charge: l.making })),
        discount: discountNum,
        billing_type: billingType,
        ...(separateMetals ? { bill_metal: billMetal } : {}),
        notes,
      };
      if (billingType === 'sale') {
        if (appliedCredits.some(c => c.over)) { toast.error('The scheme value is more than this bill — add more items or redeem it later'); setCreating(false); return; }
        body.payments = [
          ...payments.filter(p => Number(p.amount) > 0).map(p => ({ mode: p.mode, amount: Number(p.amount), reference: p.reference })),
          ...appliedCredits.filter(c => c.amount > 0).map(c => ({ mode: c.mode, source_id: c.source_id, amount: c.amount })),
        ];
        body.old_gold = oldGoldValued.filter(o => Number(o.gross_weight) > 0).map(o => ({
          metal: o.metal, description: o.description, gross_weight: Number(o.gross_weight), purity_pct: Number(o.purity_pct),
          deduction_pct: Number(o.deduction_pct) || 0, rate: o.rate === '' ? undefined : Number(o.rate),
        }));
        if (pan) body.customer_pan = pan.toUpperCase();
      }
      const res = await billingAPI.create(body);
      setShowCreate(false);
      const inv = res.data.invoice;
      toast.success(`${billingType === 'sale' ? 'Invoice' : 'Approval note'} ${inv.invoice_number} created${inv.balance_due > 0 ? ` · ${formatINR(inv.balance_due)} due` : ''}`);
      (res.data.warnings || []).forEach((w: string) => toast(w, { icon: '⚠️', duration: 6000 }));
      navigate(`/invoice/${inv.id}`);
    } catch (err) {
      toast.error(apiError(err, 'Could not create the bill.'));
    } finally {
      setCreating(false);
    }
  };

  const handleConvert = async () => {
    setBusy(true);
    try {
      const res = await billingAPI.convert(convertTarget.id, {
        payments: convertPayments.filter(p => Number(p.amount) > 0).map(p => ({ mode: p.mode, amount: Number(p.amount), reference: p.reference })),
      });
      toast.success(`Converted to invoice ${res.data.invoice.invoice_number}`);
      setConvertTarget(null);
      loadInvoices();
    } catch (err) { toast.error(apiError(err, 'Could not convert the approval.')); } finally { setBusy(false); }
  };

  const handleReceive = async () => {
    setBusy(true);
    try {
      const res = await billingAPI.receivePayment(receiveTarget.id, { mode: receive.mode, amount: Number(receive.amount), reference: receive.reference });
      toast.success(`Receipt ${res.data.receipt_no} · ${formatINR(Number(receive.amount))} received`);
      setReceiveTarget(null);
      loadInvoices();
    } catch (err) { toast.error(apiError(err, 'Could not record the payment.')); } finally { setBusy(false); }
  };

  const handleCancel = async () => {
    if (!cancelForm.reason.trim()) { toast.error('Enter the reason'); return; }
    setBusy(true);
    try {
      const res = await billingAPI.cancel(cancelTarget.id, cancelForm);
      toast.success(`Cancelled · credit note ${res.data.credit_note_number}`);
      setCancelTarget(null);
      loadInvoices();
    } catch (err) { toast.error(apiError(err, 'Could not cancel the invoice.')); } finally { setBusy(false); }
  };

  const handleReturn = async (inv: any) => {
    if (!confirm(`Mark all items on ${inv.invoice_number} as returned to stock?`)) return;
    try {
      await billingAPI.returnApproval(inv.id);
      toast.success('Items returned to stock');
      loadInvoices();
    } catch (err) { toast.error(apiError(err, 'Could not return the approval.')); }
  };

  const statusBadge = (inv: any) => {
    if (inv.status === 'cancelled') return <span className="badge badge-error">cancelled</span>;
    if (inv.billing_type === 'approval') {
      const cls = inv.approval_status === 'pending' ? 'badge-warning' : inv.approval_status === 'returned' ? 'badge-info' : 'badge-success';
      return <span className={`badge ${cls}`}>{inv.approval_status}</span>;
    }
    if (inv.balance_due > 0) return <span className="badge badge-warning">{formatINR(inv.balance_due, 0)} due</span>;
    return <span className="badge badge-success">paid</span>;
  };

  const setOld = (i: number, patch: Partial<OldGoldRow>) => setOldGold(prev => prev.map((o, idx) => (idx === i ? { ...o, ...patch } : o)));

  return (
    <>
      <Topbar title="Billing" />
      <div className="page-container">
        <div className="filter-bar">
          <div style={{ position: 'relative' }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
            <input className="form-input" placeholder="Invoice no., customer, phone, HUID…" style={{ paddingLeft: 32, width: 280 }} value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          {[['', 'All'], ['sale', 'Sale invoices'], ['approval', 'Approval notes'], ['pending', 'Pending approvals'], ['due', 'Payment due'], ['cancelled', 'Cancelled']].map(([id, label]) => (
            <button key={id} className={`filter-chip ${billingFilter === id ? 'active' : ''}`} onClick={() => setBillingFilter(id)}>{label}</button>
          ))}
          {sellsGold && sellsSilver && (
            <select className="form-select" style={{ width: 'auto', padding: '6px 32px 6px 12px' }} value={metalFilter} onChange={e => setMetalFilter(e.target.value as any)} aria-label="Gold or silver bills">
              <option value="">Gold & silver</option><option value="gold">Gold bills</option><option value="silver">Silver bills</option>
            </select>
          )}
          <div style={{ flex: 1 }} />
          <span className="scan-hint" title="USB / Bluetooth barcode scanners work anywhere on this page"><ScanLine size={14} /> Scan a tag to start a bill</span>
          <button className="btn btn-primary" onClick={() => openCreateInvoice()}><Plus size={16} /> New bill</button>
        </div>

        <div className="data-table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Number</th><th>Date</th><th>Customer</th><th>Type</th><th style={{ textAlign: 'right' }}>Taxable</th>
                <th style={{ textAlign: 'right' }}>GST</th><th style={{ textAlign: 'right' }}>Total</th><th>Paid by</th><th>Status</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? Array.from({ length: 3 }).map((_, i) => (
                <tr key={i}><td colSpan={10}><div className="skeleton" style={{ height: 20, margin: '4px 0' }} /></td></tr>
              )) : invoices.length === 0 ? (
                <tr><td colSpan={10}>
                  <div className="empty-state"><Receipt className="empty-icon" /><h3>No bills here</h3><p>Create a sale invoice or approval note</p></div>
                </td></tr>
              ) : invoices.map(inv => (
                <tr key={inv.id} style={inv.status === 'cancelled' ? { opacity: 0.55 } : undefined}>
                  <td style={{ fontWeight: 600, color: 'var(--text-gold)', fontFamily: 'monospace' }}>{inv.invoice_number}{sellsGold && sellsSilver && <span className={`bill-metal ${billMetalOfInvoice(inv)}`}>{BILL_METAL_LABEL[billMetalOfInvoice(inv)]}</span>}</td>
                  <td>{new Date(inv.invoice_date).toLocaleDateString('en-IN')}</td>
                  <td>
                    <div style={{ fontWeight: 500 }}>{inv.customer_name || 'Walk-in'}</div>
                    {inv.customer_phone && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{inv.customer_phone}</div>}
                  </td>
                  <td><span className={`badge ${inv.billing_type === 'approval' ? 'badge-warning' : 'badge-success'}`}>{inv.billing_type === 'approval' ? 'Approval' : 'Sale'}</span></td>
                  <td style={{ textAlign: 'right' }}>{formatINR(inv.taxable_amount)}</td>
                  <td style={{ textAlign: 'right' }}>
                    {formatINR(inv.total_tax)}
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{inv.igst_amount > 0 ? 'IGST' : 'CGST+SGST'}</div>
                  </td>
                  <td style={{ fontWeight: 700, textAlign: 'right' }}>{formatINR(inv.grand_total)}</td>
                  <td style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {inv.billing_type === 'sale'
                      ? [...(inv.payments || []).map((p: any) => p.mode.replace('_', ' ')), ...(inv.old_gold_value ? ['old gold'] : [])].filter((v, i, a) => a.indexOf(v) === i).join(' + ') || '—'
                      : '—'}
                  </td>
                  <td>{statusBadge(inv)}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="btn btn-ghost btn-sm btn-icon" onClick={() => navigate(`/invoice/${inv.id}`)} title="View / print">
                        {inv.billing_type === 'sale' ? <Printer size={14} /> : <Eye size={14} />}
                      </button>
                      {inv.billing_type === 'sale' && inv.status !== 'cancelled' && inv.balance_due > 0 && (
                        <button className="btn btn-ghost btn-sm btn-icon" title="Receive payment" style={{ color: 'var(--success)' }}
                          onClick={() => { setReceiveTarget(inv); setReceive({ mode: rules.modes.some(m => m.id === 'upi') ? 'upi' : rules.defaultMode, amount: String(inv.balance_due), reference: '' }); }}>
                          <IndianRupee size={14} />
                        </button>
                      )}
                      {inv.billing_type === 'approval' && inv.approval_status === 'pending' && (
                        <>
                          <button className="btn btn-ghost btn-sm btn-icon" title="Convert to sale" style={{ color: 'var(--success)' }}
                            onClick={() => { setConvertTarget(inv); setConvertPayments([{ mode: rules.modes.some(m => m.id === 'upi') ? 'upi' : rules.defaultMode, amount: String(inv.grand_total), reference: '' }]); }}>
                            <ArrowRightLeft size={14} />
                          </button>
                          <button className="btn btn-ghost btn-sm btn-icon" onClick={() => handleReturn(inv)} title="Items returned" style={{ color: 'var(--error)' }}><RotateCcw size={14} /></button>
                        </>
                      )}
                      {can('invoice_cancel') && inv.billing_type === 'sale' && inv.status !== 'cancelled' && (
                        <button className="btn btn-ghost btn-sm btn-icon" title="Cancel invoice (credit note)" style={{ color: 'var(--error)' }}
                          onClick={() => { setCancelTarget(inv); setCancelForm({ reason: '', refund_mode: 'cash' }); }}>
                          <Ban size={14} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {cameraOpen && <CameraScanner continuous title="Scan tags into the bill" onScan={code => scanIntoBill(code)} onClose={() => setCameraOpen(false)} />}

        {/* Receive payment */}
        {receiveTarget && createPortal(
          <div className="modal-overlay" onClick={() => setReceiveTarget(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 460 }}>
              <div className="modal-header"><h2>Receive payment</h2><button className="btn btn-ghost btn-icon" onClick={() => setReceiveTarget(null)}>✕</button></div>
              <div className="modal-body">
                <p style={{ marginBottom: 16, color: 'var(--text-secondary)' }}>
                  {receiveTarget.invoice_number} · {receiveTarget.customer_name} · due <strong>{formatINR(receiveTarget.balance_due)}</strong>
                </p>
                <div className="form-row form-grid-2">
                  <div className="form-group">
                    <label className="form-label">Mode</label>
                    <select className="form-select" value={receive.mode} onChange={e => setReceive({ ...receive, mode: e.target.value })}>
                      {rules.modes.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Amount</label>
                    <input className="form-input" type="number" min={0} value={receive.amount} onChange={e => setReceive({ ...receive, amount: e.target.value })} />
                  </div>
                </div>
                {receive.mode === 'upi' && Number(receive.amount) > 0 && (
                  <div style={{ marginBottom: 12 }}><UpiQrButton amount={Number(receive.amount)} note={`Bill ${receiveTarget.invoice_number}`} /></div>
                )}
                {receive.mode !== 'cash' && (
                  <div className="form-group"><label className="form-label">Reference</label>
                    <input className="form-input" value={receive.reference} onChange={e => setReceive({ ...receive, reference: e.target.value })} placeholder="UPI / cheque / txn no." />
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setReceiveTarget(null)}>Cancel</button>
                <button className="btn btn-primary" disabled={busy || !(Number(receive.amount) > 0)} onClick={handleReceive}><IndianRupee size={16} /> Record receipt</button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {/* Cancel invoice */}
        {cancelTarget && createPortal(
          <div className="modal-overlay" onClick={() => setCancelTarget(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 480 }}>
              <div className="modal-header"><h2>Cancel invoice</h2><button className="btn btn-ghost btn-icon" onClick={() => setCancelTarget(null)}>✕</button></div>
              <div className="modal-body">
                <div className="alert-banner warning" style={{ marginBottom: 16 }}>
                  {cancelTarget.invoice_number} ({formatINR(cancelTarget.grand_total)}) will be reversed with a credit note, the items go back into stock
                  and {formatINR((cancelTarget.amount_paid || 0) + (cancelTarget.old_gold_value || 0))} is refunded.
                </div>
                <div className="form-group"><label className="form-label">Reason *</label>
                  <input className="form-input" value={cancelForm.reason} onChange={e => setCancelForm({ ...cancelForm, reason: e.target.value })} placeholder="e.g. Customer returned the piece" autoFocus />
                </div>
                <div className="form-group"><label className="form-label">Refund by</label>
                  <select className="form-select" value={cancelForm.refund_mode} onChange={e => setCancelForm({ ...cancelForm, refund_mode: e.target.value })}>
                    {PAYMENT_MODES.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
                  </select>
                </div>
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setCancelTarget(null)}>Keep invoice</button>
                <button className="btn btn-danger" disabled={busy} onClick={handleCancel}><Ban size={16} /> Cancel & issue credit note</button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {/* Convert approval → sale */}
        {convertTarget && createPortal(
          <div className="modal-overlay" onClick={() => setConvertTarget(null)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
              <div className="modal-header"><h2>Convert to sale</h2><button className="btn btn-ghost btn-icon" onClick={() => setConvertTarget(null)}>✕</button></div>
              <div className="modal-body">
                <p style={{ marginBottom: 16, color: 'var(--text-secondary)' }}>
                  {convertTarget.invoice_number} · {convertTarget.customer_name} · <strong>{formatINR(convertTarget.grand_total)}</strong>
                </p>
                <label className="form-label">Payment received</label>
                <PaymentsEditor rows={convertPayments} onChange={setConvertPayments} payable={convertTarget.grand_total}
                  allowCredit={settings.allow_credit_sales !== false} creditBlockedReason="credit sales are off in Settings" />
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setConvertTarget(null)}>Cancel</button>
                <button className="btn btn-primary" disabled={busy} onClick={handleConvert}><FileCheck size={16} /> Create tax invoice</button>
              </div>
            </div>
          </div>,
          document.body
        )}

        {/* Create bill */}
        {showCreate && createPortal(
          <div className="modal-overlay" onClick={() => setShowCreate(false)}>
            <div className="modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 1060, width: '96%', maxHeight: '94vh', display: 'flex', flexDirection: 'column' }}>
              <div className="modal-header">
                <h2>New {separateMetals ? `${billMetal} ` : ''}{billingType === 'approval' ? 'approval note' : 'sale invoice'}</h2>
                <button className="btn btn-ghost btn-icon" onClick={() => setShowCreate(false)}>✕</button>
              </div>
              <div className="modal-body" style={{ overflowY: 'auto' }}>
                <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button className={`btn ${billingType === 'sale' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setBillingType('sale')}>Sale invoice (GST)</button>
                  <button className={`btn ${billingType === 'approval' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setBillingType('approval')}>Approval note</button>
                  {separateMetals && (
                    <div className="metal-switch" role="radiogroup" aria-label="Bill for" style={{ marginLeft: 'auto' }} title={billItems.length ? 'Remove the pieces to switch' : undefined}>
                      {(['gold', 'silver'] as const).map(m => (
                        <button key={m} type="button" role="radio" aria-checked={billMetal === m} className={`${m} ${billMetal === m ? 'active' : ''}`}
                          disabled={billItems.length > 0 && billMetal !== m} onClick={() => setBillMetal(m)}>
                          <span className={`dot ${m}`} style={{ width: 8, height: 8, borderRadius: '50%', background: m === 'gold' ? '#F4BA26' : '#E2E2E8' }} />
                          {m === 'gold' ? 'Gold bill' : 'Silver bill'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {separateMetals && (
                  <div className="field-hint" style={{ marginTop: -8, marginBottom: 12 }}>
                    {billMetal === 'gold' ? 'Gold, diamond & platinum pieces' : 'Silver pieces'} · numbered in the {billMetal} series. Scanning a {billMetal === 'gold' ? 'silver' : 'gold'} piece into an empty bill switches it.
                  </div>
                )}
                {billingType === 'approval' && (
                  <div className="alert-banner info" style={{ marginBottom: 16 }}>
                    Items go home with the customer for approval and are held from sale until converted to an invoice or returned.
                  </div>
                )}

                <div className="form-group">
                  <label className="form-label">Customer{billingType === 'approval' ? ' *' : ''}</label>
                  {quickCustomer ? (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input className="form-input" placeholder="Full name" value={quickCustomer.full_name} onChange={e => setQuickCustomer({ ...quickCustomer, full_name: e.target.value })} autoFocus />
                      <input className="form-input" placeholder="Mobile" value={quickCustomer.phone} onChange={e => setQuickCustomer({ ...quickCustomer, phone: e.target.value })} style={{ maxWidth: 180 }} />
                      <button className="btn btn-primary btn-sm" onClick={saveQuickCustomer}>Save</button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setQuickCustomer(null)}>Cancel</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <select className="form-select" value={selectedCustomer} onChange={e => { setSelectedCustomer(e.target.value); setPan(''); }}>
                        <option value="">{billingType === 'approval' ? 'Select customer…' : 'Walk-in customer'}</option>
                        {customers.map(c => <option key={c.id} value={c.id}>{c.full_name} · {c.phone} ({c.customer_code}){c.balance_due > 0 ? ` · ₹${c.balance_due.toLocaleString('en-IN')} due` : ''}</option>)}
                      </select>
                      <button className="btn btn-secondary btn-sm" style={{ whiteSpace: 'nowrap' }} onClick={() => setQuickCustomer({ full_name: '', phone: '' })}><UserPlus size={14} /> New</button>
                    </div>
                  )}
                  {customer && gst.inter && <div className="field-hint">Inter-state supply to {customer.state || 'another state'} — IGST applies</div>}
                  {customer?.balance_due > 0 && <div className="field-hint" style={{ color: 'var(--warning)' }}>Already owes {formatINR(customer.balance_due)} on earlier bills</div>}
                </div>

                <div className="form-group">
                  <label className="form-label">Add items — scan a tag anywhere, or search ({inventoryItems.length} available)</label>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <input className="form-input" data-scan-input placeholder="Scan / type item code, HUID, tag no. or name, then Enter" value={itemSearch} onChange={e => setItemSearch(e.target.value)} onKeyDown={onItemSearchKey} autoFocus />
                    <button type="button" className="btn btn-secondary" title="Scan with camera" onClick={() => setCameraOpen(true)}><ScanLine size={16} /></button>
                  </div>
                  <div className="stock-picker">
                    {filteredStock.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem', padding: 8 }}>No available items match.</div>}
                    {filteredStock.map(item => {
                      const selected = billItems.some(b => b.item.id === item.id);
                      return (
                        <button key={item.id} className={`btn btn-sm ${selected ? 'btn-primary' : 'btn-secondary'}`} onClick={() => toggleItem(item)}>
                          {item.item_code} — {item.item_name} · {Number(item.net_weight).toFixed(2)}g {item.purity}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {priced.length > 0 && (
                  <div className="data-table-container" style={{ marginTop: 8, marginBottom: 16, overflowX: 'auto' }}>
                    <table className="data-table" style={{ minWidth: 880 }}>
                      <thead>
                        <tr><th>Item</th><th>Purity</th><th>Net wt</th><th>Rate ₹/g</th><th style={{ textAlign: 'right' }}>Metal</th><th>Making ₹ / %</th><th style={{ textAlign: 'right' }}>Stone</th><th style={{ textAlign: 'right' }}>Amount</th><th></th></tr>
                      </thead>
                      <tbody>
                        {priced.map((l, idx) => (
                          <tr key={l.item.id}>
                            <td>
                              <div style={{ fontWeight: 500 }}>{l.item.item_name}</div>
                              <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                                {l.item.item_code}{l.item.huid ? ` · HUID ${l.item.huid}` : ' · no HUID'}
                              </div>
                            </td>
                            <td>{l.item.purity}</td>
                            <td>{Number(l.item.net_weight).toFixed(3)}g{l.item.wastage_pct ? <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>+{l.item.wastage_pct}% VA</div> : null}</td>
                            <td><input type="number" className="form-input" style={{ width: 100, padding: '4px 8px', borderColor: l.rate > 0 ? undefined : 'var(--error)' }} value={l.metal_rate} onChange={e => updateLine(idx, 'metal_rate', e.target.value)} /></td>
                            <td style={{ textAlign: 'right' }}>{formatINR(l.metal)}</td>
                            <td>
                              <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                <input type="number" className="form-input" aria-label="Making charge in rupees" style={{ width: 92, padding: '4px 8px' }} value={l.making_charge} onChange={e => updateLine(idx, 'making_charge', e.target.value)} />
                                <input type="number" className="form-input" aria-label="Making charge as % of metal value" style={{ width: 64, padding: '4px 6px' }} step="0.1" min={0}
                                  value={l.making_pct !== undefined ? l.making_pct : (l.metal > 0 ? String(round2(l.making / l.metal * 100)) : '')}
                                  onChange={e => updateLine(idx, 'making_pct', e.target.value)} />
                                <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>%</span>
                              </div>
                            </td>
                            <td style={{ textAlign: 'right' }}>{l.stone ? formatINR(l.stone) : '—'}</td>
                            <td style={{ textAlign: 'right', fontWeight: 700, color: 'var(--text-gold)' }}>{formatINR(l.total)}</td>
                            <td><button className="btn btn-ghost btn-sm btn-icon" onClick={() => setBillItems(billItems.filter((_, i) => i !== idx))}><X size={14} /></button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {priced.length > 0 && billingType === 'sale' && (
                  <div className="bill-section">
                    <div className="bill-section-head">
                      <h4><Coins size={15} /> Old gold / silver exchange</h4>
                      <button className="btn btn-ghost btn-sm" onClick={() => setOldGold([...oldGold, { metal: 'gold', description: '', gross_weight: '', purity_pct: String(rules.oldGoldPurity), deduction_pct: String(rules.oldGoldDeduction), rate: '' }])}><Plus size={14} /> Add old metal</button>
                    </div>
                    {oldGoldValued.map((o, i) => (
                      <div key={i} className="old-gold-row">
                        <select className="form-select" value={o.metal} onChange={e => setOld(i, { metal: e.target.value, purity_pct: e.target.value === 'silver' ? '92.5' : '91.6' })}>
                          <option value="gold">Gold</option><option value="silver">Silver</option>
                        </select>
                        <input className="form-input" placeholder="Description" value={o.description} onChange={e => setOld(i, { description: e.target.value })} />
                        <input className="form-input" type="number" placeholder="Gross g" value={o.gross_weight} onChange={e => setOld(i, { gross_weight: e.target.value })} />
                        <div className="purity-input">
                          <input className="form-input" type="number" placeholder="Touch %" value={o.purity_pct} onChange={e => setOld(i, { purity_pct: e.target.value })} />
                          <div className="purity-presets">
                            {PURITY_PRESETS[o.metal].map(p => <button type="button" key={p.label} className={Number(o.purity_pct) === p.pct ? 'on' : ''} onClick={() => setOld(i, { purity_pct: String(p.pct) })}>{p.label}</button>)}
                          </div>
                        </div>
                        <input className="form-input" type="number" placeholder="Less %" title="Melting / testing deduction %" value={o.deduction_pct} onChange={e => setOld(i, { deduction_pct: e.target.value })} />
                        <div className="old-gold-value">
                          <strong>{formatINR(o.value, 0)}</strong>
                          <small>{o.fine}g fine × {formatINR(o.rateNum, 0)}</small>
                        </div>
                        <button className="btn btn-ghost btn-sm btn-icon" onClick={() => setOldGold(oldGold.filter((_, idx) => idx !== i))}><X size={14} /></button>
                      </div>
                    ))}
                  </div>
                )}

                {priced.length > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap', marginTop: 16 }}>
                    <div style={{ flex: 1, minWidth: 280 }}>
                      {billingType === 'sale' && (
                        <>
                          {(credits.schemes.length > 0 || credits.orders.length > 0) && (
                            <div className="credits-box">
                              <label className="form-label">Customer's schemes & advances</label>
                              {credits.schemes.map(e => (
                                <label key={e.id} className="check-row">
                                  <input type="checkbox" checked={applied.includes(e.id)} onChange={ev => setApplied(ev.target.checked ? [...applied, e.id] : applied.filter(x => x !== e.id))} />
                                  🪙 {e.plan_name} {e.enrollment_no} — {formatINR(e.redemption.value, 0)}
                                  <small style={{ color: e.status === 'matured' ? 'var(--success)' : 'var(--warning)' }}>
                                    {e.status === 'matured' ? `matured${e.redemption.bonus ? `, incl. ${formatINR(e.redemption.bonus, 0)} bonus` : ''}` : `${e.installments_paid}/${e.duration_months} paid — pre-closure, no bonus`}
                                  </small>
                                </label>
                              ))}
                              {credits.orders.map(o => (
                                <label key={o.id} className="check-row">
                                  <input type="checkbox" checked={applied.includes(o.id)} onChange={ev => setApplied(ev.target.checked ? [...applied, o.id] : applied.filter(x => x !== o.id))} />
                                  🛠️ Advance on {o.order_no} ({o.item_description}) — {formatINR(o.advance_available, 0)}
                                </label>
                              ))}
                              {appliedCredits.some(c => c.over) && <div className="field-error">Scheme value is more than the bill.</div>}
                            </div>
                          )}
                          <label className="form-label">Payment</label>
                          <PaymentsEditor rows={payments} onChange={editPayments} payable={payable} allowCredit={!creditBlocked} creditBlockedReason={creditBlocked} />
                          {needsPan && (
                            <div className="form-group" style={{ marginTop: 12 }}>
                              <label className="form-label">Customer PAN {customerHasId ? '(on file)' : '*'} <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— required above ₹2 lakh (Rule 114B)</span></label>
                              <input className="form-input" value={pan || customer?.pan_number || ''} onChange={e => setPan(e.target.value.toUpperCase())} maxLength={10} placeholder="ABCDE1234F" style={{ fontFamily: 'monospace', maxWidth: 220 }} />
                            </div>
                          )}
                        </>
                      )}
                      <div className="form-group" style={{ marginTop: 12 }}>
                        <label className="form-label">Notes (printed on the bill)</label>
                        <textarea className="form-textarea" rows={2} value={notes} onChange={e => setNotes(e.target.value)} maxLength={500} />
                      </div>
                    </div>
                    <div className="bill-summary">
                      <div><span>Subtotal</span><span>{formatINR(subtotal)}</span></div>
                      <div style={{ alignItems: 'center' }}>
                        <span>Discount {!isOwner && <small style={{ color: discountPct > discountLimit ? 'var(--error)' : 'var(--text-muted)' }}>(max {discountLimit}%)</small>}</span>
                        <input className="form-input" type="number" min={0} style={{ width: 120, padding: '4px 8px', textAlign: 'right', borderColor: discountPct > discountLimit ? 'var(--error)' : undefined }} value={discount} onChange={e => setDiscount(e.target.value)} placeholder="0" />
                      </div>
                      <div><span>Taxable value</span><span>{formatINR(taxable)}</span></div>
                      {gst.inter ? (
                        <div><span>IGST ({gst.rate}%)</span><span>{formatINR(gst.igst)}</span></div>
                      ) : (
                        <>
                          <div><span>CGST ({gst.rate / 2}%)</span><span>{formatINR(gst.cgst)}</span></div>
                          <div><span>SGST ({gst.rate / 2}%)</span><span>{formatINR(gst.sgst)}</span></div>
                        </>
                      )}
                      <div><span>Round off</span><span>{(grandTotal - exact).toFixed(2)}</span></div>
                      <div className="grand"><span>Invoice total</span><span>{formatINR(grandTotal)}</span></div>
                      {oldGoldValue > 0 && <div style={{ color: 'var(--success)' }}><span>Less: old gold</span><span>- {formatINR(oldGoldValue)}</span></div>}
                      {appliedCredits.map(c => <div key={c.source_id} style={{ color: 'var(--success)' }}><span>Less: {c.mode === 'scheme' ? 'scheme' : 'advance'}</span><span>- {formatINR(c.amount)}</span></div>)}
                      {(oldGoldValue > 0 || creditValue > 0) && <div className="grand"><span>Net payable</span><span>{formatINR(payable)}</span></div>}
                    </div>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn btn-secondary" onClick={() => setShowCreate(false)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleCreateInvoice} disabled={billItems.length === 0 || creating}>
                  <Receipt size={16} /> {creating ? 'Saving…' : billingType === 'approval' ? 'Create approval note' : `Generate invoice · ${formatINR(grandTotal, 0)}`}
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
