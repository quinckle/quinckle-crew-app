/**
 * PressScale — a Pressable that eases down a little while held and eases back
 * on release (native driver), instead of snapping between two sizes.
 *
 * Partner DESIGN_THEME §7 sizes: 0.985 cards, 0.96 chips, 0.98 buttons,
 * 0.92 round buttons. `style` must be a plain style (not a function).
 */
import React, { useRef } from 'react';
import { Animated, Easing, Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type Props = Omit<PressableProps, 'style'> & {
  style?: StyleProp<ViewStyle>;
  /** How far it shrinks while held. */
  scaleTo?: number;
};

export function PressScale({ scaleTo = 0.97, style, onPressIn, onPressOut, children, ...rest }: Props) {
  const scale = useRef(new Animated.Value(1)).current;
  const go = (toValue: number, duration: number) =>
    Animated.timing(scale, { toValue, duration, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();

  return (
    <AnimatedPressable
      {...rest}
      onPressIn={(e) => { go(scaleTo, 90); onPressIn?.(e); }}
      onPressOut={(e) => { go(1, 180); onPressOut?.(e); }}
      style={[style, { transform: [{ scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}
