import type { HotWindow } from '@bot-2ch/domain/hot';

const integer = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 0 });

/** Activity (勢い, posts per day): one decimal below 10, whole numbers above; 0 stays 0. */
export const formatRate = (rate: number): string => {
  if (rate === 0) return '0';
  const tenths = Math.round(rate * 10) / 10;
  return tenths < 10 ? tenths.toFixed(1) : integer.format(rate);
};

export const HOT_WINDOW_LABELS: readonly { readonly window: HotWindow; readonly label: string }[] = [
  { window: '1h', label: 'Past hour' },
  { window: '24h', label: 'Past 24 hours' },
  { window: '7d', label: 'Past 7 days' },
];
