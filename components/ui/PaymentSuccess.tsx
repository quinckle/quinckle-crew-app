/**
 * Payment success: the payment sheet carried on up to cover the screen. Same
 * surface, same method colour washing up from the bottom; a tick drops in, the
 * amount follows, then what else happened, and the swipe's place is taken by
 * Done — whose fill drains over 4 s and then closes the screen by itself.
 *
 * Rows appear only for things that actually happened. The e-bill row follows
 * `ebill` live: 'sending' → 'sent' | 'failed'. Closing never waits on it.
 */
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';
import { TintFade } from './TintFade';

const AnimatedPath = Animated.createAnimatedComponent(Path);

export type EbillChipState = 'sending' | 'sent' | 'already' | 'failed';

export interface PaymentSuccessInfo {
  /** "Table T03", "TK-23", … */
  locationLabel: string;
  total: number;
  /** `name` / `method_id`: an owner-made method (method OTHER). */
  splits: { method: string; amount: number; name?: string; method_id?: string | null }[];
  freed?: boolean;
  freeFailed?: boolean;
  handedOver?: boolean;
  handoverFailed?: boolean;
  ebill?: EbillChipState | null;
  ebillError?: string | null;
}

const AUTO_CLOSE_MS = 4000;
const TICK_LEN = 90;
/** Hides the rounded top corners above the screen once the sheet has arrived. */
const OVERHANG = 24;
const EASE = Easing.bezier(0.22, 1, 0.36, 1);
const inr = (n: number) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** How it was paid, and for more than one part, what each part was. */
function paidLine(splits: PaymentSuccessInfo['splits']): { head: string; parts: string | null } {
  const name = (p: PaymentSuccessInfo['splits'][number]) =>
    p.method === 'CASH' ? 'cash' : p.method === 'UPI_DIRECT' ? 'UPI' : p.method === 'CARD' ? 'card'
    : p.method === 'DUE' ? 'khata' : p.name ?? 'other';
  if (splits.length > 1) {
    return {
      head: splits.some(p => p.method === 'DUE') ? 'Recorded' : 'Paid',
      parts: splits.map(p => `${inr(p.amount)} ${name(p)}`).join(' · '),
    };
  }
  const one = splits[0];
  const head = !one || one.method === 'CASH' ? 'Paid in cash'
    : one.method === 'DUE' ? 'On khata'
    : `Paid by ${name(one)}`;
  return { head, parts: null };
}

type Row = { key: string; icon: React.ComponentProps<typeof Ionicons>['name']; label: string; state: 'done' | 'busy' | 'problem' };

export function PaymentSuccess({ info, tint, onDone }: {
  info: PaymentSuccessInfo;
  /** The method's colour: the wash and the tick. */
  tint: string;
  onDone: () => void;
}) {
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  const rise = useRef(new Animated.Value(0)).current;
  const pop = useRef(new Animated.Value(0)).current;
  const tick = useRef(new Animated.Value(0)).current;
  const text = useRef(new Animated.Value(0)).current;
  const rowIn = useRef([0, 1, 2].map(() => new Animated.Value(0))).current;
  const drain = useRef(new Animated.Value(1)).current;
  const [interactive, setInteractive] = useState(false);
  const closed = useRef(false);
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);

  const close = () => {
    if (closed.current) return;
    closed.current = true;
    onDoneRef.current();
  };

  useEffect(() => {
    const fade = (v: Animated.Value, delay: number, duration = 320) =>
      Animated.timing(v, { toValue: 1, duration, delay, easing: EASE, useNativeDriver: true });
    const intro = Animated.parallel([
      fade(rise, 0, 380),
      Animated.sequence([Animated.delay(240), Animated.spring(pop, { toValue: 1, friction: 5, tension: 130, useNativeDriver: true })]),
      // An SVG stroke can't use the native driver.
      Animated.timing(tick, { toValue: 1, duration: 340, delay: 360, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
      fade(text, 180),
      ...rowIn.map((v, i) => fade(v, 440 + i * 100)),
    ]);
    intro.start();
    const countdown = Animated.timing(drain, { toValue: 0, duration: AUTO_CLOSE_MS, delay: 700, easing: Easing.linear, useNativeDriver: true });
    countdown.start(({ finished }) => { if (finished) close(); });
    // A tap meant for the swipe must not land on Done.
    const arm = setTimeout(() => setInteractive(true), 500);
    return () => { clearTimeout(arm); intro.stop(); countdown.stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { head, parts } = paidLine(info.splits);
  const loc = info.locationLabel.replace(/^Table\s+/i, '');
  const rows: Row[] = [];
  if (info.freed) rows.push({ key: 'free', icon: 'exit-outline', label: `${info.locationLabel} is free`, state: 'done' });
  if (info.freeFailed) rows.push({ key: 'free', icon: 'exit-outline', label: `Free ${loc} from the floor`, state: 'problem' });
  if (info.handedOver) rows.push({ key: 'hand', icon: 'bag-check-outline', label: `${loc} handed over`, state: 'done' });
  if (info.handoverFailed) rows.push({ key: 'hand', icon: 'bag-check-outline', label: 'Hand over from the Takeaway tab', state: 'problem' });
  if (info.ebill) {
    rows.push({
      key: 'ebill', icon: 'logo-whatsapp',
      label: info.ebill === 'sending' ? 'Sending e-bill' : info.ebill === 'sent' ? 'E-bill sent'
        : info.ebill === 'already' ? 'E-bill already sent' : 'E-bill not sent',
      state: info.ebill === 'sending' ? 'busy' : info.ebill === 'failed' ? 'problem' : 'done',
    });
  }

  const lift = (v: Animated.Value, by: number) => ({ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [by, 0] }) }] });

  return (
    <View style={s.screen}>
      <Animated.View style={[StyleSheet.absoluteFill, s.backdrop, { opacity: rise }]} />
      {/* Starts about where the payment sheet's top was and carries on up. */}
      <Animated.View style={[s.sheet, { transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [height * 0.55, 0] }) }] }]}>
        <TintFade colors={[tint]} base={C.surface} height={Math.round(height * 0.55)} />
        <View style={[s.body, { paddingTop: insets.top + OVERHANG, paddingBottom: insets.bottom + Spacing.lg }]}>
          <View style={s.middle}>
            <Animated.View style={[s.disc, { backgroundColor: tint, transform: [{ scale: pop }] }]}>
              <Svg width={46} height={46} viewBox="0 0 100 100">
                <AnimatedPath
                  d="M24 53l17 17 36-38"
                  stroke={C.background}
                  strokeWidth={12}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                  strokeDasharray={`${TICK_LEN}`}
                  strokeDashoffset={tick.interpolate({ inputRange: [0, 1], outputRange: [TICK_LEN, 0] })}
                />
              </Svg>
            </Animated.View>

            <Animated.View style={[{ alignItems: 'center' }, lift(text, 14)]}>
              <Text style={s.head} numberOfLines={1}>{head} · {info.locationLabel}</Text>
              <Text style={s.amount} numberOfLines={1} adjustsFontSizeToFit>{inr(info.total)}</Text>
              {parts && <Text style={s.parts}>{parts}</Text>}
            </Animated.View>

            {rows.length > 0 && (
              <View style={s.rows}>
                {rows.slice(0, 3).map((r, i) => (
                  <Animated.View key={r.key} style={[s.row, i > 0 && s.rowDivider, lift(rowIn[i], 10)]}>
                    <Ionicons name={r.icon} size={19} color={C.textSecondary} />
                    <Text style={s.rowText} numberOfLines={1}>{r.label}</Text>
                    {r.state === 'busy' ? <Spinner size="small" color={C.textSecondary} />
                      : <Ionicons name={r.state === 'done' ? 'checkmark' : 'alert-circle'} size={19} color={r.state === 'done' ? C.success : C.warning} />}
                  </Animated.View>
                ))}
              </View>
            )}
            {info.ebill === 'failed' && !!info.ebillError && (
              <Text style={s.error} numberOfLines={2}>{info.ebillError} · resend from the bill</Text>
            )}
          </View>

          <TouchableOpacity style={s.done} onPress={close} disabled={!interactive} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Done">
            <Animated.View style={[StyleSheet.absoluteFill, s.drain, { transform: [{ scaleX: drain }] }]} />
            <Text style={s.doneText}>Done</Text>
          </TouchableOpacity>
        </View>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  // Above the payment sheets, which carry an elevation of their own.
  screen: { ...StyleSheet.absoluteFillObject, zIndex: 999, elevation: 40 },
  backdrop: { backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: {
    position: 'absolute', left: 0, right: 0, top: -OVERHANG, bottom: 0, overflow: 'hidden',
    borderTopLeftRadius: Radius.xxl, borderTopRightRadius: Radius.xxl, backgroundColor: C.surface,
  },
  body: { flex: 1, paddingHorizontal: Spacing.xl },
  middle: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  disc: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.xl },
  head: { color: C.textSecondary, fontSize: 15 },
  amount: { color: C.textPrimary, fontSize: 46, fontWeight: '700', letterSpacing: -1.5, marginTop: 6, fontVariant: ['tabular-nums'] },
  parts: { color: C.textSecondary, fontSize: 13, textAlign: 'center', marginTop: 4 },
  rows: { alignSelf: 'stretch', marginTop: Spacing.xl, borderRadius: Radius.lg, borderWidth: 1, borderColor: C.border },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, minHeight: 54, paddingHorizontal: Spacing.lg },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.borderStrong },
  rowText: { flex: 1, color: C.textPrimary, fontSize: 15 },
  error: { color: C.textTertiary, fontSize: 12, textAlign: 'center', marginTop: Spacing.sm },
  done: { height: 56, borderRadius: 16, backgroundColor: C.surfaceElevated, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  drain: { backgroundColor: 'rgba(255,255,255,0.12)', transformOrigin: 'left' },
  doneText: { color: C.textPrimary, fontSize: 17, fontWeight: '700' },
});
