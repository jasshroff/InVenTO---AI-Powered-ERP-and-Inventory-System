import { Router, Response } from 'express';
import mongoose from 'mongoose';
import Inventory from '../models/Inventory';
import Activity from '../models/Activity';
import { StockAudit, AuditScan, IStockAudit, IAuditItem } from '../models/StockAudit';
import { nextSequence } from '../models/Counter';
import { AuthRequest, authenticate, allow, can } from '../middleware/auth';
import { getSettings } from '../utils/settings';
import { rateFor, priceItem, round2 } from '../utils/pricing';
import { guardObjectIdParam, escapeRegex } from '../utils/validation';
import { broadcast } from '../utils/realtime';
import { cleanCode, findByCode, pieceState } from '../utils/scan';
import { toCsv } from '../utils/gst';

const router = Router();
guardObjectIdParam(router);

const CATEGORIES = ['gold', 'silver', 'diamond', 'platinum'];
const RESULT_LABEL: Record<string, string> = {
  found: 'Counted', duplicate: 'Already counted', unknown: 'Unknown code', sold: 'Marked sold in books',
  on_approval: 'Marked out on approval', deleted: 'Removed from stock', out_of_scope: 'Outside this count',
};

/** Pieces the books say should be on the shelves for this count. */
const shelfFilter = (audit: IStockAudit): any => {
  const f: any = { is_active: true, is_sold: false, quantity: { $gt: 0 }, on_approval: { $ne: true } };
  if (audit.category) f.category = audit.category;
  if (audit.location) f.location = { $regex: `^${escapeRegex(audit.location)}$`, $options: 'i' };
  return f;
};

const inScope = (audit: IStockAudit, item: any) =>
  (!audit.category || item.category === audit.category)
  && (!audit.location || String(item.location || '').toLowerCase() === audit.location.toLowerCase());

const toAuditItem = (item: any, settings: any): IAuditItem => {
  const rate = rateFor(settings.metal_rates, item.category, item.purity);
  return {
    inventory_id: item._id, item_code: item.item_code, item_name: item.item_name, category: item.category,
    purity: item.purity, net_weight: item.net_weight, huid: item.huid || '', location: item.location || '',
    value: rate ? priceItem(item, rate).item_total : 0,
  };
};

/** Live count: expected vs counted, what's missing, and anything odd that was scanned. */
const buildReport = async (audit: IStockAudit) => {
  const settings = await getSettings();
  const [shelf, scans, onApproval] = await Promise.all([
    Inventory.find(shelfFilter(audit)).sort({ category: 1, item_code: 1 }),
    AuditScan.find({ audit_id: audit._id }).sort({ createdAt: -1 }),
    Inventory.countDocuments({ ...shelfFilter(audit), on_approval: true }),
  ]);
  const counted = new Set(scans.filter(s => s.result === 'found').map(s => String(s.inventory_id)));
  const missing = shelf.filter(i => !counted.has(String(i._id))).map(i => toAuditItem(i, settings));
  const foundOnShelf = shelf.filter(i => counted.has(String(i._id)));
  const problems = scans.filter(s => !['found', 'duplicate'].includes(s.result));
  // Counted pieces sold since they were scanned still count as found
  const found = counted.size;
  const byCategory = CATEGORIES.map(c => ({
    category: c,
    expected: shelf.filter(i => i.category === c).length,
    found: foundOnShelf.filter(i => i.category === c).length,
  })).filter(c => c.expected > 0);
  return {
    expected: shelf.length + (found - foundOnShelf.length),
    found,
    missing: missing.length,
    missing_weight: round2(missing.reduce((s, m) => s + (m.net_weight || 0), 0)),
    missing_value: Math.round(missing.reduce((s, m) => s + m.value, 0)),
    on_approval: onApproval,
    problems: problems.length,
    duplicates: scans.filter(s => s.result === 'duplicate').length,
    missing_items: missing,
    by_category: byCategory,
    scans: scans.slice(0, 200).map(s => ({ ...s.toJSON(), label: RESULT_LABEL[s.result] })),
    problem_scans: problems.map(s => ({ ...s.toJSON(), label: RESULT_LABEL[s.result] })),
    total_scans: scans.length,
  };
};

const summary = (a: IStockAudit) => ({
  id: a._id, audit_no: a.audit_no, name: a.name, category: a.category, location: a.location, status: a.status,
  notes: a.notes, started_by_name: a.started_by_name, started_at: a.createdAt, completed_at: a.completed_at,
  completed_by_name: a.completed_by_name,
  result: a.result ? { ...(a.result as any), missing_items: undefined } : undefined,
});

// GET /api/audits
router.get('/', authenticate, async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const audits = await StockAudit.find().sort({ createdAt: -1 }).limit(50);
    const open = audits.find(a => a.status === 'open');
    res.json({ audits: audits.map(summary), open_id: open?._id || null });
  } catch (error) {
    console.error('Audit list error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/audits { name, category, location } — start a count
router.post('/', authenticate, allow('stock_audit'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const category = String(req.body?.category || '');
    if (category && !CATEGORIES.includes(category)) { res.status(400).json({ error: 'Choose a valid category.' }); return; }
    const location = String(req.body?.location || '').trim().slice(0, 60);
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (await StockAudit.exists({ status: 'open' })) {
      res.status(409).json({ error: 'A stock count is already running. Finish or cancel it first.' });
      return;
    }
    const seq = await nextSequence('stock_audit');
    const audit_no = `AUD-${String(seq).padStart(4, '0')}`;
    const audit = await StockAudit.create({
      audit_no, category, location,
      name: name || `Stock count ${new Date().toLocaleDateString('en-IN')}${category ? ` · ${category}` : ''}${location ? ` · ${location}` : ''}`,
      started_by_id: req.user!.id, started_by_name: req.user!.full_name,
    });
    await Activity.create({ user_id: req.user!.id, user_name: req.user!.full_name, action: 'audit_started', entity_type: 'audit', entity_id: audit._id, description: `Started stock count ${audit_no}` });
    broadcast(req, 'audit_changed', { id: audit._id, action: 'started', audit_no });
    res.status(201).json({ audit: summary(audit) });
  } catch (error: any) {
    if (error.code === 11000) { res.status(409).json({ error: 'A stock count is already running. Finish or cancel it first.' }); return; }
    console.error('Audit start error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/audits/:id — live report (open) or frozen result (completed)
router.get('/:id', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const audit = await StockAudit.findById(req.params.id);
    if (!audit) { res.status(404).json({ error: 'Stock count not found.' }); return; }
    const live = await buildReport(audit);
    const report = audit.status === 'completed' && audit.result
      ? { ...live, ...JSON.parse(JSON.stringify(audit.result)) }
      : live;
    res.json({ audit: summary(audit), report });
  } catch (error) {
    console.error('Audit get error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/audits/:id/scan { code } — any staff member can count into an open audit
router.post('/:id/scan', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const audit = await StockAudit.findById(req.params.id);
    if (!audit) { res.status(404).json({ error: 'Stock count not found.' }); return; }
    if (audit.status !== 'open') { res.status(400).json({ error: `This count is ${audit.status}.` }); return; }
    const code = cleanCode(req.body?.code);
    if (!code) { res.status(400).json({ error: 'Scan or type a code.' }); return; }

    const by = { by_id: req.user!.id, by_name: req.user!.full_name };
    const item = await findByCode(code);
    let scan;
    if (!item) {
      scan = await AuditScan.create({ audit_id: audit._id, code, result: 'unknown', detail: 'No piece has this code — check the tag', ...by });
    } else {
      const base = { audit_id: audit._id, code, inventory_id: item._id, item_code: item.item_code, item_name: item.item_name, ...by };
      const { state, detail } = await pieceState(item);
      if (state !== 'available') {
        scan = await AuditScan.create({ ...base, result: state, detail: `On the shelf, but the books say ${detail}` });
      } else if (!inScope(audit, item)) {
        scan = await AuditScan.create({ ...base, result: 'out_of_scope', detail: `${item.category}${item.location ? ` · ${item.location}` : ''} — not part of this count` });
      } else {
        try {
          scan = await AuditScan.create({ ...base, result: 'found', detail: `${item.purity} · ${Number(item.net_weight).toFixed(3)} g` });
        } catch (err: any) {
          if (err.code !== 11000) throw err;
          const first = await AuditScan.findOne({ audit_id: audit._id, inventory_id: item._id, result: 'found' });
          scan = await AuditScan.create({ ...base, result: 'duplicate', detail: `Already counted by ${first?.by_name || 'someone'}` });
        }
      }
    }
    const [found, expected] = await Promise.all([
      AuditScan.countDocuments({ audit_id: audit._id, result: 'found' }),
      Inventory.countDocuments(shelfFilter(audit)),
    ]);
    broadcast(req, 'audit_changed', { id: audit._id, action: 'scan', result: scan.result, found });
    res.status(201).json({ scan: { ...scan.toJSON(), label: RESULT_LABEL[scan.result] }, progress: { found, expected } });
  } catch (error) {
    console.error('Audit scan error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// DELETE /api/audits/:id/scans/:scanId — undo a scan (your own, or anyone's with audit permission)
router.delete('/:id/scans/:scanId', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!mongoose.isValidObjectId(req.params.scanId)) { res.status(400).json({ error: 'Invalid scan.' }); return; }
    const audit = await StockAudit.findById(req.params.id);
    if (!audit || audit.status !== 'open') { res.status(400).json({ error: 'Only scans in a running count can be undone.' }); return; }
    const scan = await AuditScan.findOne({ _id: req.params.scanId, audit_id: audit._id });
    if (!scan) { res.status(404).json({ error: 'Scan not found.' }); return; }
    if (String(scan.by_id) !== req.user!.id && !(await can(req, 'stock_audit'))) {
      res.status(403).json({ error: 'You can only undo your own scans.' });
      return;
    }
    await scan.deleteOne();
    broadcast(req, 'audit_changed', { id: audit._id, action: 'undo' });
    res.json({ message: 'Scan removed.' });
  } catch (error) {
    console.error('Audit undo error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/audits/:id/complete { notes } — freeze the result
router.post('/:id/complete', authenticate, allow('stock_audit'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const audit = await StockAudit.findById(req.params.id);
    if (!audit) { res.status(404).json({ error: 'Stock count not found.' }); return; }
    if (audit.status !== 'open') { res.status(400).json({ error: `This count is already ${audit.status}.` }); return; }
    const r = await buildReport(audit);
    const result = {
      expected: r.expected, found: r.found, missing: r.missing, missing_weight: r.missing_weight, missing_value: r.missing_value,
      on_approval: r.on_approval, problems: r.problems, missing_items: r.missing_items,
    };
    // Atomic: two managers pressing "Complete" together close it once
    const done = await StockAudit.findOneAndUpdate(
      { _id: audit._id, status: 'open' },
      { status: 'completed', completed_at: new Date(), completed_by_name: req.user!.full_name, notes: String(req.body?.notes || '').slice(0, 1000), result },
      { new: true },
    );
    if (!done) { res.status(409).json({ error: 'This count was just closed at another counter.' }); return; }
    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'audit_completed', entity_type: 'audit', entity_id: done._id,
      description: `Completed stock count ${done.audit_no}: ${r.found}/${r.expected} counted, ${r.missing} missing`,
    });
    broadcast(req, 'audit_changed', { id: done._id, action: 'completed', audit_no: done.audit_no, missing: r.missing });
    res.json({ audit: summary(done), report: { ...r, ...result } });
  } catch (error) {
    console.error('Audit complete error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// POST /api/audits/:id/cancel
router.post('/:id/cancel', authenticate, allow('stock_audit'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const done = await StockAudit.findOneAndUpdate({ _id: req.params.id, status: 'open' }, { status: 'cancelled', completed_at: new Date(), completed_by_name: req.user!.full_name }, { new: true });
    if (!done) { res.status(400).json({ error: 'Only a running count can be cancelled.' }); return; }
    broadcast(req, 'audit_changed', { id: done._id, action: 'cancelled', audit_no: done.audit_no });
    res.json({ audit: summary(done) });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// GET /api/audits/:id/export.csv — missing pieces and problem scans for the owner / insurer
router.get('/:id/export.csv', authenticate, allow('stock_audit'), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const audit = await StockAudit.findById(req.params.id);
    if (!audit) { res.status(404).json({ error: 'Stock count not found.' }); return; }
    const r = await buildReport(audit);
    const missing = audit.status === 'completed' && audit.result ? audit.result.missing_items : r.missing_items;
    const rows = [
      ...missing.map(m => ['Missing', m.item_code, m.item_name, m.category, m.purity, m.net_weight, m.huid, m.location, Math.round(m.value), '', '']),
      ...r.problem_scans.map((s: any) => [RESULT_LABEL[s.result], s.item_code || s.code, s.item_name, '', '', '', '', '', '', s.detail, s.by_name]),
    ];
    const csv = toCsv(['Status', 'Item code', 'Item', 'Category', 'Purity', 'Net wt (g)', 'HUID', 'Location', "Value at today's rate", 'Note', 'Scanned by'], rows);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename=${audit.audit_no}.csv` });
    res.send(csv);
  } catch (error) {
    console.error('Audit export error:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

export default router;
