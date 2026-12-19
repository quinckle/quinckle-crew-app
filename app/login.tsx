import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useRef, useState } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import * as Haptics from 'expo-haptics';
import { QuinckleColors, Radius, Spacing, Typography } from '../constants/Colors';
import { useAuth } from '../context/AuthContext';
import { crewAuth } from '../services/api';
import { landingStackFor } from '../constants/capabilities';
import { useResponsive } from '../hooks/useResponsive';
import { AuthSplit } from '../components/auth/AuthSplit';
import { AuthStack } from '../components/auth/AuthStack';
import { OtpOrbit, type OtpOrbitHandle } from '../components/auth/OtpOrbit';
import { authStyles as au } from '../components/auth/authStyles';
import { BackRow } from '../components/device/DeviceUI';
import { takeAuthNotice } from '../services/deviceSignals';
import DeviceSetup from './device-setup';
import Invite from './invite';

const OTP_LENGTH = 4;

// Offline fallback: used ONLY in development when the local API server is
// unreachable. In production builds Metro replaces `__DEV__` with `false` and
// dead-code-eliminates this object, so the lookup below can never match.
// NEVER add real or shared credentials here.
const MOCK_CREDENTIALS: Record<string, { otp: string; role: 'staff' | 'cook' }> = __DEV__
  ? {
      '1234567890': { otp: '123456', role: 'staff' },
      '0987654321': { otp: '654321', role: 'cook' },
    }
  : {};

type Step = 'welcome' | 'phone' | 'otp' | 'setup' | 'invite';

/** The server's own words for send failures ("Try again in 25 min."). */
function sendErrorText(e: unknown): string {
  const code: string = (e as any)?.code ?? '';
  const msg: string = (e as any)?.message ?? '';
  if ((code === 'OTP_RATE_LIMIT' || code === 'OTP_SEND_FAILED') && msg) return msg;
  if (code === 'OTP_RATE_LIMIT') return 'Too many codes sent to this number. Please wait and try again.';
  if (code === 'OTP_SEND_FAILED') return 'Could not send the code. Please try again in a minute.';
  // Anything else the server said (e.g. its per-device rate limit, "warming up").
  if (msg && !/network request failed|failed to fetch|aborted|timed? ?out/i.test(msg)) return msg;
  return 'Could not connect to server. Check your connection and try again.';
}

export default function LoginScreen() {
  const { isWide } = useResponsive();
  const { login } = useAuth();
  // e.g. "This device was removed from …" after the owner removed it.
  const [authNotice, setAuthNotice] = useState(() => takeAuthNotice());
  // Paired or joined: no going back while it opens.
  const [paired, setPaired] = useState(false);

  // ?step=setup brings "back" from the join screen to the pairing step.
  const params = useLocalSearchParams<{ step?: string }>();
  const [step, setStep] = useState<Step>(params.step === 'setup' ? 'setup' : 'welcome');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  // Which channel carried the last code, and whether the server can send on
  // WhatsApp (older servers don't say: no WhatsApp option then).
  const [sentVia, setSentVia] = useState<'sms' | 'whatsapp'>('sms');
  const [whatsappAvailable, setWhatsappAvailable] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  // Set while a code is being checked: the boxes are animating.
  const [check, setCheck] = useState<'checking' | 'verified' | 'wrong' | null>(null);
  const orbit = useRef<OtpOrbitHandle>(null);

  // Countdown timer for resend cooldown
  React.useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const inputBorderAnim = useRef(new Animated.Value(0)).current;
  // Crossfade whenever the step changes, so swapping welcome <-> phone <-> otp
  // reads as one smooth transition instead of an instant cut.
  const contentFade = useRef(new Animated.Value(1)).current;
  const contentRise = useRef(new Animated.Value(0)).current;
  React.useLayoutEffect(() => {
    contentFade.setValue(0);
    contentRise.setValue(10);
    Animated.parallel([
      Animated.timing(contentFade, { toValue: 1, duration: 260, useNativeDriver: true }),
      Animated.timing(contentRise, { toValue: 0, duration: 260, useNativeDriver: true }),
    ]).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const handleFocus = () => {
    setIsFocused(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    Animated.timing(inputBorderAnim, { toValue: 1, duration: 200, useNativeDriver: false }).start();
  };

  const handleBlur = () => {
    setIsFocused(false);
    Animated.timing(inputBorderAnim, { toValue: 0, duration: 200, useNativeDriver: false }).start();
  };

  const borderColor = inputBorderAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [QuinckleColors.border, QuinckleColors.primary],
  });

  const isPhoneValid = phone.length >= 10;
  const isOtpValid = otp.length === OTP_LENGTH;
  const ctaDisabled = (step === 'phone' ? !isPhoneValid : !isOtpValid) || isLoading;

  const backToWelcome = useCallback(() => setStep('welcome'), []);
  const onPaired = useCallback(() => setPaired(true), []);
  const onSetupExpired = useCallback(() => {
    setAuthNotice('That code ran out after 5 minutes. Tap Set up this device for a new one.');
    setStep('welcome');
  }, []);
  const goBack = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setError('');
    if (step === 'otp') {
      setStep('phone');
      setOtp('');
    } else {
      setStep('welcome');
    }
  };
  // Back sits top-left of the screen on every step after welcome that uses it.
  const corner = ((step === 'setup' || step === 'invite') && !paired) || step === 'phone' || (step === 'otp' && !check)
    ? <BackRow onPress={goBack} />
    : undefined;

  const handleGetStarted = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setStep('phone');
  };

  const handleNext = async () => {
    if (step === 'phone') {
      if (!isPhoneValid) return;
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      setError('');
      setIsLoading(true);
      try {
        const res = await crewAuth.sendOtp(`+91${phone}`, 'sms');
        setSentVia(res?.data?.channel ?? 'sms');
        setWhatsappAvailable(res?.data?.whatsappAvailable === true);
        setStep('otp');
        setResendCooldown(30);
      } catch (e: any) {
        const code: string = (e as any)?.code ?? '';
        if (code === 'CREW_NOT_FOUND') {
          setError('You\'re not registered as crew for any restaurant. Ask your manager to add you first.');
        } else if (code === 'INVALID_PHONE') {
          setError('Invalid phone number format.');
        } else {
          setError(sendErrorText(e));
        }
      } finally {
        setIsLoading(false);
      }
    } else {
      if (!isOtpValid) return;
      await handleVerify();
    }
  };

  const handleVerify = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setError('');
    setIsLoading(true);
    setCheck('checking');
    orbit.current?.start();

    try {
      const res = await crewAuth.verifyOtp(`+91${phone}`, otp);
      const { crewToken, staff } = res;
      // Capabilities decide the landing stack (plan §5). The old
      // `role === 'STEWARD' ? 'staff' : 'cook'` sent ADMINs and CASHIERs to the
      // kitchen purely because they weren't STEWARD.
      const role = landingStackFor(staff.capabilities, staff.role);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setCheck('verified');
      await orbit.current?.succeed();
      login(role, crewToken, staff);
      router.replace(role === 'staff' ? '/(staff)' : '/(cook)');
    } catch (apiError: any) {
      // Dev-only offline fallback. In production builds MOCK_CREDENTIALS is
      // an empty object (see above), so this branch is unreachable.
      if (__DEV__) {
        const mock = MOCK_CREDENTIALS[phone];
        if (mock && otp === mock.otp) {
          console.warn('[API] verify-otp failed, using mock credentials (DEV ONLY)');
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setCheck('verified');
          await orbit.current?.succeed();
          login(mock.role);
          router.replace(mock.role === 'staff' ? '/(staff)' : '/(cook)');
          return;
        }
      }
      // Show actual error from backend
      const msg = apiError?.message ?? 'Verification failed. Please try again.';
      const isOtpError = msg.toLowerCase().includes('otp') || msg.toLowerCase().includes('invalid') || msg.toLowerCase().includes('expired');
      const wrong = () => {
        setCheck('wrong');
        setError(isOtpError ? msg : 'The verification code is incorrect. Please try again.');
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      };
      if (orbit.current) await orbit.current.fail(wrong);
      else wrong();
      setOtp('');
      setCheck(null);
    } finally {
      setIsLoading(false);
    }
  };

  // Resend on the same channel, or switch to the other one. Errors are shown:
  // a silent failure here is how a venue once tapped five times into a lock.
  const handleResend = async (via: 'sms' | 'whatsapp' = sentVia) => {
    if (isLoading) return;
    if (via === sentVia && resendCooldown > 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setError('');
    setOtp('');
    setIsLoading(true);
    try {
      const res = await crewAuth.sendOtp(`+91${phone}`, via);
      setSentVia(res?.data?.channel ?? via);
      if (typeof res?.data?.whatsappAvailable === 'boolean') setWhatsappAvailable(res.data.whatsappAvailable);
      setResendCooldown(30);
    } catch (e) {
      if (__DEV__) console.warn('[API] resend failed:', e);
      setError(sendErrorText(e));
    } finally {
      setIsLoading(false);
    }
  };

  // Greeting + CTA + terms — the entry step, shared between the phone
  // bottom-overlay and the tablet split panel.
  const welcomeBody = (
    <>
      <View style={styles.greetingContainer}>
        <Text style={styles.greetingTitle}>Welcome, Crew</Text>
        <Text style={styles.greetingSubtitle}>Manage your floor seamlessly.</Text>
      </View>

      {/* Device sign-in: a venue device is paired once by the owner, then staff
          sign in with a PIN. Phone + OTP stays for anyone not on a paired device. */}
      {!!authNotice && (
        <View style={styles.noticeBox}>
          <Text style={styles.noticeText}>{authNotice}</Text>
        </View>
      )}
      <TouchableOpacity
        style={styles.ctaButton}
        onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); setAuthNotice(null); setStep('setup'); }}
        activeOpacity={0.85}
      >
        <Text style={styles.ctaText}>Set up this device</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.ghostButton}
        onPress={handleGetStarted}
        activeOpacity={0.75}
      >
        <Text style={styles.ghostText}>Sign in with phone number</Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={() => setStep('invite')} activeOpacity={0.7} style={styles.inviteLinkRow}>
        <Text style={styles.inviteLink}>
          Have an invite link? <Text style={styles.inviteLinkAction}>Join here</Text>
        </Text>
      </TouchableOpacity>

      <Text style={styles.termsText}>
        By continuing, you agree to our{' '}
        <Text style={styles.termsLink}>Terms of Service</Text> and{' '}
        <Text style={styles.termsLink}>Privacy Policy</Text>.
      </Text>
    </>
  );

  // Phone / OTP form — steps two and three, same shape on phone and tablet.
  const credentialBody = (
    <>
      <View style={[au.header, isWide ? au.headerWide : au.headerNarrow]}>
        <Text style={[au.title, isWide && au.titleWide]}>{step === 'phone' ? 'Enter Mobile' : 'Verify OTP'}</Text>
        <Text style={[au.subtitle, isWide && au.subtitleWide]}>
          {step === 'phone'
            ? 'We will send a one-time code to your\nregistered number.'
            : `We sent a ${OTP_LENGTH}-digit code ${sentVia === 'whatsapp' ? 'on WhatsApp' : 'by SMS'} to\n+91 ******${phone.slice(-4)}.`}
        </Text>
      </View>

      <View style={au.form}>
        <View style={styles.inputSection}>
          {step === 'phone' ? (
            <Animated.View style={[styles.phoneInputWrap, { borderColor }]}>
              <View style={styles.countryCodeBox}>
                <Text style={styles.countryCodeText}>+91</Text>
                <View style={styles.inputDivider} />
              </View>
              <TextInput
                value={phone}
                onChangeText={(text) => {
                  const cleanText = text.replace(/[^0-9]/g, '');
                  setPhone(cleanText);
                  if (cleanText.length === 10) {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  }
                }}
                placeholder="00000 00000"
                placeholderTextColor={QuinckleColors.textMuted}
                style={styles.phoneInput}
                keyboardType="phone-pad"
                maxLength={10}
                onFocus={handleFocus}
                onBlur={handleBlur}
                autoFocus
              />
              {isPhoneValid && (
                <View style={styles.validBadge}>
                  <Ionicons name="checkmark" size={14} color="#fff" />
                </View>
              )}
            </Animated.View>
          ) : (
            <View style={styles.otpContainer}>
              <TextInput
                value={otp}
                onChangeText={(text) => {
                  if (check) return;
                  const cleanText = text.replace(/[^0-9]/g, '');
                  if (cleanText.length > otp.length) {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  }
                  setOtp(cleanText);
                }}
                style={styles.hiddenInput}
                keyboardType="number-pad"
                maxLength={OTP_LENGTH}
                onFocus={handleFocus}
                onBlur={handleBlur}
                autoFocus
              />
              <OtpOrbit ref={orbit} value={otp} length={OTP_LENGTH} focused={isFocused} />
            </View>
          )}
        </View>

        {step === 'otp' && check && (
          <View style={styles.resendRow}>
            <Text style={[styles.statusText, check === 'verified' && { color: QuinckleColors.success }]}>
              {check === 'verified' ? 'Verified' : check === 'checking' ? 'Checking…' : ' '}
            </Text>
          </View>
        )}
        {step === 'otp' && !check && (
          <TouchableOpacity
            style={styles.resendRow}
            activeOpacity={resendCooldown > 0 ? 1 : 0.7}
            onPress={() => handleResend(sentVia)}
            disabled={resendCooldown > 0 || isLoading}
          >
            {resendCooldown > 0
              ? <Text style={[styles.resendLink, { color: QuinckleColors.textTertiary }]}>Resend in {resendCooldown}s</Text>
              : <Text style={styles.resendLink}>Resend</Text>}
          </TouchableOpacity>
        )}
        {step === 'otp' && whatsappAvailable && (
          <TouchableOpacity
            style={styles.switchChannel}
            onPress={() => handleResend(sentVia === 'sms' ? 'whatsapp' : 'sms')}
            disabled={isLoading}
            activeOpacity={0.7}
          >
            <Text style={styles.switchChannelText}>
              {sentVia === 'sms' ? 'Didn\'t get it? ' : ''}
              <Text style={styles.resendLink}>
                {sentVia === 'sms' ? 'Get the code on WhatsApp' : 'Send by SMS instead'}
              </Text>
            </Text>
          </TouchableOpacity>
        )}

        {error ? (
          <View style={au.errorRow}>
            <Ionicons name="alert-circle" size={16} color={QuinckleColors.danger} />
            <Text style={au.errorText}>{error}</Text>
          </View>
        ) : null}

        <TouchableOpacity
          style={[au.cta, ctaDisabled && au.ctaDisabled, !!check && { opacity: 0 }]}
          onPress={handleNext}
          activeOpacity={0.85}
          disabled={ctaDisabled}
        >
          {isLoading ? (
            <Spinner color="#fff" size="small" />
          ) : (
            <Text style={styles.ctaText}>
              {step === 'phone' ? 'Send Code' : 'Verify & Continue'}
            </Text>
          )}
        </TouchableOpacity>
      </View>
    </>
  );

  const content =
    step === 'welcome' ? welcomeBody
    : step === 'setup' ? <DeviceSetup onBack={backToWelcome} onPaired={onPaired} onExpired={onSetupExpired} />
    : step === 'invite' ? <Invite onBack={backToWelcome} onJoined={onPaired} />
    : credentialBody;
  const animatedContent = (
    <Animated.View style={{ opacity: contentFade, transform: [{ translateY: contentRise }] }}>
      {content}
    </Animated.View>
  );

  // One shared design for both orientations: the feature-carousel hero swipes
  // away (right-to-left on tablet, up on phone) once we leave welcome, and
  // the form pane grows to fill the freed space and re-centers itself — no
  // screen navigation, no stack transition, same design on every screen size.
  // Tablet keeps the welcome step vertically centered in its side panel;
  // phone/portrait uses a taller hero with the greeting/CTA stuck to the
  // bottom of the screen.
  const keyboardAvoider = (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      {animatedContent}
    </KeyboardAvoidingView>
  );

  if (isWide) {
    return (
      <AuthSplit
        // Typing steps stay high up, clear of a tablet's keyboard.
        align={step === 'welcome' || step === 'setup' || (step === 'invite' && paired) ? 'center' : 'top'}
        showHero={step === 'welcome'}
        corner={corner}
      >
        {keyboardAvoider}
      </AuthSplit>
    );
  }

  return (
    <AuthStack align={step === 'welcome' ? 'bottom' : 'top'} showHero={step === 'welcome'} corner={corner}>
      {keyboardAvoider}
    </AuthStack>
  );
}

const styles = StyleSheet.create({
  greetingContainer: {
    marginBottom: Spacing.xl,
  },
  greetingTitle: {
    fontSize: 32,
    fontWeight: '800',
    color: QuinckleColors.textPrimary,
    letterSpacing: -1,
    marginBottom: Spacing.xs,
  },
  greetingSubtitle: {
    fontSize: 16,
    color: QuinckleColors.textSecondary,
    letterSpacing: 0,
  },

  ctaButton: {
    backgroundColor: QuinckleColors.primary,
    borderRadius: Radius.lg,
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    marginBottom: Spacing.lg,
    width: '100%',
  },
  ctaText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: 0.2,
  },

  ghostButton: {
    borderRadius: Radius.lg,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: QuinckleColors.borderStrong,
    marginBottom: Spacing.md,
  },
  ghostText: {
    color: QuinckleColors.textPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
  inviteLinkRow: { alignSelf: 'center', paddingVertical: Spacing.sm, marginBottom: Spacing.md },
  inviteLink: { color: QuinckleColors.textSecondary, fontSize: 14, fontWeight: '500' },
  inviteLinkAction: { color: QuinckleColors.primary, fontWeight: '600', textDecorationLine: 'underline' },
  noticeBox: {
    paddingHorizontal: Spacing.md,
    paddingVertical: 10,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: QuinckleColors.borderStrong,
    backgroundColor: QuinckleColors.surfaceElevated,
    marginBottom: Spacing.md,
  },
  noticeText: { color: QuinckleColors.textPrimary, fontSize: 13.5, fontWeight: '600' },

  termsText: {
    textAlign: 'center',
    fontSize: 11,
    color: QuinckleColors.textTertiary,
    lineHeight: 16,
    paddingHorizontal: Spacing.md,
  },
  termsLink: {
    color: QuinckleColors.primary,
    fontWeight: '600',
  },

  inputSection: {
    gap: Spacing.sm,
    marginBottom: Spacing.lg,
  },
  phoneInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: QuinckleColors.surfaceMuted,
    borderWidth: 1,
    borderRadius: Radius.lg,
    height: 60,
    paddingRight: Spacing.lg,
  },
  countryCodeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: Spacing.lg,
    gap: Spacing.md,
  },
  inputDivider: {
    width: 1,
    height: 22,
    backgroundColor: QuinckleColors.borderStrong,
  },
  phoneInput: {
    flex: 1,
    color: QuinckleColors.textPrimary,
    fontSize: 18,
    fontWeight: '600',
    paddingLeft: Spacing.md,
    letterSpacing: 1,
  },
  countryCodeText: {
    color: QuinckleColors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  validBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: QuinckleColors.success,
    justifyContent: 'center',
    alignItems: 'center',
  },

  otpContainer: {
    width: '100%',
    height: 68,
    justifyContent: 'center',
  },
  hiddenInput: {
    position: 'absolute',
    width: '100%',
    height: '100%',
    opacity: 0,
    zIndex: 10,
  },
  resendRow: { alignSelf: 'center', marginBottom: Spacing.lg },
  statusText: { fontSize: 13, color: QuinckleColors.textSecondary, fontWeight: '600' },
  resendLink: {
    fontSize: 13,
    color: QuinckleColors.primary,
    fontWeight: '600',
  },
  switchChannel: { alignSelf: 'center', marginBottom: Spacing.lg, paddingVertical: Spacing.xs },
  switchChannelText: { fontSize: 13, color: QuinckleColors.textSecondary },
});
