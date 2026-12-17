/**
 * The crew's own note on a bill. Saved with the table's visit, seen by crew and
 * in Partner, never printed for the guest.
 */
import { useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Spinner } from '@/components/ui/Spinner';
import { QuinckleColors as C, Radius, Spacing } from '../../constants/Colors';
import { BottomSheet } from './BottomSheet';
import { SheetTextInput } from './SheetTextInput';

const MAX = 200;

export function NoteSheet({ visible, onClose, note, locationLabel, onSave }: {
  visible: boolean;
  onClose: () => void;
  note: string;
  locationLabel: string;
  /** Resolves once the server has it; an empty string clears the note. */
  onSave: (note: string) => Promise<void>;
}) {
  const [text, setText] = useState(note);
  const [saving, setSaving] = useState(false);
  // Start from the saved note each time it opens.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) { setText(note); setSaving(false); }
  }

  const unchanged = text.trim() === note.trim();
  const save = async () => {
    setSaving(true);
    try {
      await onSave(text.trim());
      onClose();
    } catch (err: any) {
      Alert.alert('Could not save the note', err?.message ?? 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} holdsForm dismissible={!saving} closeButton>
      <View style={s.root}>
        <View style={s.who}>
          <Text style={s.muted} numberOfLines={1}>Note · {locationLabel}</Text>
        </View>
        <SheetTextInput
          value={text}
          onChangeText={setText}
          placeholder="Anything about this order"
          placeholderTextColor={C.textTertiary}
          style={s.input}
          multiline
          maxLength={MAX}
          autoFocus
          editable={!saving}
          accessibilityLabel="Note about this order"
        />
        <Text style={s.hint}>Crew and Partner can see this. It is not printed on the bill.</Text>
        <TouchableOpacity
          style={[s.save, (unchanged || saving) && { opacity: 0.4 }]}
          onPress={save}
          disabled={unchanged || saving}
          activeOpacity={0.8}
          accessibilityRole="button"
        >
          {saving ? <Spinner size="small" color="#fff" /> : <Text style={s.saveText}>Save note</Text>}
        </TouchableOpacity>
      </View>
    </BottomSheet>
  );
}

const s = StyleSheet.create({
  root: { paddingHorizontal: Spacing.xl },
  // As tall as the sheet's ✕, so the line sits level with it.
  who: { minHeight: 36, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, marginBottom: Spacing.lg },
  muted: { color: C.textSecondary, fontSize: 14 },
  input: {
    minHeight: 110, textAlignVertical: 'top', color: C.textPrimary, fontSize: 16, padding: Spacing.md,
    borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.surfaceElevated,
  },
  hint: { color: C.textTertiary, fontSize: 12, marginTop: Spacing.sm, marginBottom: Spacing.lg },
  save: { height: 52, borderRadius: Radius.lg, backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center' },
  saveText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
