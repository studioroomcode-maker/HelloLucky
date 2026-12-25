import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigationState, useRoute } from '@react-navigation/native';
import { useNavigation, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { FONT, usePalette, useScene } from '@/constants/theme';
import { t } from '@/src/i18n';
import { sharingAvailable } from '@/src/services/sharing';
import { tabMove, tabNeedsBack, type Tab } from '@/src/tabs';

/** How far the hill behind the find button rises above the flat bar. */
export const TAB_HILL = 28;

/** Everything the bar covers at the bottom of a screen, its hill included. */
export const useTabBarHeight = () => TAB_HILL + 74 + Math.max(useSafeAreaInsets().bottom, 8);

/** Whether this tab was opened from somewhere other than home and so still shows a back button. */
export function useTabBack() {
  const { key } = useRoute();
  return useNavigationState((state) => tabNeedsBack(state.routes.map((r) => r.name), state.routes.findIndex((r) => r.key === key)));
}

const ICONS = { index: 'home', map: 'map', letters: 'mail', badges: 'ribbon' } as const;
const LABELS = { index: t.tabs.home, map: t.tabs.map, letters: t.tabs.letters, badges: t.tabs.badges };

export function TabBar({ tab }: { tab: Tab }) {
  const router = useRouter();
  const navigation = useNavigation();
  const palette = usePalette();
  const scene = useScene();
  const { width } = useWindowDimensions();
  const height = useTabBarHeight();
  const mid = width / 2;
  const text = [styles.label, width < 360 && styles.small];

  const open = (to: Tab) => {
    if (!navigation.isFocused()) return; // the next screen is already opening
    const move = tabMove(tab, to);
    if (move === 'home') router.dismissTo('/');
    // navigate, not push: a quick second tap on the same button must not stack the screen twice.
    else if (move !== 'stay') router[move === 'push' ? 'navigate' : 'replace'](to === 'map' ? '/map' : to === 'letters' ? '/letters' : '/badges');
  };

  const item = (to: Tab) => {
    const on = to === tab;
    const color = on ? scene.tabOn : scene.tabOff;
    return (
      <Pressable key={to} onPress={() => open(to)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={({ pressed }) => [styles.item, pressed && styles.pressed]}>
        <Ionicons name={on ? ICONS[to] : `${ICONS[to]}-outline`} size={25} color={color} />
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={1.15} style={[text, { color, fontFamily: on ? FONT.cute : FONT.medium }]}>
          {LABELS[to]}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={[styles.bar, { height }]} pointerEvents="box-none" accessibilityRole="tablist">
      {/* Stops touches between the buttons from reaching the list or map behind. */}
      <View style={[styles.flat, { backgroundColor: scene.bar }]} />
      <Svg style={styles.hill} width={width} height={TAB_HILL + 1} pointerEvents="none">
        <Path d={`M${mid - 87} 28C${mid - 49} 28 ${mid - 45} 0 ${mid} 0C${mid + 45} 0 ${mid + 49} 28 ${mid + 87} 28V29H${mid - 87}Z`} fill={scene.bar} />
      </Svg>
      <View style={styles.side} pointerEvents="box-none">
        {item('index')}
        {item('map')}
      </View>
      <Pressable
        onPress={() => navigation.isFocused() && router.navigate('/scan')}
        accessibilityRole="button"
        accessibilityLabel={t.findButton}
        style={({ pressed }) => [styles.find, pressed && styles.pressed]}
      >
        <View style={[styles.disc, { backgroundColor: palette.primary }]}>
          <Ionicons name="scan" size={30} color={palette.onPrimary} />
        </View>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={1.15} style={[text, { color: scene.tabOn }]}>
          {t.tabs.find}
        </Text>
      </Pressable>
      <View style={styles.side} pointerEvents="box-none">
        {sharingAvailable ? item('letters') : null}
        {item('badges')}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row' },
  flat: { position: 'absolute', left: 0, right: 0, top: TAB_HILL, bottom: 0 },
  hill: { position: 'absolute', left: 0, top: 0 },
  side: { flex: 1, flexDirection: 'row', marginTop: TAB_HILL + 6 },
  item: { flex: 1, height: 58, alignItems: 'center', justifyContent: 'center', gap: 3 },
  find: { width: 78, alignItems: 'center', paddingTop: 8 },
  disc: { width: 68, height: 68, borderRadius: 34, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  label: { fontFamily: FONT.medium, fontSize: 14, lineHeight: 18, textAlign: 'center' },
  small: { fontSize: 12 },
  pressed: { transform: [{ scale: 0.95 }] },
});
