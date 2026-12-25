import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Ellipse, G, Path, Rect } from 'react-native-svg';

import { FONT, useIsDark, usePalette, useScene } from '@/constants/theme';
import { t } from '@/src/i18n';
import { POT_STAGES, potStage } from '@/src/pot';
import { Flower } from '@/src/ui/art';
import { LEAF } from '@/src/ui/leaf';
import { LuckPot } from '@/src/ui/LuckPot';
import { Words } from '@/src/ui/Words';

const FLOWERS = ['#F48FB1', '#FFB74D', '#B39DDB', '#F06292'];
// Where each thank-you flower stands on the hills, filled in order: x and foot (y) in the 390-wide scene, head size.
const FLOWER_SPOTS = [
  [52, 390, 32], [334, 384, 34], [86, 374, 25], [366, 393, 25], [20, 396, 24], [304, 372, 26],
  [38, 344, 20], [352, 334, 21], [72, 336, 18], [320, 330, 18], [12, 352, 18], [378, 340, 17],
];
// Empty rows of the pot drawing (0–100) above each stage's plant.
const PLANT_TOP = [34, 30, 20, 11, 7, 7];

type Props = {
  finds: number;
  flowers: number;
  /** What the pot says, and what a tap on it does. */
  says: string;
  onSays?: () => void;
  /** Small news lines under the growth line. */
  news: string[];
  potLabel: string;
  onPot: () => void;
  onSettings: () => void;
};

/** Home's hillside: the luck pot under the sky, saying one line, with its growth written on the hill. */
export function LuckScene({ finds, flowers, says, onSays, news, potLabel, onPot, onSettings }: Props) {
  const palette = usePalette();
  const scene = useScene();
  const dark = useIsDark();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const w = Math.min(width, 480);
  const k = w / 390;
  // Short phones get a smaller pot, so the first finds still show under it.
  const pot = height < 700 ? 225 : 290;
  const { stage, toNext } = potStage(finds);
  const steps = toNext ? POT_STAGES[stage + 1] - POT_STAGES[stage] : 0;
  const Bubble = onSays ? Pressable : View;
  const block = ((95 - PLANT_TOP[stage]) / 100) * pot + 19;
  const skyTop = 396 - block;

  return (
    <View style={{ backgroundColor: scene.sky }}>
      <View style={[styles.header, { width: w, paddingTop: insets.top + 8 }]}>
        <Image
          source={require('@/assets/logo.png')}
          style={[styles.logo, { width: 96 * k, height: 76 * k }]}
          contentFit="contain"
          tintColor={scene.logo}
          accessibilityRole="header"
          accessibilityLabel={t.appName}
        />
        <View style={styles.right}>
          <Pressable onPress={onSettings} hitSlop={8} accessibilityRole="button" accessibilityLabel={t.settings} style={({ pressed }) => [styles.settings, pressed && styles.pressed]}>
            <Ionicons name="settings" size={25} color={scene.icon} />
          </Pressable>
          <Bubble onPress={onSays} accessible accessibilityRole={onSays ? 'button' : 'text'} accessibilityLabel={says} style={[styles.bubble, { backgroundColor: scene.bubble }]}>
            <Words text={says} style={{ ...styles.says, color: palette.text }} center />
            {/* The tail points at the plant, which stands in the middle of the scene. */}
            <Svg width={22} height={13} style={[styles.tail, { start: w / 2 - (20 + 96 * k + 12) - 6 }]}>
              <Path d="M0 0H22Q12 3 6 13Q7 5 0 0Z" fill={scene.bubble} />
            </Svg>
          </Bubble>
        </View>
      </View>

      <Pressable onPress={onPot} accessibilityRole="button" accessibilityLabel={potLabel}>
        {({ pressed }) => (
          <>
            <View style={{ height: block * k, marginTop: 14 }}>
              <Svg style={styles.sky} width={w} height={block * k} viewBox={`0 ${skyTop} 390 ${block}`}>
                {dark ? (
                  <G transform={`translate(0 ${Math.max(skyTop - 164, 0)})`}>
                    <Path d="M62 172A24 24 0 1 0 84 206A20 20 0 0 1 62 172Z" fill="#FBE9A9" />
                    {[[128, 190, 2], [24, 236, 2], [292, 176, 2.4], [350, 206, 1.8], [324, 240, 2.2], [104, 236, 1.6]].map(([x, y, r]) => (
                      <Circle key={x} cx={x} cy={y} r={r} fill="#FBE9A9" />
                    ))}
                  </G>
                ) : (
                  [[-26, 168, 1.05], [300, 200, 0.95]].map(([x, y, s]) => (
                    <G key={x} transform={`translate(${x} ${Math.max(y, skyTop + 4)}) scale(${s})`}>
                      <Rect x={0} y={18} width={84} height={22} rx={11} fill={scene.cloud} />
                      <Circle cx={30} cy={20} r={16} fill={scene.cloud} />
                      <Circle cx={52} cy={16} r={20} fill={scene.cloud} />
                    </G>
                  ))
                )}
              </Svg>
              <Svg style={styles.hills} width={width} height={157 * k} viewBox="0 240 390 157" preserveAspectRatio="none">
                <Path d="M0 306C60 250 130 246 200 292S330 286 390 262V397H0Z" fill={scene.far} />
                <Path d="M0 330C80 296 130 330 200 332S320 270 390 318V397H0Z" fill={scene.mid} />
                <Path d="M0 396Q195 302 390 396V397H0Z" fill={scene.ground} />
              </Svg>
              <View style={[styles.middle, { width: w }]}>
                {FLOWER_SPOTS.slice(0, flowers).map(([x, foot, size], i) => (
                  <View key={i} style={[styles.flower, { left: (x - size / 2) * k, bottom: (396 - foot) * k, height: size * 1.4 * k }]}>
                    <View style={[styles.stem, { height: size * 0.5 * k }]} />
                    <Flower size={size * k} color={FLOWERS[i % FLOWERS.length]} />
                  </View>
                ))}
                <Svg style={styles.shadow} width={w} height={29 * k} viewBox="0 367 390 29">
                  <Ellipse cx={195} cy={377} rx={pot * 0.235} ry={8} fill={scene.shade} />
                </Svg>
                <View style={[styles.pot, { bottom: (19 - 0.05 * pot) * k, left: (w - pot * k) / 2 }, pressed && styles.pressed]}>
                  <LuckPot stage={stage} size={pot * k} />
                </View>
              </View>
            </View>
            <View style={[styles.ground, { backgroundColor: scene.ground }]}>
              <Text style={styles.stage}>{t.potStages[stage]}</Text>
              <View style={styles.growth}>
                {steps ? (
                  <View style={styles.leaves}>
                    {Array.from({ length: steps }, (_, i) => (
                      <Svg key={i} width={18} height={18} viewBox="-1 -1 2 2" opacity={i < steps - toNext ? 1 : 0.38}>
                        {[45, 135, 225, 315].map((deg) => (
                          <Path key={deg} d={LEAF} fill={scene.leaf} transform={`rotate(${deg}) translate(0 -0.06)`} />
                        ))}
                      </Svg>
                    ))}
                  </View>
                ) : null}
                <Text style={styles.next}>{toNext ? t.potNext(toNext) : t.potMax}</Text>
              </View>
              {news.map((line) => (
                <Text key={line} style={styles.news}>{line}</Text>
              ))}
            </View>
          </>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignSelf: 'center', paddingStart: 20, paddingEnd: 14, gap: 12 },
  logo: { marginTop: 2 },
  right: { flex: 1, alignItems: 'flex-end' },
  settings: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  bubble: { alignSelf: 'stretch', minHeight: 44, justifyContent: 'center', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, marginTop: 2 },
  says: { fontFamily: FONT.cute, fontSize: 16, lineHeight: 22 },
  tail: { position: 'absolute', bottom: -12 },
  sky: { position: 'absolute', top: 0, alignSelf: 'center' },
  hills: { position: 'absolute', left: 0, bottom: -1 },
  middle: { flex: 1, alignSelf: 'center' },
  flower: { position: 'absolute', alignItems: 'center' },
  stem: { position: 'absolute', bottom: 0, width: 3, borderRadius: 2, backgroundColor: '#23803A' },
  shadow: { position: 'absolute', left: 0, bottom: 0 },
  pot: { position: 'absolute' },
  ground: { alignItems: 'center', paddingHorizontal: 20, paddingBottom: 52 },
  stage: { color: '#FFFFFF', fontFamily: FONT.cute, fontSize: 24, lineHeight: 30, textAlign: 'center' },
  growth: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: 10, rowGap: 4, marginTop: 3 },
  leaves: { flexDirection: 'row', gap: 4 },
  next: { color: '#FFFFFF', fontFamily: FONT.medium, fontSize: 15, lineHeight: 21, textAlign: 'center' },
  news: { color: '#FFFFFF', fontFamily: FONT.medium, fontSize: 14, lineHeight: 20, textAlign: 'center', marginTop: 4 },
  pressed: { transform: [{ scale: 0.97 }] },
});
