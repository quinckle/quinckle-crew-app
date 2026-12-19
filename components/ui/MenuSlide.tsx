/**
 * How the burger page opens over the floor: it comes in from the right, where
 * the burger is, while the floor drifts left and darkens.
 *
 * The page is not a screen of its own. It is built once, while the floor is
 * idle, and waits off the right edge, so a tap only starts the movement.
 * As a stack screen nothing moved for the first 100 ms or more after the tap,
 * even with the page built ahead: that time goes on the navigation itself.
 *
 * Only transforms and opacity move, on the native thread.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, BackHandler, Easing, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { QuinckleColors } from '../../constants/Colors';

const DRIFT = 0.28;
const DIM = 0.55;
const OPEN = { toValue: 1, duration: 300, easing: Easing.bezier(0.2, 0.8, 0.2, 1), useNativeDriver: true };
const CLOSE = { toValue: 0, duration: 240, easing: Easing.bezier(0.4, 0, 0.2, 1), useNativeDriver: true };
/** Long enough for the floor to finish arriving before the page is built. */
const BUILD_DELAY = 700;

export type MenuSlideHandle = { open: () => void };

type Props = {
  ref?: React.Ref<MenuSlideHandle>;
  /** The floor's root style. */
  style?: StyleProp<ViewStyle>;
  menu: (close: () => void) => React.ReactNode;
  children: React.ReactNode;
};

export function MenuSlide({ ref, style, menu, children }: Props) {
  const { width } = useWindowDimensions();
  /** 0 = floor showing, 1 = menu covers it. */
  const progress = useRef(new Animated.Value(0)).current;
  const laidOut = useRef(false);
  const wanted = useRef(false);
  const [built, setBuilt] = useState(false);
  const [isOpen, setIsOpen] = useState(false);

  const { floor, panel, dim } = useMemo(() => {
    const to = (a: number, b: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [a, b] });
    return { floor: [{ translateX: to(0, -width * DRIFT) }], panel: [{ translateX: to(width, 0) }], dim: to(0, DIM) };
  }, [progress, width]);

  useEffect(() => {
    const timer = setTimeout(() => setBuilt(true), BUILD_DELAY);
    return () => clearTimeout(timer);
  }, []);

  const open = useCallback(() => {
    if (wanted.current) return;
    wanted.current = true;
    // Move first, then let React catch up. Tapped before the page was built,
    // it starts from the page's first layout instead.
    if (laidOut.current) Animated.timing(progress, OPEN).start();
    setBuilt(true);
    setIsOpen(true);
  }, [progress]);

  const close = useCallback(() => {
    if (!wanted.current) return;
    wanted.current = false;
    Animated.timing(progress, CLOSE).start();
    setIsOpen(false); // the floor takes taps again straight away
  }, [progress]);

  React.useImperativeHandle(ref, () => ({ open }), [open]);

  // Phone Back closes the menu, but not while a page opened from it is on top.
  useFocusEffect(useCallback(() => {
    if (!isOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => sub.remove();
  }, [isOpen, close]));

  return (
    <View style={styles.root}>
      <Animated.View
        style={[style, { transform: floor }]}
        pointerEvents={isOpen ? 'none' : 'auto'}
        accessibilityElementsHidden={isOpen}
        importantForAccessibility={isOpen ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </Animated.View>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dim, { opacity: dim }]} />
      {built && (
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.panel, { transform: panel }]}
          pointerEvents={isOpen ? 'auto' : 'none'}
          accessibilityElementsHidden={!isOpen}
          importantForAccessibility={isOpen ? 'auto' : 'no-hide-descendants'}
          onLayout={() => {
            if (laidOut.current) return;
            laidOut.current = true;
            if (wanted.current) Animated.timing(progress, OPEN).start();
          }}
        >
          {menu(close)}
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, overflow: 'hidden', backgroundColor: QuinckleColors.background },
  dim: { backgroundColor: '#000' },
  panel: { backgroundColor: QuinckleColors.background },
});
