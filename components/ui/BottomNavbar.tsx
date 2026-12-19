import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Keyboard, LayoutChangeEvent, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QuinckleColors, Spacing } from '../../constants/Colors';

export interface BottomNavTab<K extends string = string> {
  key:        K;
  label:      string;
  icon:       keyof typeof Ionicons.glyphMap;
  iconActive: keyof typeof Ionicons.glyphMap;
}

interface BottomNavbarProps<K extends string> {
  activeTab:    K;
  onTabChange:  (tab: K) => void;
  tabs:         BottomNavTab<K>[];
  /** A round button (NAV_BUTTON wide) beside the pill. The pill stays centred where there is room. */
  side?:        React.ReactNode;
}

const BAR_H = 64;
/** Size of a `side` button: as tall as the pill. */
export const NAV_BUTTON = BAR_H;
const SIDE_GAP = 10;
const PAD = 6;
/** Tablets: the pill stays a thumb-friendly width instead of spanning the screen. */
const MAX_W = 460;

/** Height the bar takes at the bottom of the screen; messages that float above it start here. */
export function useBottomNavHeight(): number {
  const insets = useSafeAreaInsets();
  return Spacing.sm + BAR_H + Math.max(insets.bottom, Spacing.md);
}

/**
 * Floating pill bar, the same one as the Partner app (its FloatingTabBar):
 * a lighter highlight with an orange dash slides under the active tab.
 */
export function BottomNavbar<K extends string>({ activeTab, onTabChange, tabs, side }: BottomNavbarProps<K>) {
  const insets = useSafeAreaInsets();
  const [pillW, setPillW] = useState(0);
  const [keyboardUp, setKeyboardUp] = useState(false);

  // The tab under the finger. The highlight goes there on touch, before the
  // new screen is drawn, so a heavy screen can't hold the bar back.
  const [touched, setTouched] = useState<K | null>(null);
  const chosen = useRef(false);
  const letGo = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { setTouched(null); }, [activeTab]);
  useEffect(() => () => { if (letGo.current) clearTimeout(letGo.current); }, []);

  const activeIdx = tabs.findIndex((t) => t.key === (touched ?? activeTab));
  const tabW = tabs.length > 0 ? Math.max(pillW - PAD * 2, 0) / tabs.length : 0;

  const pos = useRef(new Animated.Value(Math.max(activeIdx, 0))).current;
  const shown = useRef(new Animated.Value(activeIdx >= 0 ? 1 : 0)).current;

  useEffect(() => {
    if (activeIdx < 0) {
      Animated.timing(shown, { toValue: 0, duration: 150, useNativeDriver: true }).start();
      return;
    }
    Animated.parallel([
      // Critically damped: glides and settles, no overshoot.
      Animated.spring(pos, { toValue: activeIdx, useNativeDriver: true, stiffness: 260, damping: 30, mass: 1, overshootClamping: true }),
      Animated.timing(shown, { toValue: 1, duration: 150, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    ]).start();
  }, [activeIdx, pos, shown]);

  // Android: step aside while typing, so it never rides up on the keyboard.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const a = Keyboard.addListener('keyboardDidShow', () => setKeyboardUp(true));
    const b = Keyboard.addListener('keyboardDidHide', () => setKeyboardUp(false));
    return () => { a.remove(); b.remove(); };
  }, []);

  if (keyboardUp || tabs.length === 0) return null;

  return (
    <View style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, Spacing.md) }, !!side && styles.wrapRow]}>
      {/* Balances the button, so the pill is centred; gives way first on a phone. */}
      {!!side && <View style={styles.balance} />}
      <View
        style={[styles.pill, !!side && styles.pillBeside]}
        accessibilityRole="tablist"
        onLayout={(e: LayoutChangeEvent) => setPillW(e.nativeEvent.layout.width)}
      >
        {tabW > 0 && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.highlight,
              { width: tabW, opacity: shown, transform: [{ translateX: Animated.multiply(pos, tabW) }] },
            ]}
          >
            <View style={styles.dash} />
          </Animated.View>
        )}

        {tabs.map((tab, i) => {
          const focused = i === activeIdx;
          const color = focused ? QuinckleColors.textPrimary : QuinckleColors.textTertiary;
          return (
            <Pressable
              key={tab.key}
              style={styles.tab}
              onPressIn={() => {
                if (letGo.current) clearTimeout(letGo.current);
                chosen.current = false;
                setTouched(tab.key);
              }}
              // Finger slid off without choosing: go back. The short wait lets
              // onPress through, which can arrive just after this.
              onPressOut={() => {
                if (letGo.current) clearTimeout(letGo.current);
                letGo.current = setTimeout(() => { if (!chosen.current) setTouched(null); }, 80);
              }}
              onPress={() => {
                if (tab.key === activeTab) return;
                chosen.current = true;
                Haptics.selectionAsync().catch(() => {});
                onTabChange(tab.key);
              }}
              accessibilityRole="tab"
              aria-selected={focused}
              accessibilityLabel={tab.label}
            >
              {({ pressed }) => (
                <View style={[styles.tabInner, pressed && styles.pressed]}>
                  <Ionicons name={focused ? tab.iconActive : tab.icon} size={23} color={color} />
                  <Text style={[styles.label, { color }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>{tab.label}</Text>
                </View>
              )}
            </Pressable>
          );
        })}
      </View>
      {side}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: QuinckleColors.background,
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
  },
  pill: {
    width: '100%',
    maxWidth: MAX_W,
    alignSelf: 'center',
    height: BAR_H,
    borderRadius: BAR_H / 2,
    backgroundColor: QuinckleColors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: QuinckleColors.borderStrong,
    flexDirection: 'row',
    paddingHorizontal: PAD,
    overflow: 'hidden',
  },
  wrapRow: { flexDirection: 'row', justifyContent: 'center' },
  balance: { width: NAV_BUTTON + SIDE_GAP, flexShrink: 1000 },
  pillBeside: { width: MAX_W, flexShrink: 1, marginRight: SIDE_GAP },
  highlight: {
    position: 'absolute',
    left: PAD,
    top: PAD,
    bottom: PAD,
    borderRadius: (BAR_H - PAD * 2) / 2,
    backgroundColor: QuinckleColors.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: 4,
  },
  dash: {
    width: 16,
    height: 3,
    borderRadius: 2,
    backgroundColor: QuinckleColors.primary,
  },
  tab: { flex: 1 },
  tabInner: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingBottom: 4,
  },
  pressed: { transform: [{ scale: 0.92 }] },
  label: { fontSize: 10, fontWeight: '600', letterSpacing: 0.1 },
});
