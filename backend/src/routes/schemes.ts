import { Router, Response } from 'express';
import mongoose from 'mongoose';
import { SchemePlan, SchemeEnrollment } from '../models/Scheme';
import Customer from '../models/Customer';
import Activity from '../models/Activity';
import { AuthRequest, authenticate, authorize, allow } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { escapeRegex, guardObjectIdParam, toNumber } from '../utils/validation';
import { cashLimitOf, rupees } from '../utils/storeConfig';
import { broadcast } from '../utils/realtime';
import { nextVoucherNo, postCustomerDeposit, postCustomerRefund } from '../services/ledger';
import { dueDate, nextDue, redemptionValue } from '../services/schemes';

const router = Router();
guardObjectIdParam(router);

const MONEY_MODES = ['cash', 'card', 'upi', 'bank_transfer', 'cheque'];
const actorOf = (req: AuthRequest) => ({ id: req.user!.id, full_name: req.user!.full_name });
const r2 = (n: number) => Math.round(n * 100) / 100;

class SchemeError extends Error { constructor(public status: number, message: string) { super(message); } }
const fail = (res: Response, error: any, label: string) => {
  if (error instanceof SchemeError) { res.status(error.status).json({ error: error.message }); return; }
  console.error(`${label} error:`, error);
  res.status(500).json({ error: 'Internal server error.' });
};

/** Enrollment with computed due / value fields for the UI and the assistant. */
export const describeEnrollment = async (e: any) => {
  const settings = await getSettings();
  return {
    ...e.toJSON(),
    next_due: nextDue(e),
    installments_paid: e.installments.length,
    installments_left: Math.max(0, e.duration_months - e.installments.length),
    redemption: redemptionValue(e, settings.metal_rates),
  };
};

// ─── Plans ─────────────────────────────────────────────────────────────────

router.get('/plans', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const plans = await SchemePlan.find().sort({ is_active: -1, createdAt: -1 });
    const counts = await SchemeEnrollment.aggregate([{ $group: { _id: { plan: '$plan_id', status: '$status' }, n: { $sum: 1 } } }]);
    res.json({
      plans: plans.map(p => ({
        ...p.toJSON(),
        members: counts.filter(c => String(c._id.plan) === String(p._id) && ['active', 'matured'].includes(c._id.status)).reduce((s, c) => s + c.n, 0),
      })),
    });
  } catch (error) { fail(res, error, 'Plan list'); }
});

const sanitizePlan = (body: any) => {
  const name = String(body.name || '').trim();
  const scheme_type = body.scheme_type === 'weight' ? 'weight' : 'amount';
  const installment_amount = toNumber(body.installment_amount, NaN);
  const duration_months = Math.round(toNumber(body.duration_months, NaN));
  const bonus_type = ['installments', 'percent', 'none'].includes(body.bonus_type) ? body.bonus_type : 'none';
  const bonus_value = bonus_type === 'none' ? 0 : toNumber(body.bonus_value, NaN);
  if (!name) throw new SchemeError(400, 'Give the plan a name.');
  if (!(installment_amount >= 100)) throw new SchemeError(400, 'Monthly instalment must be at least ₹100.');
  // Jewellers' schemes over 12 months risk being treated as deposits under the Companies (Acceptance of Deposits) Rules
  if (!(duration_months >= 1 && duration_months <= 12)) throw new SchemeError(400, 'Duration must be 1 to 12 months (longer schemes can count as public deposits).');
  if (!(bonus_value >= 0)) throw new SchemeError(400, 'Bonus must be zero or more.');
  if (bonus_type === 'percent' && bonus_value > 20) throw new SchemeError(400, 'Bonus above 20% looks wrong.');
  if (bonus_type === 'installments' && bonus_value > duration_months) throw new SchemeError(400, 'Bonus instalments cannot exceed the duration.');
  return { name, scheme_type, installment_amount, duration_months, bonus_type, bonus_value, description: String(body.description || '').slice(0, 300) };
};

router.post('/plans', authenticate, allow('scheme_manage'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const plan = await SchemePlan.create(sanitizePlan(req.body));
    broadcast(req, 'schemes_changed', { action: 'plan' });
    res.status(201).json({ plan });
  } catch (error) { fail(res, error, 'Plan create'); }
});

router.put('/plans/:id', authenticate, allow('scheme_manage'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const update: any = req.body.is_active !== undefined && Object.keys(req.body).length === 1
      ? { is_active: Boolean(req.body.is_active) }
      : sanitizePlan(req.body); // terms of existing members are snapshotted, so edits only affect new enrolments
    const plan = await SchemePlan.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!plan) throw new SchemeError(404, 'Plan not found.');
    broadcast(req, 'schemes_changed', { action: 'plan' });
    res.json({ plan });
  } catch (error) { fail(res, error, 'Plan update'); }
});

// ─── Enrollments ───────────────────────────────────────────────────────────

router.get('/enrollments', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const filter: any = {};
    const { status, customer_id, search } = req.query;
    if (status && status !== 'due') filter.status = status;
    if (status === 'due') filter.status = 'active';
    if (customer_id && mongoose.isValidObjectId(customer_id)) filter.customer_id = customer_id;
    if (search) {
      const re = { $regex: escapeRegex(String(search)), $options: 'i' };
      filter.$or = [{ customer_name: re }, { customer_phone: re }, { enrollment_no: re }, { plan_name: re }];
    }
    const docs = await SchemeEnrollment.find(filter).sort({ createdAt: -1 }).limit(500);
    let enrollments = await Promise.all(docs.map(describeEnrollment));
    if (status === 'due') {
      const monthEnd = new Date(); monthEnd.setMonth(monthEnd.getMonth() + 1, 0); monthEnd.setHours(23, 59, 59, 999);
      enrollments = enrollments.filter(e => e.next_due.date && new Date(e.next_due.date) <= monthEnd);
    }

    const active = enrollments.filter(e => ['active', 'matured'].includes(e.status));
    res.json({
      enrollments,
      summary: {
        active: docs.filter(d => d.status === 'active').length,
        matured: docs.filter(d => d.status === 'matured').length,
        deposits_held: r2(active.reduce((s, e) => s + e.total_paid, 0)),
        overdue: enrollments.filter(e => e.next_due.overdue).length,
      },
    });
  } catch (error) { fail(res, error, 'Enrollment list'); }
});

router.get('/enrollments/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const e = await SchemeEnrollment.findById(req.params.id);
    if (!e) throw new SchemeError(404, 'Enrollment not found.');
    res.json({ enrollment: await describeEnrollment(e) });
  } catch (error) { fail(res, error, 'Enrollment get'); }
});

/** Record one or more monthly instalments. */
const receiveInstallment = async (req: AuthRequest, enrollment: any, amountRaw: any, mode: string, reference: string) => {
  const settings = await getSettings();
  const amount = r2(toNumber(amountRaw, NaN));
  if (!MONEY_MODES.includes(mode)) throw new SchemeError(400, 'Invalid payment mode.');
  if (!(amount > 0)) throw new SchemeError(400, 'Enter the instalment amount.');
  if (enrollment.status !== 'active') throw new SchemeError(400, `This scheme is ${enrollment.status}.`);
  const left = enrollment.duration_months - enrollment.installments.length;
  if (left <= 0) throw new SchemeError(400, 'All instalments are already paid.');

  // Amount schemes take the fixed instalment (several months may be paid together);
  // weight schemes accept any amount of at least one instalment.
  let count = 1;
  if (enrollment.scheme_type === 'amount') {
    count = Math.round(amount / enrollment.installment_amount);
    if (count < 1 || Math.abs(count * enrollment.installment_amount - amount) > 0.01) {
      throw new SchemeError(400, `Instalment is ₹${enrollment.installment_amount.toLocaleString('en-IN')} (or a multiple for advance months).`);
    }
    if (count > left) throw new SchemeError(400, `Only ${left} instalment(s) remain.`);
  } else if (amount < enrollment.installment_amount) {
    throw new SchemeError(400, `Minimum instalment is ₹${enrollment.installment_amount.toLocaleString('en-IN')}.`);
  }
  if (mode === 'cash' && amount >= cashLimitOf(settings)) {
    throw new SchemeError(400, `Cash of ${rupees(cashLimitOf(settings))} or more cannot be received at once (Sec 269ST).`);
  }
  const rate = settings.metal_rates?.gold_22k || 0;
  if (enrollment.scheme_type === 'weight' && !rate) throw new SchemeError(400, "Set today's 22K rate first — weight schemes credit grams at that rate.");

  const receiptNo = await nextVoucherNo('SCH-R');
  const now = new Date();
  const per = r2(amount / count);
  const entries = Array.from({ length: count }, (_, i) => ({
    number: enrollment.installments.length + i + 1, date: now, amount: per, mode, reference,
    gold_rate: enrollment.scheme_type === 'weight' ? rate : 0,
    grams: enrollment.scheme_type === 'weight' ? Math.round(per / rate * 1000) / 1000 : 0,
    receipt_no: receiptNo, received_by: req.user!.full_name,
  }));
  const grams = entries.reduce((s, e) => s + e.grams, 0);

  // Claim the instalment slot atomically so two counters can't record the same month twice
  const updated = await SchemeEnrollment.findOneAndUpdate(
    { _id: enrollment._id, status: 'active', [`installments.${enrollment.installments.length}`]: { $exists: false } },
    { $push: { installments: { $each: entries } }, $inc: { total_paid: amount, total_grams: Math.round(grams * 1000) / 1000 } },
    { new: true },
  );
  if (!updated) throw new SchemeError(409, 'This instalment was just recorded at another counter. Refresh.');

  await postCustomerDeposit({
    kind: 'scheme', amount, mode, customerId: enrollment.customer_id, customerName: enrollment.customer_name,
    narration: `Scheme ${enrollment.enrollment_no} (${enrollment.plan_name}) — instalment ${entries[0].number}${count > 1 ? `–${entries[count - 1].number}` : ''}`,
    referenceType: 'scheme', referenceId: enrollment._id, actor: actorOf(req), voucherNo: receiptNo,
  });
  if (updated.installments.length >= updated.duration_months) {
    updated.status = 'matured';
    await updated.save();
  }
  return { enrollment: updated, receiptNo };
};

router.post('/enrollments', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { plan_id, customer_id, nominee = '', first_payment } = req.body;
    if (!mongoose.isValidObjectId(plan_id)) throw new SchemeError(400, 'Choose a plan.');
    if (!mongoose.isValidObjectId(customer_id)) throw new SchemeError(400, 'Choose the customer.');
    const [plan, customer] = await Promise.all([
      SchemePlan.findOne({ _id: plan_id, is_active: true }),
      Customer.findOne({ _id: customer_id, is_active: true }),
    ]);
    if (!plan) throw new SchemeError(404, 'Plan not found or closed for new members.');
    if (!customer) throw new SchemeError(404, 'Customer not found.');

    const start = new Date();
    const enrollment_no = await nextVoucherNo('SCH');
    let enrollment: any = await SchemeEnrollment.create({
      enrollment_no, plan_id: plan._id, plan_name: plan.name, scheme_type: plan.scheme_type,
      installment_amount: plan.installment_amount, duration_months: plan.duration_months,
      bonus_type: plan.bonus_type, bonus_value: plan.bonus_value,
      customer_id: customer._id, customer_name: customer.full_name, customer_phone: customer.phone,
      nominee: String(nominee).slice(0, 80), start_date: start, maturity_date: dueDate(start, plan.duration_months + 1),
      created_by_name: req.user!.full_name,
    });

    let receiptNo;
    if (first_payment?.amount) {
      try {
        ({ enrollment, receiptNo } = await receiveInstallment(req, enrollment, first_payment.amount, first_payment.mode || 'cash', first_payment.reference || ''));
      } catch (err) {
        await enrollment.deleteOne(); // nothing was posted yet if the first instalment is invalid
        throw err;
      }
    }

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'scheme_enroll', entity_type: 'scheme', entity_id: enrollment._id,
      description: `${customer.full_name} joined ${plan.name} (${enrollment_no})`,
    });
    broadcast(req, 'schemes_changed', { action: 'enrolled', enrollment_no, customer_name: customer.full_name });
    res.status(201).json({ enrollment: await describeEnrollment(enrollment), receipt_no: receiptNo });
  } catch (error) { fail(res, error, 'Enroll'); }
});

router.post('/enrollments/:id/installments', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const e = await SchemeEnrollment.findById(req.params.id);
    if (!e) throw new SchemeError(404, 'Enrollment not found.');
    const { enrollment, receiptNo } = await receiveInstallment(req, e, req.body.amount, req.body.mode || 'cash', String(req.body.reference || '').slice(0, 60));
    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'scheme_installment', entity_type: 'scheme', entity_id: e._id,
      description: `Scheme instalment ₹${toNumber(req.body.amount).toLocaleString('en-IN')} from ${e.customer_name} (${e.enrollment_no})${enrollment.status === 'matured' ? ' — matured' : ''}`,
    });
    broadcast(req, 'schemes_changed', { action: 'installment', enrollment_no: e.enrollment_no, customer_name: e.customer_name, amount: toNumber(req.body.amount) });
    res.status(201).json({ enrollment: await describeEnrollment(enrollment), receipt_no: receiptNo });
  } catch (error) { fail(res, error, 'Instalment'); }
});

/** Pre-closure: customer takes the deposits back in money (no bonus). */
router.post('/enrollments/:id/close', authenticate, allow('scheme_manage'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const mode = req.body.refund_mode || 'cash';
    const reason = String(req.body.reason || '').trim();
    if (!MONEY_MODES.includes(mode)) throw new SchemeError(400, 'Invalid refund mode.');
    if (!reason) throw new SchemeError(400, 'Enter the reason for closing.');
    const e = await SchemeEnrollment.findOneAndUpdate(
      { _id: req.params.id, status: { $in: ['active', 'matured'] } },
      { status: 'closed', closed_at: new Date(), close_reason: reason.slice(0, 200) },
      { new: true },
    );
    if (!e) throw new SchemeError(400, 'Only active or matured schemes can be closed.');
    if (e.total_paid > 0) {
      await postCustomerRefund({
        kind: 'scheme', amount: e.total_paid, mode, customerId: e.customer_id, customerName: e.customer_name,
        narration: `Scheme ${e.enrollment_no} closed and refunded — ${reason}`, referenceType: 'scheme', referenceId: e._id, actor: actorOf(req),
      });
    }
    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'scheme_close', entity_type: 'scheme', entity_id: e._id,
      description: `Scheme ${e.enrollment_no} closed, refunded ₹${e.total_paid.toLocaleString('en-IN')} to ${e.customer_name}`,
    });
    broadcast(req, 'schemes_changed', { action: 'closed', enrollment_no: e.enrollment_no });
    res.json({ enrollment: await describeEnrollment(e) });
  } catch (error) { fail(res, error, 'Close scheme'); }
});

export default router;
