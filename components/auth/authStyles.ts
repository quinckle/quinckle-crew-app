import { StyleSheet } from 'react-native';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';

/** The look shared by the sign-in pages: centred heading, one narrow column. */
export const authStyles = StyleSheet.create({
  header: { alignItems: 'center', marginBottom: 28 },
  headerNarrow: { paddingTop: Spacing.xxl },
  // Typing pages sit high up, clear of a tablet's keyboard.
  headerWide: { marginTop: 72 },
  title: { color: QuinckleColors.textPrimary, fontSize: 25, fontWeight: '600', letterSpacing: -0.4, textAlign: 'center' },
  titleWide: { fontSize: 32, letterSpacing: -0.7 },
  subtitle: { color: QuinckleColors.textSecondary, fontSize: 13.5, lineHeight: 19, marginTop: 8, textAlign: 'center' },
  subtitleWide: { fontSize: 15.5, lineHeight: 22 },
  form: { width: '100%', maxWidth: 360, alignSelf: 'center' },
  errorRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, marginBottom: Spacing.md },
  errorText: { color: QuinckleColors.danger, fontSize: 13, fontWeight: '500', textAlign: 'center', flexShrink: 1 },
  cta: {
    backgroundColor: QuinckleColors.primary, borderRadius: Radius.lg, height: 54,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
  },
  ctaDisabled: { backgroundColor: QuinckleColors.surfaceMuted, borderWidth: 1, borderColor: QuinckleColors.border },
  ctaText: { color: '#fff', fontSize: 16, fontWeight: '600', letterSpacing: 0.2 },
});
