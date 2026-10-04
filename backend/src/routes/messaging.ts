import { Router, Response } from 'express';
import twilio from 'twilio';
import Message from '../models/Message';
import Customer from '../models/Customer';
import Invoice from '../models/Invoice';
import { SchemeEnrollment } from '../models/Scheme';
import Order from '../models/Order';
import { nextDue } from '../services/schemes';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { guardObjectIdParam } from '../utils/validation';
import { ISettings } from '../models/Settings';
import { messageTemplatesOf } from '../utils/storeConfig';

const router = Router();
guardObjectIdParam(router);

const SEGMENTS = ['all', 'buyers', 'high_value', 'birthday', 'anniversary', 'dues', 'scheme_due', 'order_ready'];

const monthRegex = () => {
  const mm = String(new Date().getMonth() + 1).padStart(2, '0');
  return { $regex: `^\\d{4}-${mm}-` }; // dates are stored as YYYY-MM-DD
};

const customersWithDues = async () =>
  Invoice.distinct('customer_id', { billing_type: 'sale', status: { $ne: 'cancelled' }, balance_due: { $gt: 0 } });

const segmentFilter = async (segment: string) => {
  const filter: any = { is_active: true, phone: { $ne: '' } };
  if (segment === 'dues') filter._id = { $in: await customersWithDues() };
  if (segment === 'scheme_due') {
    // Scheme members whose next instalment falls due by the end of this month
    const monthEnd = new Date(); monthEnd.setMonth(monthEnd.getMonth() + 1, 0); monthEnd.setHours(23, 59, 59, 999);
    const active = await SchemeEnrollment.find({ status: 'active' });
    filter._id = { $in: active.filter(e => { const d = nextDue(e).date; return d && d <= monthEnd; }).map(e => e.customer_id) };
  }
  if (segment === 'order_ready') filter._id = { $in: await Order.distinct('customer_id', { status: 'ready' }) };
  switch (segment) {
    case 'buyers': filter.total_purchases = { $gt: 0 }; break;
    case 'high_value': filter.total_purchases = { $gte: 500000 }; break;
    case 'birthday': filter.date_of_birth = monthRegex(); break;
    case 'anniversary': filter.anniversary = monthRegex(); break;
  }
  return filter;
};

const fmtRate = (n: number) => (n ? n.toLocaleString('en-IN') : '—');

/** Fill store placeholders; {name} is filled per recipient at send time. */
const fillStore = (body: string, s: ISettings) => body
  .replace(/\{store\}/g, s.business_name || 'our store')
  .replace(/\{phone\}/g, s.phone || '')
  .replace(/\{city\}/g, s.city || '')
  .replace(/\{gold_rate\}/g, fmtRate(s.metal_rates?.gold_22k))
  .replace(/\{gold24_rate\}/g, fmtRate(s.metal_rates?.gold_24k))
  .replace(/\{silver_rate\}/g, fmtRate(s.metal_rates?.silver));

/** Real delivery via Twilio when credentials are configured; otherwise campaigns are simulated. */
const twilioConfig = () => {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  return {
    client: twilio(sid, token),
    smsFrom: process.env.TWILIO_SMS_FROM || '',
    whatsappFrom: process.env.TWILIO_WHATSAPP_FROM || '',
  };
};

// GET /api/messaging — List campaigns
router.get('/', authenticate, allow('messaging'), async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const campaigns = await Message.find().select('-recipients').sort({ createdAt: -1 }).limit(50);
    res.json({ campaigns, provider_configured: Boolean(twilioConfig()) });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/messaging/segments/list — Customer segments with counts
router.get('/segments/list', authenticate, allow('messaging'), async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const counts = await Promise.all(SEGMENTS.map(async s => Customer.countDocuments(await segmentFilter(s))));
    const names: Record<string, string> = {
      all: 'All Customers', buyers: 'Previous Buyers', high_value: 'High Value (₹5L+)',
      birthday: 'Birthday This Month', anniversary: 'Anniversary This Month', dues: 'Payment Due',
      scheme_due: 'Scheme Instalment Due', order_ready: 'Order / Repair Ready',
    };
    res.json({ segments: SEGMENTS.map((id, i) => ({ id, name: names[id], count: counts[i] })) });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/messaging/templates/list — Templates personalised for this store
router.get('/templates/list', authenticate, allow('messaging'), async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const s = await getSettings();
    const raw = messageTemplatesOf(s); // owner-editable in Settings → Messages
    res.json({ templates: raw.map((t: any) => ({ ...t, body: fillStore(t.body, s) })) });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/messaging/:id — Campaign details
router.get('/:id', authenticate, allow('messaging'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const campaign = await Message.findById(req.params.id);
    if (!campaign) { res.status(404).json({ error: 'Campaign not found.' }); return; }
    res.json({ campaign });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/messaging — Create and send campaign
router.post('/', authenticate, allow('messaging'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { campaign_name, message_body, template } = req.body;
    const channel = req.body.channel === 'sms' ? 'sms' : 'whatsapp';
    const segment = SEGMENTS.includes(req.body.segment) ? req.body.segment : 'all';

    if (!String(campaign_name || '').trim() || !String(message_body || '').trim()) {
      res.status(400).json({ error: 'Campaign name and message are required.' });
      return;
    }

    const settings = await getSettings();
    const body = fillStore(String(message_body), settings);
    const customers = await Customer.find(await segmentFilter(segment)).select('full_name phone');
    if (customers.length === 0) {
      res.status(400).json({ error: 'No customers with a phone number in this segment.' });
      return;
    }

    const provider = twilioConfig();
    const from = channel === 'sms' ? provider?.smsFrom : provider?.whatsappFrom;
    const simulated = !provider || !from;

    const campaign = await Message.create({
      campaign_name: String(campaign_name).trim(),
      channel,
      template: template || '',
      message_body: body,
      recipients: customers.map(c => ({ customer_id: c._id, name: c.full_name, phone: c.phone, status: 'pending' })),
      total_recipients: customers.length,
      segment,
      simulated,
      status: 'sending',
      created_by: req.user!.id,
      created_by_name: req.user!.full_name,
    });

    // Deliver in the background so the request returns immediately
    setImmediate(async () => {
      try {
        const doc = await Message.findById(campaign._id);
        if (!doc) return;
        let sent = 0;
        let failed = 0;
        for (const r of doc.recipients) {
          const text = body.replace(/\{name\}/g, r.name.split(' ')[0] || r.name);
          if (simulated) {
            r.status = 'sent';
            r.sent_at = new Date();
            sent++;
            continue;
          }
          try {
            const to = `+91${r.phone}`;
            await provider!.client.messages.create({
              body: text,
              from: channel === 'whatsapp' ? `whatsapp:${from}` : from!,
              to: channel === 'whatsapp' ? `whatsapp:${to}` : to,
            });
            r.status = 'sent';
            r.sent_at = new Date();
            sent++;
          } catch (err: any) {
            r.status = 'failed';
            r.error = String(err?.message || err).slice(0, 200);
            failed++;
          }
        }
        doc.sent_count = sent;
        doc.delivered_count = simulated ? 0 : sent;
        doc.failed_count = failed;
        doc.status = sent === 0 && failed > 0 ? 'failed' : 'completed';
        await doc.save();
      } catch (err) {
        console.error('Campaign delivery error:', err);
        await Message.findByIdAndUpdate(campaign._id, { status: 'failed' });
      }
    });

    res.status(201).json({
      campaign: { ...campaign.toJSON(), recipients: undefined },
      message: simulated
        ? `Campaign recorded for ${customers.length} customers (simulation — no SMS/WhatsApp provider configured).`
        : `Sending to ${customers.length} customers.`,
    });
  } catch (error) {
    console.error('Campaign create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
