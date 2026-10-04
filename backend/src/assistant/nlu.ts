/**
 * Detail extraction for the assistant. The trained intent model (ai-service/intent) decides
 * WHAT is being asked; these helpers pull out the details — period, metal, item, price range,
 * customer, rates. A few unambiguous patterns (phone numbers, "set … rate to …", follow-ups)
 * are resolved here before the model, and `understand` is the fallback if the model is down.
 */
import { PAGES, Period } from './tools';

export interface Intent { tool: string; args: Record<string, any> }

const WAKE = /^(hey|hi|hello|ok|okay|o)?\s*(in\s?vento|inventor|inventory|invent o|invento|in vento)\b[\s,.!:-]*/i;

export const stripWakeWord = (text: string) => text.trim().replace(WAKE, '').trim();

const has = (t: string, ...words: string[]) => words.some(w => new RegExp(`\\b${w}\\b`, 'i').test(t));

/** "50 thousand", "1.5 lakh", "50k", "2,00,000" → number */
export const parseAmount = (raw: string): number | undefined => {
  const m = raw.replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*(k|thousand|hazaar|hazar|lakh|lac|lakhs|crore|cr)?\b/i);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  const unit = (m[2] || '').toLowerCase();
  if (['k', 'thousand', 'hazaar', 'hazar'].includes(unit)) return n * 1000;
  if (['lakh', 'lac', 'lakhs'].includes(unit)) return n * 100000;
  if (['crore', 'cr'].includes(unit)) return n * 10000000;
  return n;
};

export const parsePeriod = (t: string): Period | undefined => {
  if (has(t, 'yesterday', 'kal') || /कल/.test(t)) return 'yesterday';
  if (/पिछले\s*महीने/.test(t)) return 'last_month';
  if (/इस\s*महीने|महीने/.test(t)) return 'this_month';
  if (/हफ्ते|सप्ताह/.test(t)) return 'this_week';
  if (/साल/.test(t)) return 'this_year';
  if (/आज/.test(t)) return 'today';
  if (/last\s+week|pichle\s+hafte/i.test(t)) return 'last_week';
  if (/this\s+week|is\s+hafte|week/i.test(t)) return 'this_week';
  if (/last\s+month|pichle\s+mahine|previous\s+month/i.test(t)) return 'last_month';
  if (/this\s+month|is\s+mahine|month|mahina|mahine/i.test(t)) return 'this_month';
  if (/this\s+year|financial\s+year|\bfy\b|is\s+saal|year|saal/i.test(t)) return 'this_year';
  if (/all\s+time|ever|total\s+till|so\s+far|abhi\s+tak/i.test(t)) return 'all_time';
  if (has(t, 'today', 'aaj', 'aj')) return 'today';
  return undefined;
};

const category = (t: string) => {
  if (has(t, 'diamond', 'diamonds', 'heera') || /हीरा|हीरे/.test(t)) return 'diamond';
  if (has(t, 'silver', 'chandi', 'chaandi') || /चांदी|चाँदी/.test(t)) return 'silver';
  if (has(t, 'platinum')) return 'platinum';
  if (has(t, 'gold', 'sona', 'sone', 'golden') || /सोना|सोने/.test(t)) return 'gold';
  return undefined;
};

const ITEM_WORDS = ['necklace', 'necklaces', 'ring', 'rings', 'bangle', 'bangles', 'bracelet', 'bracelets', 'earring', 'earrings', 'jhumka', 'jhumkas',
  'pendant', 'pendants', 'chain', 'chains', 'mangalsutra', 'anklet', 'anklets', 'payal', 'nose pin', 'coin', 'coins', 'kada', 'haar', 'set', 'sets', 'tops', 'idol'];

const METAL_RATE_KEYS: [RegExp, string][] = [
  [/24\s*(k|kt|carat|karat|ct)/i, 'gold_24k'], [/22\s*(k|kt|carat|karat|ct)/i, 'gold_22k'],
  [/18\s*(k|kt|carat|karat|ct)/i, 'gold_18k'], [/14\s*(k|kt|carat|karat|ct)/i, 'gold_14k'],
  [/silver|chandi/i, 'silver'], [/platinum/i, 'platinum'], [/gold|sona/i, 'gold_22k'],
];

/** Pull a customer name/phone after "for", "of", "customer", "ka/ki". */
const customerRef = (t: string) => {
  const phone = t.match(/\b[6-9]\d{9}\b/);
  if (phone) return phone[0];
  const m = t.match(/\b(?:for|of|customer|grahak|by)\s+([a-z][a-z .']{1,40}?)(?:'s|\s+(?:scheme|schemes|order|orders|repair|repairs|dues?|balance|account|details|ka|ki|ke)\b|[?.!]|$)/i)
    || t.match(/\b([a-z][a-z .']{1,40}?)\s+(?:ka|ki|ke)\s+(?:scheme|order|repair|udhaar|baki|hisab)/i);
  if (!m) return undefined;
  const name = m[1].trim().replace(/^(the|my|our|mr|mrs|ms|shri|smt)\s+/i, '');
  const NOT_NAMES = /^(me|us|you|today|tomorrow|yesterday|this (week|month|year)|last (week|month)|all|everyone|customers?|the store|store|pickup|pick up|delivery|collection|repairs?|orders?|schemes?|gold|silver|diamond|stock|sale|sales|payment|dues?)$/i;
  return NOT_NAMES.test(name) ? undefined : name;
};

export const understand = (input: string, last?: Intent): Intent | undefined => {
  const t = stripWakeWord(input).toLowerCase().replace(/[“”"]/g, '').trim();
  if (!t) return undefined;
  const period = parsePeriod(t);

  // Follow-ups like "and yesterday?" / "what about last month" reuse the previous question
  if (last && period && t.split(/\s+/).length <= 5 && /^(and|what about|how about|aur|or|same for)?\s*/i.test(t)
    && !has(t, 'sales', 'cash', 'stock', 'profit', 'gst', 'expenses', 'scheme', 'order', 'repair', 'rate')) {
    const periodTools = ['sales_summary', 'profit_loss', 'expenses_summary', 'top_selling'];
    if (periodTools.includes(last.tool)) return { tool: last.tool, args: { ...last.args, period } };
  }

  // Navigation: "open billing", "go to schemes page"
  const nav = t.match(/^(?:please\s+)?(?:open|go to|take me to|show me the|show the|navigate to|kholo)\s+(?:the\s+)?([a-z ]+?)(?:\s+(?:page|screen|tab|section))?$/i);
  if (nav && PAGES[nav[1].trim()]) return { tool: 'navigate', args: { page: nav[1].trim() } };

  // Rate changes: "set 22 carat rate to 7100", "update silver rate 96"
  if (/(set|update|change|make|kar do|karo)\b/.test(t) && /(rate|bhav|price)/.test(t)) {
    const rates: Record<string, number> = {};
    for (const part of t.split(/\band\b|,/)) {
      const key = METAL_RATE_KEYS.find(([re]) => re.test(part))?.[1];
      const amount = parseAmount(part.replace(/\b(24|22|18|14)\s*(k|kt|carat|karat|ct)\b/gi, ''));
      if (key && amount && amount > 10) rates[key] = amount;
    }
    if (Object.keys(rates).length) return { tool: 'update_rate', args: { rates } };
  }

  // Invoice lookup: "invoice 12", "bill number SGV/2026-27/0012"
  const inv = t.match(/\b(?:invoice|bill)\s*(?:no\.?|number|#)?\s*([a-z]{0,6}\/?[\d-]*\/?\d+)\b/i);
  if (inv && !has(t, 'today', 'how many', 'kitne', 'total')) return { tool: 'invoice_lookup', args: { number: inv[1] } };

  if (/(cash|galla|gulla|cash in hand|bank balance|money in|how much money|paisa|kitna paisa|balance in bank)/.test(t) && !has(t, 'sales', 'bikri')) {
    return { tool: 'cash_position', args: {} };
  }
  if (/(profit|p ?& ?l|p and l|munafa|kamai|loss|margin)/.test(t)) return { tool: 'profit_loss', args: { period: period || 'this_month' } };
  if (/(gst|gstr|tax (liability|payable)|kitna tax)/.test(t)) return { tool: 'gst_summary', args: {} };
  if (/(expense|expenses|kharcha|kharche|spent)/.test(t)) return { tool: 'expenses_summary', args: { period: period || 'this_month' } };

  if (/(we owe|supplier|payable|payables|vendor|karigar (dues|payment))/.test(t)) return { tool: 'payables', args: {} };

  if (/(scheme|schemes|kitty|instal+ment|savings plan|gold plan)/.test(t)) {
    const who = customerRef(t);
    return { tool: 'scheme_status', args: who ? { customer: who } : {} };
  }
  if (/(repair|repairs|order|orders|karigar|job work|ready for pickup|pickup|delivery due)/.test(t)) {
    const args: any = {};
    if (/repair/.test(t)) args.order_type = 'repair';
    else if (/custom|made to order|booking/.test(t)) args.order_type = 'custom';
    if (/ready|pickup/.test(t)) args.only = 'ready';
    if (/overdue|late|delayed|pending (since|past)/.test(t)) args.only = 'overdue';
    const no = t.match(/\b(rpr|ord)\s*\/?\s*[\d-]*\/?\s*\d+/i);
    if (no) args.order_no = no[0].replace(/\s+/g, '');
    const who = customerRef(t);
    if (who) args.customer = who;
    return { tool: 'order_status', args };
  }
  if (/(udhaar|udhar|baki|baaki|owe us|owes|dues|due|outstanding|receivable|pending payment|credit)/.test(t)) {
    const who = customerRef(t);
    return who ? { tool: 'customer_info', args: { query: who } } : { tool: 'receivables', args: {} };
  }
  if (/(old gold|purana sona|old silver|scrap|urd)/.test(t)) return { tool: 'old_gold_stock', args: {} };
  if (/(approval|approvals)/.test(t)) return { tool: 'approvals_pending', args: {} };
  if (/(top sell|best sell|most sold|fast moving|sabse zyada bik)/.test(t)) return { tool: 'top_selling', args: { period: period || 'this_month' } };
  if (/(sale|sales|sold|bikri|bechi|becha|revenue|turnover|business|dhanda|collection|bills? (today|made))/.test(t)) {
    return { tool: 'sales_summary', args: { period: period || 'today' } };
  }
  if (/(rate|rates|bhav|bhaav|price of (gold|silver)|gold price|silver price)/.test(t) && !ITEM_WORDS.some(w => t.includes(w))) {
    return { tool: 'metal_rates', args: {} };
  }
  if (/(low stock|reorder|running out|khatam|out of stock|below minimum)/.test(t)) return { tool: 'low_stock', args: {} };

  // Customer details: "who is Asha Verma", "details of 9425011111", "customer Rakesh"
  const cust = t.match(/\b(?:who is|details of|details for|customer|grahak|about customer|find customer)\s+(.+?)[?.!]?$/i);
  if (cust || /\b[6-9]\d{9}\b/.test(t)) return { tool: 'customer_info', args: { query: (cust?.[1] || t.match(/\b[6-9]\d{9}\b/)![0]).trim() } };

  // Inventory: specific search vs. overall stock
  const cat = category(t);
  const words = ITEM_WORDS.filter(w => new RegExp(`\\b${w}\\b`).test(t));
  const purity = t.match(/\b(24|22|20|18|14)\s*(k|kt|carat|karat|ct)\b/i)?.[1];
  const silverPurity = t.match(/\b(925|999|800)\b/)?.[1];
  const under = t.match(/(?:under|below|less than|within|upto|up to|ke andar|se kam)\s+(?:rs\.?|₹|rupees)?\s*([\d.,]+\s*(?:k|thousand|lakh|lac|crore)?)/i);
  const over = t.match(/(?:above|over|more than|se zyada)\s+(?:rs\.?|₹|rupees)?\s*([\d.,]+\s*(?:k|thousand|lakh|lac|crore)?)(?!\s*(?:g|gm|gram|grams))/i);
  const wUnder = t.match(/(?:under|below|less than)\s+([\d.]+)\s*(?:g|gm|gram|grams)\b/i);
  const wOver = t.match(/(?:above|over|more than|heavier than)\s+([\d.]+)\s*(?:g|gm|gram|grams)\b/i);
  const code = t.match(/\b[a-z]{2,6}(?:go|si|di|pl)\d{4,}\b/i) || t.match(/\bhuid\s+([a-z0-9]{6})\b/i);

  if (words.length || purity || silverPurity || under || over || wUnder || wOver || code) {
    const args: any = {};
    if (words.length) args.text = words.join(' ').replace('payal', 'anklet');
    if (code) args.text = code[1] || code[0];
    if (cat) args.category = cat;
    if (purity) args.purity = `${purity}K`;
    if (silverPurity) args.purity = silverPurity;
    if (under && !wUnder) args.max_price = parseAmount(under[1]);
    if (over && !wOver) args.min_price = parseAmount(over[1]);
    if (wUnder) args.max_weight = parseFloat(wUnder[1]);
    if (wOver) args.min_weight = parseFloat(wOver[1]);
    return { tool: 'search_items', args };
  }
  if (/(stock|inventory|maal|items|pieces|how many|kitne|kitna|weight|jewellery|jewelry)/.test(t) || cat) {
    return { tool: 'stock_summary', args: cat ? { category: cat } : {} };
  }
  return undefined;
};

export const EXAMPLES = [
  'Hey InVenTO, show me the cash in hand',
  "What were today's sales?",
  'How much gold stock do we have?',
  'Show gold bangles under 1 lakh',
  'Who owes us money?',
  'Which repairs are ready for pickup?',
  'Scheme status for Asha Verma',
  "Set 22 carat rate to 7100",
  'GST payable this month',
  'Aaj ki bikri kitni hui?',
];

// ─── Helpers used with the trained model ─────────────────────────────────

const PERIOD_TOOLS = ['sales_summary', 'profit_loss', 'expenses_summary', 'top_selling'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const parseRates = (t: string) => {
  const rates: Record<string, number> = {};
  for (const part of t.split(/\band\b|,|aur/)) {
    const key = METAL_RATE_KEYS.find(([re]) => re.test(part))?.[1];
    const amount = parseAmount(part.replace(/\b(24|22|18|14)\s*(k|kt|carat|karat|ct)\b/gi, ''));
    if (key && amount && amount > 10) rates[key] = amount;
  }
  return rates;
};

const searchArgs = (t: string) => {
  const args: any = {};
  const cat = category(t);
  const words = ITEM_WORDS.filter(w => new RegExp(`\\b${w}\\b`).test(t));
  const purity = t.match(/\b(24|22|20|18|14)\s*(k|kt|carat|karat|ct)\b/i)?.[1];
  const silverPurity = t.match(/\b(925|999|800)\b/)?.[1];
  const under = t.match(/(?:under|below|less than|within|upto|up to|around|budget|ke andar|se kam|tak)\s+(?:rs\.?|₹|rupees)?\s*([\d.,]+\s*(?:k|thousand|hazaar|lakh|lac|crore)?)(?!\s*(?:g|gm|gram|grams)\b)/i)
    || t.match(/([\d.,]+\s*(?:k|thousand|hazaar|lakh|lac|crore))\s*(?:tak|ke andar|mein|budget)/i);
  const over = t.match(/(?:above|over|more than|se zyada)\s+(?:rs\.?|₹|rupees)?\s*([\d.,]+\s*(?:k|thousand|lakh|lac|crore)?)(?!\s*(?:g|gm|gram|grams)\b)/i);
  const wUnder = t.match(/(?:under|below|less than|within)\s+([\d.]+)\s*(?:g|gm|gram|grams)\b/i) || t.match(/([\d.]+)\s*(?:g|gm|gram|grams)\s*(?:ke andar|se kam|tak)/i);
  const wOver = t.match(/(?:above|over|more than|heavier than)\s+([\d.]+)\s*(?:g|gm|gram|grams)\b/i);
  const code = t.match(/\b[a-z]{2,6}(?:go|si|di|pl)\d{4,}\b/i) || t.match(/\bhuid\s+([a-z0-9]{6})\b/i);
  if (words.length) args.text = words.join(' ').replace('payal', 'anklet');
  if (code) args.text = code[1] || code[0];
  if (cat) args.category = cat;
  if (purity) args.purity = `${purity}K`;
  if (silverPurity) args.purity = silverPurity;
  if (under && !wUnder) args.max_price = parseAmount(under[1]);
  if (over && !wOver) args.min_price = parseAmount(over[1]);
  if (wUnder) args.max_weight = parseFloat(wUnder[1]);
  if (wOver) args.min_weight = parseFloat(wOver[1]);
  return args;
};

const pageIn = (t: string) => Object.keys(PAGES).sort((a, b) => b.length - a.length).find(p => new RegExp(`\\b${p}\\b`).test(t))
  || (/स्कीम/.test(t) ? 'schemes' : /बिलिंग|बिल/.test(t) ? 'billing' : /ग्राहक/.test(t) ? 'customers' : undefined);

/** Details for an intent the model predicted. */
export const argsFor = (intent: string, input: string): Record<string, any> => {
  const t = stripWakeWord(input).toLowerCase().trim();
  const period = parsePeriod(t);
  switch (intent) {
    case 'sales_summary': return { period: period || 'today' };
    case 'profit_loss': case 'expenses_summary': case 'top_selling': return { period: period || 'this_month' };
    case 'stock_summary': { const c = category(t); return c ? { category: c } : {}; }
    case 'search_items': return searchArgs(t);
    case 'update_rate': return { rates: parseRates(t) };
    case 'navigate': { const page = pageIn(t); return page ? { page } : {}; }
    case 'invoice_lookup': {
      const m = t.match(/[a-z]{0,6}\/\d{4}-\d{2}\/\d+/i) || t.match(/\d+/);
      return m ? { number: m[0] } : {};
    }
    case 'gst_summary': {
      const idx = MONTHS.findIndex(m => t.includes(m));
      if (idx < 0) return period === 'last_month' ? { month: monthKey(-1) } : {};
      const now = new Date();
      const year = idx > now.getMonth() ? now.getFullYear() - 1 : now.getFullYear();
      return { month: `${year}-${String(idx + 1).padStart(2, '0')}` };
    }
    case 'customer_info': {
      const phone = t.match(/\b[6-9]\d{9}\b/);
      if (phone) return { query: phone[0] };
      const who = customerRef(t) || t.match(/\b(?:who is|details of|details for|customer|grahak|find|profile of|account of|look up)\s+(.+?)(?:'s|\s+(?:ki|ka|ke|kaun|profile|account|details|record)\b|[?.!]|$)/i)?.[1]
        || t.match(/^([a-z][a-z .']+?)\s+(?:ki|ka|ke|kaun)\b/i)?.[1];
      return who ? { query: who.trim() } : {};
    }
    case 'scheme_status': { const who = customerRef(t) || t.match(/^([a-z][a-z .']+?)\s+(?:ki|ka|ke)\s+(?:scheme|kisht)/i)?.[1]; return who ? { customer: who.trim() } : {}; }
    case 'order_status': {
      const args: any = {};
      if (/repair|रिपेयर/.test(t)) args.order_type = 'repair';
      else if (/custom|made to order|booking/.test(t)) args.order_type = 'custom';
      if (/ready|pickup|तैयार/.test(t)) args.only = 'ready';
      if (/overdue|late|delayed|pending (since|past)/.test(t)) args.only = 'overdue';
      const no = t.match(/\b(rpr|ord)\s*\/?\s*[\d-]*\/?\s*\d+/i);
      if (no) args.order_no = no[0].replace(/\s+/g, '');
      const who = customerRef(t) || t.match(/^(?:is\s+)?([a-z][a-z .']+?)(?:'s|\s+(?:ki|ka|ke))\s+(?:\w+\s+)?(?:order|repair)/i)?.[1];
      if (who && !/^(is|the|my|our|which|what)$/i.test(who.trim())) args.customer = who.trim();
      return args;
    }
    default: return {};
  }
};

const monthKey = (offset: number) => {
  const d = new Date(); d.setMonth(d.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

/**
 * Unambiguous cases resolved before the model: follow-up questions ("and yesterday?"),
 * a bare phone number, and explicit rate changes with numbers.
 */
export const quickRules = (input: string, last?: Intent): Intent | undefined => {
  const t = stripWakeWord(input).toLowerCase().trim();
  if (!t) return undefined;
  const period = parsePeriod(t);
  if (last && period && PERIOD_TOOLS.includes(last.tool) && t.split(/\s+/).length <= 5
    && !/(sales|cash|stock|profit|gst|expense|scheme|order|repair|rate|bikri|kharcha)/.test(t)) {
    return { tool: last.tool, args: { ...last.args, period } };
  }
  if (/\b[6-9]\d{9}\b/.test(t)) return { tool: 'customer_info', args: { query: t.match(/\b[6-9]\d{9}\b/)![0] } };
  if (/(set|update|change|make|kar do|karo|put|badal)/.test(t) && /(rate|bhav|price)/.test(t)) {
    const rates = parseRates(t);
    if (Object.keys(rates).length) return { tool: 'update_rate', args: { rates } };
  }
  return undefined;
};
