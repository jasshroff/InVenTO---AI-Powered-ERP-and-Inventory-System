import { Router, Response } from 'express';
import { AuthRequest, authenticate } from '../middleware/auth';
import Activity from '../models/Activity';
import { runTool, inrWords, Role } from '../assistant/tools';
import { argsFor, quickRules, understand, stripWakeWord, EXAMPLES, Intent } from '../assistant/nlu';

const router = Router();

/** The intent model is trained from scratch and served by the AI service (ai-service/intent). */
const AI_URL = process.env.AI_SERVICE_URL || 'http://ai-service:8000';
const CONFIDENT = 0.55;   // act on the prediction
const PLAUSIBLE = 0.2;    // offer as "did you mean"

const INTENT_LABELS: Record<string, string> = {
  cash_position: 'Cash in hand', sales_summary: 'Sales', stock_summary: 'Stock summary', search_items: 'Find pieces',
  low_stock: 'Low stock', metal_rates: "Today's rates", update_rate: 'Change rates', customer_info: 'Customer details',
  receivables: 'Customer dues', payables: 'Supplier dues', scheme_status: 'Gold schemes', order_status: 'Orders & repairs',
  gst_summary: 'GST', profit_loss: 'Profit', expenses_summary: 'Expenses', old_gold_stock: 'Old gold',
  top_selling: 'Best sellers', invoice_lookup: 'Find a bill', approvals_pending: 'Approvals', navigate: 'Open a screen',
  greeting: 'Hello / help', out_of_scope: 'Something else',
};

const aiFetch = async (path: string, token: string, body?: any) => {
  const res = await fetch(`${AI_URL}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: token },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`AI service ${res.status}`);
  return res.json() as Promise<any>;
};

/** Turn ₹ amounts into words a text-to-speech voice reads naturally. */
const forSpeech = (text: string) => text
  .replace(/₹([\d,]+(?:\.\d+)?)\s*(lakh|crore)/g, '$1 $2 rupees')
  .replace(/₹([\d,]+)(?![\d,]*\s*(lakh|crore))/g, (_m, n) => {
    const v = Number(String(n).replace(/,/g, ''));
    return v >= 100000 ? `${inrWords(v).replace('₹', '')} rupees` : `${n} rupees`;
  })
  .replace(/\/g\b/g, ' per gram')
  .replace(/(\d)\s?g\b/g, '$1 grams')
  .replace(/\b22K\b/g, '22 carat').replace(/\b24K\b/g, '24 carat').replace(/\b18K\b/g, '18 carat');

const HELP = 'I can tell you cash in hand, sales for any day or month, stock and piece search, customer dues, gold schemes, repairs and orders, rates, GST, expenses and profit. Tap the mic and ask.';

// GET /api/assistant/status — model details for the panel
router.get('/status', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  let model: any = null;
  try { model = await aiFetch('/api/ai/intent/info', req.headers.authorization || ''); } catch { /* shown as offline */ }
  res.json({
    examples: EXAMPLES,
    intents: Object.entries(INTENT_LABELS).map(([id, label]) => ({ id, label })),
    model: model && {
      trained_at: model.trained_at, examples: model.examples, feedback: model.feedback_total, retraining: model.retraining,
      fresh_test_accuracy: model.fresh_test_accuracy, validation_accuracy: model.validation_accuracy_unseen_templates,
    },
  });
});

// POST /api/assistant/query { text, last_intent? }
router.post('/query', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const raw = String(req.body?.text || '').slice(0, 500);
    const question = stripWakeWord(raw);
    if (!question) {
      res.json({ reply: 'Yes? Ask me about sales, stock, cash, dues, schemes or repairs.', speech: 'Yes? How can I help?', source: 'rules' });
      return;
    }
    const ctx = { role: req.user!.role as Role, name: req.user!.full_name, userId: req.user!.id };
    const last: Intent | undefined = req.body?.last_intent?.tool ? req.body.last_intent : undefined;

    // A staff member picked the intent themselves ("did you mean…" / correction)
    const forced = String(req.body?.force_intent || '');
    let intent: Intent | undefined = INTENT_LABELS[forced] && forced !== 'out_of_scope'
      ? { tool: forced, args: forced === 'greeting' ? {} : argsFor(forced, question) }
      : quickRules(question, last);
    let source: 'rules' | 'model' | 'fallback' = 'rules';
    let confidence: number | undefined;
    let suggestions: { id: string; label: string }[] = [];

    if (!intent) {
      try {
        const pred = await aiFetch('/api/ai/intent', req.headers.authorization || '', { text: question });
        source = 'model';
        confidence = pred.confidence;
        const candidates = [{ intent: pred.intent, confidence: pred.confidence }, ...(pred.alternatives || [])]
          .filter((c: any) => !['out_of_scope', 'greeting'].includes(c.intent) && c.confidence >= PLAUSIBLE);
        if (pred.confidence >= CONFIDENT && !['out_of_scope'].includes(pred.intent)) {
          intent = { tool: pred.intent, args: pred.intent === 'greeting' ? {} : argsFor(pred.intent, question) };
        } else {
          suggestions = candidates.map((c: any) => ({ id: c.intent, label: INTENT_LABELS[c.intent] || c.intent }));
        }
      } catch (err) {
        // AI service down: fall back to keyword understanding so the counter keeps working
        console.error('Intent model unavailable:', (err as Error).message);
        intent = understand(question, last);
        source = 'fallback';
      }
    }

    let reply: string;
    let data;
    let action;
    if (intent?.tool === 'greeting') {
      reply = `Namaste ${ctx.name.split(' ')[0]}! ${HELP}`;
    } else if (intent) {
      ({ text: reply, data, action } = await runTool(intent.tool, intent.args, ctx));
    } else if (suggestions.length) {
      reply = `I'm not sure I understood. Did you mean ${suggestions.map(s => s.label.toLowerCase()).join(' or ')}?`;
    } else {
      reply = `Sorry, that's outside what I can help with. ${HELP}`;
    }

    await Activity.create({
      user_id: req.user!.id, user_name: req.user!.full_name, action: 'assistant_query', entity_type: 'assistant',
      description: `Asked InVenTO: “${question.slice(0, 120)}”`,
    }).catch(() => undefined);

    res.json({ reply, speech: forSpeech(reply), data, action, source, confidence, intent, suggestions });
  } catch (error) {
    console.error('Assistant error:', error);
    res.status(500).json({ error: 'The assistant ran into a problem.' });
  }
});

// POST /api/assistant/feedback { text, intent, predicted } — staff correct a wrong answer; the model retrains
router.post('/feedback', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const text = stripWakeWord(String(req.body?.text || '')).slice(0, 500);
    const intent = String(req.body?.intent || '');
    if (!text || !INTENT_LABELS[intent]) { res.status(400).json({ error: 'Choose what you meant.' }); return; }
    await aiFetch('/api/ai/intent/feedback', req.headers.authorization || '', { text, intent, predicted: req.body?.predicted || null });
    res.json({ ok: true, message: 'Thanks — InVenTO is learning from this.' });
  } catch (error) {
    console.error('Assistant feedback error:', error);
    res.status(502).json({ error: 'Could not reach the AI service to save that.' });
  }
});

export default router;
