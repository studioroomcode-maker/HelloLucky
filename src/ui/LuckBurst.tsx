import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, View } from 'react-native';

import { Confetti } from '@/src/ui/art';

const COUNT = 14;

/**
 * A pop of little clovers from the centre of the parent. Re-fires whenever `trigger` changes (0 = idle).
 * `scale` shrinks the spread and pieces (a small pop around an icon); `color` replaces the green.
 */
export function LuckBurst({ trigger, scale = 1, color = '#3DAA4E' }: { trigger: number; scale?: number; color?: string }) {
  const [reduced,setReduced]=useState(true);
  useEffect(()=>{
    let live=true;
    const sub=AccessibilityInfo.addEventListener('reduceMotionChanged',setReduced);
    void AccessibilityInfo.isReduceMotionEnabled().then(v=>{if(live)setReduced(v);},()=>{});
    return ()=>{live=false;sub.remove();};
  },[]);
  const progress = useRef(new Animated.Value(0)).current;
  const particles = useMemo(
    () =>
      Array.from({ length: COUNT }, (_, i) => {
        const angle = (i / COUNT) * Math.PI * 2 + Math.random() * 0.4;
        const distance = (110 + Math.random() * 90) * scale;
        return {
          dx: Math.cos(angle) * distance,
          dy: Math.sin(angle) * distance - 30 * scale,
          spin: `${(Math.random() - 0.5) * 540}deg`,
          size: (20 + Math.random() * 14) * Math.max(scale, 0.45),
          gold: Math.random() < 0.25,
        };
      }),
    // New random spread for every burst.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trigger],
  );

  useEffect(() => {
    if (reduced || !trigger) return;
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: 900,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
    return ()=>progress.stopAnimation();
  }, [trigger, progress, reduced]);

  if (reduced || !trigger) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View style={styles.center}>
        {particles.map((p, i) => (
          <Animated.View
            key={i}
            style={{
              position: 'absolute',
              opacity: progress.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 1, 0] }),
              transform: [
                { translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, p.dx] }) },
                // Rise then sink a little, like confetti.
                { translateY: progress.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, p.dy, p.dy + 40 * scale] }) },
                { rotate: progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', p.spin] }) },
                { scale: progress.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0.3, 1.15, 0.9] }) },
              ],
            }}
          >
            <Confetti kind="clover" size={p.size} color={p.gold ? '#F5C431' : color} />
          </Animated.View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
