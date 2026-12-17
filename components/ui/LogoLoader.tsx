import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PixelRatio, Platform, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { QuinckleColors } from '@/constants/Colors';

/**
 * The logo loading placeholder: a short orange line runs round a faint Q.
 *
 * For a whole screen or sheet whose content has no known shape yet. Lists and
 * cards use Skeleton; buttons and small spots use Spinner.
 *
 * One native clock steps through ready-made pictures (scripts/
 * make-loader-sheet.py), so it keeps moving while the app is busy loading.
 * The Partner and Crew apps share this file.
 */
const LINE = require('../../assets/images/loader-q-line.webp');
const OUTLINE = require('../../assets/images/loader-q-outline.webp');
const COLS = 12;
const ROWS = 9;
const FRAME = 1000 / 60;
const LOOP_MS = COLS * ROWS * FRAME;
/** A quick load finishes before this, and never flashes a loader. */
const SHOW_AFTER_MS = 200;

export function LogoLoader({ label, size = 76, style }: {
  /** What is loading, e.g. "Loading takeaway orders". */
  label?: string;
  /** 76 for a whole screen, 52 in a sheet. */
  size?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, []);

  const S = PixelRatio.roundToNearestPixel(size);
  return (
    <View
      style={[styles.wrap, style]}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? 'Loading'}
    >
      <View style={{ width: S, height: S }}>{shown && <RunningLine size={S} />}</View>
      {label ? <Text style={[styles.label, !shown && styles.hidden]}>{label}</Text> : null}
    </View>
  );
}

function RunningLine({ size: S }: { size: number }) {
  const clock = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const run = Animated.loop(Animated.timing(clock, {
      toValue: LOOP_MS, duration: LOOP_MS, easing: Easing.linear, isInteraction: false,
      // On the web (the PC Crew app) a "native" loop plays once and stops.
      useNativeDriver: Platform.OS !== 'web',
    }));
    run.start();
    return () => run.stop();
  }, [clock]);

  const move = useMemo(() => {
    // Jumps from picture to picture. Half a frame off, so each one gets
    // exactly one screen refresh at 60 Hz.
    const step = (f: (i: number) => number) => {
      const inputRange = [0];
      const outputRange = [f(0)];
      for (let i = 1; i < COLS * ROWS; i++) {
        const t = (i - 0.5) * FRAME;
        inputRange.push(t - 0.01, t);
        outputRange.push(f(i - 1), f(i));
      }
      return clock.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
    };
    return [
      { translateX: step(i => -(i % COLS) * S) },
      { translateY: step(i => -Math.floor(i / COLS) * S) },
    ];
  }, [clock, S]);

  return (
    <View style={styles.cut}>
      <Image source={OUTLINE} style={[StyleSheet.absoluteFill, styles.outline]} contentFit="fill" />
      <Animated.View style={{ width: S * COLS, height: S * ROWS, transform: move }}>
        <Image source={LINE} style={styles.fill} contentFit="fill" />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', gap: 14 },
  cut: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  outline: { opacity: 0.13 },
  fill: { width: '100%', height: '100%' },
  label: { color: QuinckleColors.textSecondary, fontSize: 13, textAlign: 'center' },
  hidden: { opacity: 0 },
});
