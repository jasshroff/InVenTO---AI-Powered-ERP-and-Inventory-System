/** Shared by the invoice print, the invoice designer preview and tag printing. */

// HSN: 7113 jewellery, 7114 goldsmiths' wares (idols/articles), 7118 coins — all 3% GST
export const hsnFor = (sub?: string, types?: { id: string; name: string; hsn: string }[], frozen?: string) => {
  if (frozen) return frozen;   // HSN saved on the bill when it was made — never changes afterwards
  const s = (sub || '').toLowerCase();
  const t = types?.find(x => x.id === s || x.name.toLowerCase() === s);
  if (t?.hsn) return t.hsn;
  return s.includes('coin') ? '7118' : s.includes('idol') || s.includes('article') ? '7114' : '7113';
};
export const MODE_LABEL: Record<string, string> = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', cheque: 'Cheque', scheme: 'Gold scheme', advance: 'Order advance' };

export const numberToWords = (num: number): string => {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const convert = (n: number): string => {
    if (n < 20) return ones[n];
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
    if (n < 1000) return ones[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' and ' + convert(n % 100) : '');
    if (n < 100000) return convert(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + convert(n % 1000) : '');
    if (n < 10000000) return convert(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 ? ' ' + convert(n % 100000) : '');
    return convert(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 ? ' ' + convert(n % 10000000) : '');
  };
  const rupees = Math.floor(Math.abs(num));
  const paise = Math.round((Math.abs(num) - rupees) * 100);
  return (rupees === 0 ? 'Zero' : convert(rupees)) + ' Rupees' + (paise ? ` and ${convert(paise)} Paise` : '') + ' Only';
};

export const COLUMN_LABELS: Record<string, string> = {
  type: 'Type', item_code: 'Code', hsn: 'HSN', huid: 'HUID', purity: 'Metal / purity', gross_wt: 'Gross wt (g)', stone_wt: 'Dia/Stn (ct)',
  net_wt: 'Net wt (g)', pcs: 'Pcs', va: 'VA %', rate: 'Rate/g', metal_value: 'Value', making: 'Making charges', stone: 'Dia/Stn value',
};

/** One-letter item type printed on the bill: G gold, S silver, D diamond, P platinum. */
export const typeCode = (category?: string) => ({ gold: 'G', silver: 'S', diamond: 'D', platinum: 'P' } as Record<string, string>)[category || ''] || '';

/** How the bill was paid, for the "Cash / UPI / Cheque / Credit / Advance" marks on the invoice. */
export const paymentKinds = (inv: any): string[] => {
  const kinds = new Set<string>();
  for (const p of inv.payments || []) {
    if (p.mode === 'cash') kinds.add('Cash');
    else if (p.mode === 'cheque') kinds.add('Cheque');
    else if (p.mode === 'advance' || p.mode === 'scheme') kinds.add('Advance');
    else kinds.add('UPI / Card');
  }
  if ((inv.balance_due || 0) > 0 && inv.status !== 'cancelled') kinds.add('Credit');
  return [...kinds];
};

/** Sample bill used by the invoice designer preview. */
export const SAMPLE_INVOICE = {
  invoice_number: 'SGVJ/2026-27/0042', billing_type: 'sale', bill_metal: 'gold', status: 'active', invoice_date: new Date().toISOString(),
  customer_name: 'Priya Sharma', customer_address: '12, MG Road', customer_city: 'Burhanpur', customer_state: 'Madhya Pradesh',
  customer_pincode: '450331', customer_phone: '9876543210', customer_gst: '', customer_pan: 'ABCPS1234K', place_of_supply: '',
  created_by_name: 'Sonu', notes: 'Bangles to be resized in 2 weeks.',
  items: [
    { item_name: 'Gold bangle pair', category: 'gold', item_code: 'SGGO000123', sub_category: 'bangle', huid: 'AB12CD', purity: '22K', gross_weight: 24.35, stone_weight: 0, net_weight: 24.35, wastage_pct: 8, metal_rate: 7000, metal_value: 184086, making_charge: 9740, stone_value: 0, item_total: 193826 },
    { item_name: 'Diamond ring', category: 'diamond', item_code: 'SGDI000045', sub_category: 'ring', huid: 'XY98ZQ', purity: '18K', gross_weight: 4.12, stone_weight: 0.2, net_weight: 3.92, wastage_pct: 0, metal_rate: 5650, metal_value: 22148, making_charge: 3500, stone_value: 28000, item_total: 53648 },
  ],
  subtotal: 247474, discount: 1474, taxable_amount: 246000, cgst_rate: 1.5, sgst_rate: 1.5, igst_rate: 0,
  cgst_amount: 3690, sgst_amount: 3690, igst_amount: 0, round_off: 0, grand_total: 253380,
  old_gold: [{ metal: 'gold', gross_weight: 10.5, purity_pct: 91.6, deduction_pct: 2, fine_weight: 9.618, amount: 72000 }],
  old_gold_value: 72000,
  payments: [{ mode: 'upi', amount: 150000, reference: 'UTR 1234', date: new Date().toISOString() }, { mode: 'cash', amount: 31380, reference: '', date: new Date().toISOString() }],
  balance_due: 0,
};


export const SAMPLE_TAG = {
  id: 'sample', tag_number: 'SG-GO-000123', inventory_id: '', item_code: 'SGGO000123', item_name: 'Gold bangle pair', purity: '22K',
  gross_weight: 24.35, net_weight: 24.35, stone_weight: 0, huid: 'AB12CD', selling_price: 199640, barcode_data: 'SGGO000123',
};

const METAL_NAME: Record<string, string> = { gold: 'Gold', silver: 'Silver', diamond: 'Diamond', platinum: 'Platinum' };

/** "Gold 22K", "Silver 925", "Diamond 18K" — so the bill always says what the piece is made of. */
export const metalPurity = (item: { category?: string; purity?: string }) =>
  [METAL_NAME[item.category || ''] || '', item.purity || ''].filter(Boolean).join(' ');

/** Which bill book an invoice belongs to (older bills: worked out from their items). */
export const billMetalOfInvoice = (inv: any): 'gold' | 'silver' | 'mixed' => {
  if (inv.bill_metal) return inv.bill_metal;
  const metals = new Set((inv.items || []).map((i: any) => (i.category === 'silver' ? 'silver' : 'gold')));
  return metals.size > 1 ? 'mixed' : metals.has('silver') ? 'silver' : 'gold';
};

export const BILL_METAL_LABEL: Record<string, string> = { gold: 'Gold', silver: 'Silver', mixed: 'Gold & silver' };
