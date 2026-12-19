/**
 * AnniversarySheet — Quinckle's 1st anniversary thank-you for the crew.
 *
 * A bottom sheet in the same layout as the "new app" sheet, with the glowing
 * "1 Year Anniversary" artwork. Staff don't pay for plans, so there is no
 * offer here: just a thank-you and "Got it".
 *
 * Shows once per device, the first time someone is signed in between 13 Dec
 * and 23 Dec 2026 (IST). It is marked seen the moment it shows, so a killed
 * app or the next shift doesn't bring it back.
 *
 * Dev app (update channel "dev"): the date window is ignored so it can be
 * tested any day; it still shows only once.
 *
 * Twin of the partner app's AnniversarySheet — keep the two in step.
 * Built from Animated (native driver) and expo-linear-gradient, both already
 * bundled: ships OTA, no fingerprint change.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LinearGradient } from 'expo-linear-gradient';
import { BottomSheet } from './BottomSheet';
import { useAuth } from '../../context/AuthContext';
import { IS_DEV_ENVIRONMENT } from '../../constants/env';
import { QuinckleColors } from '../../constants/Colors';

const WINDOW_START = Date.parse('2026-12-13T00:00:00+05:30');
const WINDOW_END = Date.parse('2026-12-24T00:00:00+05:30');
const SEEN_KEY = 'anniversary-1:sheet-seen';
/** Let the splash and table screen settle first. */
const OPEN_DELAY_MS = 1200;

const ART = require('../../assets/images/anniversary/one-year.webp');

class Quiet extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { /* decorative only — never surface */ }
  render() { return this.state.failed ? null : this.props.children; }
}

function inWindow(): boolean {
  if (IS_DEV_ENVIRONMENT) return true;
  const now = Date.now();
  return now >= WINDOW_START && now < WINDOW_END;
}

function Sheet() {
  const { role, isRestoring } = useAuth();
  const [open, setOpen] = useState(false);

  const art = useRef(new Animated.Value(0)).current;
  const lines = useRef([0, 1, 2].map(() => new Animated.Value(0))).current;

  const signedIn = !isRestoring && role != null;

  useEffect(() => {
    if (!signedIn || !inWindow()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        if (await AsyncStorage.getItem(SEEN_KEY)) return;
        timer = setTimeout(() => {
          if (cancelled) return;
          setOpen(true);
          void AsyncStorage.setItem(SEEN_KEY, new Date().toISOString()).catch(() => {});
        }, OPEN_DELAY_MS);
      } catch { /* storage unreadable: skip rather than risk showing it every time */ }
    })();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [signedIn]);

  // Sheet slides up, the 1 lights up from dark, then the words, one after another.
  useEffect(() => {
    if (!open) return;
    art.setValue(0);
    lines.forEach((v) => v.setValue(0));
    Animated.parallel([
      Animated.timing(art, { toValue: 1, duration: 1000, delay: 250, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      ...lines.map((v, i) =>
        Animated.timing(v, { toValue: 1, duration: 450, delay: 650 + i * 80, easing: Easing.out(Easing.cubic), useNativeDriver: true })),
    ]).start();
  }, [open, art, lines]);

  const rise = (v: Animated.Value) => ({
    opacity: v,
    transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }],
  });

  const close = () => setOpen(false);

  return (
    <BottomSheet visible={open} onClose={close} maxWidth={460}>
      <View style={styles.artWrap}>
        <Animated.Image
          source={ART}
          resizeMode="cover"
          style={[styles.art, {
            opacity: art,
            transform: [{ scale: art.interpolate({ inputRange: [0, 1], outputRange: [1.06, 1] }) }],
          }]}
          accessibilityLabel="1 Year Anniversary"
        />
        <LinearGradient
          colors={['rgba(20,20,22,0)', QuinckleColors.surface]}
          locations={[0.55, 1]}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      </View>

      <View style={styles.body}>
        <Animated.Text style={[styles.title, rise(lines[0])]}>One year of Quinckle.</Animated.Text>
        <Animated.Text style={[styles.text, rise(lines[1])]}>
          Every order you took, every KOT you fired, every bill you closed. Thank you for a year of service.
        </Animated.Text>
        <Animated.View style={rise(lines[2])}>
          <Pressable
            onPress={close}
            style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
            accessibilityRole="button"
          >
            <Text style={styles.primaryText}>Got it</Text>
          </Pressable>
        </Animated.View>
      </View>
    </BottomSheet>
  );
}

export function AnniversarySheet() {
  return <Quiet><Sheet /></Quiet>;
}

const styles = StyleSheet.create({
  artWrap: {
    aspectRatio: 1672 / 941,
    marginHorizontal: 12,
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  art: { width: '100%', height: '100%' },
  body: { paddingHorizontal: 20, marginTop: -8, paddingBottom: 4 },
  title: {
    color: QuinckleColors.textPrimary,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.5,
    lineHeight: 27,
    marginTop: 10,
  },
  text: { color: QuinckleColors.textSecondary, fontSize: 14, lineHeight: 20, marginTop: 6 },
  primary: {
    marginTop: 20,
    height: 50,
    borderRadius: 14,
    backgroundColor: QuinckleColors.textPrimary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: { color: QuinckleColors.background, fontSize: 15, fontWeight: '700' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
});
