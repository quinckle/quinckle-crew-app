/**
 * The sign-in code boxes. While the server checks the code they shrink into
 * dots that orbit; a right code merges them into a green tick, a wrong one
 * sends them back into red boxes.
 */
import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';
import { QuinckleColors } from '../../constants/Colors';
import { SuccessTick } from './SuccessTick';

const BOX_W = 48;
const BOX_H = 58;
const GAP = 10;
const DOT = 14;
const RADIUS = 24;
const HEIGHT = 68;
const MORPH_MS = 300;
const TURN_MS = 700;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export type OtpOrbitHandle = {
  /** The code has been sent off: start orbiting. */
  start: () => void;
  /** Resolves once the tick has been seen. */
  succeed: () => Promise<void>;
  /** `onReturn` fires as the boxes head back; resolves once they have shaken. */
  fail: (onReturn: () => void) => Promise<void>;
};

type Phase = 'entry' | 'checking' | 'right' | 'wrong';

export function OtpOrbit({ ref, value, length, focused }: {
  ref?: React.Ref<OtpOrbitHandle>;
  value: string;
  length: number;
  focused: boolean;
}) {
  const [phase, setPhase] = useState<Phase>('entry');
  // 0 = boxes in a row, 1 = dots on the circle, 2 = dots met in the middle.
  const [shape] = useState(() => new Animated.Value(0));
  const [spin] = useState(() => new Animated.Value(0));
  const [shake] = useState(() => new Animated.Value(0));
  const [tickScale] = useState(() => new Animated.Value(0.25));
  const [cursor] = useState(() => new Animated.Value(1));
  const [pops] = useState(() => Array.from({ length }, () => new Animated.Value(1)));
  // Timers, not animation callbacks, drive the steps: the promises then always
  // resolve, even if a screen rotation remounts these boxes halfway.
  const spinFrom = useRef(0);
  const spinTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typed = useRef(value.length);

  useEffect(() => {
    if (value.length > typed.current) {
      const pop = pops[value.length - 1];
      pop.setValue(1.1);
      Animated.spring(pop, { toValue: 1, friction: 4, useNativeDriver: false }).start();
    }
    typed.current = value.length;
  }, [value, pops]);

  useEffect(() => {
    if (!focused) return;
    const blink = Animated.loop(Animated.sequence([
      Animated.timing(cursor, { toValue: 0, duration: 500, useNativeDriver: true }),
      Animated.timing(cursor, { toValue: 1, duration: 500, useNativeDriver: true }),
    ]));
    blink.start();
    return () => blink.stop();
  }, [focused, cursor]);

  const morph = (toValue: number) =>
    Animated.timing(shape, { toValue, duration: MORPH_MS, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();

  useImperativeHandle(ref, () => {
    // Finish the turn in progress (at least one), so the dots stop where they began.
    const settle = async () => {
      if (spinFrom.current) {
        const turns = Math.max(1, Math.ceil((Date.now() - spinFrom.current) / TURN_MS));
        await wait(spinFrom.current + turns * TURN_MS - Date.now());
      }
      clearTimeout(spinTimer.current);
      spin.stopAnimation();
      spin.setValue(0);
      spinFrom.current = 0;
    };
    return {
      start: () => {
        setPhase('checking');
        morph(1);
        spinFrom.current = Date.now() + MORPH_MS;
        spinTimer.current = setTimeout(() => {
          Animated.loop(Animated.timing(spin, { toValue: 1, duration: TURN_MS, easing: Easing.linear, useNativeDriver: true })).start();
        }, MORPH_MS);
      },
      succeed: async () => {
        await settle();
        morph(2);
        await wait(MORPH_MS);
        setPhase('right');
        Animated.spring(tickScale, { toValue: 1, friction: 6, tension: 80, useNativeDriver: true }).start();
        await wait(900);
      },
      fail: async (onReturn) => {
        await settle();
        onReturn();
        setPhase('wrong');
        morph(0);
        await wait(MORPH_MS);
        Animated.sequence([-10, 9, -6, 3, 0].map((toValue) =>
          Animated.timing(shake, { toValue, duration: 60, useNativeDriver: true }))).start();
        await wait(800);
        shape.setValue(0);
        setPhase('entry');
      },
    };
  });

  const width = length * BOX_W + (length - 1) * GAP;
  const mid = width / 2;
  const between = (box: number, orbit: number, centre: number) =>
    shape.interpolate({ inputRange: [0, 1, 2], outputRange: [box, orbit, centre] });
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  return (
    <Animated.View style={[s.stage, { width, transform: [{ translateX: shake }] }]}>
      {phase === 'right' ? (
        <Animated.View style={[s.tick, { transform: [{ scale: tickScale }] }]}>
          <SuccessTick size={64} delay={150} />
        </Animated.View>
      ) : (
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate }] }]}>
          {Array.from({ length }, (_, i) => {
            const angle = (i / length) * 2 * Math.PI;
            const active = phase === 'entry' && focused && i === value.length;
            const rest = active ? QuinckleColors.primarySoft : QuinckleColors.surfaceElevated;
            return (
              <Animated.View
                key={i}
                style={[s.box, {
                  left: between(i * (BOX_W + GAP), mid + Math.cos(angle) * RADIUS - DOT / 2, mid - DOT / 2),
                  top: between((HEIGHT - BOX_H) / 2, HEIGHT / 2 + Math.sin(angle) * RADIUS - DOT / 2, (HEIGHT - DOT) / 2),
                  width: between(BOX_W, DOT, DOT),
                  height: between(BOX_H, DOT, DOT),
                  borderRadius: between(12, DOT / 2, DOT / 2),
                  borderWidth: between(1.5, 0, 0),
                  borderColor: phase === 'wrong' ? QuinckleColors.danger : active ? QuinckleColors.primary : 'transparent',
                  backgroundColor: shape.interpolate({
                    inputRange: [0, 1, 2],
                    outputRange: [rest, QuinckleColors.primary, QuinckleColors.success],
                  }),
                  transform: [{ scale: pops[i] }],
                }]}
              >
                {active && <Animated.View style={[s.cursor, { opacity: cursor }]} />}
                <Animated.Text
                  style={[s.digit, { opacity: shape.interpolate({ inputRange: [0, 0.4, 2], outputRange: [1, 0, 0] }) }]}
                >
                  {value[i] ?? ''}
                </Animated.Text>
              </Animated.View>
            );
          })}
        </Animated.View>
      )}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  stage: { height: HEIGHT, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  tick: { width: 64, height: 64 },
  box: { position: 'absolute', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  digit: { color: QuinckleColors.textPrimary, fontSize: 22, fontWeight: '700' },
  cursor: { position: 'absolute', width: 2, height: 22, backgroundColor: QuinckleColors.primary },
});
