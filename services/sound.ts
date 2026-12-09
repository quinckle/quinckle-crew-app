/**
 * Small shared sound-effect player (expo-av). Fire-and-forget: failures are
 * swallowed — a sound must never break a business flow.
 */

import { Platform } from 'react-native';
import { Audio } from 'expo-av';

export async function play(file: number): Promise<void> {
  try {
    // Without staysActiveInBackground, expo-av on Android refuses audio focus
    // once the app is minimised, so a new-order voice line pushed over Ably to
    // a backgrounded phone was silently dropped. iOS suspends JS in the
    // background anyway, so leave its audio session as it was.
    await Audio.setAudioModeAsync({
      playsInSilentModeIOS: true,
      staysActiveInBackground: Platform.OS === 'android',
    });
    const { sound } = await Audio.Sound.createAsync(file);
    await sound.playAsync();
    sound.setOnPlaybackStatusUpdate((s) => {
      if (s.isLoaded && s.didJustFinish) void sound.unloadAsync();
    });
  } catch { /* non-fatal */ }
}

/** Warm two-note marimba tap (C5→G5) — payment collected. */
export function playPaymentSuccess(): void {
  void play(require('../assets/audio/payment_success.wav'));
}

/** One bright bell ting — a device paired or a person signed in. */
export function playSuccessTing(): void {
  void play(require('../assets/audio/success_ting.wav'));
}

/** Three soft falling notes (E5→B4→G4) — this phone just went offline. */
export function playGoOffline(): void {
  void play(require('../assets/audio/go_offline.wav'));
}

/** Three rising notes (C5→E5→G5) — back online. */
export function playGoOnline(): void {
  void play(require('../assets/audio/go_online.wav'));
}
