import { useEffect, useState } from 'react';
import { Animated, Easing, Platform } from 'react-native';

/**
 * The one movement every skeleton block shares: a soft fade that passes from
 * block to block, top to bottom.
 *
 * All blocks read the same native clock, 100 ms apart in the order they were
 * drawn, so a screen full of them costs one animation. The Partner and Crew
 * apps share this file.
 */
const CYCLE_MS = 1600;
const STEPS = 16; // blocks per wave
const LOW = 0.4;

const clock = new Animated.Value(0);
const POINTS = Array.from({ length: STEPS * 2 + 1 }, (_, i) => i / (STEPS * 2));
/** The fade, ready-made for each place in the wave. */
const fades = Array.from({ length: STEPS }, (_, place) =>
  clock.interpolate({
    inputRange: POINTS,
    outputRange: POINTS.map(p => (1 + LOW) / 2 + ((1 - LOW) / 2) * Math.cos(2 * Math.PI * (p - place / STEPS))),
  }));

let blocks = 0;
let next = 0;
let run: Animated.CompositeAnimation | null = null;

function join() {
  if (++blocks > 1) return;
  clock.setValue(0);
  run = Animated.loop(Animated.timing(clock, {
    toValue: 1, duration: CYCLE_MS, easing: Easing.linear, isInteraction: false,
    // On the web (the PC Crew app) a "native" loop plays once and stops.
    useNativeDriver: Platform.OS !== 'web',
  }));
  run.start();
}

function leave() {
  if (--blocks > 0) return;
  run?.stop();
  run = null;
  next = 0;
}

export function useSkeletonFade() {
  const [place] = useState(() => next++ % STEPS);
  useEffect(() => { join(); return leave; }, []);
  return fades[place];
}
