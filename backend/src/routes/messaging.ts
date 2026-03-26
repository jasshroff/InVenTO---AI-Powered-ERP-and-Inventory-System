import { Router, Response } from 'express';
import Message from '../models/Message';
import Customer from '../models/Customer';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';

const router = Router();

// GET /api/messaging — List campaigns
router.get('/', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const campaigns = await Message.find()
      .select('-recipients')
      .sort({ createdAt: -1 })
      .limit(50);
    res.json({ campaigns });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/messaging/:id — Campaign details
router.get('/:id', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const campaign = await Message.findById(req.params.id);
    if (!campaign) { res.status(404).json({ error: 'Campaign not found.' }); return; }
    res.json({ campaign });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/messaging/segments/list — Get customer segments
router.get('/segments/list', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const today = new Date();
    const currentMonth = today.getMonth() + 1;
    const currentMonthStr = String(currentMonth).padStart(2, '0');

    const [allCount, goldBuyers, highValue, birthdayThisMonth, anniversaryThisMonth] = await Promise.all([
      Customer.countDocuments({ is_active: true }),
      Customer.countDocuments({ is_active: true, total_purchases: { $gt: 0 } }),
      Customer.countDocuments({ is_active: true, total_purchases: { $gte: 500000 } }),
      Customer.countDocuments({
        is_active: true,
        date_of_birth: { $regex: `-${currentMonthStr}-`, $options: 'i' },
      }),
      Customer.countDocuments({
        is_active: true,
        anniversary: { $regex: `-${currentMonthStr}-`, $options: 'i' },
      }),
    ]);

    res.json({
      segments: [
        { id: 'all', name: 'All Customers', count: allCount },
        { id: 'buyers', name: 'Previous Buyers', count: goldBuyers },
        { id: 'high_value', name: 'High Value (₹5L+)', count: highValue },
        { id: 'birthday', name: 'Birthday This Month', count: birthdayThisMonth },
        { id: 'anniversary', name: 'Anniversary This Month', count: anniversaryThisMonth },
      ],
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/messaging — Create and send campaign
router.post('/', authenticate, authorize('admin', 'manager'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { campaign_name, channel, message_body, segment, template } = req.body;

    if (!campaign_name || !message_body) {
      res.status(400).json({ error: 'Campaign name and message are required.' });
      return;
    }

    // Build recipient list based on segment
    let customerFilter: any = { is_active: true, phone: { $ne: '' } };
    const today = new Date();
    const currentMonthStr = String(today.getMonth() + 1).padStart(2, '0');

    switch (segment) {
      case 'buyers':
        customerFilter.total_purchases = { $gt: 0 };
        break;
      case 'high_value':
        customerFilter.total_purchases = { $gte: 500000 };
        break;
      case 'birthday':
        customerFilter.date_of_birth = { $regex: `-${currentMonthStr}-`, $options: 'i' };
        break;
      case 'anniversary':
        customerFilter.anniversary = { $regex: `-${currentMonthStr}-`, $options: 'i' };
        break;
      // default = 'all'
    }

    const customers = await Customer.find(customerFilter).select('full_name phone');

    const recipients = customers.map(c => ({
      customer_id: c._id,
      name: c.full_name,
      phone: c.phone,
      status: 'pending' as const,
    }));

    const campaign = await Message.create({
      campaign_name,
      channel: channel || 'sms',
      template: template || '',
      message_body,
      recipients,
      total_recipients: recipients.length,
      segment: segment || 'all',
      status: 'sending',
      created_by: req.user!.id,
      created_by_name: req.user!.full_name,
    });

    // Simulate sending (in production, integrate with Twilio here)
    // For now, mark all as "sent" after a brief delay
    setTimeout(async () => {
      try {
        await Message.findByIdAndUpdate(campaign._id, {
          status: 'completed',
          sent_count: recipients.length,
          delivered_count: recipients.length,
          'recipients.$[].status': 'sent',
          'recipients.$[].sent_at': new Date(),
        });
      } catch (err) {
        console.error('Message status update error:', err);
      }
    }, 2000);

    res.status(201).json({ campaign: { ...campaign.toObject(), recipients: undefined }, message: `Campaign started with ${recipients.length} recipients.` });
  } catch (error) {
    console.error('Campaign create error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/messaging/templates/list — Message templates
router.get('/templates/list', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json({
      templates: [
        { id: 'festive', name: 'Festive Offer', body: '🪔 Namaste {name}! Celebrate this festive season with exclusive offers at SGVJ. Flat 20% off on making charges. Visit us today! — Shree Gopaldas Vallabhdas Jewellers' },
        { id: 'wedding', name: 'Wedding Season', body: '💍 Dear {name}, Wedding season is here! Explore our stunning bridal collection — Necklaces, Bangles, Mangalsutra & more. Book your appointment today! — SGVJ' },
        { id: 'birthday', name: 'Birthday Wishes', body: '🎂 Happy Birthday {name}! Wishing you a sparkling year ahead. Enjoy special 15% off on your birthday purchase at SGVJ. Valid for 7 days!' },
        { id: 'anniversary', name: 'Anniversary Wishes', body: '💕 Happy Anniversary {name}! Celebrate your special day with a gift that lasts forever. Special offers await you at SGVJ!' },
        { id: 'new_arrival', name: 'New Arrivals', body: '✨ Hi {name}! Check out our latest collection of {category} jewellery. Fresh designs, competitive rates. Visit us at Lal Darwaja! — SGVJ' },
        { id: 'rate_update', name: 'Gold Rate Update', body: '📊 Today\'s Rate Update — 22K Gold: ₹{gold_rate}/g | Silver 925: ₹{silver_rate}/g. Best rates at SGVJ! Visit us or call 079 2550 1234.' },
      ],
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
