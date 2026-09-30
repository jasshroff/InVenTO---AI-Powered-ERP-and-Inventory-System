import Settings, { ISettings } from '../models/Settings';

let cached: ISettings | null = null;

/** Returns the single store settings document, creating an empty one on first use. */
export const getSettings = async (): Promise<ISettings> => {
  if (cached) return cached;
  cached = await Settings.findOneAndUpdate(
    { key: 'store' },
    { $setOnInsert: { key: 'store' } },
    { new: true, upsert: true },
  );
  return cached!;
};

export const invalidateSettings = (): void => {
  cached = null;
};

/** Fields safe to expose before login (branding on the sign-in and setup screens). */
export const publicSettings = (s: ISettings) => ({
  setup_completed: s.setup_completed,
  business_type: s.business_type,
  business_name: s.business_name,
  tagline: s.tagline,
  logo: s.logo,
  city: s.city,
  state: s.state,
});
