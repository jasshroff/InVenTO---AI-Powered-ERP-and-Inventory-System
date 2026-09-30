import { IMetalRates } from '../models/Settings';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Per-gram rate for an item from the store's current metal rates.
 * Gold (and diamond jewellery, which is priced on its gold setting) uses the karat rate;
 * lower karats without an explicit rate are derived from the 24K rate by purity.
 */
export const rateFor = (rates: IMetalRates | undefined, category: string, purity: string): number => {
  if (!rates) return 0;
  const p = String(purity || '').toUpperCase().replace(/\s/g, '');

  if (category === 'silver') {
    const fineness = parseInt(p, 10);
    if (!rates.silver) return 0;
    // Silver rate is quoted for 999 fine; scale for sterling etc.
    return fineness > 0 && fineness < 999 ? round2(rates.silver * fineness / 999) : rates.silver;
  }

  if (category === 'platinum') {
    const fineness = parseInt(p, 10);
    if (!rates.platinum) return 0;
    return fineness > 0 && fineness < 950 ? round2(rates.platinum * fineness / 950) : rates.platinum;
  }

  // gold & diamond
  const karat = parseInt(p, 10);
  const explicit: Record<number, number> = {
    24: rates.gold_24k, 22: rates.gold_22k, 18: rates.gold_18k, 14: rates.gold_14k,
  };
  if (explicit[karat]) return explicit[karat];
  if (rates.gold_24k && karat > 0 && karat <= 24) return round2(rates.gold_24k * karat / 24);
  return rates.gold_22k || 0;
};

export interface PricingInput {
  net_weight: number;
  wastage_pct?: number; // value addition / wastage charged as extra metal weight
  stone_value?: number;
  making_charge_type?: 'per_gram' | 'fixed' | 'percentage';
  making_charge?: number;
}

/** Metal value, making charge and pre-tax total for one piece at the given rate. */
export const priceItem = (item: PricingInput, rate: number) => {
  const chargeable = (item.net_weight || 0) * (1 + (item.wastage_pct || 0) / 100);
  const metal_value = round2(chargeable * rate);
  const charge = item.making_charge || 0;
  let making = 0;
  switch (item.making_charge_type) {
    case 'fixed': making = charge; break;
    case 'percentage': making = metal_value * charge / 100; break;
    default: making = charge * (item.net_weight || 0); // per_gram
  }
  const making_charge = round2(making);
  const stone_value = round2(item.stone_value || 0);
  return {
    metal_rate: rate,
    metal_value,
    making_charge,
    stone_value,
    item_total: round2(metal_value + making_charge + stone_value),
  };
};

export { round2 };
