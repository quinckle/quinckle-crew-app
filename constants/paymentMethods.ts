/**
 * One colour and one icon per payment method, the same in the Crew app and the
 * Partner app (Partner: utils/paymentMethods.ts, components/reports/PaymentMix).
 * Change a value here and change it there too.
 */
import type { ComponentProps } from 'react';
import type { Ionicons } from '@expo/vector-icons';

export const PAYMENT_HUES = {
  cash: '#14B8A6',
  upi: '#F35D3B',
  card: '#8B5CF6',
  gateway: '#3B82F6',
} as const;

export type PaymentIcon = ComponentProps<typeof Ionicons>['name'];

export const PAYMENT_ICONS: Record<'cash' | 'upi' | 'card' | 'other', PaymentIcon> = {
  cash: 'cash-outline',
  upi: 'qr-code-outline',
  card: 'card-outline',
  other: 'wallet-outline',
};

/** A hue at ~16% for chip and icon backgrounds. */
export const soft = (hue: string) => hue + '29';
