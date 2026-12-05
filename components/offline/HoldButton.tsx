/**
 * Press-and-hold to confirm, for Go offline / Go back online.
 *
 * A fill sweeps left→right over HOLD_MS while the finger stays down; letting
 * go early drains it back and nothing happens. A hold instead of a tap keeps a
 * pocket brush from taking someone off (or back onto) the floor.
 *
 * onComplete gets the button's centre in window coordinates, so the transition
 * can ripple out from where the finger was.
 */

import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { QuinckleColors as C } from '../../constants/Colors';

export const HOLD_MS = 1000;

type Props = {
  label: string;
  /** 'off': orange on a tinted base (the sheet). 'on': green over white (the offline screen). */
  tone: 'off' | 'on';
  disabled?: boolean;
  onComplete: (centre: { x: number; y: number }) => void;
};

export function HoldButton({ label, tone, disabled, onComplete }: Props) {
  const progress = useRef(new Animated.Value(0)).current;
  const ref = useRef<View>(null);
  const done = useRef(false);
  const [pressing, setPressing] = useState(false);
  const [pastHalf, setPastHalf] = useState(false);

  useEffect(() => {
    const id = progress.addListener(({ value }) => setPastHalf(value > 0.45));
    return () => progress.removeListener(id);
  }, [progress]);

  // A fresh button (e.g. the sheet reopened) starts empty.
  useEffect(() => () => { progress.stopAnimation(); }, [progress]);

  const start = () => {
    if (disabled || done.current) return;
    setPressing(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    progress.stopAnimation((v) => {
      Animated.timing(progress, {
        toValue: 1,
        duration: HOLD_MS * (1 - v),
        easing: Easing.linear,
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (!finished || done.current) return;
        done.current = true;
        setPressing(false);
        ref.current?.measureInWindow((x, y, w, h) => onComplete({ x: x + w / 2, y: y + h / 2 }));
      });
    });
  };

  const cancel = () => {
    if (done.current) return;
    setPressing(false);
    progress.stopAnimation();
    Animated.timing(progress, { toValue: 0, duration: 250, easing: Easing.out(Easing.quad), useNativeDriver: false }).start();
  };

  const width = progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] });
  const on = tone === 'on';
  const textColor = on ? (pastHalf ? '#fff' : C.background) : C.textPrimary;

  return (
    <Pressable
      onPressIn={start}
      onPressOut={cancel}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Press and hold for one second"
    >
      <View
        ref={ref}
        collapsable={false}
        style={[
          styles.base,
          on ? styles.baseOn : styles.baseOff,
          pressing && styles.pressing,
          disabled && styles.disabled,
        ]}
      >
        <Animated.View style={[styles.fill, { width }]}>
          <LinearGradient
            colors={on ? ['#15803D', '#22C55E'] : ['#B21F0C', '#F35D3B']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
        <Text style={[styles.label, { color: textColor }]}>{pressing ? 'Keep holding…' : label}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    height: 56, borderRadius: 14, overflow: 'hidden',
    alignItems: 'center', justifyContent: 'center',
  },
  baseOff: { backgroundColor: 'rgba(243,93,59,0.12)', borderWidth: 1, borderColor: 'rgba(243,93,59,0.35)' },
  baseOn: { backgroundColor: C.textPrimary },
  pressing: { transform: [{ scale: 0.98 }] },
  disabled: { opacity: 0.45 },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  label: { fontSize: 15, fontWeight: '800' },
});
