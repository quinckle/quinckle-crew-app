/**
 * BottomSheet — spring-animated, drag-to-dismiss bottom sheet.
 * Mirrors the partner app's BottomSheet.tsx exactly.
 *
 * Usage:
 *   <BottomSheet visible={open} onClose={() => setOpen(false)} title="Swap table">
 *     {children}
 *   </BottomSheet>
 */

import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Dimensions,
  Keyboard,
  LayoutChangeEvent,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QuinckleColors, Radius, Spacing, Typography } from '../../constants/Colors';
import { registerOpenSheet } from '../../stores/openSheets';
import { SheetKeyboardAvoider } from './keyboard';
import { SheetLandedContext } from './SheetTextInput';
import { TintFade } from './TintFade';

const { height: SCREEN_H } = Dimensions.get('window');
const DISMISS_DISTANCE = 80;
const DISMISS_VELOCITY = 0.5;
// When the sheet has all but arrived: time to raise the keyboard.
const LANDED_MS = 240;

export interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  /** Max height as a fraction of screen height (0–1). Defaults to 0.92. */
  maxHeightRatio?: number;
  /**
   * When true the sheet gets a fixed height (maxHeightRatio × screen) and
   * children are wrapped in a plain flex:1 View instead of a ScrollView.
   * Use when the child contains its own FlatList/ScrollView.
   */
  disableInternalScroll?: boolean;
  /**
   * False switches off backdrop-tap and drag-to-dismiss, leaving the sheet's
   * own controls as the only way out.
   *
   * For a sheet that holds a half-typed form: losing a bill someone is part
   * way through entering to a stray downward swipe is not a recoverable
   * mistake, and the sheet cannot ask "discard?" once the gesture has already
   * animated it away.
   */
  dismissible?: boolean;
  /**
   * Caps the sheet's width. On screens wider than this (tablets, desktop
   * crew) the sheet is centred and floats with all corners rounded instead of
   * stretching edge to edge. Phones narrower than this are unaffected.
   */
  maxWidth?: number;
  /**
   * Washes this colour up from the sheet's bottom. A tinted sheet sits flush
   * with the screen edge so the colour runs all the way down.
   */
  footerTint?: string | string[];
  /** Limits the wash to this much of the bottom; the whole sheet when omitted. */
  footerTintHeight?: number;
  /**
   * An ✕ at the top left, for a sheet without a `title`. It is greyed out
   * while the sheet is not dismissible.
   */
  closeButton?: boolean;
  /** Fills the screen below the status bar, shrinking when the keyboard opens. */
  fullHeight?: boolean;
  /** Typed input inside: no drag or backdrop-tap dismiss, only its own ✕. */
  holdsForm?: boolean;
  children: React.ReactNode;
}

export function BottomSheet({
  visible,
  onClose,
  title,
  maxHeightRatio = 0.92,
  disableInternalScroll = false,
  dismissible = true,
  maxWidth,
  footerTint,
  footerTintHeight,
  closeButton = false,
  fullHeight = false,
  holdsForm = false,
  children,
}: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  const { width: windowW } = useWindowDimensions();
  // Only float the sheet when the screen is actually wider than the cap.
  const floating = maxWidth != null && windowW > maxWidth + Spacing.xl * 2;
  const [mounted, setMounted] = useState(false);

  const translateY = useRef(new Animated.Value(SCREEN_H)).current;
  const backdropOpacity = useRef(new Animated.Value(0)).current;
  const sheetHeight = useRef(SCREEN_H);
  const closing = useRef(false);
  const layoutFired = useRef(false);
  const [landed, setLanded] = useState(false);
  const landTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (landTimer.current) clearTimeout(landTimer.current); }, []);

  // Stable refs so PanResponder (created once) always sees the latest version
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  // Same reason: the PanResponder is created once, so it reads this rather
  // than closing over the prop.
  const dismissibleRef = useRef(dismissible && !holdsForm);
  useEffect(() => { dismissibleRef.current = dismissible && !holdsForm; }, [dismissible, holdsForm]);

  // ── Animations ──────────────────────────────────────────────────────────────

  const animateOpen = useCallback(() => {
    if (landTimer.current) clearTimeout(landTimer.current);
    landTimer.current = setTimeout(() => setLanded(true), LANDED_MS);
    Animated.parallel([
      Animated.timing(backdropOpacity, { toValue: 1, duration: 260, useNativeDriver: true }),
      Animated.spring(translateY, {
        toValue: 0,
        damping: 26,
        mass: 0.85,
        stiffness: 280,
        useNativeDriver: true,
      }),
    ]).start();
  }, [backdropOpacity, translateY]);

  const animateCloseRef = useRef<(cb?: () => void) => void>(() => {});

  const animateClose = useCallback((cb?: () => void) => {
    if (closing.current) return;
    closing.current = true;
    // The keyboard leaves with the sheet rather than after it.
    if (landTimer.current) clearTimeout(landTimer.current);
    Keyboard.dismiss();
    Animated.parallel([
      Animated.timing(backdropOpacity, { toValue: 0, duration: 200, useNativeDriver: true }),
      Animated.spring(translateY, {
        toValue: sheetHeight.current,
        damping: 28,
        mass: 0.9,
        stiffness: 320,
        overshootClamping: true,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) {
        closing.current = false;
        setMounted(false);
        cb?.();
      }
    });
  }, [backdropOpacity, translateY]);

  // Keep ref in sync so PanResponder can call it
  useEffect(() => { animateCloseRef.current = animateClose; }, [animateClose]);

  // ── Visible prop ─────────────────────────────────────────────────────────────

  useEffect(() => {
    if (visible) {
      closing.current = false;
      layoutFired.current = false;
      setLanded(false);
      translateY.setValue(SCREEN_H);
      backdropOpacity.setValue(0);
      setMounted(true);
    } else {
      animateClose();
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tell layout-level overlays (Off shift pill) to step aside while this
  // sheet is on screen, closing animation included.
  useEffect(() => {
    if (!mounted) return;
    return registerOpenSheet();
  }, [mounted]);

  // ── First layout → open ──────────────────────────────────────────────────────

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    sheetHeight.current = h;
    if (!layoutFired.current) {
      layoutFired.current = true;
      translateY.setValue(h);
      animateOpen();
    }
  }, [animateOpen, translateY]);

  // ── Drag-to-dismiss (created once via useMemo) ───────────────────────────────

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gs) =>
          dismissibleRef.current && gs.dy > 8 && Math.abs(gs.dy) > Math.abs(gs.dx),
        onPanResponderGrant: () => {
          translateY.stopAnimation();
        },
        onPanResponderMove: (_, gs) => {
          const clamped = Math.max(0, gs.dy);
          translateY.setValue(clamped);
          backdropOpacity.setValue(
            Math.max(0, 1 - (clamped / (sheetHeight.current || SCREEN_H)) * 1.3),
          );
        },
        onPanResponderRelease: (_, gs) => {
          if (gs.dy > DISMISS_DISTANCE || gs.vy > DISMISS_VELOCITY) {
            animateCloseRef.current(onCloseRef.current);
          } else {
            Animated.parallel([
              Animated.timing(backdropOpacity, { toValue: 1, duration: 180, useNativeDriver: true }),
              Animated.spring(translateY, {
                toValue: 0,
                damping: 26,
                mass: 0.85,
                stiffness: 280,
                useNativeDriver: true,
              }),
            ]).start();
          }
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ── Render ───────────────────────────────────────────────────────────────────

  if (!mounted) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {/* Backdrop */}
      <Animated.View
        style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: backdropOpacity }]}
        pointerEvents="auto"
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={dismissible && !holdsForm ? () => animateClose(onClose) : undefined}
        />
      </Animated.View>

      {/* Sheet */}
      <SheetKeyboardAvoider
        bottomInset={insets.bottom}
        // The top padding keeps a tall sheet clear of the status bar.
        style={[styles.kav, !fullHeight && { paddingTop: insets.top }]}
        pointerEvents="box-none"
      >
        <Animated.View
          style={[
            styles.sheet,
            {
              maxHeight: SCREEN_H * maxHeightRatio,
              // Fixed height when child owns scrolling (FlatList inside)
              ...(disableInternalScroll && { height: SCREEN_H * maxHeightRatio }),
              ...(fullHeight && { flex: 1, height: undefined, maxHeight: undefined, marginTop: insets.top + Spacing.sm }),
              ...(floating && {
                width: maxWidth,
                alignSelf: 'center' as const,
                borderRadius: Radius.xxl,
                borderWidth: 1,
                borderColor: QuinckleColors.border,
              }),
              // Float clear of the screen edges (safe-area aware).
              marginBottom: footerTint ? 0 : insets.bottom + Spacing.sm,
              paddingBottom: footerTint ? insets.bottom + Spacing.lg : Spacing.lg,
              transform: [{ translateY }],
            },
          ]}
          onLayout={onLayout}
          {...pan.panHandlers}
        >
          {footerTint && (
            <View style={styles.tint} pointerEvents="none">
              <TintFade colors={([] as string[]).concat(footerTint)} base={QuinckleColors.surface} height={footerTintHeight} />
            </View>
          )}

          <View style={[styles.handle, holdsForm && { opacity: 0 }]} />

          {title != null && (
            <View style={styles.titleRow}>
              <Text style={styles.titleText}>{title}</Text>
            </View>
          )}

          <SheetLandedContext.Provider value={landed}>
          {disableInternalScroll || fullHeight ? (
            <View style={{ flex: 1 }}>{children}</View>
          ) : (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              bounces={false}
            >
              {children}
            </ScrollView>
          )}
          </SheetLandedContext.Provider>

          {closeButton && (
            <Pressable
              style={[styles.close, !dismissible && { opacity: 0.4 }]}
              onPress={() => animateClose(onClose)}
              disabled={!dismissible}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Close"
            >
              <Ionicons name="close" size={20} color={QuinckleColors.textSecondary} />
            </Pressable>
          )}
        </Animated.View>
      </SheetKeyboardAvoider>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  kav: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    // Gives way, and scrolls, when the keyboard leaves less room.
    flexShrink: 1,
    backgroundColor: QuinckleColors.surface,
    borderTopLeftRadius: Radius.xxl,
    borderTopRightRadius: Radius.xxl,
    paddingTop: Spacing.sm,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.3,
    shadowRadius: 20,
    elevation: 24,
  },
  tint: {
    ...StyleSheet.absoluteFillObject,
    borderTopLeftRadius: Radius.xxl,
    borderTopRightRadius: Radius.xxl,
    overflow: 'hidden',
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: QuinckleColors.borderStrong,
    alignSelf: 'center',
    marginBottom: Spacing.sm,
  },
  titleRow: {
    paddingHorizontal: Spacing.xl,
    paddingTop: Spacing.xs,
    paddingBottom: Spacing.lg,
  },
  close: {
    position: 'absolute', top: 20, left: Spacing.lg, width: 36, height: 36, borderRadius: 18,
    backgroundColor: QuinckleColors.surfaceMuted, borderWidth: 1, borderColor: QuinckleColors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  titleText: {
    ...Typography.subtitle,
    color: QuinckleColors.textPrimary,
  },
});
