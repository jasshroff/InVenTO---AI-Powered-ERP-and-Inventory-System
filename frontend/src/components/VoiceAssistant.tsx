import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Mic, MicOff, Send, X, Volume2, VolumeX, Sparkles, Radio, ThumbsDown } from 'lucide-react';
import { assistantAPI, settingsAPI, apiError } from '../services/api';
import { useAppDispatch } from '../store';
import { ratesUpdated } from '../store/slices/settingsSlice';
import { useCurrentUser } from '../hooks/useSettings';

interface Turn {
  role: 'user' | 'assistant';
  text: string;
  question?: string;   // the question this answer responds to (for corrections)
  intent?: string;
  data?: { kind: 'kpis' | 'table'; title?: string; items?: { label: string; value: string }[]; columns?: string[]; rows?: any[][] };
  action?: { type: 'navigate' | 'confirm_rate'; path?: string; rates?: Record<string, number>; label?: string };
  suggestions?: { id: string; label: string }[];
  source?: string;
  done?: boolean;
  correcting?: boolean;
}

// Web Speech API (Chrome / Edge / Safari). Types aren't in the TS DOM lib, so keep them loose.
const SpeechRecognitionImpl: any = typeof window !== 'undefined' ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) : null;

const storage = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

/**
 * InVenTO assistant. The microphone is used only while the user has clicked the mic button —
 * there is no background or wake-word listening. Questions are understood by InVenTO's own
 * intent model (trained from scratch in the AI service); no external AI service is called.
 */
export default function VoiceAssistant() {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const user = useCurrentUser();
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [muted, setMuted] = useState(storage.get('invento_mute') === '1');
  const [lang, setLang] = useState(storage.get('invento_lang') || 'en-IN');
  const [status, setStatus] = useState<{ examples: string[]; intents: { id: string; label: string }[]; model: any }>({ examples: [], intents: [], model: null });

  const lastIntent = useRef<any>(null);
  const recRef = useRef<any>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const supported = Boolean(SpeechRecognitionImpl);
  const first = user?.full_name?.split(' ')[0] || '';

  useEffect(() => {
    if (open) assistantAPI.status().then(r => setStatus(r.data)).catch(() => undefined);
  }, [open]);
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); }, [turns, interim]);
  useEffect(() => { storage.set('invento_mute', muted ? '1' : '0'); if (muted) window.speechSynthesis?.cancel(); }, [muted]);
  useEffect(() => { storage.set('invento_lang', lang); }, [lang]);
  // Never keep the microphone open once the panel closes or the page changes
  useEffect(() => () => { recRef.current?.abort?.(); window.speechSynthesis?.cancel(); }, []);

  const speak = useCallback((text: string) => {
    if (muted || !('speechSynthesis' in window) || !text) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voices = window.speechSynthesis.getVoices();
    u.voice = voices.find(v => v.lang === lang) || voices.find(v => v.lang === 'en-IN') || null;
    u.lang = lang;
    u.rate = 1.02;
    window.speechSynthesis.speak(u);
  }, [muted, lang]);

  const ask = useCallback(async (raw: string, forceIntent?: string) => {
    const text = raw.trim();
    if (!text) return;
    setInput('');
    setInterim('');
    if (!forceIntent) setTurns(t => [...t, { role: 'user', text }]);
    setBusy(true);
    try {
      const res = await assistantAPI.query({ text, last_intent: lastIntent.current, force_intent: forceIntent });
      const d = res.data;
      lastIntent.current = d.intent || null;
      setTurns(t => [...t, {
        role: 'assistant', text: d.reply, question: text, intent: d.intent?.tool, data: d.data, action: d.action,
        suggestions: d.suggestions, source: d.source,
      }]);
      speak(d.speech || d.reply);
      if (d.action?.type === 'navigate' && d.intent?.tool === 'navigate' && d.action.path) navigate(d.action.path);
    } catch (err) {
      const msg = apiError(err, 'The assistant could not answer.');
      setTurns(t => [...t, { role: 'assistant', text: msg }]);
    } finally {
      setBusy(false);
    }
  }, [navigate, speak]);

  // ── Click-to-talk: listens for one question, then the mic turns off ──────
  const stopListening = () => { recRef.current?.stop(); setListening(false); };
  const listenOnce = () => {
    if (!supported) { toast.error('Voice needs Chrome, Edge or Safari. You can still type your question.'); return; }
    if (listening) { stopListening(); return; }
    window.speechSynthesis?.cancel();
    const rec = new SpeechRecognitionImpl();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e: any) => {
      let finalText = '';
      let partial = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
        else partial += e.results[i][0].transcript;
      }
      setInterim(partial);
      if (finalText) ask(finalText);
    };
    rec.onerror = (e: any) => {
      if (e.error === 'not-allowed') toast.error('Allow microphone access to talk to InVenTO.');
      else if (e.error !== 'no-speech' && e.error !== 'aborted') toast.error(`Voice error: ${e.error}`);
    };
    rec.onend = () => { setListening(false); setInterim(''); };
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const close = () => { setOpen(false); recRef.current?.abort?.(); setListening(false); window.speechSynthesis?.cancel(); };

  const teach = async (turnIndex: number, intent: string) => {
    const turn = turns[turnIndex];
    if (!turn.question) return;
    setTurns(t => t.map((x, i) => (i === turnIndex ? { ...x, correcting: false, suggestions: [] } : x)));
    try {
      await assistantAPI.feedback({ text: turn.question, intent, predicted: turn.intent });
      toast.success('Thanks — InVenTO will learn from this');
    } catch (err) { toast.error(apiError(err, 'Could not save the correction.')); }
    ask(turn.question, intent);
  };

  const confirmRates = async (turnIndex: number, rates: Record<string, number>) => {
    try {
      const res = await settingsAPI.updateRates(rates);
      dispatch(ratesUpdated(res.data.metal_rates));
      setTurns(t => t.map((x, i) => (i === turnIndex ? { ...x, done: true } : x)).concat({ role: 'assistant', text: "Done — today's rates are updated for every counter." }));
      speak("Done. Today's rates are updated.");
    } catch (err) {
      toast.error(apiError(err, 'Could not update rates.'));
    }
  };

  const m = status.model;

  return (
    <>
      <button className="va-orb" title="Ask InVenTO" onClick={() => (open ? close() : setOpen(true))}>
        <Sparkles size={22} />
      </button>

      {open && (
        <div className="va-panel" role="dialog" aria-label="InVenTO assistant">
          <div className="va-head">
            <div>
              <strong>InVenTO assistant</strong>
              <span>
                {m ? `Own model · ${Math.round((m.fresh_test_accuracy || 0) * 100)}% on unseen test phrases${m.feedback ? ` · learned ${m.feedback} correction${m.feedback === 1 ? '' : 's'}` : ''}${m.retraining ? ' · learning…' : ''}`
                  : 'Answers from your data'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <select className="va-lang" value={lang} onChange={e => setLang(e.target.value)} title="Speech language">
                <option value="en-IN">English (India)</option><option value="hi-IN">हिन्दी</option>
              </select>
              <button className="btn btn-ghost btn-sm btn-icon" title={muted ? 'Unmute replies' : 'Mute replies'} onClick={() => setMuted(!muted)}>{muted ? <VolumeX size={15} /> : <Volume2 size={15} />}</button>
              <button className="btn btn-ghost btn-sm btn-icon" title="Close" onClick={close}><X size={15} /></button>
            </div>
          </div>

          <div className="va-body" ref={scrollRef}>
            {turns.length === 0 && (
              <div className="va-welcome">
                <p>Namaste{first ? ` ${first}` : ''}! Tap the mic and ask, or type. The mic only listens while you've clicked it.</p>
                <div className="va-examples">
                  {status.examples.slice(0, 8).map(ex => <button key={ex} onClick={() => ask(ex)}>{ex}</button>)}
                </div>
                {!supported && <p className="field-hint">Voice input needs Chrome, Edge or Safari on this device — typing works everywhere.</p>}
              </div>
            )}
            {turns.map((t, i) => (
              <div key={i} className={`va-turn ${t.role}`}>
                <div className="va-bubble">{t.text}</div>
                {t.data?.kind === 'kpis' && (
                  <div className="va-card">
                    {t.data.title && <div className="va-card-title">{t.data.title}</div>}
                    <div className="va-kpis">{t.data.items?.map(k => <div key={k.label}><span>{k.label}</span><strong>{k.value}</strong></div>)}</div>
                  </div>
                )}
                {t.data?.kind === 'table' && (
                  <div className="va-card">
                    {t.data.title && <div className="va-card-title">{t.data.title}</div>}
                    <div style={{ overflowX: 'auto' }}>
                      <table className="va-table">
                        <thead><tr>{t.data.columns?.map(c => <th key={c}>{c}</th>)}</tr></thead>
                        <tbody>{t.data.rows?.map((r, ri) => <tr key={ri}>{r.map((c, ci) => <td key={ci}>{c}</td>)}</tr>)}</tbody>
                      </table>
                    </div>
                  </div>
                )}
                {t.suggestions && t.suggestions.length > 0 && (
                  <div className="va-chips">{t.suggestions.map(s => <button key={s.id} onClick={() => teach(i, s.id)}>{s.label}</button>)}</div>
                )}
                {t.action?.type === 'navigate' && t.action.path && (
                  <button className="btn btn-secondary btn-sm va-action" onClick={() => navigate(t.action!.path!)}>{t.action.label || 'Open'} →</button>
                )}
                {t.action?.type === 'confirm_rate' && t.action.rates && !t.done && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn btn-primary btn-sm va-action" onClick={() => confirmRates(i, t.action!.rates!)}>✓ {t.action.label || 'Confirm'}</button>
                    <button className="btn btn-ghost btn-sm va-action" onClick={() => setTurns(x => x.map((y, j) => (j === i ? { ...y, done: true } : y)))}>Cancel</button>
                  </div>
                )}
                {t.role === 'assistant' && t.question && !t.suggestions?.length && (
                  t.correcting ? (
                    <div className="va-chips">
                      <span>What did you mean?</span>
                      {status.intents.filter(x => x.id !== t.intent).map(x => <button key={x.id} onClick={() => teach(i, x.id)}>{x.label}</button>)}
                    </div>
                  ) : (
                    <button className="va-wrong" onClick={() => setTurns(x => x.map((y, j) => (j === i ? { ...y, correcting: true } : y)))}>
                      <ThumbsDown size={11} /> Not what I asked
                    </button>
                  )
                )}
              </div>
            ))}
            {interim && <div className="va-turn user"><div className="va-bubble interim">{interim}…</div></div>}
            {busy && <div className="va-turn assistant"><div className="va-bubble"><span className="va-typing"><i /><i /><i /></span></div></div>}
          </div>

          <form className="va-input" onSubmit={e => { e.preventDefault(); ask(input); }}>
            <button type="button" className={`va-mic ${listening ? 'on' : ''}`} onClick={listenOnce} title={listening ? 'Stop listening' : 'Click and speak'}>
              {listening ? <Radio size={18} /> : <Mic size={18} />}
            </button>
            <input value={input} onChange={e => setInput(e.target.value)} placeholder={listening ? 'Listening… speak now' : 'Ask about sales, stock, cash, dues…'} />
            <button type="submit" className="btn btn-primary btn-sm btn-icon" disabled={!input.trim() || busy}><Send size={15} /></button>
          </form>
          {listening && <div className="va-listening"><MicOff size={12} /> Mic is on — it turns off after your question</div>}
        </div>
      )}
    </>
  );
}
