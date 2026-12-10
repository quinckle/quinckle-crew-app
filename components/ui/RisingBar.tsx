/**
 * A bottom action bar that rises into place and drops away again.
 *
 * It only ever animates `translateY` with the native driver, so the motion runs
 * on the UI thread and stays smooth on a slow phone even while JS is busy.
 *
 * It floats over the bottom of its parent while it moves. `onSpace` tells the
 * screen how much room to give up underneath: the bar's height once it has
 * landed, 0 as soon as it starts to leave. The content therefore never jumps
 * ahead of the bar.
 *
 * When `open` goes false the last open contents stay on it for the way down —
 * the screen has usually cleared the state they were built from by then.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';

const RISE_MS = 300;
const DROP_MS = 220;
/** Parks the bar out of sight until its height has been measured. */
const OFFSCREEN = 1000;

export function RisingBar({ open, onSpace, children }: {
  open: boolean;
  onSpace: (height: number) => void;
  children: React.ReactNode;
}) {
  const y = useRef(new Animated.Value(OFFSCREEN)).current;
  const [mounted, setMounted] = useState(open);
  const [height, setHeight] = useState(0);
  const [kept, setKept] = useState(children);

  if (open && !mounted) setMounted(true);
  if (open && kept !== children) setKept(children);

  useEffect(() => {
    if (!mounted || !height) return;
    if (!open) onSpace(0);
    const move = Animated.timing(y, {
      toValue: open ? 0 : height,
      duration: open ? RISE_MS : DROP_MS,
      easing: open ? Easing.bezier(0.22, 1, 0.36, 1) : Easing.bezier(0.4, 0, 1, 1),
      useNativeDriver: true,
    });
    move.start(({ finished }) => {
      if (!finished) return;
      if (open) {
        onSpace(height);
      } else {
        y.setValue(OFFSCREEN);
        setHeight(0);
        setMounted(false);
      }
    });
    return () => move.stop();
  }, [open, mounted, height, y, onSpace]);

  if (!mounted) return null;

  return (
    <Animated.View
      style={[styles.dock, { transform: [{ translateY: y }] }]}
      pointerEvents={open ? 'auto' : 'none'}
      onLayout={e => {
        const h = e.nativeEvent.layout.height;
        // First measure: start the rise from exactly below the screen edge.
        if (!height) y.setValue(h);
        setHeight(h);
      }}
    >
      {open ? children : kept}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0 },
});
