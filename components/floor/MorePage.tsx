/**
 * More — what the burger icon opens (STAFF_CAPABILITIES_HR_PLAN §5).
 *
 * Not a route: the floor keeps it ready and slides it in (ui/MenuSlide.tsx).
 *
 * Replaces the SideDrawer modal AND the module rows that used to live on the
 * profile screen. Profile is identity; this is navigation. Keeping modules in
 * two places meant filtering one and not the other just moved them rather than
 * hiding them.
 *
 * Sections are capability-filtered and disappear entirely when empty, so a
 * steward with three permissions sees three rows, not a wall of headers.
 *
 * UX ONLY — the server enforces every one of these independently.
 *
 * Look: Partner's grouped cards (DESIGN_THEME §4.7 rows: outline icon, label,
 * chevron, no second line unless it says something live), with a "you" card
 * on top instead of Partner's cover photo: who is signed in, the shift clock
 * and their attendance — what staff come here for first.
 */

import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Linking } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { useAuth } from '../../context/AuthContext';
import UpdateStatus from '../../components/ui/UpdateStatus';
import { CAP, ROLE_COLOR_FALLBACK, type Capability } from '../../constants/capabilities';
import { QuinckleColors, Spacing, Radius, Typography } from '../../constants/Colors';
import { PressScale } from '../../components/ui/PressScale';
import { VoiceAlertsCard } from '../../components/ui/VoiceAlertsCard';
import { GoOfflineSheet } from '../../components/offline/GoOfflineSheet';
import { AttendanceSheet } from '../../components/ui/AttendanceSheet';
import { GoogleReviewCard } from '../../components/ui/GoogleReviewCard';
import { useMyClock } from '../../stores/myClock';
import { useFloorActions } from '../../services/floorActions';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

type Row = { label: string; icon: IoniconName; route?: string; cap?: Capability; onPress?: () => void; badge?: number; note?: string; external?: boolean };
type Group = { title: string; rows: Row[] };

// Delivery is deliberately NOT here: it is a bottom-nav tab on the dashboard
// (beside Orders, Tables and Takeaway), because a live order board is something
// staff watch, not something they navigate to.
const GROUPS: Group[] = [
  {
    title: 'Service',
    rows: [
      // First: staff come here mid-rush to mark a dish sold out.
      { label: 'Menu', icon: 'restaurant-outline', route: '/(staff)/menu', cap: CAP.MENU_EDIT },
      { label: 'Order ledger', icon: 'receipt-outline', route: '/(staff)/order-ledger', cap: CAP.ORDERS_LEDGER },
      { label: 'Outstanding', icon: 'alert-circle-outline', route: '/(staff)/outstanding', cap: CAP.OUTSTANDING },
    ],
  },
  {
    title: 'Billing & cash',
    rows: [
      { label: 'Cash drawer', icon: 'file-tray-full-outline', route: '/(staff)/cash-drawer', cap: CAP.CASH_DRAWER },
      { label: 'Cash ledger', icon: 'swap-vertical-outline', route: '/(staff)/cash-ledger', cap: CAP.CASH_DRAWER },
      { label: 'Day-end report', icon: 'document-text-outline', route: '/(staff)/z-report', cap: CAP.CASH_DRAWER },
      { label: 'Dues', icon: 'book-outline', route: '/(staff)/dues', cap: CAP.DUES },
    ],
  },
  {
    title: 'Catalog',
    rows: [
      { label: 'Highlighted', icon: 'sparkles-outline', route: '/(staff)/featured', cap: CAP.MENU_EDIT },
      { label: 'Stock', icon: 'cube-outline', route: '/(staff)/stock', cap: CAP.STOCK },
    ],
  },
  {
    title: 'Records',
    rows: [
      { label: 'Expenses', icon: 'wallet-outline', route: '/(staff)/expenses', cap: CAP.EXPENSES },
      { label: 'Memberships', icon: 'ribbon-outline', route: '/memberships', cap: CAP.MEMBERSHIPS },
      // Only the designated station device holds ATTENDANCE_STATION, so this row
      // is invisible on every other phone — which is the point: attendance is
      // recorded in one place, not from whoever happens to be holding a device.
      { label: 'Attendance station', icon: 'time-outline', route: '/(staff)/attendance-station', cap: CAP.ATTENDANCE_STATION },
    ],
  },
  {
    title: 'Device',
    // No capability: printer setup is never gated (plan §2).
    rows: [
      { label: 'KOT printer', icon: 'print-outline', route: '/printer' },
    ],
  },
];

function fmtClock(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
}

/** One link row (Partner §4.7): outline icon, label, optional live note and
 *  badge, muted chevron. */
function LinkRow({ row, first }: { row: Row; first: boolean }) {
  return (
    <>
      {!first && <View style={styles.divider} />}
      <Pressable
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        onPress={() => (row.onPress ? row.onPress() : row.route ? router.push(row.route as any) : undefined)}
        accessibilityRole="button"
        accessibilityLabel={row.note ? `${row.label}, ${row.note}` : row.label}
      >
        <Ionicons name={row.icon} size={21} color={QuinckleColors.textPrimary} />
        <View style={styles.rowText}>
          <Text style={styles.rowLabel} numberOfLines={1}>{row.label}</Text>
          {!!row.note && <Text style={styles.rowNote} numberOfLines={1}>{row.note}</Text>}
        </View>
        {!!row.badge && (
          <View style={styles.badge}><Text style={styles.badgeText}>{row.badge > 9 ? '9+' : row.badge}</Text></View>
        )}
        <Ionicons name={row.external ? 'open-outline' : 'chevron-forward'} size={row.external ? 16 : 18} color={QuinckleColors.textMuted} />
      </Pressable>
    </>
  );
}

/** memo: it sits beside the floor, which re-renders on every table update. */
export const MorePage = React.memo(function MorePage({ onClose }: { onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { staffInfo, can, logout, switchRole, role, device, lock } = useAuth();
  const sharedDevice = !!device && device.kind !== 'PERSONAL';

  // Moved here from the floor header: clock in/out, cash requests, review card.
  const myClock = useMyClock();
  const { review, pendingCash } = useFloorActions();
  const [attendanceOpen, setAttendanceOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const serviceExtra: Row[] = [
    { label: 'Cash collection', icon: 'cash-outline', route: '/(staff)/cash-collection', badge: pendingCash,
      note: pendingCash > 0 ? `${pendingCash} waiting to be collected` : undefined },
    ...(review ? [{ label: 'Ask for a Google review', icon: 'star-outline' as IoniconName, onPress: () => setReviewOpen(true) }] : []),
  ];
  const groups = GROUPS
    .map(g => {
      const rows = g.rows.filter(r => !r.cap || can(r.cap));
      // Service: cash collection right after Menu, which stays first.
      return { ...g, rows: g.title === 'Service' ? [...rows.slice(0, 1), ...serviceExtra, ...rows.slice(1)] : rows };
    })
    .filter(g => g.rows.length > 0);

  const showSwitch = can(CAP.KITCHEN) && can(CAP.TABLES);
  // Go offline: floor staff only (the attendance-station phone and kitchen-only
  // logins never see it). components/offline/GoOfflineSheet.
  const showOffline = can(CAP.TABLES);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const inKitchen = role === 'cook';
  const initials = (staffInfo?.name ?? 'S').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const clockedIn = !!myClock.clockedInSince;
  const who = [staffInfo?.designation, staffInfo?.restaurantName].filter(Boolean).join(' · ');

  // Quick switches, as Partner's pill buttons: only the ones this login has.
  const pills: { key: string; label: string; icon: IoniconName; onPress: () => void }[] = [
    ...(showSwitch ? [{ key: 'role', label: inKitchen ? 'Go to floor' : 'Go to kitchen', icon: 'swap-horizontal' as IoniconName, onPress: () => switchRole(inKitchen ? 'staff' : 'cook') }] : []),
    ...(sharedDevice ? [{ key: 'lock', label: 'Switch staff', icon: 'people-outline' as IoniconName, onPress: lock }] : []),
    ...(sharedDevice && staffInfo?.role === 'ADMIN' ? [{ key: 'add', label: 'Add a device', icon: 'qr-code-outline' as IoniconName, onPress: () => router.push('/add-device') }] : []),
  ];

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      {/* Header (Partner §4.6): round back, title */}
      <View style={styles.header}>
        <PressScale scaleTo={0.92} style={styles.backBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={22} color={QuinckleColors.textPrimary} />
        </PressScale>
        <Text style={styles.headerTitle}>More</Text>
      </View>

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + Spacing.xxl }]}
        showsVerticalScrollIndicator={false}
      >
        {/* You: who is signed in, the shift clock, their attendance */}
        <View style={styles.card}>
          <Pressable
            style={({ pressed }) => [styles.youRow, pressed && styles.rowPressed]}
            onPress={() => router.push('/(staff)/profile')}
            accessibilityRole="button"
            accessibilityLabel={`${staffInfo?.name ?? 'Your profile'}, open profile`}
          >
            <View style={[styles.avatar, { backgroundColor: staffInfo?.designationColor ?? ROLE_COLOR_FALLBACK }]}>
              {staffInfo?.photoUrl ? (
                <Image source={{ uri: staffInfo.photoUrl }} style={styles.avatarImg} contentFit="cover" />
              ) : (
                <Text style={styles.avatarInitials}>{initials}</Text>
              )}
            </View>
            <View style={styles.rowText}>
              <Text style={styles.youName} numberOfLines={1}>{staffInfo?.name ?? 'Your profile'}</Text>
              <Text style={styles.youSub} numberOfLines={1}>{who || 'View profile'}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={QuinckleColors.textMuted} />
          </Pressable>

          {myClock.enabled && (
            <>
              <View style={styles.dividerFull} />
              <View style={styles.clockRow}>
                <View style={[styles.clockDot, { backgroundColor: clockedIn ? QuinckleColors.success : QuinckleColors.textMuted }]} />
                <Text style={styles.clockText} numberOfLines={1}>
                  {clockedIn ? `Clocked in · ${fmtClock(myClock.clockedInSince)}` : 'Not clocked in'}
                </Text>
                <PressScale
                  scaleTo={0.96}
                  style={[styles.clockBtn, !clockedIn && styles.clockBtnIn]}
                  onPress={() => setAttendanceOpen(true)}
                  accessibilityRole="button"
                  accessibilityLabel={clockedIn ? 'Clock out' : 'Clock in'}
                >
                  <Text style={[styles.clockBtnText, !clockedIn && styles.clockBtnTextIn]}>{clockedIn ? 'Clock out' : 'Clock in'}</Text>
                </PressScale>
              </View>
            </>
          )}

          <View style={styles.dividerFull} />
          <LinkRow row={{ label: 'My attendance', icon: 'calendar-outline', route: '/(staff)/my-attendance' }} first />
        </View>

        {pills.length > 0 && (
          <View style={styles.pills}>
            {pills.map(p => (
              <PressScale key={p.key} scaleTo={0.96} style={styles.pill} onPress={p.onPress} accessibilityRole="button" accessibilityLabel={p.label}>
                <Ionicons name={p.icon} size={17} color={QuinckleColors.textPrimary} />
                <Text style={styles.pillText} numberOfLines={1}>{p.label}</Text>
              </PressScale>
            ))}
          </View>
        )}

        {showOffline && (
          <View style={[styles.card, styles.cardGap]}>
            <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} onPress={() => setOfflineOpen(true)} accessibilityRole="button" accessibilityLabel="Go offline">
              <Ionicons name="power-outline" size={21} color={QuinckleColors.textPrimary} />
              <View style={styles.rowText}>
                <Text style={styles.rowLabel}>Go offline</Text>
                <Text style={styles.rowSub} numberOfLines={1}>Stops orders, calls & alerts here</Text>
              </View>
              {/* Never flips on a tap: it opens the sheet, which asks for a hold. */}
              <View style={styles.switchTrack}><View style={styles.switchThumb} /></View>
            </Pressable>
          </View>
        )}

        {groups.map(group => (
          <View key={group.title}>
            <Text style={styles.sectionLabel}>{group.title}</Text>
            <View style={styles.card}>
              {group.rows.map((row, i) => <LinkRow key={row.label} row={row} first={i === 0} />)}
            </View>
          </View>
        ))}

        <Text style={styles.sectionLabel}>New order alerts</Text>
        <VoiceAlertsCard />

        {/* Utilities — not modules, so never capability-gated. */}
        <Text style={styles.sectionLabel}>App</Text>
        <View style={styles.card}>
          <LinkRow first row={{ label: 'Help & support', icon: 'help-circle-outline', external: true, onPress: () => Linking.openURL('https://quinckle.com/support') }} />
          <LinkRow first={false} row={{ label: 'Terms & policies', icon: 'document-outline', external: true, onPress: () => Linking.openURL('https://quinckle.com/policies/terms') }} />
        </View>

        {/* OTA update status + installer. */}
        <View style={styles.cardGap}>
          <UpdateStatus />
        </View>

        <View style={[styles.card, styles.cardGap]}>
          <Pressable style={({ pressed }) => [styles.row, pressed && styles.rowPressed]} onPress={logout} accessibilityRole="button" accessibilityLabel="Log out">
            <Ionicons name="log-out-outline" size={21} color={DANGER} />
            <Text style={[styles.rowLabel, styles.rowText, { color: DANGER }]}>Log out</Text>
          </Pressable>
        </View>
      </ScrollView>

      <GoOfflineSheet visible={offlineOpen} onClose={() => setOfflineOpen(false)} restaurantId={staffInfo?.restaurantId} />
      {myClock.enabled && (
        <AttendanceSheet visible={attendanceOpen} onClose={() => setAttendanceOpen(false)} clock={myClock} restaurantName={staffInfo?.restaurantName} />
      )}
      {review && (
        <GoogleReviewCard visible={reviewOpen} onClose={() => setReviewOpen(false)} url={review.url} venueName={review.name} logoUrl={review.logoUrl} />
      )}
    </View>
  );
});

/** Partner's red for the one destructive row (as Delete dish). */
const DANGER = '#F87171';

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: QuinckleColors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    paddingHorizontal: Spacing.xl, paddingVertical: Spacing.md,
  },
  backBtn: {
    width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center',
    backgroundColor: QuinckleColors.surface, borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  headerTitle: { ...Typography.title, color: QuinckleColors.textPrimary, paddingLeft: Spacing.xs },

  scroll: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.xs },
  card: {
    backgroundColor: QuinckleColors.surface, borderRadius: Radius.xl, overflow: 'hidden',
    borderWidth: 0.5, borderColor: QuinckleColors.border,
  },
  cardGap: { marginTop: Spacing.lg },
  sectionLabel: { ...Typography.label, color: QuinckleColors.textSecondary, marginTop: Spacing.xl, marginBottom: Spacing.sm },

  // You card
  youRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.lg, paddingVertical: 14 },
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImg: { width: '100%', height: '100%' },
  avatarInitials: { color: '#fff', fontSize: 16, fontWeight: '700' },
  youName: { fontSize: 17, fontWeight: '600', letterSpacing: -0.2, color: QuinckleColors.textPrimary },
  youSub: { ...Typography.caption, color: QuinckleColors.textSecondary, marginTop: 2 },
  clockRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: Spacing.lg, paddingRight: Spacing.md, paddingVertical: 10 },
  clockDot: { width: 8, height: 8, borderRadius: 4 },
  clockText: { flex: 1, ...Typography.body, color: QuinckleColors.textPrimary },
  clockBtn: {
    height: 36, paddingHorizontal: Spacing.lg, borderRadius: Radius.pill, justifyContent: 'center',
    backgroundColor: QuinckleColors.surfaceElevated,
  },
  clockBtnIn: { backgroundColor: QuinckleColors.primary },
  clockBtnText: { fontSize: 14, fontWeight: '700', color: QuinckleColors.textPrimary },
  clockBtnTextIn: { color: '#FFFFFF' },

  // Quick switches (Partner's pill buttons under the cover)
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginTop: Spacing.md },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 7, height: 40, paddingHorizontal: Spacing.lg,
    borderRadius: Radius.pill, backgroundColor: QuinckleColors.surface,
    borderWidth: 0.5, borderColor: QuinckleColors.borderStrong,
  },
  pillText: { fontSize: 14, fontWeight: '600', color: QuinckleColors.textPrimary },

  // Link rows
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, paddingHorizontal: Spacing.lg, minHeight: 52, paddingVertical: 12 },
  rowPressed: { backgroundColor: QuinckleColors.surfaceElevated },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...Typography.body, color: QuinckleColors.textPrimary },
  rowNote: { fontSize: 12.5, fontWeight: '500', color: QuinckleColors.warning, marginTop: 1 },
  rowSub: { fontSize: 12.5, fontWeight: '500', color: QuinckleColors.textTertiary, marginTop: 1 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.borderSubtle, marginLeft: Spacing.lg + 21 + Spacing.md },
  dividerFull: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.borderSubtle },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: QuinckleColors.primary, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  switchTrack: { width: 40, height: 24, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.14)', justifyContent: 'center' },
  switchThumb: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#d4d4d8', marginLeft: 3 },
});
