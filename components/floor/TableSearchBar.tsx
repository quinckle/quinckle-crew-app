/**
 * The floor's one toolbar: a full-width search pill with "select tables" and
 * the filter inside it. Phones give it its own row; on tablets it sits beside
 * the logo and stops growing at MAX_W.
 *
 * No refresh button: pulling the table list down refreshes it.
 */
import React, { useRef } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { QuinckleColors, Spacing } from '../../constants/Colors';

const HEIGHT = 46;
const MAX_W = 460;

type Props = {
  value: string;
  onChangeText: (text: string) => void;
  /** Name of the filter in use, or null when every table shows. */
  filterLabel: string | null;
  onFilter: () => void;
  /** Select mode frees several tables at once; offered only while one is occupied. */
  canSelect: boolean;
  selecting: boolean;
  onToggleSelect: () => void;
};

export function TableSearchBar({ value, onChangeText, filterLabel, onFilter, canSelect, selecting, onToggleSelect }: Props) {
  const input = useRef<TextInput>(null);
  const showSelect = canSelect || selecting;
  return (
    <View style={styles.bar}>
      <Ionicons name="search" size={17} color={QuinckleColors.textSecondary} />
      <TextInput
        ref={input}
        value={value}
        onChangeText={onChangeText}
        placeholder="Search tables"
        placeholderTextColor={QuinckleColors.textTertiary}
        style={styles.input}
        returnKeyType="search"
        autoCorrect={false}
        accessibilityLabel="Search tables"
      />
      {value.length > 0 && (
        <TouchableOpacity
          style={styles.clear}
          onPress={() => { onChangeText(''); input.current?.blur(); }}
          activeOpacity={0.6}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
        >
          <Ionicons name="close-circle" size={18} color={QuinckleColors.textTertiary} />
        </TouchableOpacity>
      )}
      {showSelect && (
        <>
          <TouchableOpacity
            style={styles.tool}
            onPress={onToggleSelect}
            activeOpacity={0.6}
            accessibilityRole="button"
            accessibilityLabel={selecting ? 'Stop selecting tables' : 'Select tables'}
          >
            <Ionicons name={selecting ? 'close' : 'checkmark-done'} size={20} color={selecting ? QuinckleColors.primary : QuinckleColors.textPrimary} />
          </TouchableOpacity>
          <View style={styles.divider} />
        </>
      )}
      {/* A filter in use is named here, so hidden tables are never a surprise. */}
      <TouchableOpacity
        style={[styles.tool, filterLabel !== null && styles.toolNamed]}
        onPress={onFilter}
        activeOpacity={0.6}
        accessibilityRole="button"
        accessibilityLabel={filterLabel ? `Filter: ${filterLabel}` : 'Filter tables'}
      >
        <Ionicons name="filter" size={18} color={filterLabel ? QuinckleColors.primary : QuinckleColors.textPrimary} />
        {filterLabel !== null && <Text style={styles.filterText} numberOfLines={1} maxFontSizeMultiplier={1.2}>{filterLabel}</Text>}
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flex: 1,
    maxWidth: MAX_W,
    height: HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: Spacing.lg,
    paddingRight: 5,
    borderRadius: HEIGHT / 2,
    backgroundColor: QuinckleColors.surface,
    borderWidth: 1,
    borderColor: QuinckleColors.border,
  },
  input: { flex: 1, minWidth: 0, height: '100%', marginLeft: 10, paddingVertical: 0, color: QuinckleColors.textPrimary, fontSize: 14.5 },
  clear: { width: 36, height: 42, alignItems: 'center', justifyContent: 'center' },
  tool: { minWidth: 44, height: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  toolNamed: { gap: 6, paddingHorizontal: 10 },
  filterText: { color: QuinckleColors.textPrimary, fontSize: 13, fontWeight: '600' },
  divider: { width: StyleSheet.hairlineWidth, height: 18, backgroundColor: QuinckleColors.borderStrong },
});
