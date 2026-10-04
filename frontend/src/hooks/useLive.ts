import { useEffect } from 'react';
import { useSelector } from 'react-redux';
import { io } from 'socket.io-client';
import toast from 'react-hot-toast';
import type { RootState } from '../store';
import { useAppDispatch } from '../store';
import { bump, setConnected, setOnline } from '../store/slices/liveSlice';
import type { LiveTopic } from '../store/slices/liveSlice';
import { useSettingsLoader } from './useSettings';

/** Re-render key for a topic; add it to a page's effect deps to auto-refresh on remote changes. */
export const useLiveVersion = (topic: LiveTopic) => useSelector((s: RootState) => s.live.versions[topic]);

const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN')}`;

/** One socket per signed-in session: keeps every counter's screens in sync. */
export const useLiveConnection = () => {
  const dispatch = useAppDispatch();
  const token = useSelector((s: RootState) => s.auth.token);
  const me = useSelector((s: RootState) => s.auth.user?.id);
  const { loadFull, loadPublic } = useSettingsLoader();

  useEffect(() => {
    if (!token) return;
    const socket = io(import.meta.env.VITE_SOCKET_URL || window.location.origin, { auth: { token }, transports: ['websocket', 'polling'] });
    const fromOther = (p: any) => p?.actor && p.actor.id !== me;
    const who = (p: any) => `${p.actor?.name} (${p.actor?.role})`;

    socket.on('connect', () => dispatch(setConnected(true)));
    socket.on('disconnect', () => dispatch(setConnected(false)));
    socket.on('presence', (users) => dispatch(setOnline(users)));

    socket.on('invoice_created', (p) => {
      dispatch(bump(['billing', 'accounts', 'inventory', 'schemes', 'orders']));
      if (fromOther(p)) toast(`${who(p)} billed ${p.invoice_number} · ${inr(p.grand_total)}`, { icon: '🧾' });
    });
    socket.on('invoice_updated', (p) => {
      dispatch(bump(['billing', 'accounts', 'inventory']));
      const verb: Record<string, string> = { payment: 'received a payment on', cancelled: 'cancelled', converted: 'converted approval', returned: 'took back approval' };
      if (fromOther(p)) toast(`${who(p)} ${verb[p.action] || 'updated'} ${p.invoice_number}`, { icon: '🔄' });
    });
    socket.on('inventory_changed', (p) => {
      dispatch(bump(['inventory']));
      if (fromOther(p) && p.action === 'added') toast(`${who(p)} added ${p.item_name}`, { icon: '📦' });
    });
    socket.on('accounts_changed', () => dispatch(bump(['accounts'])));
    socket.on('audit_changed', (p) => {
      dispatch(bump(['audit']));
      if (fromOther(p) && p.action === 'started') toast(`${who(p)} started stock count ${p.audit_no} — scan pieces from any counter`, { icon: '📋' });
      if (fromOther(p) && p.action === 'completed') toast(`${who(p)} completed ${p.audit_no}: ${p.missing} missing`, { icon: '📋' });
    });
    socket.on('schemes_changed', (p) => {
      dispatch(bump(['schemes', 'accounts']));
      if (fromOther(p) && p.action === 'installment') toast(`${who(p)} collected a scheme instalment from ${p.customer_name}`, { icon: '🪙' });
      if (fromOther(p) && p.action === 'enrolled') toast(`${who(p)} enrolled ${p.customer_name} in a gold scheme`, { icon: '🪙' });
    });
    socket.on('orders_changed', (p) => {
      dispatch(bump(['orders', 'accounts']));
      const verbs: Record<string, string> = { created: 'booked', ready: 'marked ready', delivered: 'delivered', cancelled: 'cancelled' };
      if (fromOther(p) && verbs[p.action]) toast(`${who(p)} ${verbs[p.action]} ${p.order_no}${p.customer_name ? ` · ${p.customer_name}` : ''}`, { icon: '🛠️' });
    });
    // InvyoX suspended or restored this store (or its licence lease ran out / was renewed)
    socket.on('licence_changed', () => { loadPublic(); loadFull().catch(() => undefined); });
    socket.on('plugins_changed', () => dispatch(bump(['plugins', 'support'])));
    // InvyoX support acting in a session the owner approved
    socket.on('support_changed', (p) => {
      dispatch(bump(['support']));
      if (p?.action === 'session_joined') toast(`${p.agent} from InvyoX support joined your support session`, { icon: '🛟' });
      if (p?.action === 'approval_needed') toast('InvyoX support is asking for your approval — open Support', { icon: '🛟' });
      if (p?.action === 'command' && p.status === 'succeeded') toast('InvyoX support made an approved change — see Support → History', { icon: '🛟' });
    });
    socket.on('settings_changed', (p) => {
      loadFull().catch(() => undefined);
      dispatch(bump(['settings', 'inventory', 'support']));
      if (fromOther(p) && p.action === 'rates') toast(`${who(p)} updated today's rates`, { icon: '💰' });
    });

    return () => { socket.disconnect(); };
  }, [token, me, dispatch, loadFull, loadPublic]);
};
