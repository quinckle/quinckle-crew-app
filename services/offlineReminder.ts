/**
 * "Still offline?" reminders for Go offline (stores/goOffline).
 *
 * Local notifications, so they work with the app closed: the first 45 minutes
 * after going offline, then every hour after that, for the rest of the day.
 * Nobody is switched back online behind their back; the 4 am reset on the
 * server ends it. Cancelled the moment they come back online.
 *
 * While the app is open and offline the notification handler mutes alerts, but
 * the offline screen is already on show then, so nothing is lost.
 */

import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const KEY = 'offline-reminder-ids';
const FIRST_MIN = 45;
const EVERY_MIN = 60;
const COUNT = 8;

export async function scheduleOfflineReminders(sinceIso: string | null): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    await cancelOfflineReminders();
    const since = sinceIso ? Date.parse(sinceIso) : Date.now();
    const ids: string[] = [];
    for (let i = 0; i < COUNT; i++) {
      const at = since + (FIRST_MIN + i * EVERY_MIN) * 60_000;
      if (at <= Date.now() + 5_000) continue;
      const mins = FIRST_MIN + i * EVERY_MIN;
      const label = mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
      const id = await Notifications.scheduleNotificationAsync({
        content: {
          title: 'Still offline',
          body: `You've been offline for ${label}. Back at work? Open the app to go online.`,
          data: { type: 'offline_reminder' },
          ...(Platform.OS === 'android' ? { channelId: 'crew-alerts' } : {}),
        },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(at) },
      });
      ids.push(id);
    }
    await AsyncStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    // Reminders are a nicety; never break going offline over them.
  }
}

export async function cancelOfflineReminders(): Promise<void> {
  if (Platform.OS === 'web') return;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const ids: string[] = raw ? JSON.parse(raw) : [];
    await Promise.all(ids.map(id => Notifications.cancelScheduledNotificationAsync(id).catch(() => {})));
    await AsyncStorage.removeItem(KEY);
  } catch { /* non-fatal */ }
}
