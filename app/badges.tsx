import { useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useRouter } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FONT, useIsDark, usePalette } from '@/constants/theme';
import { BADGES, badgeCounters, badgeText, earnedBadges } from '@/src/badges';
import { TONES, badgeTone, tileRows, type TileRow } from '@/src/badgeTiles';
import { CHEVRON_BACK, t } from '@/src/i18n';
import { potStage } from '@/src/pot';
import { useFinds, useSettings } from '@/src/services/findsStore';
import { BadgeGlyph } from '@/src/ui/BadgeMedal';
import { LuckPot } from '@/src/ui/LuckPot';
import { useBackHome } from '@/src/ui/ScreenHeader';
import { TabBar, useTabBack, useTabBarHeight } from '@/src/ui/TabBar';
import { Words, wordEms } from '@/src/ui/Words';

const SIDE = 12;
const GAP = 8;
const PAD = 14;
const MAX_SCALE = 1.3;

// Longest words of this language's badges, in ems: whether three tiles fit side by side.
const TEXTS = BADGES.map((b) => badgeText(t, b.id, true));
const TITLE_EMS = Math.max(...TEXTS.map((text) => wordEms(text.title)));
const DESC_EMS = Math.max(...TEXTS.map((text) => wordEms(text.desc)));

export default function Badges() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const showBack = useTabBack();
  useBackHome();
  const palette = usePalette();
  const tones = TONES[useIsDark() ? 'dark' : 'light'];
  const { width, fontScale } = useWindowDimensions();
  const tabBar = useTabBarHeight();
  const finds = useFinds();
  const settings = useSettings();
  const [onlyEarned, setOnlyEarned] = useState(false);
  const earned = useMemo(() => earnedBadges(finds, badgeCounters(settings, t.fortunes.length)), [finds, settings]);
  // Earned ones first in the "all" view so progress is visible.
  const list = useMemo(
    () =>
      onlyEarned
        ? BADGES.filter((b) => earned.has(b.id))
        : [...BADGES.filter((b) => earned.has(b.id)), ...BADGES.filter((b) => !earned.has(b.id))],
    [earned, onlyEarned],
  );

  const scale = Math.min(fontScale, MAX_SCALE);
  const third = (width - SIDE * 2 - GAP * 2) / 3;
  const room = (third - PAD * 2) / scale;
  const pairs = TITLE_EMS * 12.5 > room || DESC_EMS * 12 > room;
  // 500 badges: a virtualized list of rows. The counter leads, with the first badge beside it when there is room.
  const rows = useMemo(() => tileRows(pairs ? 0 : 1, list.length, pairs), [list.length, pairs]);

  const tile = (index: number, w: number, big = false) => {
    const badge = list[index];
    const has = earned.has(badge.id);
    const text = badgeText(t, badge.id, has);
    const tone = tones[has ? badgeTone(badge.id) : 'locked'];
    const wide = w > third * 1.7;
    const inner = (w - PAD * 2 - (wide && has ? 84 : 0)) / scale;
    const size = Math.min(16, inner / wordEms(text.title));
    const small = Math.min(14, inner / wordEms(text.desc));
    return (
      <View
        key={badge.id}
        style={[styles.tile, wide && styles.wide, { width: w, minHeight: big ? 196 : w < third * 1.2 ? 150 : 120, backgroundColor: tone.bg }]}
        accessible
        accessibilityLabel={`${text.title}. ${has ? text.desc : t.badgeLocked}`}
      >
        <View style={has && w < third * 1.2 ? styles.glyphStart : styles.glyphEnd}>
          {has ? (
            <BadgeGlyph id={badge.id} size={big ? Math.min(92, w - PAD * 2) : wide ? 84 : 66} color={tone.glyph} cut={tone.bg} />
          ) : badge.hidden ? (
            <Text style={[styles.mystery, { color: tone.ink }]}>?</Text>
          ) : (
            <Ionicons name="lock-closed" size={20} color={tone.glyph} />
          )}
        </View>
        <View style={wide ? styles.wideText : styles.text}>
          <Words text={text.title} maxScale={MAX_SCALE} style={{ ...styles.title, color: tone.ink, fontSize: size, lineHeight: size * 1.28 }} />
          {/* A still-hidden badge keeps its condition secret: just the "???" title. */}
          {has || !badge.hidden ? (
            <Words text={text.desc} maxScale={MAX_SCALE} style={{ ...styles.desc, color: tone.ink, fontSize: small, lineHeight: small * 1.3 }} />
          ) : null}
        </View>
      </View>
    );
  };

  const row = ({ start, weights }: TileRow) => {
    const unit = (width - SIDE * 2 - GAP * (weights.length - 1)) / weights.reduce((a, b) => a + b);
    return <View style={styles.row}>{weights.map((weight, i) => (start + i < list.length ? tile(start + i, unit * weight) : null))}</View>;
  };

  const count = `${earned.size}`;
  const beside = !pairs && list.length > 0;
  const heroWidth = beside ? third * 2 : width - SIDE * 2;
  const potSize = 178 * Math.min(1, heroWidth / 236);
  const blue = tones.blue;

  return (
    <View style={[styles.flex, { backgroundColor: palette.surface }]}>
      <View style={[styles.header, { paddingTop: insets.top + 2 }]}>
        <View style={styles.heading}>
          {showBack ? (
            <Pressable onPress={() => router.back()} hitSlop={8} accessibilityRole="button" accessibilityLabel={t.close} style={styles.back}>
              <Ionicons name={CHEVRON_BACK} size={26} color={palette.text} />
            </Pressable>
          ) : null}
          <Text style={[styles.heading1, { color: palette.text }]} accessibilityRole="header">
            {t.badgesTitle}
          </Text>
        </View>
        <View style={styles.segment} accessibilityRole="tablist">
          {[
            { value: false, label: t.badgesAll },
            { value: true, label: t.badgesEarned },
          ].map(({ value, label }) => (
            <Pressable
              key={label}
              onPress={() => setOnlyEarned(value)}
              accessibilityRole="tab"
              accessibilityState={{ selected: onlyEarned === value }}
              style={[styles.segItem, onlyEarned === value && { backgroundColor: palette.text }]}
            >
              <Text style={[styles.segText, onlyEarned === value ? { color: palette.surface, fontFamily: FONT.cute } : { color: palette.text }]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      <FlatList
        data={rows}
        keyExtractor={(item) => `${item.start}`}
        contentContainerStyle={[styles.grid, { paddingBottom: tabBar + 8 }]}
        initialNumToRender={6}
        windowSize={7}
        ListHeaderComponent={
          <View style={styles.row}>
            <View
              style={[styles.hero, { width: heroWidth, backgroundColor: blue.bg }]}
              accessible
              accessibilityLabel={t.badgesCount(earned.size, BADGES.length)}
            >
              <View style={[styles.heroPot, { right: 10 - potSize * 0.22, bottom: -10 - potSize * 0.04 }]}>
                <LuckPot stage={potStage(finds.length).stage} size={potSize} />
              </View>
              <Text allowFontScaling={false} style={[styles.count, { color: blue.ink, fontSize: Math.min(104, (heroWidth - potSize * 0.62) / (count.length * 0.6)) }]}>{count}</Text>
              <Text style={[styles.total, { color: blue.ink }]}>/{BADGES.length}</Text>
            </View>
            {beside ? tile(0, width - SIDE * 2 - GAP - heroWidth, true) : null}
          </View>
        }
        renderItem={({ item }) => row(item)}
      />
      <TabBar tab="badges" />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 8, paddingHorizontal: 14, paddingBottom: 12 },
  heading: { flexDirection: 'row', alignItems: 'center', minHeight: 44, flexShrink: 1 },
  heading1: { flexShrink: 1, fontFamily: FONT.cute, fontSize: 20, lineHeight: 28, marginStart: 6 },
  back: { width: 40, height: 44, justifyContent: 'center' },
  segment: { flexDirection: 'row', gap: 4 },
  segItem: { minHeight: 44, borderRadius: 22, paddingHorizontal: 14, justifyContent: 'center' },
  segText: { fontFamily: FONT.medium, fontSize: 15 },
  grid: { paddingHorizontal: SIDE, gap: GAP },
  row: { flexDirection: 'row', gap: GAP },
  hero: { minHeight: 196, borderRadius: 28, overflow: 'hidden', paddingHorizontal: 20, paddingVertical: 14 },
  heroPot: { position: 'absolute' },
  count: { fontFamily: FONT.cute, letterSpacing: -4 },
  total: { fontFamily: FONT.medium, fontSize: 18, marginStart: 4 },
  tile: { borderRadius: 28, overflow: 'hidden', padding: PAD, justifyContent: 'space-between', gap: 6 },
  wide: { flexDirection: 'row-reverse', alignItems: 'flex-end' },
  glyphStart: { alignSelf: 'flex-start' },
  glyphEnd: { alignSelf: 'flex-end' },
  mystery: { fontFamily: FONT.cute, fontSize: 26, lineHeight: 30 },
  text: { gap: 2 },
  wideText: { flex: 1, gap: 2 },
  title: { fontFamily: FONT.cute, fontSize: 16 },
  desc: { fontFamily: FONT.medium, fontSize: 14 },
});
