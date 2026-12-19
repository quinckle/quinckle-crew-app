/**
 * The launch screen, above the whole app until the first screen is ready. Same
 * as the partner app's.
 *
 * The Q draws itself and the name appears (LogoIntro). Only then is the next
 * screen built, behind the still logo, so the two never compete for the phone.
 * On the floor screen the logo then glides up onto the header logo while the black
 * cover fades.
 *
 * Made to suit weak devices too:
 *  - a picture not loading  → the still logo shows instead
 *  - a slow device, or a landing screen without the header logo (Login, Lock,
 *    Kitchen, Cook) → the logo fades out, no glide
 *  - animations not running → timers still remove it (seen on a POS,
 *    2026-12-05)
 */

import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image as StillImage, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSegments } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QuinckleColors } from '@/constants/Colors';
import { finishIntro, finishLaunch, getHomeLogo, useLaunchDone } from './launch';
import { ASPECT, INTRO_MS, LogoIntro, WORDMARK } from './LogoIntro';

// The header logo is the same artwork cropped tighter. These are the ink's
// left, top and width as shares of each image's width.
const INK = { x: 67 / 1280, y: 24 / 1280, w: 1160 / 1280 };
const HEADER_INK = { x: 4 / 612, y: 5 / 612, w: 604 / 612 };
const HEADER_ASPECT = 180 / 612;
/** Dev loads the pictures over Wi-Fi from Metro; a release reads them from the app. */
const LOAD_LIMIT_MS = __DEV__ ? 3000 : 800;
/** The finished logo rests this long before it moves. */
const REST_MS = 250;
/** The first screen slides in behind the cover; its logo is measured after. */
const SETTLE_MS = 600;
/** How long the finished logo waits for the floor screen to be laid out. */
const HOME_LIMIT_MS = 1500;
/** Frames slower than this (average) skip the glide. */
const SLOW_FRAME_MS = 24;
/** How long to wait for the phone to calm down before giving up on the glide. */
const CALM_LIMIT_MS = 1000;
const GLIDE_MS = 650;
/** Whatever happens, the app is open by now. */
const HARD_LIMIT_MS = 7000;

const glide = Easing.bezier(0.45, 0, 0.2, 1);
const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

type Rect = { x: number; y: number; width: number; height: number };
const measure = (view: View) => new Promise<Rect | null>(resolve => {
  setTimeout(() => resolve(null), 300);
  view.measureInWindow((x, y, width, height) => resolve(width > 0 && height > 0 ? { x, y, width, height } : null));
});

/** Average of a few frames, so a phone that is already struggling is spotted. */
const frameTime = () => new Promise<number>(resolve => {
  const start = Date.now();
  let n = 0;
  const tick = () => { if (++n === 8) resolve((Date.now() - start) / 8); else requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  setTimeout(() => resolve(Infinity), 600);
});

export function LaunchSplash() {
  const done = useLaunchDone();
  return done ? null : <Splash />;
}

function Splash() {
  const { width: screenW } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const segments = useSegments() as string[];
  const W = Math.min(260, screenW * 0.64);
  const H = W * ASPECT;

  const root = useRef<View>(null);
  const [loaded, setLoaded] = useState(false);
  /** The intro has played (or never will): the still logo is what shows. */
  const [still, setStill] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const move = useRef(new Animated.Value(0)).current;
  const logoOpacity = useRef(new Animated.Value(1)).current;
  const cover = useRef(new Animated.Value(1)).current;
  const foot = useRef(new Animated.Value(0)).current;
  const [to, setTo] = useState({ x: 0, y: 0, scale: 1 });

  useEffect(() => {
    const t = setTimeout(finishLaunch, HARD_LIMIT_MS);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setStill(true), loaded ? INTRO_MS + 500 : LOAD_LIMIT_MS);
    return () => clearTimeout(t);
  }, [loaded]);
  // Lets app/index.tsx open the first screen.
  useEffect(() => { if (still) finishIntro(); }, [still]);

  useEffect(() => {
    if (!loaded && !still) return;
    Animated.timing(foot, { toValue: 1, delay: still ? 0 : 1600, duration: 400, useNativeDriver: true }).start();
  }, [loaded, still, foot]);

  // No segments is the empty start route (app/index.tsx). Not the pathname:
  // the floor screen's is '/' too.
  const arrived = segments.length > 0;
  const onHome = segments[0] === '(staff)' && segments.length === 1;
  const arrivedAt = useRef(0);
  useEffect(() => { if (arrived) arrivedAt.current = Date.now(); }, [arrived]);
  useEffect(() => {
    if (!still || !arrived) return;
    let cancelled = false;
    (async () => {
      await wait(Math.max(REST_MS, arrivedAt.current + SETTLE_MS - Date.now()));
      let target: Rect | null = null;
      if (onHome) {
        const since = Date.now();
        while (!cancelled && !getHomeLogo() && Date.now() - since < HOME_LIMIT_MS) await wait(50);
        const view = getHomeLogo();
        const from = Date.now();
        let smooth = false;
        while (!cancelled && !smooth && Date.now() - from < CALM_LIMIT_MS) smooth = (await frameTime()) <= SLOW_FRAME_MS;
        if (view && smooth && root.current) {
          const [box, me] = await Promise.all([measure(view), measure(root.current)]);
          if (box && me) {
            target = box;
            // The header image is fitted inside its box, centred.
            const w = Math.min(box.width, box.height / HEADER_ASPECT);
            const left = box.x - me.x + (box.width - w) / 2;
            const top = box.y - me.y + (box.height - w * HEADER_ASPECT) / 2;
            // The wordmark's size and place that lay its ink over the header's.
            const full = (w * HEADER_INK.w) / INK.w;
            setTo({
              x: left + w * HEADER_INK.x - full * INK.x + full / 2 - me.width / 2,
              y: top + w * HEADER_INK.y - full * INK.y + (full * ASPECT) / 2 - me.height / 2,
              scale: full / W,
            });
          }
        }
      }
      if (cancelled) return;
      setLeaving(true);
      await wait(34); // let the glide's end point reach the screen first
      if (cancelled) return;
      Animated.parallel(target
        ? [
            Animated.timing(move, { toValue: 1, duration: GLIDE_MS, easing: glide, useNativeDriver: true }),
            Animated.timing(cover, { toValue: 0, delay: 250, duration: 450, easing: Easing.out(Easing.quad), useNativeDriver: true }),
            Animated.timing(foot, { toValue: 0, duration: 200, useNativeDriver: true }),
          ]
        : [
            Animated.timing(logoOpacity, { toValue: 0, duration: 300, easing: Easing.in(Easing.quad), useNativeDriver: true }),
            Animated.timing(cover, { toValue: 0, delay: 200, duration: 400, easing: Easing.out(Easing.quad), useNativeDriver: true }),
            Animated.timing(foot, { toValue: 0, duration: 200, useNativeDriver: true }),
          ],
      ).start();
      // A timer, not the animation's callback: it must end even if that never runs.
      await wait(target ? 730 : 640);
      finishLaunch();
    })();
    return () => { cancelled = true; };
  }, [still, arrived, onHome, W, move, cover, foot, logoOpacity]);

  return (
    <View ref={root} collapsable={false} style={styles.root} pointerEvents={leaving ? 'none' : 'auto'}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.cover, { opacity: cover }]} />
      <Animated.View style={{
        width: W, height: H, opacity: logoOpacity,
        transform: [
          { translateX: move.interpolate({ inputRange: [0, 1], outputRange: [0, to.x] }) },
          { translateY: move.interpolate({ inputRange: [0, 1], outputRange: [0, to.y] }) },
          { scale: move.interpolate({ inputRange: [0, 1], outputRange: [1, to.scale] }) },
        ],
      }}>
        {!still && (
          <LogoIntro width={W} play={loaded} onReady={() => setLoaded(true)} onFail={() => setStill(true)} onEnd={() => setStill(true)} />
        )}
        {/* Mounted from the start so it is decoded by the time it's needed. */}
        <StillImage source={WORDMARK} fadeDuration={0} style={{ width: W, height: H, opacity: still ? 1 : 0 }} />
      </Animated.View>

      <Animated.View style={[styles.foot, { bottom: insets.bottom + 28, opacity: foot }]}>
        <Text style={styles.company} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
          Quinckle Technologies Pvt Ltd
        </Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', zIndex: 9000, elevation: 9000 },
  cover: { backgroundColor: QuinckleColors.background },
  foot: { position: 'absolute', left: 0, right: 0, paddingHorizontal: 40, alignItems: 'center' },
  company: {
    color: 'rgba(255,255,255,0.4)', fontSize: 10, fontWeight: '600',
    letterSpacing: 1.6, textTransform: 'uppercase', textAlign: 'center',
  },
});
