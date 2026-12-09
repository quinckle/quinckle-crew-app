import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { QuinckleColors } from '../../constants/Colors';

const PHOTO = require('../../assets/images/auth/welcome-kitchen.jpg');
const SHADE = QuinckleColors.background;

/**
 * Kitchen photo behind the feature copy, shaded only where text sits on it: the
 * top (logo) and the bottom (slide title and dots).
 */
export function AuthBackground() {
  return (
    <View style={styles.fill} pointerEvents="none">
      <Image source={PHOTO} style={styles.photo} resizeMode="cover" />
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="authShade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={SHADE} stopOpacity={0.6} />
            <Stop offset="0.25" stopColor={SHADE} stopOpacity={0} />
            <Stop offset="0.55" stopColor={SHADE} stopOpacity={0.05} />
            <Stop offset="0.8" stopColor={SHADE} stopOpacity={0.75} />
            <Stop offset="1" stopColor={SHADE} stopOpacity={0.92} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#authShade)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  photo: { width: '100%', height: '100%' },
});
