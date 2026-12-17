/**
 * More — what the burger icon opens (STAFF_CAPABILITIES_HR_PLAN §5).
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
 */

import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Linking } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Image } from 'expo-image';
import { useAuth } from '../../context/AuthContext';
import UpdateStatus from '../../components/ui/UpdateStatus';
import { CAP, ROLE_COLOR_FALLBACK, type Capability } from '../../constants/capabilities';
import { QuinckleColors, Spacing, Radius } from '../../constants/Colors';
import { VoiceAlertsCard } from '../../components/ui/VoiceAlertsCard';
import { GoOfflineSheet } from '../../components/offline/GoOfflineSheet';
import { AttendanceSheet } from '../../components/ui/AttendanceSheet';
import { GoogleReviewCard } from '../../components/ui/GoogleReviewCard';
import { useMyClock } from '../../stores/myClock';
import { useFloorActions } from '../../services/floorActions';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

type Row = { label: string; sub: string; icon: IoniconName; route?: string; cap?: Capability; onPress?: () => void; badge?: number };
type Group = { title: string; rows: Row[] };

// Delivery is deliberately NOT here: it is a bottom-nav tab on the dashboard
// (beside Orders, Tables and Takeaway), because a live order board is something
// staff watch, not something they navigate to.
const GROUPS: Group[] = [
  {
    title: 'You',
    // No capability: everyone can see their own attendance.
    rows: [
      { label: 'My attendance', sub: 'Present, absent, hours & punches', icon: 'calendar-outline', route: '/(staff)/my-attendance' },
    ],
  },
  {
    title: 'Service',
    rows: [
      // First: staff come here mid-rush to mark a dish sold out.
      { label: 'Menu', sub: 'Sold out, prices & dishes', icon: 'restaurant-outline', route: '/(staff)/menu', cap: CAP.MENU_EDIT },
      { label: 'Order ledger', sub: 'Sessions & order history', icon: 'receipt-outline', route: '/(staff)/order-ledger', cap: CAP.ORDERS_LEDGER },
      { label: 'Outstanding', sub: 'Uncollected money', icon: 'alert-circle-outline', route: '/(staff)/outstanding', cap: CAP.OUTSTANDING },
    ],
  },
  {
    title: 'Billing & cash',
    rows: [
      { label: 'Cash drawer', sub: 'Open, close & count', icon: 'file-tray-full-outline', route: '/(staff)/cash-drawer', cap: CAP.CASH_DRAWER },
      { label: 'Cash ledger', sub: 'Every cash movement', icon: 'swap-vertical-outline', route: '/(staff)/cash-ledger', cap: CAP.CASH_DRAWER },
      { label: 'Day-end report', sub: 'Z-report for the shift', icon: 'document-text-outline', route: '/(staff)/z-report', cap: CAP.CASH_DRAWER },
      { label: 'Dues', sub: 'Khata & udhaar', icon: 'book-outline', route: '/(staff)/dues', cap: CAP.DUES },
    ],
  },
  {
    title: 'Catalog',
    rows: [
      { label: 'Highlighted', sub: 'Featured on the diner menu', icon: 'sparkles-outline', route: '/(staff)/featured', cap: CAP.MENU_EDIT },
      { label: 'Stock', sub: 'Restock, count & wastage', icon: 'cube-outline', route: '/(staff)/stock', cap: CAP.STOCK },
    ],
  },
  {
    title: 'Records',
    rows: [
      { label: 'Expenses', sub: 'Petty cash & supplier payments', icon: 'wallet-outline', route: '/(staff)/expenses', cap: CAP.EXPENSES },
      { label: 'Memberships', sub: 'Enrol a customer by phone', icon: 'ribbon-outline', route: '/memberships', cap: CAP.MEMBERSHIPS },
      // Only the designated station device holds ATTENDANCE_STATION, so this row
      // is invisible on every other phone — which is the point: attendance is
      // recorded in one place, not from whoever happens to be holding a device.
      { label: 'Attendance station', sub: 'Staff clock in & out here', icon: 'time-outline', route: '/(staff)/attendance-station', cap: CAP.ATTENDANCE_STATION },
    ],
  },
  {
    title: 'Device',
    // No capability: printer setup is never gated (plan §2).
    rows: [
      { label: 'KOT printer', sub: 'Pair or manage the printer', icon: 'print-outline', route: '/printer' },
    ],
  },
];

export default function MoreScreen() {
  const insets = useSafeAreaInsets();
  const { staffInfo, can, logout, switchRole, role, device, lock } = useAuth();
  const sharedDevice = !!device && device.kind !== 'PERSONAL';

  // Moved here from the floor header: clock in/out, cash requests, review card.
  const myClock = useMyClock();
  const { review, pendingCash } = useFloorActions();
  const [attendanceOpen, setAttendanceOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const extra: Record<string, Row[]> = {
    You: myClock.enabled ? [{
      label: myClock.clockedInSince ? 'Clock out' : 'Clock in',
      sub: myClock.clockedInSince ? 'You are clocked in' : 'Inside the restaurant only',
      icon: 'finger-print-outline', onPress: () => setAttendanceOpen(true),
    }] : [],
    Service: [
      { label: 'Cash collection', sub: pendingCash > 0 ? `${pendingCash} waiting to be collected` : 'Requests & today\'s history', icon: 'cash-outline', route: '/(staff)/cash-collection', badge: pendingCash },
      ...(review ? [{ label: 'Ask for a Google review', sub: 'Show the guest your review QR', icon: 'star-outline' as IoniconName, onPress: () => setReviewOpen(true) }] : []),
    ],
  };
  const groups = GROUPS
    .map(g => {
      const rows = g.rows.filter(r => !r.cap || can(r.cap));
      const add = extra[g.title] ?? [];
      // You: clock first. Service: right after Menu, which stays first.
      return { ...g, rows: g.title === 'You' ? [...add, ...rows] : [...rows.slice(0, 1), ...add, ...rows.slice(1)] };
    })
    .filter(g => g.rows.length > 0);

  const showSwitch = can(CAP.KITCHEN) && can(CAP.TABLES);
  // Go offline: floor staff only (the attendance-station phone and kitchen-only
  // logins never see it). components/offline/GoOfflineSheet.
  const showOffline = can(CAP.TABLES);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const inKitchen = role === 'cook';
  const initials = (staffInfo?.name ?? 'S').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();

  return (
    <View style={[styles.container, { paddingTop: insets.top + Spacing.sm }]}>
      <View style={styles.topBar}>
        <TouchableOpacity onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Ionicons name="arrow-back" size={22} color={QuinckleColors.textPrimary} />
        </TouchableOpacity>
        <Text style={styles.topBarTitle}>More</Text>
        <View style={{ width: 22 }} />
      </View>

      <ScrollView
        contentContainerStyle={{ padding: Spacing.lg, paddingBottom: insets.bottom + Spacing.xl }}
        showsVerticalScrollIndicator={false}
      >
        {/* Profile — the only way in now that the header avatar is gone. */}
        <TouchableOpacity style={styles.profileCard} onPress={() => router.push('/(staff)/profile')} activeOpacity={0.7}>
          <View style={[styles.avatar, { backgroundColor: staffInfo?.designationColor ?? ROLE_COLOR_FALLBACK }]}>
            {staffInfo?.photoUrl ? (
              <Image source={{ uri: staffInfo.photoUrl }} style={styles.avatarImg} contentFit="cover" />
            ) : (
              <Text style={styles.avatarInitials}>{initials}</Text>
            )}
          </View>
          <View style={styles.profileText}>
            <Text style={styles.profileName} numberOfLines={1}>{staffInfo?.name ?? 'Your profile'}</Text>
            <Text style={styles.profileSub} numberOfLines={1}>
              {[staffInfo?.designation, staffInfo?.restaurantName].filter(Boolean).join(' · ') || 'View profile'}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={17} color={QuinckleColors.textTertiary} />
        </TouchableOpacity>

        {showOffline && (
          <TouchableOpacity style={styles.offlineCard} onPress={() => setOfflineOpen(true)} activeOpacity={0.7}>
            <View style={styles.row}>
              <View style={styles.rowIcon}>
                <Ionicons name="power-outline" size={18} color="white" />
              </View>
              <View style={styles.rowText}>
                <Text style={styles.rowLabel}>Go offline</Text>
                <Text style={styles.rowSub}>Stop orders, calls & alerts on this phone</Text>
              </View>
              {/* Never flips on a tap: it opens the sheet, which asks for a hold. */}
              <View style={styles.switchTrack}><View style={styles.switchThumb} /></View>
            </View>
          </TouchableOpacity>
        )}

        {/* Shared venue device: hand it to the next person (lock screen + PIN). */}
        {sharedDevice && (
          <TouchableOpacity style={styles.switchRow} onPress={lock} activeOpacity={0.7}>
            <View style={styles.switchIcon}>
              <Ionicons name="people-outline" size={18} color={QuinckleColors.primary} />
            </View>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>Switch staff</Text>
              <Text style={styles.rowSub}>Lock this {device?.kind === 'STATION' ? 'station' : 'tablet'} for the next person</Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color={QuinckleColors.textTertiary} />
          </TouchableOpacity>
        )}
        {sharedDevice && staffInfo?.role === 'ADMIN' && (
          <TouchableOpacity style={styles.switchRow} onPress={() => router.push('/add-device')} activeOpacity={0.7}>
            <View style={styles.switchIcon}>
              <Ionicons name="qr-code-outline" size={18} color={QuinckleColors.primary} />
            </View>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>Add a device</Text>
              <Text style={styles.rowSub}>A code new tablets scan to join</Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color={QuinckleColors.textTertiary} />
          </TouchableOpacity>
        )}

        {showSwitch && (
          <TouchableOpacity
            style={styles.switchRow}
            onPress={() => switchRole(inKitchen ? 'staff' : 'cook')}
            activeOpacity={0.7}
          >
            <View style={styles.switchIcon}>
              <Ionicons name="swap-horizontal" size={18} color={QuinckleColors.primary} />
            </View>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>{inKitchen ? 'Go to floor' : 'Go to kitchen'}</Text>
              <Text style={styles.rowSub}>{inKitchen ? 'Tables, orders & bills' : 'Kitchen ticket queue'}</Text>
            </View>
            <Ionicons name="chevron-forward" size={17} color={QuinckleColors.textTertiary} />
          </TouchableOpacity>
        )}

        {groups.map(group => (
          <View key={group.title} style={styles.group}>
            <Text style={styles.groupTitle}>{group.title.toUpperCase()}</Text>
            <View style={styles.groupCard}>
              {group.rows.map((row, i) => (
                <React.Fragment key={row.label}>
                  {i > 0 && <View style={styles.divider} />}
                  <TouchableOpacity style={styles.row} onPress={() => (row.onPress ? row.onPress() : router.push(row.route as any))} activeOpacity={0.6}>
                    <View style={styles.rowIcon}>
                      <Ionicons name={row.icon} size={18} color="white" />
                    </View>
                    <View style={styles.rowText}>
                      <Text style={styles.rowLabel}>{row.label}</Text>
                      <Text style={styles.rowSub}>{row.sub}</Text>
                    </View>
                    {!!row.badge && (
                      <View style={styles.badge}><Text style={styles.badgeText}>{row.badge > 9 ? '9+' : row.badge}</Text></View>
                    )}
                    <Ionicons name="chevron-forward" size={17} color={QuinckleColors.textTertiary} />
                  </TouchableOpacity>
                </React.Fragment>
              ))}
            </View>
          </View>
        ))}

        <View style={styles.group}>
          <Text style={styles.groupTitle}>NEW ORDER ALERTS</Text>
          <VoiceAlertsCard />
        </View>

        {/* Utilities — not modules, so never capability-gated. */}
        <View style={styles.group}>
          <Text style={styles.groupTitle}>APP</Text>
          <View style={styles.groupCard}>
            <TouchableOpacity style={styles.row} onPress={() => Linking.openURL('https://quinckle.com/support')} activeOpacity={0.6}>
              <View style={styles.rowIcon}><Ionicons name="help-circle-outline" size={18} color="white" /></View>
              <View style={styles.rowText}>
                <Text style={styles.rowLabel}>Help & support</Text>
                <Text style={styles.rowSub}>Get help or contact us</Text>
              </View>
              <Ionicons name="open-outline" size={16} color={QuinckleColors.textTertiary} />
            </TouchableOpacity>
            <View style={styles.divider} />
            <TouchableOpacity style={styles.row} onPress={() => Linking.openURL('https://quinckle.com/policies/terms')} activeOpacity={0.6}>
              <View style={styles.rowIcon}><Ionicons name="document-outline" size={18} color="white" /></View>
              <View style={styles.rowText}>
                <Text style={styles.rowLabel}>Terms & policies</Text>
                <Text style={styles.rowSub}>How Quinckle handles your data</Text>
              </View>
              <Ionicons name="open-outline" size={16} color={QuinckleColors.textTertiary} />
            </TouchableOpacity>
          </View>
        </View>

        {/* OTA update status + installer. Lived on the profile screen before
            modules moved here; it's app plumbing, not identity. */}
        <View style={styles.group}>
          <UpdateStatus />
        </View>

        <TouchableOpacity style={styles.logout} onPress={logout} activeOpacity={0.8}>
          <Ionicons name="log-out-outline" size={17} color={QuinckleColors.danger} />
          <Text style={styles.logoutText}>Log out</Text>
        </TouchableOpacity>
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
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: QuinckleColors.background },
  topBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg, paddingBottom: Spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: QuinckleColors.border,
  },
  topBarTitle: { color: QuinckleColors.textPrimary, fontSize: 16, fontWeight: '600' },

  profileCard: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    padding: Spacing.md, borderRadius: Radius.lg,
    borderWidth: 1, borderColor: QuinckleColors.border,
    marginBottom: Spacing.lg,
  },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImg: { width: '100%', height: '100%' },
  avatarInitials: { color: '#fff', fontSize: 15, fontWeight: '700' },
  profileText: { flex: 1, minWidth: 0 },
  profileName: { color: QuinckleColors.textPrimary, fontSize: 15, fontWeight: '600' },
  profileSub: { color: QuinckleColors.textTertiary, fontSize: 12, marginTop: 2 },

  offlineCard: {
    borderRadius: Radius.lg, borderWidth: 1, borderColor: QuinckleColors.border,
    overflow: 'hidden', marginBottom: Spacing.lg,
  },
  switchTrack: { width: 40, height: 24, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.14)', justifyContent: 'center' },
  switchThumb: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#d4d4d8', marginLeft: 3 },

  switchRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.md,
    padding: Spacing.md, borderRadius: Radius.lg,
    backgroundColor: 'rgba(243,93,59,0.06)', borderWidth: 1, borderColor: 'rgba(243,93,59,0.18)',
    marginBottom: Spacing.lg,
  },
  switchIcon: {
    width: 38, height: 38, borderRadius: 12,
    backgroundColor: 'rgba(243,93,59,0.10)', alignItems: 'center', justifyContent: 'center',
  },

  group: { marginBottom: Spacing.lg },
  groupTitle: {
    color: QuinckleColors.textTertiary, fontSize: 11, letterSpacing: 0.6,
    marginBottom: Spacing.sm, marginLeft: 2,
  },
  groupCard: { borderRadius: Radius.lg, borderWidth: 1, borderColor: QuinckleColors.border, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, padding: Spacing.md },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: QuinckleColors.danger, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  rowIcon: {
    width: 38, height: 38, borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.04)', borderWidth: 1, borderColor: QuinckleColors.border,
    alignItems: 'center', justifyContent: 'center',
  },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { color: QuinckleColors.textPrimary, fontSize: 14, fontWeight: '600' },
  rowSub: { color: QuinckleColors.textTertiary, fontSize: 12, marginTop: 2 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: QuinckleColors.border, marginLeft: 38 + Spacing.md * 2 },

  logout: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
    paddingVertical: Spacing.lg, borderRadius: Radius.lg,
    borderWidth: 1, borderColor: 'rgba(239,68,68,0.25)',
  },
  logoutText: { color: QuinckleColors.danger, fontSize: 14, fontWeight: '600' },
});
