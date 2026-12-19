import { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { QuinckleColors } from '@/constants/Colors';

/**
 * The small spinner: a quarter ring turning on a faint one. For buttons, rows
 * and other small spots. A whole screen or sheet uses LogoLoader; lists and
 * cards use Skeleton.
 *
 * Takes the same size, color and style as ActivityIndicator, which it
 * replaces. The Partner and Crew apps share this file.
 */
const SIZES = { small: 18, large: 32 };

export function Spinner({ size = 'small', color = QuinckleColors.primary, style }: {
  size?: number | 'small' | 'large';
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const turn = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const run = Animated.loop(Animated.timing(turn, {
      toValue: 1, duration: 800, easing: Easing.linear, isInteraction: false,
      // On the web (the PC Crew app) a "native" loop plays once and stops.
      useNativeDriver: Platform.OS !== 'web',
    }));
    run.start();
    return () => run.stop();
  }, [turn]);

  const s = typeof size === 'number' ? size : SIZES[size];
  const line = s * 0.11;
  const r = (s - line) / 2;
  const round = 2 * Math.PI * r;
  const ring = { cx: s / 2, cy: s / 2, r, fill: 'none', stroke: color, strokeWidth: line };
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      style={[{ alignSelf: 'center', alignItems: 'center', justifyContent: 'center' }, style]}
    >
      <Animated.View style={{ width: s, height: s, transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }}>
        <Svg width={s} height={s}>
          <Circle {...ring} strokeOpacity={0.25} />
          <Circle {...ring} strokeLinecap="round" strokeDasharray={[round / 4, round]} />
        </Svg>
      </Animated.View>
    </View>
  );
}
