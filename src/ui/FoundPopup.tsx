import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FONT, usePalette } from '@/constants/theme';
import { lang, t } from '@/src/i18n';
import { coverAround } from '@/src/services/detector/tiles';
import type { Find } from '@/src/services/findsStore';
import { LuckBurst } from '@/src/ui/LuckBurst';
import { LuckRain } from '@/src/ui/LuckRain';
import { PrimaryButton } from '@/src/ui/PrimaryButton';

const MARGIN = 28;
const PADDING = 22;
const MAX_TEXT_SCALE = 1.4;

/**
 * The big moment right after a clover is photographed: the clover just found, then what it means for today (the
 * find's fortune, the largest text), then the next step of the loop — passing the luck on — as the main button.
 */
export function FoundPopup({ visible, find, fortune, onClose, onSend }: {
  visible: boolean;
  find: Pick<Find, 'photoUri' | 'cloverBox' | 'photoAspect'>;
  fortune: string;
  onClose: () => void;
  onSend: () => void;
}) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const { width: screenWidth, height: screenHeight, fontScale } = useWindowDimensions();
  const [rain, setRain] = useState(true);
  const rise = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    rise.setValue(0);
    AccessibilityInfo.isReduceMotionEnabled().then(
      (reduced) => {
        if (!live) return;
        if (reduced) rise.setValue(1);
        else Animated.timing(rise, { toValue: 1, delay: 200, duration: 380, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
      },
      () => rise.setValue(1),
    );
    return () => {
      live = false;
      rise.stopAnimation();
    };
  }, [visible, rise]);

  const width = Math.min(360, screenWidth - MARGIN * 2);
  const photoHeight = Math.round(Math.min(210, Math.max(160, screenHeight * 0.3)));
  const { cloverBox, photoAspect } = find;

  const korean = lang === 'ko';
  const cheer = korean && !/[.!?…~]$/.test(fortune) ? `${fortune}!` : fortune;
  // Android has no prop that keeps Korean words whole at a line end, so each word is its own Text in a wrapping row.
  const parts = korean ? cheer.split(' ') : [cheer];
  // Shrink until the longest word fits on a line; Thai, Japanese and Chinese have no spaces and break anywhere.
  const longest = /[\u0E00-\u0E7F\u3040-\u9FFF]/.test(cheer) ? 1 : Math.max(...cheer.split(' ').map((word) => word.length));
  const scale = Math.min(fontScale, MAX_TEXT_SCALE);
  const fontSize = Math.min(cheer.length > 40 ? 26 : 30, (width - PADDING * 2) / (longest * (korean ? 1 : 0.64) * scale));

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        {/* Behind the card: in front, the shower hid up to half of the fortune for a second. */}
        <LuckRain active={visible && rain} onDone={() => setRain(false)} />
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingTop: Math.max(MARGIN, insets.top + 12), paddingBottom: Math.max(MARGIN, insets.bottom + 12) }]}
          showsVerticalScrollIndicator={false}
          alwaysBounceVertical={false}
        >
          <View style={[styles.card, { width, backgroundColor: palette.surface }]}>
            <View style={[styles.photo, { height: photoHeight, backgroundColor: palette.surfaceAlt }]}>
              <Image
                source={{ uri: find.photoUri }}
                style={[styles.image, cloverBox && photoAspect ? coverAround(cloverBox, photoAspect, width, photoHeight) : StyleSheet.absoluteFill]}
                contentFit="cover"
                accessible={false}
              />
            </View>
            <View style={styles.body}>
              <Text maxFontSizeMultiplier={1.3} style={[styles.lead, { color: palette.primary }]}>{t.newFindTitle}</Text>
              <Animated.View
                accessible
                accessibilityRole="header"
                accessibilityLabel={cheer}
                style={[
                  styles.cheer,
                  {
                    columnGap: fontSize * scale * 0.26,
                    opacity: rise,
                    transform: [
                      { translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) },
                      { scale: rise.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
                    ],
                  },
                ]}
              >
                {parts.map((part, i) => (
                  <Text
                    key={i}
                    maxFontSizeMultiplier={MAX_TEXT_SCALE}
                    style={[styles.cheerText, { color: palette.text, fontSize, lineHeight: fontSize * 1.3 }]}
                  >
                    {part}
                  </Text>
                ))}
              </Animated.View>
              <PrimaryButton icon="paper-plane" label={t.share} onPress={onSend} flat />
              <Pressable onPress={onClose} accessibilityRole="button" style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
                <Text style={[styles.closeText, { color: palette.muted }]}>{t.yay}</Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>
        <LuckBurst trigger={visible ? 1 : 0} scale={1.4} />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  card: { borderRadius: 32, overflow: 'hidden' },
  // Photo coordinates: Arabic must not mirror them.
  photo: { overflow: 'hidden', direction: 'ltr' },
  image: { position: 'absolute' },
  body: { paddingTop: 22, paddingHorizontal: PADDING, paddingBottom: 10 },
  lead: { fontSize: 15, lineHeight: 21, fontFamily: FONT.medium, textAlign: 'center' },
  cheer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', marginTop: 8, marginBottom: 24 },
  cheerText: { flexShrink: 1, fontFamily: FONT.cute, textAlign: 'center', letterSpacing: -0.4 },
  close: { minHeight: 48, marginTop: 4, alignItems: 'center', justifyContent: 'center' },
  closeText: { fontSize: 16, fontFamily: FONT.medium, textAlign: 'center' },
  pressed: { opacity: 0.6 },
});
