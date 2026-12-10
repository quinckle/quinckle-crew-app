/**
 * The payment method's colour washed up from the bottom of the surface behind
 * the swipe bar: strongest at the lower edge, gone by the top.
 *
 * Several colours (a split) sit side by side; none draws nothing.
 * `base` is the surface underneath, which the wash fades into.
 */
import { LinearGradient } from 'expo-linear-gradient';
import { StyleSheet, View } from 'react-native';

export function TintFade({ colors, base, height }: {
  colors: string[];
  base: string;
  /** Wash only this much of the bottom; the whole parent when omitted. */
  height?: number;
}) {
  if (colors.length === 0) return null;
  const [first, second = first, ...rest] = colors.map(c => `${c}59`);
  return (
    <View style={[styles.fill, height != null ? { height } : { top: 0 }]} pointerEvents="none">
      <LinearGradient
        colors={[first, second, ...rest]}
        start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
      <LinearGradient
        colors={[base, `${base}B3`, `${base}00`]}
        locations={[0, 0.45, 1]}
        style={StyleSheet.absoluteFill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', left: 0, right: 0, bottom: 0 },
});
