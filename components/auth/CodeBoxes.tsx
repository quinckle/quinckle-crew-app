import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { QuinckleColors } from '../../constants/Colors';

/** A six-character device code, one box per character, split down the middle. */
export function CodeBoxes({ code, wide, activeIndex }: { code: string; wide: boolean; activeIndex?: number }) {
  return (
    <View style={[st.boxes, wide && { gap: 8 }]} accessibilityLabel={code ? `Code ${code.split('').join(' ')}` : undefined}>
      {Array.from({ length: 6 }, (_, i) => (
        <View key={i} style={[st.box, wide && st.boxWide, i === 3 && st.boxSplit, i === activeIndex && st.boxActive]}>
          <Text style={[st.boxText, wide && st.boxTextWide]}>{code[i] ?? ''}</Text>
        </View>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  boxes: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
  box: {
    width: 40, height: 48, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1.5, borderColor: 'transparent', backgroundColor: QuinckleColors.surfaceElevated,
  },
  boxWide: { width: 48, height: 58, borderRadius: 12 },
  boxSplit: { marginLeft: 10 },
  boxActive: { borderColor: QuinckleColors.primary, backgroundColor: QuinckleColors.primarySoft },
  boxText: { color: QuinckleColors.textPrimary, fontSize: 22, fontWeight: '500' },
  boxTextWide: { fontSize: 27 },
});
