import React from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';

/**
 * The one empty-state picture used everywhere (a lifted cloche over an empty
 * plate), with a short title, an optional line, and an optional action.
 * Partner and Crew share this file and its images (assets/images/empty-state*.png).
 *
 *   <EmptyState title="No orders yet" body="Orders appear here as they come in." />
 *   <EmptyState title="No accountants yet" action={{ label: 'Add your CA', onPress }} />
 *   <EmptyState icon="calculator-outline" title="No accountant saved yet" />  (an icon where the picture would mislead)
 */
const PICTURE = require('../../assets/images/empty-state.png');

export function EmptyState({ title, body, action, size = 150, icon, style }: {
  title: string;
  /** One plain sentence: what will appear here, and when. */
  body?: string;
  action?: { label: string; onPress: () => void };
  /** Picture size; 150 for a whole screen, about 110 inside a card or sheet. */
  size?: number;
  /** Show this icon in a soft circle instead of the picture, where a plate would say the wrong thing. */
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.wrap, style]} accessibilityRole="text">
      {icon ? (
        <View style={styles.iconCircle}>
          <Ionicons name={icon} size={28} color={QuinckleColors.textPrimary} />
        </View>
      ) : (
        <Image source={PICTURE} style={{ width: size, height: size }} contentFit="contain" accessibilityIgnoresInvertColors />
      )}
      <Text style={styles.title}>{title}</Text>
      {!!body && <Text style={styles.body}>{body}</Text>}
      {action && (
        <Pressable onPress={action.onPress} style={({ pressed }) => [styles.btn, pressed && { opacity: 0.8 }]} accessibilityRole="button">
          <Text style={styles.btnText}>{action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  iconCircle: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: QuinckleColors.surfaceElevated, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong },
  wrap: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: Spacing.xl, paddingVertical: Spacing.xl, gap: 8 },
  title: { marginTop: 8, fontSize: 16, fontWeight: '600', color: QuinckleColors.textPrimary, textAlign: 'center' },
  body: { fontSize: 13.5, lineHeight: 19, color: QuinckleColors.textSecondary, textAlign: 'center', maxWidth: 300 },
  btn: { marginTop: 10, height: 44, paddingHorizontal: 20, borderRadius: Radius.md, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong, alignItems: 'center', justifyContent: 'center' },
  btnText: { fontSize: 14.5, fontWeight: '600', color: QuinckleColors.textPrimary },
});
