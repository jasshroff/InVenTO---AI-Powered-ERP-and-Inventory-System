import { useCallback } from 'react';
import { useSelector } from 'react-redux';
import type { RootState } from '../store';
import { useAppDispatch } from '../store';
import { settingsAPI } from '../services/api';
import { fullLoaded, publicLoaded, publicFailed, publicLoading } from '../store/slices/settingsSlice';
import { setStates } from '../utils/business';

/** Full store profile (null until loaded after sign-in). */
export const useSettings = () => useSelector((state: RootState) => state.settings.full);

export const useCurrentUser = () => useSelector((state: RootState) => state.auth.user);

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
