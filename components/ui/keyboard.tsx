/**
 * Keyboard handling that moves with the keyboard, frame by frame
 * (react-native-keyboard-controller). That is native code, so an APK built
 * without it, and the web build, fall back to React Native's own handling
 * instead of crashing.
 */
import {
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  Platform,
  TurboModuleRegistry,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

type Library = typeof import('react-native-keyboard-controller');

const library: Library | null =
  Platform.OS !== 'web' && TurboModuleRegistry.get('KeyboardController')
    ? require('react-native-keyboard-controller')
    : null;

/** Wraps the app once. The app draws edge to edge, so the provider keeps it so. */
export function KeyboardRoot({ children }: { children: React.ReactNode }) {
  if (!library) return <>{children}</>;
  const { KeyboardProvider } = library;
  return (
    <KeyboardProvider statusBarTranslucent navigationBarTranslucent preserveEdgeToEdge>
      {children}
    </KeyboardProvider>
  );
}

/** Holds a bottom sheet above the keyboard. */
export function SheetKeyboardAvoider({ bottomInset, ...props }: {
  /** The sheet already clears this much at its foot; the keyboard covers it. */
  bottomInset: number;
  style?: StyleProp<ViewStyle>;
  pointerEvents?: 'box-none';
  children: React.ReactNode;
}) {
  if (!library) return <RNKeyboardAvoidingView behavior="padding" {...props} />;
  const { KeyboardAvoidingView } = library;
  return <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-bottomInset} {...props} />;
}
