import { Stack, useRouter } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';
import { QuinckleColors } from '../../constants/Colors';
import { ItemReadyToast } from '../../components/ui/ItemReadyToast';
import { PujaGreeting } from '../../components/ui/PujaGreeting';
import { PlanStaffNotice } from '../../components/ui/PlanStaffNotice';
import { StaffCallAlert } from '../../components/ui/StaffCallAlert';
import { OffShiftPill } from '../../components/ui/OffShiftPill';
import { OfflineGate } from '../../components/offline/OfflineGate';
import { useAuth } from '../../context/AuthContext';
import { useOffShiftSync } from '../../hooks/useOffShiftSync';
import { useItemReadyToasts, dismissReady, clearReady } from '../../stores/itemReadyToast';

export default function StaffLayout() {
  const router = useRouter();
  const toasts = useItemReadyToasts();
  const { staffInfo } = useAuth();
  // Off shift: mute this phone while its staffer is clocked out (stores/offShift).
  useOffShiftSync(staffInfo?.restaurantId ? `waiter:${staffInfo.restaurantId}` : null);

  // Drop any lingering cards when leaving the staff area (logout / role switch).
  useEffect(() => clearReady, []);

  return (
    // Wrap the navigator so the item-ready cards render as a sibling ABOVE the
    // whole Stack — a card owned by any single screen would be hidden the moment
    // the steward taps into the table-detail screen (a separate native screen,
    // which no z-index inside the first screen can reach past).
    <View style={{ flex: 1, backgroundColor: QuinckleColors.background }}>
      <Stack
        screenOptions={{
          headerShown: false,
          animation: 'slide_from_right',
          animationDuration: 250,
          animationTypeForReplace: 'push',
          gestureEnabled: true,
          gestureDirection: 'horizontal',
          presentation: 'card',
          contentStyle: {
            backgroundColor: QuinckleColors.background,
            borderTopLeftRadius: 20,
            borderTopRightRadius: 20,
            overflow: 'hidden',
          },
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="[tableId]" />
        <Stack.Screen name="order-menu" />
        <Stack.Screen name="payment-collect" />
        {/* Slides up over the table, entirely native: the screen owns no
            Animated values, so a busy JS thread (the fetch, the form mounting)
            can't drop a frame. The old lift-and-fade layered a JS-started card
            animation over the stack's own cross-fade and read as choppy.
            fullScreenModal, not 'modal': an iOS page sheet can be flicked away.

            No gesture: this is a form, and a stray swipe that discards a
            half-typed bill is the reason it stopped being a bottom sheet. */}
        <Stack.Screen
          name="adjust-bill"
          options={{
            presentation: 'fullScreenModal',
            animation: 'slide_from_bottom',
            animationDuration: 300,
            gestureEnabled: false,
            contentStyle: { backgroundColor: QuinckleColors.background },
          }}
        />
        <Stack.Screen name="menu" options={{ presentation: 'card' }} />
        <Stack.Screen
          name="more"
          options={{
            presentation: 'modal',
            animation: 'slide_from_bottom',
            animationDuration: 220,
            gestureDirection: 'vertical',
            contentStyle: { backgroundColor: QuinckleColors.background },
          }}
        />
        <Stack.Screen name="profile" />
        <Stack.Screen name="cash-ledger" />
        <Stack.Screen name="order-ledger" />
        <Stack.Screen name="order-detail" />
        <Stack.Screen name="delivery" />
      </Stack>

      {/* One-time Puja thank-you. Mounted before the item-ready cards so a
          "table ready" card always lands on top of it. */}
      <PujaGreeting />
      <PlanStaffNotice />

      {/* Call Staff — full-screen ringing alert over whatever screen is open. */}
      <StaffCallAlert />
      <OffShiftPill />

      {/* Go offline: covers the whole app while this staffer is offline. Last,
          so it sits above the Call Staff alert too. */}
      <OfflineGate />

      <ItemReadyToast
        toasts={toasts}
        onDismiss={dismissReady}
        onPress={(t) => {
          dismissReady(t.tableNumber);
          if (t.sessionId) {
            router.push({
              pathname: '/(staff)/[tableId]',
              params: {
                tableId: String(t.tableNumber),
                sessionId: t.sessionId,
                tableDbId: t.tableDbId ?? '',
              },
            });
          } else {
            // Session raced away (served / closed elsewhere) — fall back to the
            // floor grid so staff can pick the table manually.
            router.push('/(staff)');
          }
        }}
      />
    </View>
  );
}
