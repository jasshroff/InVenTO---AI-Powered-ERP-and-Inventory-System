import { useCallback } from 'react';
import { useSelector } from 'react-redux';
import type { RootState } from '../store';
import { useAppDispatch } from '../store';
import { settingsAPI } from '../services/api';
import { fullLoaded, publicLoaded, publicFailed, publicLoading } from '../store/slices/settingsSlice';
import { setStates } from '../utils/business';
import { PAYMENT_MODES } from '../utils/payments';
import { DEFAULT_ITEM_TYPES } from '../utils/business';
import type { ItemType } from '../utils/business';

/** The store's item types (Settings → Item types), or the built-in list until settings load. */
export const useItemTypes = (): ItemType[] => {
  const types = useSelector((state: RootState) => (state.settings.full as { item_types?: ItemType[] } | null)?.item_types);
  return types && types.length ? types : DEFAULT_ITEM_TYPES;
};

/** Full store profile (null until loaded after sign-in). */
export const useSettings = () => useSelector((state: RootState) => state.settings.full);

export const useCurrentUser = () => useSelector((state: RootState) => state.auth.user);

/** Is the signed-in user allowed this action? The owner always is; others per Settings → Roles. */
export const useCan = () => {
  const user = useCurrentUser();
  const perms = useSelector((state: RootState) => state.settings.full?.role_permissions);
  return useCallback((perm: string) => {
    if (!user) return false;
    if (user.role === 'admin') return true;
    const list = perms?.[user.role as 'manager' | 'salesperson'];
    return Array.isArray(list) && list.includes(perm);
  }, [user, perms]);
};

/** Feature switches from Settings → Features (all on until settings load). */
export const useModules = () => {
  const modules = useSelector((state: RootState) => state.settings.full?.modules);
  return useCallback((name: string) => (modules ? (modules as any)[name] !== false : true), [modules]);
};

/** Loaders shared by the app shell, setup wizard and settings page. */
export const useSettingsLoader = () => {
  const dispatch = useAppDispatch();

  const loadPublic = useCallback(async () => {
    dispatch(publicLoading());
    try {
      const res = await settingsAPI.getPublic();
      setStates(res.data.states);
      dispatch(publicLoaded(res.data));
    } catch {
      dispatch(publicFailed());
    }
  }, [dispatch]);

  const loadFull = useCallback(async () => {
    const res = await settingsAPI.get();
    dispatch(fullLoaded(res.data.settings));
    return res.data.settings;
  }, [dispatch]);

  return { loadPublic, loadFull };
};

/** Billing rules from Settings → Billing rules, with the legal defaults until settings load. */
export const useBillingRules = () => {
  const s = useSelector((state: RootState) => state.settings.full);
  const r = s?.billing_rules;
  const modes = PAYMENT_MODES.filter(m => !r?.payment_modes || r.payment_modes.includes(m.id));
  const cashLimit = s?.enforce_cash_limit === false ? Infinity : r?.cash_limit ?? 200000;
  const roundTotal = (exact: number) => {
    const mode = r?.round_off || 'rupee';
    if (mode === 'none') return Math.round(exact * 100) / 100;
    if (mode === 'ten') return Math.round(exact / 10) * 10;
    return Math.round(exact);
  };
  return {
    modes: modes.length ? modes : PAYMENT_MODES,
    defaultMode: (modes[0] || PAYMENT_MODES[0]).id,
    cashLimit,
    panThreshold: r?.pan_threshold ?? 200000,
    walkInLimit: r?.walk_in_limit ?? 0,
    oldGoldPurity: r?.default_old_gold_purity ?? 91.6,
    oldGoldDeduction: r?.default_old_gold_deduction ?? 2,
    roundTotal,
  };
};
