import { diagnose } from '@/src/services/diagnostics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Redirect, useFocusEffect, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppState, FlatList, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { usePalette, useScene, FONT } from '@/constants/theme';
import { formatDate, lang, t } from '@/src/i18n';
import { BADGES, badgeCounters, earnedBadges, type BadgeId } from '@/src/badges';
import { potStage } from '@/src/pot';
import { updateSettings, useFinds, useSettings } from '@/src/services/findsStore';
import { dismissThanks, checkMailbox, luckToday, myEcho, myThanks, openLetter, sharingAvailable, type LuckyLetter, type Thanks } from '@/src/services/sharing';
import { fortuneFor } from '@/src/fortune';
import { dayStamp, findOfToday, memoryOfToday, specialDay } from '@/src/warm';
import { loadDetector } from '@/src/services/detector/model';
import { LuckRain } from '@/src/ui/LuckRain';
import { BadgePopup } from '@/src/ui/BadgePopup';
import { LetterPopup } from '@/src/ui/LetterPopup';
import { LuckScene } from '@/src/ui/LuckScene';
import { TabBar, useTabBarHeight } from '@/src/ui/TabBar';
import { ThanksPopup } from '@/src/ui/ThanksPopup';
import { Words } from '@/src/ui/Words';

const COLUMNS = 2;
const GAP = 12;
const SIDE = 22;

export default function Home() {
  const router = useRouter();
  const palette = usePalette();
  const scene = useScene();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tabBar = useTabBarHeight();
  const finds = useFinds();
  const settings = useSettings();
  const earned = useMemo(() => earnedBadges(finds, badgeCounters(settings, t.fortunes.length)), [finds, settings]);
  const [newBadge, setNewBadge] = useState<BadgeId>();
  const [mail, setMail] = useState<LuckyLetter[]>([]);
  const [thanks, setThanks] = useState<Thanks[]>([]);
  const [echo, setEcho] = useState(0);
  const [world, setWorld] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const today = dayStamp(now);
  const special = specialDay(now);
  const memory = useMemo(() => memoryOfToday(finds, now), [finds, now]);
  const lucky = findOfToday(finds, now);
  // Past the hillside the list runs under the status bar, which then needs the sheet's color behind it.
  const [sceneHeight, setSceneHeight] = useState(0);
  const [pastScene, setPastScene] = useState(false);

  // Left open overnight, yesterday's fortune must not stay up as today's.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => state === 'active' && setNow(new Date()));
    return () => sub.remove();
  }, []);
  useFocusEffect(useCallback(() => setNow(new Date()), []));

  // Warm the detector while the user is on home, so the scanner starts finding at once.
  useEffect(() => {
    loadDetector().catch(() => {});
  }, []);
  const lastMailCheck = useRef(0);

  // Lucky letters from strangers: check on arrival at home, at most once a minute.
  useFocusEffect(
    useCallback(() => {
      if (!sharingAvailable || !settings.onboarded || Date.now() - lastMailCheck.current < 60_000) return;
      lastMailCheck.current = Date.now();
      checkMailbox(lang)
        .then(setMail)
        .then(myThanks)
        .then((news) => {
          if(news.length)setThanks(current=>[...current,...news]);
        })
        .catch(()=>diagnose('mail','unavailable'));
      myEcho().then(setEcho, () => {});
      luckToday().then(setWorld, () => {});
    }, [settings.onboarded]),
  );

  const finishThanks=()=>{
    const item=thanks[0];
    if(!item)return;
    void dismissThanks(item).then(()=>setThanks(current=>current.filter(t=>t.letter!==item.letter)),
      ()=>diagnose('mail','write'));
  };
  const finishLetter = (letter: LuckyLetter) => {
    void openLetter(letter).catch(()=>diagnose('mail','write'));
    setMail((list) => list.filter((l) => l.id !== letter.id));
  };

  // Celebrate the first badge earned since the last visit.
  useFocusEffect(
    useCallback(() => {
      if (!settings.onboarded) return;
      const fresh = [...earned].find((id) => !settings.seenBadges.includes(id));
      if (fresh) setNewBadge(fresh);
    }, [earned, settings.onboarded, settings.seenBadges]),
  );

  // One popup per visit: everything earned so far counts as seen; the badge screen holds the rest.
  const closeBadge = () => {
    const fresh = [...earned].filter((id) => !settings.seenBadges.includes(id));
    if (fresh.length) updateSettings({ seenBadges: [...settings.seenBadges, ...fresh] }).catch(() => {});
    setNewBadge(undefined);
  };

  if (!settings.onboarded) return <Redirect href="/onboarding" />;

  const tile = (width - SIDE * 2 - GAP * (COLUMNS - 1)) / COLUMNS;
  const news = [
    settings.thanksGot ? t.gardenLabel(settings.thanksGot) : '',
    echo ? t.echoLine(echo) : '',
    // Only once the world is busy enough that the number feels like company.
    world >= 10 ? t.worldToday(world) : '',
  ].filter(Boolean);

  const header = (
    <>
      <View onLayout={(event) => setSceneHeight(event.nativeEvent.layout.height)}>
        {/* iOS pulls the list down past its top: more sky, not the sheet. */}
        <View style={[styles.moreSky, { backgroundColor: scene.sky }]} />
        <LuckScene
          finds={finds.length}
          flowers={settings.thanksGot}
          says={lucky ? fortuneFor(lucky) : t.findButton}
          onSays={lucky ? undefined : () => router.push('/scan')}
          news={news}
          potLabel={`${t.potTitle}, ${t.potStages[potStage(finds.length).stage]}. ${t.badgesCount(earned.size, BADGES.length)}`}
          onPot={() => router.push('/badges')}
          onSettings={() => router.push('/settings')}
        />
      </View>
      <View style={[styles.sheet, { backgroundColor: palette.surface }]}>
        {finds.length ? <Words text={t.homeCount(finds.length)} style={{ ...styles.title, color: palette.text }} header /> : null}
        {special ? (
          <View style={[styles.note, { backgroundColor: palette.surfaceAlt }]}>
            <Text style={[styles.noteTitle, { color: palette.text }]}>{t.specialDay[special]}</Text>
            <Text style={[styles.noteBody, { color: palette.muted }]}>{t.specialCardNote}</Text>
          </View>
        ) : null}
        {memory && settings.memoryClosed !== today ? (
          <Pressable
            onPress={() => router.push({ pathname: '/find/[id]', params: { id: memory.find.id } })}
            accessibilityRole="button"
            style={({ pressed }) => [styles.note, styles.memory, { backgroundColor: palette.surfaceAlt, opacity: pressed ? 0.85 : 1 }]}
          >
            <Image source={{ uri: memory.find.photoUri }} style={styles.memoryPhoto} contentFit="cover" />
            <View style={styles.memoryText}>
              <Text style={[styles.noteTitle, { color: palette.text }]}>{t.memoryTitle(memory.years)}</Text>
              <Text style={[styles.noteBody, { color: palette.muted }]}>{t.memoryBody(memory.find.place)}</Text>
            </View>
            <Pressable
              onPress={() => updateSettings({ memoryClosed: today }).catch(() => {})}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={t.close}
            >
              <Ionicons name="close" size={20} color={palette.muted} />
            </Pressable>
          </Pressable>
        ) : null}
        {finds.length ? null : (
          <View style={styles.empty}>
            <Words text={t.homeEmptyTitle} style={{ ...styles.title, color: palette.text }} header center />
            <Text style={[styles.emptyBody, { color: palette.muted }]}>{t.homeEmptyBody}</Text>
          </View>
        )}
      </View>
    </>
  );

  return (
    <View style={[styles.container, { backgroundColor: palette.surface }]}>
      <FlatList
        data={finds}
        keyExtractor={(item) => item.id}
        numColumns={COLUMNS}
        columnWrapperStyle={styles.row}
        contentContainerStyle={{ paddingBottom: tabBar + 8 }}
        ListHeaderComponent={header}
        onScroll={(event) => setPastScene(event.nativeEvent.contentOffset.y > sceneHeight - insets.top - 34)}
        scrollEventThrottle={16}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => router.push({ pathname: '/find/[id]', params: { id: item.id } })}
            accessibilityRole="imagebutton"
            accessibilityLabel={formatDate(item.createdAt)}
            style={({ pressed }) => ({ width: tile, opacity: pressed ? 0.8 : 1 })}
          >
            <Image
              source={{ uri: item.cloverUri ?? item.photoUri }}
              style={[styles.tile, { height: tile * 1.04, backgroundColor: palette.surfaceAlt }]}
              contentFit="cover"
              recyclingKey={item.id}
              transition={150}
            />
            {item.aiDetected ? (
              <View style={[styles.aiBadge, { backgroundColor: palette.primary }]}>
                <Ionicons name="sparkles" size={13} color={palette.onPrimary} />
              </View>
            ) : null}
            <Text style={[styles.date, { color: palette.muted }]}>{formatDate(item.createdAt)}</Text>
          </Pressable>
        )}
      />
      {pastScene ? <View style={[styles.statusBar, { height: insets.top, backgroundColor: palette.surface }]} /> : null}
      <TabBar tab="index" />
      <LuckRain
        active={!!special && settings.rainShown !== today}
        kind={special === 'newYear' ? 'star' : 'clover'}
        onDone={() => updateSettings({ rainShown: today }).catch(() => {})}
      />
      {/* One popup at a time: letters, then thank-yous, then badges. */}
      <BadgePopup badge={mail.length || thanks.length ? undefined : newBadge} onClose={closeBadge} />
      <ThanksPopup
        thanks={mail.length ? undefined : thanks[0]}
        onClose={finishThanks}
        onJourney={() => {
          finishThanks();
          router.push({ pathname: '/letters', params: { tab: 'journeys' } });
        }}
      />
      <LetterPopup
        letter={mail[0]}
        onDone={finishLetter}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  moreSky: { position: 'absolute', left: 0, right: 0, top: -600, height: 601 },
  statusBar: { position: 'absolute', left: 0, right: 0, top: 0 },
  sheet: { marginTop: -34, borderTopLeftRadius: 34, borderTopRightRadius: 34, paddingTop: 22, paddingHorizontal: SIDE, paddingBottom: 13, gap: 13 },
  title: { fontFamily: FONT.cute, fontSize: 20, lineHeight: 28 },
  empty: { gap: 8, paddingTop: 4 },
  emptyBody: { fontFamily: FONT.body, fontSize: 16, lineHeight: 24, textAlign: 'center' },
  row: { gap: GAP, paddingHorizontal: SIDE, paddingBottom: 18 },
  tile: { width: '100%', borderRadius: 26 },
  date: { fontFamily: FONT.medium, fontSize: 15, lineHeight: 20, marginTop: 7, marginHorizontal: 6 },
  note: { borderRadius: 24, padding: 14, gap: 4 },
  noteTitle: { fontFamily: FONT.cute, fontSize: 15 },
  noteBody: { fontFamily: FONT.body, fontSize: 13, lineHeight: 18 },
  memory: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  memoryPhoto: { width: 52, height: 52, borderRadius: 16 },
  memoryText: { flex: 1, gap: 2 },
  aiBadge: { position: 'absolute', top: 10, end: 10, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
