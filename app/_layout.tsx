import { ConnectivityFrame } from '@/components/ui/NoInternetBar';
import { PrintFailedFrame } from '@/components/ui/PrintFailedBar';
import { AuthProvider } from '@/context/AuthContext';
import { Stack, usePathname, type ErrorBoundaryProps } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { QuinckleColors } from '@/constants/Colors';
import { initPrinter } from '@/services/printer';
import { registerPrintSinkRunner, watchPrintSinkLifecycle } from '@/services/printSink';
import { watchForOtaUpdates } from '@/services/otaUpdate';
import { LaunchSplash } from '@/components/splash/LaunchSplash';
import { OtaUpdateOverlay } from '@/components/ui/OtaUpdateOverlay';
import { AnniversarySheet } from '@/components/ui/AnniversarySheet';
import { isSpokenNewOrderNotification } from '@/services/voiceAlerts';
import { alertsMuted } from '@/stores/offShift';
import { installCrashReporting, setCrashRoute } from '@/services/crashReport';
import CrashScreen from '@/components/ui/CrashScreen';
import { AutoLockArea } from '@/components/device/AutoLock';
import { CounterPcPrinting } from '@/components/device/CounterPcPrinting';
import { KeyboardRoot } from '@/components/ui/keyboard';

// A screen that throws while rendering shows this instead of unmounting the
// whole app onto a black background. See components/ui/CrashScreen.tsx.
export function ErrorBoundary(props: ErrorBoundaryProps) {
  return <CrashScreen {...props} />;
}

Notifications.setNotificationHandler({
  handleNotification: async (n) => {
    // Call Staff rings through its own full-screen alert while the app is open
    // (components/ui/StaffCallAlert) — a second banner + sound would double up.
    const isStaffCall = (n.request.content.data as any)?.type === 'staff_call';
    // Off shift: nothing pops or sounds while the app is open (stores/offShift).
    if (alertsMuted()) return { shouldShowAlert: false, shouldPlaySound: false, shouldSetBadge: false } as any;
    return {
      shouldShowAlert: !isStaffCall,
      shouldPlaySound: !isStaffCall && !isSpokenNewOrderNotification(n.request.content),
      shouldSetBadge: false,
    } as any;
  },
});

// Register the background-print foreground-service task at module scope (before
// the app finishes booting) so Android can re-attach it if it restarts the
// service. No-op on iOS.
registerPrintSinkRunner();

// The desktop app is a web page, so the browser draws its own box around a
// focused text field on top of ours. Phones and tablets have none.
if (Platform.OS === 'web' && typeof document !== 'undefined') {
  const style = document.createElement('style');
  style.textContent = 'input:focus, textarea:focus { outline: none; }';
  document.head.appendChild(style);
}

export default function RootLayout() {
  // Record uncaught errors and send them once the crew is signed in.
  useEffect(() => installCrashReporting(), []);

  // So a crash report says which screen it came from.
  const pathname = usePathname();
  useEffect(() => { setCrashRoute(pathname); }, [pathname]);

  // Restore the saved Bluetooth printer config so printing survives restarts.
  // Without this, getStatus() reports 'unpaired' on every launch and all KOT/
  // bill printing (and the cook's pending-print drain) is silently skipped.
  useEffect(() => {
    void initPrinter();
  }, []);

  // Drive the background-print foreground service: it runs only while a crew
  // member is signed in AND this device holds the Bluetooth pairing. This keeps
  // the JS runtime alive so KOTs print even with the screen off / app
  // backgrounded. Self-contained — no coupling to the dashboards.
  useEffect(() => {
    const stop = watchPrintSinkLifecycle();
    return stop;
  }, []);

  // Auto-apply OTA updates in-session so a device that stays running (the print
  // FGS keeps it alive) doesn't lag a published update until its next cold start.
  // Reloads only while foregrounded — never mid background print. See otaUpdate.ts.
  useEffect(() => {
    const stop = watchForOtaUpdates();
    return stop;
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: QuinckleColors.background }}>
      <KeyboardRoot>
      <AuthProvider>
        <StatusBar style="light" />
        <AutoLockArea>
        <ConnectivityFrame>
        <PrintFailedFrame>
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
              overflow: 'hidden',
            },
          }}
        />
        </PrintFailedFrame>
        </ConnectivityFrame>
        </AutoLockArea>
        {/* The counter PC keeps printing behind its lock screen. */}
        <CounterPcPrinting />
        {/* The launch logo, until the first screen is ready behind it. */}
        <LaunchSplash />
        {/* "Updating Quinckle Crew" while a pushed update installs, instead of a blank reload. */}
        <OtaUpdateOverlay />
        {/* Quinckle's 1st anniversary, once per device, 13–23 Dec 2026 */}
        <AnniversarySheet />
      </AuthProvider>
      </KeyboardRoot>
    </GestureHandlerRootView>
  );
}
