/**
 * Turns an owner's support message into structured ticket fields.
 *
 * This first version is a deterministic keyword classifier so tickets are always structured, even
 * with no model available. It sits behind the `TicketClassifier` interface; an LLM-backed classifier
 * can replace it (createCloudApp({ classifier })) without touching the ticket flow.
 */

export const TICKET_CATEGORIES = [
  'bug', 'feature_request', 'configuration_change', 'template_issue', 'hardware',
  'training', 'backup_recovery', 'compliance', 'vertical_package', 'upgrade_opportunity',
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export type Severity = 'low' | 'normal' | 'high' | 'urgent';

export interface Classification {
  category: TicketCategory;
  severity: Severity;
  module: string;
  subject: string;
  reply: string;   // first response the owner sees from InvyoX AI
}

export interface TicketClassifier {
  classify(text: string, context: Record<string, unknown>): Promise<Classification> | Classification;
}

// Order matters: the first category whose words appear wins.
const CATEGORY_RULES: [TicketCategory, RegExp][] = [
  ['backup_recovery', /\b(backup|restore|recover|lost data|data (gone|missing)|deleted by mistake)\b/i],
  ['hardware', /\b(printer|scanner|barcode gun|weighing|scale|thermal|label printer|usb|bluetooth|cash drawer)\b/i],
  ['template_issue', /\b(invoice (design|format|layout|template)|print(ing)? (layout|margin|format)|tag (size|layout|design)|receipt (format|layout)|template)\b/i],
  ['compliance', /\b(gst|gstr|e-?invoice|e-?way|hsn|tds|tcs|pan|audit|compliance|tax report)\b/i],
  ['vertical_package', /\b(garment|pharmacy|medical store|grocery|kirana|electronics|restaurant|wholesale|other business|new business type)\b/i],
  ['upgrade_opportunity', /\b(more counters|another branch|second branch|multi[- ]?branch|upgrade|pricing|plan|licen[cs]e|more users)\b/i],
  ['feature_request', /\b(can you add|please add|would like|feature|wish|need a way|is it possible|could you make)\b/i],
  ['configuration_change', /\b(change|set ?up|setting|enable|disable|turn (on|off)|prefix|numbering|permission|role|rate)\b/i],
  ['training', /\b(how (do|to|can)|where is|teach|training|explain|tutorial|guide)\b/i],
  ['bug', /\b(error|crash|bug|not working|doesn'?t work|stuck|failed|wrong|broken|blank|freez)/i],
];

const MODULE_RULES: [string, RegExp][] = [
  ['billing', /\b(bill|billing|invoice|pos|counter sale|payment)\b/i],
  ['inventory', /\b(stock|inventory|item|product|piece)\b/i],
  ['tags', /\b(tag|label|barcode)\b/i],
  ['accounting', /\b(ledger|accounts?|day ?book|cash book|gst|gstr|p&l|profit)\b/i],
  ['customers', /\b(customer|udhaar|due|balance)\b/i],
  ['purchases', /\b(purchase|supplier|old gold)\b/i],
  ['schemes', /\b(scheme|instal?ment)\b/i],
  ['orders', /\b(order|repair|job ?sheet)\b/i],
  ['messaging', /\b(sms|whatsapp|message)\b/i],
  ['reports', /\b(report|export|csv)\b/i],
  ['staff', /\b(staff|salesperson|manager|login|password)\b/i],
];

const URGENT = /\b(urgent|immediately|asap|can'?t (bill|sell|login|open)|cannot (bill|sell|login|open)|shop is (open|full)|customers? waiting|everything (is )?down|data (lost|gone))\b/i;
const HIGH = /\b(not working|crash|error|failed|stuck|wrong (total|amount|tax|gst))\b/i;

const REPLIES: Record<TicketCategory, string> = {
  bug: "Thanks — I've logged this as a problem report. A support specialist will look at it. If it's stopping billing, say \"urgent\".",
  feature_request: "Thanks for the idea — I've recorded it as a feature request for the product team.",
  configuration_change: "I've logged a configuration request. Support may ask you to start a Support Session so they can make the change with your approval.",
  template_issue: "I've logged this as a print/template issue. Sending a photo of the printout helps support fix margins quickly.",
  hardware: "I've logged a hardware request. Please tell us the printer/scanner model and how it is connected (USB, Bluetooth, network).",
  training: "I've logged a help request. Support will reply with the steps; you can also keep asking here.",
  backup_recovery: "I've logged a backup/recovery request with high priority. Please avoid deleting or re-entering anything until support replies.",
  compliance: "I've logged a GST/compliance question. Support will reply; nothing is filed on your behalf.",
  vertical_package: "Thanks — I've recorded interest in support for another business type.",
  upgrade_opportunity: "Thanks — I've passed this to the InvyoX team, who will contact you about plans.",
};

export const keywordClassifier: TicketClassifier = {
  classify(text) {
    const clean = text.replace(/\s+/g, ' ').trim();
    const category = CATEGORY_RULES.find(([, re]) => re.test(clean))?.[0] ?? 'training';
    const module = MODULE_RULES.find(([, re]) => re.test(clean))?.[0] ?? 'general';
    let severity: Severity = URGENT.test(clean) ? 'urgent' : HIGH.test(clean) ? 'high' : 'normal';
    if (category === 'backup_recovery' && severity === 'normal') severity = 'high';
    if (['feature_request', 'vertical_package', 'upgrade_opportunity'].includes(category) && severity === 'normal') severity = 'low';
    const subject = clean.length > 90 ? `${clean.slice(0, 87)}…` : clean || 'Support request';
    return { category, severity, module, subject, reply: REPLIES[category] };
  },
};
