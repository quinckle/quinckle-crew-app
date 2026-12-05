/**
 * The moment between online and offline: a colour ripple grows out of the
 * button that was held, the phone buzzes and chimes, an icon draws itself
 * (power for offline, a check for back online) with one line of text, then the
 * overlay fades to show the new screen underneath.
 *
 * `onSwap` fires while the screen is fully covered (that's when OfflineGate
 * applies the server's answer), `onDone` once the overlay has faded out.
 */

import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text, Vibration, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { playGoOffline, playGoOnline } from '../../services/sound';

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

const RING = 2 * Math.PI * 46;

type Props = {
  kind: 'off' | 'on';
  x: number;
  y: number;
  onSwap: () => void;
  onDone: () => void;
};

export function OfflineTransition({ kind, x, y, onSwap, onDone }: Props) {
  const { width, height } = useWindowDimensions();
  const grow = useRef(new Animated.Value(0)).current;
  const content = useRef(new Animated.Value(0)).current;
  const draw = useRef(new Animated.Value(0)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const off = kind === 'off';

  const cx = Number.isFinite(x) ? x : width / 2;
  const cy = Number.isFinite(y) ? y : height * 0.8;
  const R = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy));

  useEffect(() => {
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];

    Animated.timing(grow, { toValue: 1, duration: 600, easing: Easing.bezier(0.4, 0, 0.2, 1), useNativeDriver: true }).start();

    timers.push(setTimeout(() => {
      if (!alive) return;
      if (Platform.OS === 'android') Vibration.vibrate(off ? [0, 40, 60, 80] : [0, 30, 40, 30, 40, 90]);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (off) playGoOffline(); else playGoOnline();
      Animated.parallel([
        Animated.timing(content, { toValue: 1, duration: 450, easing: Easing.out(Easing.back(1.6)), useNativeDriver: false }),
        Animated.timing(draw, { toValue: 1, duration: 800, delay: 150, easing: Easing.out(Easing.quad), useNativeDriver: false }),
      ]).start();
    }, 420));

    timers.push(setTimeout(() => {
      if (!alive) return;
      onSwap();
      Animated.timing(fade, { toValue: 0, duration: 450, easing: Easing.inOut(Easing.quad), useNativeDriver: true }).start(() => {
        if (alive) onDone();
      });
    }, 1950));

    return () => { alive = false; timers.forEach(clearTimeout); };
    // One run per mount: OfflineGate remounts this (key) for each transition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const iconScale = content.interpolate({ inputRange: [0, 1], outputRange: [0.6, 1] });
  const textShift = content.interpolate({ inputRange: [0, 1], outputRange: [8, 0] });
  const ringOffset = draw.interpolate({ inputRange: [0, 0.6, 1], outputRange: [RING, 0, 0] });
  const markOffset = draw.interpolate({ inputRange: [0, 0.4, 1], outputRange: [80, 80, 0] });

  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: fade }]}>
      <Animated.View
        style={{
          position: 'absolute',
          left: cx - R, top: cy - R, width: 2 * R, height: 2 * R,
          borderRadius: R, overflow: 'hidden',
          transform: [{ scale: grow }],
        }}
      >
        <LinearGradient
          colors={off ? ['#F35D3B', '#B21F0C'] : ['#22C55E', '#15803D']}
          start={{ x: 0.3, y: 0 }}
          end={{ x: 0.7, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>

      <View style={styles.center}>
        <Animated.View style={{ opacity: content, transform: [{ scale: iconScale }] }}>
          <Svg width={96} height={96} viewBox="0 0 96 96">
            <AnimatedCircle
              cx={48} cy={48} r={46}
              fill="rgba(255,255,255,0.15)" stroke="rgba(255,255,255,0.6)" strokeWidth={2}
              strokeDasharray={`${RING}`} strokeDashoffset={ringOffset}
            />
            {off ? (
              <>
                <AnimatedPath d="M34.5 36.5a19 19 0 1 0 27 0" fill="none" stroke="#fff" strokeWidth={5} strokeLinecap="round" strokeDasharray="80" strokeDashoffset={markOffset} />
                <AnimatedPath d="M48 28v20" fill="none" stroke="#fff" strokeWidth={5} strokeLinecap="round" strokeDasharray="80" strokeDashoffset={markOffset} />
              </>
            ) : (
              <AnimatedPath d="M32 49l11 11 22-24" fill="none" stroke="#fff" strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="80" strokeDashoffset={markOffset} />
            )}
          </Svg>
        </Animated.View>
        <Animated.View style={{ opacity: content, transform: [{ translateY: textShift }], alignItems: 'center' }}>
          <Text style={styles.title}>{off ? "You're offline" : "You're back online"}</Text>
          <Text style={styles.sub}>
            {off ? 'Orders, calls and alerts are off for this phone' : 'Orders, calls and alerts are on again'}
          </Text>
        </Animated.View>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  center: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 14 },
  title: { color: '#fff', fontSize: 26, fontWeight: '800', letterSpacing: -0.5, marginTop: 14 },
  sub: { color: 'rgba(255,255,255,0.82)', fontSize: 13.5, textAlign: 'center', maxWidth: 240, lineHeight: 19, marginTop: 6 },
});
