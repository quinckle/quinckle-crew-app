/**
 * The round button beside the bottom bar: switches the board between orders and
 * tables. It shows the view a press goes to, and the icons turn into each other.
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet } from 'react-native';
import { QuinckleColors as C } from '../../constants/Colors';
import { NAV_BUTTON } from '../ui/BottomNavbar';
import { PressScale } from '../ui/PressScale';
import type { BoardView } from './KitchenBoard';

export function ViewButton({ view, onChange, disabled }: {
  view: BoardView; onChange: (v: BoardView) => void;
  /** Completed has one arrangement only. */
  disabled?: boolean;
}) {
  const next: BoardView = view === 'orders' ? 'tables' : 'orders';
  const at = useRef(new Animated.Value(view === 'tables' ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(at, { toValue: view === 'tables' ? 1 : 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [view, at]);
  const turn = (shownAt: 0 | 1) => {
    const out = shownAt === 0 ? [1, 0] : [0, 1];
    return {
      opacity: at.interpolate({ inputRange: [0, 1], outputRange: out }),
      transform: [
        { rotate: at.interpolate({ inputRange: [0, 1], outputRange: shownAt === 0 ? ['0deg', '90deg'] : ['-90deg', '0deg'] }) },
        { scale: at.interpolate({ inputRange: [0, 1], outputRange: shownAt === 0 ? [1, 0.6] : [0.6, 1] }) },
      ],
    };
  };
  return (
    <PressScale
      scaleTo={0.92}
      style={[st.button, disabled && st.off]}
      disabled={disabled}
      onPress={() => { Haptics.selectionAsync().catch(() => {}); onChange(next); }}
      accessibilityRole="button"
      accessibilityLabel={next === 'tables' ? 'Show by table' : 'Show by order'}
    >
      <Animated.View style={[st.icon, turn(0)]}><Ionicons name="albums-outline" size={25} color={C.textPrimary} /></Animated.View>
      <Animated.View style={[st.icon, turn(1)]}><Ionicons name="receipt-outline" size={25} color={C.textPrimary} /></Animated.View>
    </PressScale>
  );
}

const st = StyleSheet.create({
  button: {
    width: NAV_BUTTON, height: NAV_BUTTON, borderRadius: NAV_BUTTON / 2, flexShrink: 0,
    backgroundColor: C.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: C.borderStrong,
  },
  off: { opacity: 0.35 },
  icon: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
});
