import { Router, Response } from 'express';
import { AuthRequest, authenticate, authorize } from '../middleware/auth';
import { PLUGIN_DATASETS, PluginDataset } from '../support/protocol';
import { applyAsOwner } from '../support/commands';
import { PluginInstallation, IPluginInstallation } from '../plugins/models';
import { PluginError, runPlugin } from '../plugins/sandbox';
import { cleanReport, cleanWidget, loadDatasets, rangeFrom } from '../plugins/datasets';
import { broadcast } from '../utils/realtime';
import '../plugins/handlers';

/**
 * Add-ons installed for this store: list them, run their reports and dashboard figures, and (owner)
 * switch them on/off or remove them. Add-on code only ever runs inside the sandbox.
 */
const router = Router();
router.use(authenticate);

const view = (p: IPluginInstallation, owner: boolean) => ({
  plugin_id: p.plugin_id, version: p.version, name: p.manifest.name, description: p.manifest.description,
  enabled: p.enabled, roles: p.manifest.roles,
  data: (p.manifest.data as PluginDataset[]).map(d => ({ id: d, ...PLUGIN_DATASETS[d] })),
  reports: p.manifest.reports.map((r: any) => ({ id: r.id, title: r.title, description: r.description || '', params: r.params || [] })),
  widgets: p.manifest.widgets.map((w: any) => ({ id: w.id, title: w.title })),
  ...(owner ? { installed_at: (p as any).createdAt, updated_at: (p as any).updatedAt } : {}),
});

/** Add-ons this user may use (the owner also sees switched-off ones). */
const visible = async (req: AuthRequest) => {
  const owner = req.user!.role === 'admin';
  const all = await PluginInstallation.find(owner ? {} : { enabled: true }).sort({ createdAt: 1 });
  return all.filter(p => owner || (p.manifest.roles || []).includes(req.user!.role));
};

const fail = (res: Response, err: any) => {
  if (err instanceof PluginError) { res.status(502).json({ error: err.message }); return; }
  if (err?.status) { res.status(err.status).json({ error: err.message }); return; }
  console.error('Add-on error:', err);
  res.status(500).json({ error: 'Internal server error.' });
};

router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    res.json({ plugins: (await visible(req)).map(p => view(p, req.user!.role === 'admin')) });
  } catch (err) { fail(res, err); }
});

// Only declared, owner-approved datasets are loaded, and only those the report asks for
const datasetsFor = (p: IPluginInstallation, wanted: PluginDataset[]) => wanted.filter(d => p.manifest.data.includes(d));

const usable = async (req: AuthRequest, plugin_id: string) => {
  const p = (await visible(req)).find(x => x.plugin_id === plugin_id && x.enabled);
  if (!p) throw Object.assign(new Error('That add-on is not available.'), { status: 404 });
  return p;
};

/** Params a report declared, coerced to their types; anything else is dropped. */
const cleanParams = (declared: any[] = [], input: any = {}) => Object.fromEntries(declared.map(d => {
  const v = input?.[d.key];
  if (v === undefined || v === '') return [d.key, null];
  if (d.type === 'number') return [d.key, Number.isFinite(Number(v)) ? Number(v) : null];
  if (d.type === 'date') return [d.key, /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : null];
  return [d.key, String(v).slice(0, 200)];
}));

router.post('/:id/reports/:report', async (req: AuthRequest, res: Response) => {
  try {
    const p = await usable(req, String(req.params.id));
    const report = p.manifest.reports.find((r: any) => r.id === String(req.params.report));
    if (!report) { res.status(404).json({ error: 'Report not found.' }); return; }
    const params = cleanParams(report.params, req.body?.params);
    const data = await loadDatasets(datasetsFor(p, report.data), rangeFrom(params));
    res.json({ report: cleanReport(await runPlugin(p.code, 'reports', report.id, data, params)) });
  } catch (err) { fail(res, err); }
});

/** Every dashboard figure this user can see (each one fails independently). */
router.get('/widgets', async (req: AuthRequest, res: Response) => {
  try {
    const out = [];
    for (const p of (await visible(req)).filter(x => x.enabled)) {
      for (const w of p.manifest.widgets) {
        try {
          const data = await loadDatasets(datasetsFor(p, w.data), rangeFrom({}));
          out.push({ plugin_id: p.plugin_id, id: w.id, title: w.title, ...cleanWidget(await runPlugin(p.code, 'widgets', w.id, data, {})) });
        } catch (err: any) {
          out.push({ plugin_id: p.plugin_id, id: w.id, title: w.title, value: null, hint: '', error: err?.message || 'Failed' });
        }
      }
    }
    res.json({ widgets: out });
  } catch (err) { fail(res, err); }
});

// Owner: switch on/off or remove (audited, and undoable under Support → History)
const ownerActor = (req: AuthRequest) => ({ kind: 'owner' as const, id: req.user!.id, name: req.user!.full_name });

router.post('/:id/enabled', authorize('admin'), async (req: AuthRequest, res: Response) => {
  try {
    await applyAsOwner('plugin.set_enabled', { plugin_id: String(req.params.id), enabled: req.body?.enabled === true }, ownerActor(req));
    broadcast(req, 'plugins_changed', { plugin_id: req.params.id });
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.delete('/:id', authorize('admin'), async (req: AuthRequest, res: Response) => {
  try {
    await applyAsOwner('plugin.uninstall', { plugin_id: String(req.params.id) }, ownerActor(req));
    broadcast(req, 'plugins_changed', { plugin_id: req.params.id });
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

export default router;
