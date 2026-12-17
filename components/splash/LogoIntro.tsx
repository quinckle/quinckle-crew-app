import { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, Image as StillImage, PixelRatio, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';

/**
 * The Q draws itself, fills, slides left, and the name appears behind it.
 *
 * One native clock moves ready-made pictures, so nothing is drawn or decoded
 * while it plays: it runs at the screen's own rate, and a slow phone skips
 * ahead instead of falling behind. The Partner and Crew apps share this file
 * except for the numbers just below.
 */
export const WORDMARK = require('../../assets/images/logo/quinckle-crew-wordmark.png');
export const ASPECT = 415 / 1280;
/** The Q's centre and size, and where "Crew" starts, as shares of the wordmark. */
const Q = { x: 196.5 / 1280, y: 162 / 1280, unit: 0.000702 };
const SUB = { x: 0.75, y: 0.71 };
/** The word starts right of the Q and ends above "Crew". */
const WORD = { x: 0.272, bottom: 0.69 };

// scripts/make-splash-sheet.py
const SHEET = require('../../assets/images/splash-q-sheet.webp');
const COLS = 10;
const ROWS = 6;
const BOX = 320;
const Q_RIGHT = 306 - 162;

/** The Q is drawn this much bigger than it ends up. */
const BIG = 1.35;
const FRAME = 1000 / 60;
// Half a frame off, so each picture gets exactly one screen refresh at 60 Hz.
const DRAW_START = 4.5 * FRAME;
export const INTRO_MS = 2100;

const smooth = Easing.bezier(0.45, 0, 0.2, 1);
const soft = Easing.bezier(0.42, 0, 0.58, 1);
const part = (t: number, from: number, to: number, ease: (n: number) => number) =>
  ease(Math.min(1, Math.max(0, (t - from) / (to - from))));

const fillAt = (t: number) => part(t, 680, 1240, soft);
const slideAt = (t: number) => part(t, 1150, 1800, smooth);
const wordAt = (t: number) => part(t, 1350, 1950, smooth);

/** The native driver only knows straight lines, so a curve is many short ones. */
const TIMES = Array.from({ length: 61 }, (_, i) => (i * INTRO_MS) / 60);

export function LogoIntro({ width: W, play, onReady, onFail, onEnd }: {
  width: number;
  play: boolean;
  onReady: () => void;
  onFail: () => void;
  onEnd: () => void;
}) {
  const clock = useRef(new Animated.Value(0)).current;
  const H = W * ASPECT;
  const S = PixelRatio.roundToNearestPixel(BOX * Q.unit * BIG * W);

  const m = useMemo(() => {
    const curve = (f: (t: number) => number) =>
      clock.interpolate({ inputRange: TIMES, outputRange: TIMES.map(f), extrapolate: 'clamp' });
    // Jumps from picture to picture instead of sliding between them.
    const step = (f: (i: number) => number) => {
      const inputRange = [0];
      const outputRange = [f(0)];
      for (let i = 1; i < COLS * ROWS; i++) {
        const t = DRAW_START + i * FRAME;
        inputRange.push(t - 0.01, t);
        outputRange.push(f(i - 1), f(i));
      }
      return clock.interpolate({ inputRange, outputRange, extrapolate: 'clamp' });
    };
    // The word is cut off at the Q's edge, so it never crosses the Q.
    const left = (t: number) => {
      const s = slideAt(t);
      const centre = W / 2 + (Q.x * W - W / 2) * s;
      return Math.max(WORD.x * W, centre + Q_RIGHT * Q.unit * W * (BIG - (BIG - 1) * s) + W * 0.004);
    };
    const right = (t: number) => W * (WORD.x + (1 - WORD.x) * wordAt(t));
    return {
      sheetX: step(i => -(i % COLS) * S),
      sheetY: step(i => -Math.floor(i / COLS) * S),
      fill: curve(fillAt),
      line: curve(t => 1 - part(t, 1150, 1350, Easing.linear)),
      qX: curve(t => (W / 2 - Q.x * W) * (1 - slideAt(t))),
      qScale: curve(t => 1 - (1 - 1 / BIG) * slideAt(t)),
      cutX: curve(left),
      wipeX: curve(t => right(t) - W - left(t)),
      wordX: curve(t => W - right(t)),
      word: curve(t => Math.min(1, wordAt(t) * 1.6)),
      sub: curve(t => part(t, 1750, 2060, Easing.out(Easing.ease))),
    };
  }, [clock, W, S]);

  // Both pictures must be decoded before the clock starts.
  const waiting = useRef(2);
  const ready = () => { if (--waiting.current === 0) onReady(); };

  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    if (!play) return;
    const run = Animated.timing(clock, { toValue: INTRO_MS, duration: INTRO_MS, easing: Easing.linear, useNativeDriver: true });
    run.start(({ finished }) => { if (finished) end.current(); });
    return () => run.stop();
  }, [play, clock]);

  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[styles.cut, { width: W, height: H * WORD.bottom, opacity: m.word, transform: [{ translateX: m.cutX }] }]}>
        <Animated.View style={[styles.cut, { width: W, height: H, transform: [{ translateX: m.wipeX }] }]}>
          <Animated.View style={{ width: W, height: H, transform: [{ translateX: m.wordX }] }}>
            <StillImage source={WORDMARK} fadeDuration={0} style={{ width: W, height: H }} />
          </Animated.View>
        </Animated.View>
      </Animated.View>

      <Animated.View style={[styles.cut, { left: SUB.x * W, top: SUB.y * H, width: W * (1 - SUB.x), height: H * (1 - SUB.y), opacity: m.sub }]}>
        <StillImage source={WORDMARK} fadeDuration={0} style={{ width: W, height: H, marginLeft: -SUB.x * W, marginTop: -SUB.y * H }} />
      </Animated.View>

      <Animated.View style={[styles.cut, {
        left: Q.x * W - S / 2, top: Q.y * W - S / 2, width: S, height: S,
        transform: [{ translateX: m.qX }, { scale: m.qScale }],
      }]}>
        <Animated.View style={{ opacity: m.line }}>
          <Animated.View style={{ width: S * COLS, height: S * ROWS, transform: [{ translateX: m.sheetX }, { translateY: m.sheetY }] }}>
            <Image source={SHEET} style={styles.fill} contentFit="fill" onLoad={ready} onError={onFail} />
          </Animated.View>
        </Animated.View>
        <Animated.View style={[styles.cut, { width: S, height: S, opacity: m.fill }]}>
          <StillImage
            source={WORDMARK}
            fadeDuration={0}
            onLoad={ready}
            onError={onFail}
            style={{
              position: 'absolute', width: W * BIG, height: H * BIG,
              left: S / 2 - Q.x * W * BIG, top: S / 2 - Q.y * W * BIG,
            }}
          />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  cut: { position: 'absolute', left: 0, top: 0, overflow: 'hidden' },
  fill: { width: '100%', height: '100%' },
});
