/**
 * Icon toggles grouped in one pill at the top right of a header. Lit orange
 * while on; one that can't be used right now stays in place, greyed, and says
 * why when tapped (if there is something to say).
 */
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Alert, StyleSheet, TouchableOpacity, View } from 'react-native';
import { QuinckleColors as C } from '../../constants/Colors';

export type HeaderAction = {
  key: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  /** Read by screen readers; the button shows only the icon. */
  label: string;
  active: boolean;
  disabled?: boolean;
  /** Shown when a disabled button is tapped. */
  reason?: string;
  onPress: () => void;
};

function press(a: HeaderAction) {
  if (a.disabled) { if (a.reason) Alert.alert(a.label, a.reason); return; }
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  a.onPress();
}

/** Wide enough for two; the header balances the back button against it. */
export const HEADER_ACTIONS_WIDTH = 90;

export function HeaderActions({ actions }: { actions: HeaderAction[] }) {
  return (
    <View style={s.pill}>
      {actions.map((a, i) => (
        <TouchableOpacity
          key={a.key}
          style={[s.pillButton, i > 0 && s.pillDivider, a.active && s.pillButtonActive, a.disabled && { opacity: 0.35 }]}
          onPress={() => press(a)}
          activeOpacity={a.disabled && !a.reason ? 0.35 : 0.7}
          hitSlop={{ top: 6, bottom: 6 }}
          accessibilityRole="button"
          accessibilityLabel={a.label}
          accessibilityState={{ selected: a.active, disabled: !!a.disabled }}
        >
          <Ionicons name={a.icon} size={19} color={a.active ? C.primary : C.textSecondary} />
        </TouchableOpacity>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  pill: {
    width: HEADER_ACTIONS_WIDTH, height: 40, flexDirection: 'row', overflow: 'hidden',
    borderRadius: 20, borderWidth: 1, borderColor: C.border, backgroundColor: C.surface,
  },
  pillButton: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pillDivider: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: C.borderStrong },
  pillButtonActive: { backgroundColor: C.primarySoft },
});
