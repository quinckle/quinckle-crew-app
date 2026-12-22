/**
 * The venue's menu as the crew sees it: mark a dish (or one option) sold out,
 * say when it comes back, and jump to combos, featured and editing.
 *
 * Opened from More → Menu (MENU_EDIT). It was a bottom-bar tab until the bar
 * became Orders · Tables · Takeaway · Delivery. The dashboard still shows it in
 * place for someone whose only job is the menu and so has no tabs at all.
 */
import React, { useCallback, useState } from 'react';
import { Image, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet } from '../ui/BottomSheet';
import { CenteredModal } from '../ui/CenteredModal';
import { MenuSkeleton } from '../ui/MenuSkeleton';
import { Spinner } from '../ui/Spinner';
import { QuinckleColors, Radius, Spacing } from '../../constants/Colors';
import { useAuth } from '../../context/AuthContext';
import { useResponsive } from '../../hooks/useResponsive';
import { crewMenu, restaurantApi } from '../../services/api';
import { invalidateCache } from '../../services/dataCache';
import { EmptyState } from '@/components/ui/EmptyState';

type MenuRowOption = { id: string; name: string; priceAdjustment: number; available: boolean };
type MenuRowGroup = { id: string; name: string; options: MenuRowOption[] };
type MenuRow = {
  id: string;
  name: string;
  price: number;
  category: string;
  available: boolean;
  image?: string;
  modifierGroups?: MenuRowGroup[];
  /** ISO instant a temporary 86 expires; null = off until someone turns it on. */
  unavailableUntil?: string | null;
};

/**
 * "Back at" presets for a temporary 86 (availability slotting). Deliberately
 * three fixed choices and no custom time picker: a datetime picker would mean a
 * new native dependency, which cannot ship over the air, and a busy floor wants
 * one tap rather than a spinner. All instants are computed in IST, which is the
 * only timezone the product runs in.
 */
const IST_OFFSET_MIN = 330;

/** The UTC instant of `hour`:00 IST, `dayOffset` days from now. */
function istInstantFromNow(dayOffset: number, hour: number): string {
  const shifted = new Date(Date.now() + IST_OFFSET_MIN * 60_000);
  shifted.setUTCHours(0, 0, 0, 0);
  const istMidnightUtcMs = shifted.getTime() - IST_OFFSET_MIN * 60_000;
  return new Date(istMidnightUtcMs + ((dayOffset * 24 + hour) * 60) * 60_000).toISOString();
}

const EIGHTY_SIX_PRESETS: { key: string; label: string; hint: string; until: () => string | null }[] = [
  { key: 'tomorrow', label: 'Back tomorrow morning', hint: 'Returns at 6:00 AM', until: () => istInstantFromNow(1, 6) },
  { key: 'tonight',  label: 'Rest of today',          hint: 'Returns at midnight',  until: () => istInstantFromNow(1, 0) },
  { key: 'manual',   label: "Until I turn it back on", hint: 'No automatic return',  until: () => null },
];

/** "6:00 AM" / "12:00 AM" for a stored expiry, read on the IST clock. */
function formatBackAt(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + IST_OFFSET_MIN * 60_000);
  const h24 = shifted.getUTCHours();
  const m = shifted.getUTCMinutes();
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function MenuBoard() {
  const insets = useSafeAreaInsets();
  const { isWide } = useResponsive();
  const { staffInfo } = useAuth();
  const [isLoadingMenu, setIsLoadingMenu] = useState(true);
  const [menuData, setMenuData] = useState<MenuRow[]>([]);
  const [expandedMenuItem, setExpandedMenuItem] = useState<string | null>(null);
  // Item awaiting a "when does it come back?" answer before being 86'd.
  const [eightySixTarget, setEightySixTarget] = useState<MenuRow | null>(null);
  const [menuCategories, setMenuCategories] = useState<string[]>(['All']);
  const [combos, setCombos] = useState<any[]>([]);
  const [highlightedSection, setHighlightedSection] = useState<{ title: string; subtitle?: string; itemIds: string[] } | null>(null);

  const [menuFilter, setMenuFilter] = useState('All');
  const [searchText, setSearchText] = useState('');
  const [refreshingMenu, setRefreshingMenu] = useState(false);

  const handleRefreshMenu = async () => {
    setRefreshingMenu(true);
    try { await loadMenuFromApi(); } finally { setRefreshingMenu(false); }
  };
  const [loadFailed, setLoadFailed] = useState(false);

  const loadMenuFromApi = useCallback(async () => {
    if (!staffInfo?.restaurantId) return;
    const rid = staffInfo.restaurantId;
    try {
      const [menuRes, combosRes, highlightRes] = await Promise.allSettled([
        // Crew endpoint (NOT the diner menu): returns unavailable items + options
        // too, so 86'd items stay in the list and can be re-enabled.
        crewMenu.getMenu(),
        restaurantApi.getCombos(rid),
        restaurantApi.getHighlighted(rid),
      ]);

      if (menuRes.status === 'fulfilled') {
        setLoadFailed(false);
        const categories: any[] = (menuRes.value as any)?.data ?? [];
        const items = categories.flatMap((cat: any) => cat.items ?? []);
        if (items.length > 0) {
          setMenuData(items.map((item: any): MenuRow => ({
            id: item.id, name: item.name,
            price: parseFloat(item.price), category: item.category,
            available: item.isAvailable, image: item.imageUrl ?? undefined,
            unavailableUntil: item.unavailableUntil ?? null,
            modifierGroups: (item.modifierGroups ?? [])
              .map((g: any) => ({
                id: g.id,
                name: g.name,
                options: (g.options ?? []).map((o: any) => ({
                  id: o.id,
                  name: o.name,
                  priceAdjustment: parseFloat(String(o.priceAdjustment ?? '0')) || 0,
                  available: o.isAvailable !== false,
                })),
              }))
              .filter((g: MenuRowGroup) => g.options.length > 0),
          })));
          const catNames: string[] = categories.map((c: any) => c.name).filter(Boolean);
          setMenuCategories(['All', ...catNames]);
          // Land on the first category, not "All". A 435-item menu rendered every
          // row into a plain ScrollView (no virtualisation), which is what made
          // this tab crawl. "All" is still one tap away for anyone who wants it.
          setMenuFilter(prev => (prev === 'All' && catNames.length > 0 ? catNames[0]! : prev));
        }
      } else {
        console.error('[menu] menu error:', menuRes.reason);
        setLoadFailed(true);
      }

      if (combosRes.status === 'fulfilled') {
        const data = (combosRes.value as any)?.data ?? [];
        setCombos(data.filter((c: any) => c.isActive));
      }

      if (highlightRes.status === 'fulfilled') {
        setHighlightedSection((highlightRes.value as any)?.data ?? null);
      }
    } catch (e) {
      console.error('[menu] loadMenuFromApi error:', e);
    } finally {
      setIsLoadingMenu(false);
    }
  }, [staffInfo?.restaurantId]);

  // On every visit, so an edit made in Manage menu shows when coming back.
  useFocusEffect(useCallback(() => { void loadMenuFromApi(); }, [loadMenuFromApi]));

  // Toggle a menu item's availability. Persists server-side (same endpoint
  // effect as the partner dashboard) so the item leaves the diner menu.
  //
  // `backAt` makes the 86 temporary — the item returns on its own — which is the
  // difference between "we're out of paneer tonight" and a dish quietly missing
  // from the menu for a week because nobody remembered to switch it back.
  const toggleMenuItemAvailability = async (itemId: string, next: boolean, backAt?: string | null) => {
    const until = next ? null : (backAt ?? null);
    const before = menuData.find(m => m.id === itemId);
    setMenuData(prev => prev.map(m => m.id === itemId ? { ...m, available: next, unavailableUntil: until } : m)); // optimistic
    try {
      await crewMenu.setAvailability(itemId, next, until);
      // Drop the order-menu screen's cached copy so the 86 shows on next open.
      invalidateCache('crew-order-menu:');
    } catch {
      // Revert on failure so the UI never lies about the real state.
      setMenuData(prev => prev.map(m => m.id === itemId
        ? { ...m, available: !next, unavailableUntil: before?.unavailableUntil ?? null }
        : m));
    }
  };

  // Turning an item OFF asks when it should come back; turning it ON is
  // immediate (and clears any pending return).
  const onToggleMenuItemPress = (item: MenuRow) => {
    if (item.available) setEightySixTarget(item);
    else void toggleMenuItemAvailability(item.id, true);
  };

  // Toggle a single modifier option / variant (86 one flavor) without taking
  // the whole item offline.
  const setOptionState = (itemId: string, optionId: string, available: boolean) =>
    setMenuData(prev => prev.map(m => m.id === itemId
      ? {
          ...m,
          modifierGroups: m.modifierGroups?.map(g => ({
            ...g,
            options: g.options.map(o => o.id === optionId ? { ...o, available } : o),
          })),
        }
      : m));

  const toggleOptionAvailability = async (itemId: string, optionId: string, next: boolean) => {
    setOptionState(itemId, optionId, next); // optimistic
    try {
      await crewMenu.setOptionAvailability(optionId, next);
      invalidateCache('crew-order-menu:');
    } catch {
      setOptionState(itemId, optionId, !next); // revert
    }
  };

  // "Back at" choices shown when an item is 86'd. Picking one fires the toggle
  // and closes the sheet; the preset's instant is computed at tap time so it is
  // always relative to now, not to when the screen mounted.
  const eightySixOptionRows = EIGHTY_SIX_PRESETS.map((preset) => (
    <TouchableOpacity
      key={preset.key}
      style={styles.sheetOptionRow}
      onPress={() => {
        const target = eightySixTarget;
        setEightySixTarget(null);
        if (target) void toggleMenuItemAvailability(target.id, false, preset.until());
      }}
      activeOpacity={0.7}
    >
      <Text style={styles.sheetOptionText}>{preset.label}</Text>
      <View style={styles.sheetOptionRight}>
        <Text style={styles.sheetOptionCount}>{preset.hint}</Text>
      </View>
    </TouchableOpacity>
  ));

  return (
    <>
          {isLoadingMenu ? (
            <MenuSkeleton />
          ) : (
            <ScrollView style={styles.tabContent} showsVerticalScrollIndicator={false}>
              {/* Two shortcut tiles */}
              <View style={styles.menuTileRow}>
                <TouchableOpacity
                  style={[styles.menuTile, { opacity: combos.length === 0 ? 0.45 : 1 }]}
                  onPress={() => combos.length > 0 && router.push('/(staff)/combos')}
                  activeOpacity={0.75}
                >
                  <LinearGradient
                    colors={['rgba(245, 158, 11, 0.18)', 'rgba(255, 255, 255, 0.03)', 'transparent']}
                    style={StyleSheet.absoluteFillObject}
                    start={{ x: 0.5, y: 0 }}
                    end={{ x: 0.5, y: 1 }}
                  />
                  <Image
                    source={require('../../assets/images/icons/staff/menu/combo icon.webp')}
                    style={styles.menuTileImg}
                  />
                  <View style={styles.menuTileTextCol}>
                    <Text style={styles.menuTileLabel}>Combos</Text>
                    <Text style={styles.menuTileCount}>{combos.length} deal{combos.length !== 1 ? 's' : ''}</Text>
                  </View>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.menuTile, { opacity: !highlightedSection ? 0.45 : 1 }]}
                  onPress={() => highlightedSection && router.push('/(staff)/featured')}
                  activeOpacity={0.75}
                >
                  <LinearGradient
                    colors={['rgba(0, 112, 244, 0.18)', 'rgba(255, 255, 255, 0.03)', 'transparent']}
                    style={StyleSheet.absoluteFillObject}
                    start={{ x: 0.5, y: 0 }}
                    end={{ x: 0.5, y: 1 }}
                  />
                  <Image
                    source={require('../../assets/images/icons/staff/menu/featured icon.webp')}
                    style={styles.menuTileImg}
                  />
                  <View style={styles.menuTileTextCol}>
                    <Text style={styles.menuTileLabel}>Featured</Text>
                    <Text style={styles.menuTileCount}>
                      {highlightedSection ? `${highlightedSection.itemIds?.length ?? 0} item${highlightedSection.itemIds?.length !== 1 ? 's' : ''}` : 'Not set'}
                    </Text>
                  </View>
                </TouchableOpacity>
              </View>

              {/* Add / edit items and combos (MENU_EDIT — the same capability
                  that shows this tab). Kept as one self-contained button so the
                  tab's own layout stays untouched. */}
              <TouchableOpacity
                onPress={() => router.push('/(staff)/menu-admin')}
                activeOpacity={0.8}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingHorizontal: 14,
                  paddingVertical: 12,
                  marginBottom: 12,
                  borderRadius: 14,
                  borderWidth: 1,
                  borderColor: QuinckleColors.primarySoftBorder,
                  backgroundColor: QuinckleColors.primarySoft,
                }}
              >
                <Ionicons name="create-outline" size={18} color={QuinckleColors.primary} />
                <Text style={{ flex: 1, color: QuinckleColors.textPrimary, fontWeight: '600', fontSize: 14 }}>
                  Manage menu
                </Text>
                <Text style={{ color: QuinckleColors.textSecondary, fontSize: 12 }}>Add · edit · activity</Text>
                <Ionicons name="chevron-forward" size={16} color={QuinckleColors.textMuted} />
              </TouchableOpacity>

              {/* Search + Refresh + Category chips */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <View style={[styles.searchBoxFull, { flex: 1, marginBottom: 0 }]}>
                  <Ionicons name="search" size={15} color={QuinckleColors.textTertiary} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder="Search menu items…"
                    placeholderTextColor={QuinckleColors.textTertiary}
                    value={searchText}
                    onChangeText={setSearchText}
                  />
                </View>
                <TouchableOpacity
                  onPress={() => { if (!refreshingMenu) void handleRefreshMenu(); }}
                  style={styles.menuRefreshBtn}
                  activeOpacity={0.7}
                  accessibilityLabel="Refresh menu availability"
                >
                  {refreshingMenu
                    ? <Spinner size="small" color={QuinckleColors.primary} />
                    : <Ionicons name="refresh" size={18} color={QuinckleColors.primary} />}
                </TouchableOpacity>
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll} style={styles.chipRow}>
                {menuCategories.map(cat => (
                  <TouchableOpacity key={cat} style={[styles.chip, menuFilter === cat && styles.chipActive]} onPress={() => setMenuFilter(cat)}>
                    <Text style={[styles.chipText, menuFilter === cat && styles.chipTextActive]}>{cat}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>

              {/* Menu Items */}
              {menuData
                .filter(item => {
                  const q = searchText.trim().toLowerCase();
                  // A search spans the WHOLE menu. Now that the tab opens on one
                  // category instead of "All", scoping search to that category
                  // would quietly hide matches sitting in the others.
                  if (q) return item.name.toLowerCase().includes(q);
                  return menuFilter === 'All' || item.category === menuFilter;
                })
                .map(item => {
                  const hasMods = !!item.modifierGroups?.length;
                  const expanded = expandedMenuItem === item.id;
                  const offCount = item.modifierGroups?.reduce(
                    (n, g) => n + g.options.filter(o => !o.available).length, 0) ?? 0;
                  return (
                  <View key={item.id} style={styles.menuItemCard}>
                    <View style={styles.menuItemRow}>
                      <TouchableOpacity
                        style={styles.menuItemLeft}
                        activeOpacity={hasMods ? 0.6 : 1}
                        onPress={() => { if (hasMods) setExpandedMenuItem(expanded ? null : item.id); }}
                      >
                        {item.image
                          ? <Image source={{ uri: item.image }} style={[styles.menuItemImage, !item.available && styles.dimmed]} />
                          : <View style={[styles.menuItemImagePlaceholder, !item.available && styles.dimmed]}><Ionicons name="fast-food-outline" size={20} color={QuinckleColors.textTertiary} /></View>}
                        <View style={styles.menuItemInfo}>
                          <Text style={[styles.menuItemName, !item.available && styles.dimmedText]}>{item.name}</Text>
                          <Text style={styles.menuItemPrice}>₹{item.price}</Text>
                        </View>
                        {hasMods && (
                          <View style={styles.modCaret}>
                            {offCount > 0 && !expanded && (
                              <View style={styles.modOffBadge}><Text style={styles.modOffBadgeText}>{offCount} off</Text></View>
                            )}
                            <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={QuinckleColors.textTertiary} />
                          </View>
                        )}
                      </TouchableOpacity>
                      {!item.available && item.unavailableUntil && (
                        <View style={styles.backAtBadge}>
                          <Ionicons name="time-outline" size={11} color={QuinckleColors.textSecondary} />
                          <Text style={styles.backAtBadgeText}>{formatBackAt(item.unavailableUntil)}</Text>
                        </View>
                      )}
                      <TouchableOpacity
                        onPress={() => onToggleMenuItemPress(item)}
                        style={[styles.toggleBase, item.available ? styles.toggleOn : styles.toggleOff]}
                      >
                        <View style={[styles.toggleCircle, item.available ? styles.toggleCircleOn : styles.toggleCircleOff]} />
                      </TouchableOpacity>
                    </View>

                    {expanded && hasMods && (
                      <View style={styles.modOptionsWrap}>
                        {item.modifierGroups!.map((group, gi) => (
                          <View key={group.id}>
                            {gi > 0 && <View style={styles.modGroupDivider} />}
                            <View style={styles.modGroup}>
                              <Text style={styles.modGroupName}>{group.name}</Text>
                              {group.options.map(opt => (
                                <View key={opt.id} style={styles.modOptionRow}>
                                  <Text style={[styles.modOptionName, !opt.available && styles.dimmedText]} numberOfLines={1}>
                                    {opt.name}{opt.priceAdjustment ? `  +₹${opt.priceAdjustment.toFixed(0)}` : ''}
                                  </Text>
                                  <TouchableOpacity
                                    onPress={() => void toggleOptionAvailability(item.id, opt.id, !opt.available)}
                                    style={[styles.toggleBaseSm, opt.available ? styles.toggleOn : styles.toggleOff]}
                                  >
                                    <View style={[styles.toggleCircleSm, opt.available ? styles.toggleCircleOn : styles.toggleCircleOff]} />
                                  </TouchableOpacity>
                                </View>
                              ))}
                            </View>
                          </View>
                        ))}
                      </View>
                    )}
                  </View>
                  );
                })}
              {menuData.length === 0 && (
                <View style={styles.empty}>
                  {loadFailed ? <Text style={styles.emptyText}>{"Couldn't load the menu."}</Text> : <EmptyState title="No dishes on the menu yet" body="The owner adds dishes in the Partner app." />}
                  {loadFailed && (
                    <TouchableOpacity onPress={() => { if (!refreshingMenu) void handleRefreshMenu(); }} style={styles.retry} activeOpacity={0.7}>
                      <Text style={styles.retryText}>Try again</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )}
              <View style={{ height: insets.bottom + Spacing.xxxl }} />
            </ScrollView>
          )}
        

      {/* "When does it come back?" — asked every time an item is 86'd, so a
          dish is never lost to the menu because nobody remembered it. */}
      {isWide ? (
        <CenteredModal
          visible={!!eightySixTarget}
          onClose={() => setEightySixTarget(null)}
          title={eightySixTarget ? `When does ${eightySixTarget.name} come back?` : 'When does it come back?'}
        >
          <View style={styles.sheetBody}>{eightySixOptionRows}</View>
        </CenteredModal>
      ) : (
        <BottomSheet
          visible={!!eightySixTarget}
          onClose={() => setEightySixTarget(null)}
          title={eightySixTarget ? `When does ${eightySixTarget.name} come back?` : 'When does it come back?'}
        >
          <View style={styles.sheetBody}>{eightySixOptionRows}</View>
        </BottomSheet>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  sheetBody: { paddingHorizontal: Spacing.xl, paddingBottom: Spacing.md, gap: 2 },
  sheetOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.md,
  },
  backAtBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: Radius.sm,
    backgroundColor: QuinckleColors.surfaceMuted,
    marginRight: Spacing.sm,
  },
  backAtBadgeText: { color: QuinckleColors.textSecondary, fontSize: 11, fontWeight: '600' },
  sheetOptionText: { color: QuinckleColors.textSecondary, fontSize: 15, fontWeight: '500' },
  sheetOptionRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sheetOptionCount: { color: QuinckleColors.textTertiary, fontSize: 13, fontWeight: '600' },
  searchBoxFull: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: QuinckleColors.surfaceMuted,
    borderColor: QuinckleColors.border,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.md,
    height: 44,
    gap: Spacing.sm,
    marginBottom: Spacing.md,
  },
  menuRefreshBtn: {
    width: 44,
    height: 44,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
    backgroundColor: QuinckleColors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchInput: {
    flex: 1,
    color: QuinckleColors.textPrimary,
    fontSize: 14,
  },
  tabContent: {
    flex: 1,
  },
  chipRow: {
    marginBottom: Spacing.md,
    flexGrow: 0,
  },
  chipScroll: {
    gap: Spacing.sm,
    paddingHorizontal: Spacing.lg,
  },
  chip: {
    paddingHorizontal: Spacing.lg,
    paddingVertical: 10,
    borderRadius: Radius.pill,
    backgroundColor: QuinckleColors.surfaceMuted,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
  },
  chipActive: {
    backgroundColor: QuinckleColors.primarySoft,
    borderColor: QuinckleColors.primarySoftBorder,
  },
  chipText: {
    color: QuinckleColors.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  chipTextActive: {
    color: QuinckleColors.primary,
    fontWeight: '600',
  },
  menuTileRow: {
    flexDirection: 'row' as const,
    gap: 12,
    marginBottom: 16,
    marginTop: 4,
  },
  menuTile: {
    flex: 1,
    backgroundColor: 'rgba(20,20,22,0.6)',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    padding: 16,
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    overflow: 'hidden',
  },
  menuTileTextCol: {
    alignItems: 'center',
    gap: 2,
  },
  menuTileImg: {
    width: 140,
    height: 140,
    resizeMode: 'contain',
    marginTop: -25,
    marginBottom: -35,
  },
  menuTileLabel: {
    fontSize: 15,
    fontWeight: '700',
    color: QuinckleColors.textPrimary,
    letterSpacing: -0.3,
  },
  menuTileCount: {
    fontSize: 11,
    color: QuinckleColors.textTertiary,
    fontWeight: '500',
  },
  menuItemCard: {
    borderBottomWidth: 1,
    borderBottomColor: QuinckleColors.borderSubtle,
  },
  menuItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: Spacing.md,
  },
  menuItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: Spacing.md,
  },
  menuItemImage: {
    width: 58,
    height: 58,
    borderRadius: Radius.sm,
    backgroundColor: QuinckleColors.surfaceMuted,
  },
  menuItemImagePlaceholder: {
    width: 58,
    height: 58,
    borderRadius: Radius.sm,
    backgroundColor: QuinckleColors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuItemInfo: {
    flex: 1,
    gap: 2,
  },
  menuItemName: {
    color: QuinckleColors.textPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
  menuItemPrice: {
    color: QuinckleColors.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  dimmed: {
    opacity: 0.4,
  },
  dimmedText: {
    color: QuinckleColors.textTertiary,
  },
  toggleBase: {
    width: 44,
    height: 26,
    borderRadius: 13,
    padding: 3,
    justifyContent: 'center',
  },
  toggleOn: {
    backgroundColor: QuinckleColors.success,
  },
  toggleOff: {
    backgroundColor: QuinckleColors.surfaceMutedHover,
  },
  toggleCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#fff',
  },
  toggleCircleOn: {
    alignSelf: 'flex-end',
  },
  toggleCircleOff: {
    alignSelf: 'flex-start',
  },
  modCaret: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginLeft: 4,
  },
  modOffBadge: {
    backgroundColor: QuinckleColors.warningSoft,
    borderRadius: Radius.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  modOffBadgeText: {
    color: QuinckleColors.warning,
    fontSize: 10,
    fontWeight: '700',
  },
  modOptionsWrap: {
    backgroundColor: QuinckleColors.surfaceMuted,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: QuinckleColors.borderSubtle,
    paddingHorizontal: Spacing.md,
    marginBottom: Spacing.md,
  },
  modGroup: {
    paddingVertical: Spacing.sm,
  },
  modGroupName: {
    color: QuinckleColors.textTertiary,
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 2,
  },
  modOptionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 7,
  },
  modGroupDivider: {
    height: 1,
    backgroundColor: QuinckleColors.borderSubtle,
  },
  modOptionName: {
    flex: 1,
    color: QuinckleColors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
    paddingRight: Spacing.md,
  },
  toggleBaseSm: {
    width: 38,
    height: 22,
    borderRadius: 11,
    padding: 3,
    justifyContent: 'center',
  },
  toggleCircleSm: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: '#fff',
  },
  empty: { alignItems: 'center', gap: Spacing.md, paddingVertical: Spacing.huge },
  emptyText: { color: QuinckleColors.textSecondary, fontSize: 14 },
  retry: {
    paddingHorizontal: Spacing.xl, height: 44, justifyContent: 'center',
    borderRadius: 22, borderWidth: 1, borderColor: QuinckleColors.borderStrong,
  },
  retryText: { color: QuinckleColors.textPrimary, fontSize: 14, fontWeight: '600' },
});
