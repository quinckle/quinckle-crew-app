import { useEffect, useRef } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { setHomeLogo, useLaunchDone } from './launch';

/**
 * The logo in the floor screen's header. The splash logo glides onto it at
 * launch, so it stays hidden until that one has landed.
 */
export function HomeLogo() {
  const launched = useLaunchDone();
  const ref = useRef<View>(null);
  useEffect(() => () => setHomeLogo(null), []);
  return (
    <View
      ref={ref}
      collapsable={false}
      onLayout={() => setHomeLogo(ref.current)}
      style={[styles.box, !launched && styles.hidden]}
    >
      <Image
        source={require('../../assets/images/logo/quinckle crew logo header.webp')}
        style={styles.image}
        resizeMode="contain"
        accessibilityLabel="Quinckle Crew"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // The wordmark is 612×180; 102×30 keeps it crisp at that ratio.
  box: { width: 102, height: 30, flexShrink: 1 },
  image: { width: '100%', height: '100%' },
  hidden: { opacity: 0 },
});
