import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CameraColors, FONT } from '@/constants/theme';
import { focusExperiment, pairExperiment } from '@/src/config/experiments';
import { t } from '@/src/i18n';
import { saveCapture } from '@/src/services/capture';
import { pairScan } from '@/src/services/detector/pairScan';
import { appendDistinct, type FractionBox } from '@/src/services/detector/tiles';
import { wideScan, type WideCandidate } from '@/src/services/detector/wideScan';
import { LuckBurst } from '@/src/ui/LuckBurst';
import { PrimaryButton } from '@/src/ui/PrimaryButton';

/** Size of the zoomed preview of one candidate, in dp. */
const ZOOM = 220;

function CloseUp({ uri, box, aspect, size }: { uri: string; box: FractionBox; aspect: number; size: number }) {
  const scale = size / (Math.max(box.width, box.height / aspect) * 1.8);
  return (
    <View style={[styles.zoom, { width: size, height: size }]}>
      <Image source={{ uri }} contentFit="fill" style={{
        position: 'absolute', width: scale, height: scale / aspect,
        left: size / 2 - box.x * scale, top: size / 2 - (box.y * scale) / aspect,
      }} />
    </View>
  );
}

/** Wide scan result: the photo with candidate boxes; tap one to look closely, then keep it as a find. */
export default function WideScan() {
  const { path, compare, other } = useLocalSearchParams<{ path: string; compare?: string; other?: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [progress, setProgress] = useState<[number, number]>([0, 0]);
  const [candidates, setCandidates] = useState<WideCandidate[]>();
  const [uri, setUri] = useState<string>();
  const [aspect, setAspect] = useState<number>();
  const [view, setView] = useState({ width: 0, height: 0 });
  const [picked, setPicked] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState(false);
  const previous = useRef<{ path: string; candidates: WideCandidate[] } | null>(null);
  const priorReview = useRef<{ path: string; reviewed: FractionBox[] } | null>(null);
  const [incomplete, setIncomplete] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const comparing = pairExperiment && compare === '1' && !detail;
  const [phase, setPhase] = useState<'wide' | 'zoom' | 'match'>('wide');
  const requiresPick = detail || recovered || comparing;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const retained = detail && previous.current?.path === path ? previous.current.candidates : [];
    const focus = focusExperiment && detail && compare !== '1' && priorReview.current?.path === path
      ? { previouslyReviewed: priorReview.current.reviewed } : undefined;
    const task = comparing && other
      ? pairScan(path, other, (step, done, total) => {
          if (!signal.aborted) {
            setPhase(step);
            setProgress([done, total]);
          }
        }, signal)
      : wideScan(path, (done, total) => setProgress([done, total]), detail ? 'detail' : 'standard', signal, undefined, focus);
    task
      .then((result) => {
        if (signal.aborted) return;
        if (!detail) priorReview.current = result.incomplete ? null : { path, reviewed: result.reviewed };
        setIncomplete(result.incomplete || (comparing && !other));
        setRecovered(result.recovered);
        setUri(result.uri);
        const found = appendDistinct(retained, result.candidates);
        setCandidates(found);
        if (!comparing && found.slice(retained.length).some(c => !c.focusTrial)) {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        }
      })
      .catch((error) => {
        if (signal.aborted) return;
        console.warn('wide: scan failed', error);
        if (retained.length) {
          setIncomplete(true);
          setCandidates(retained);
          return;
        }
        Alert.alert(t.wideError, undefined, [{ text: t.close, onPress: () => router.back() }]);
      });
    return () => {
      controller.abort();
    };
  }, [path, router, detail, comparing, compare, other]);

  // The photo is drawn with contentFit="contain"; boxes use the same letterboxed rectangle.
  const fit = (() => {
    if (!aspect || !view.width) return undefined;
    const width = Math.min(view.width, view.height * aspect);
    const height = width / aspect;
    return { left: (view.width - width) / 2, top: (view.height - height) / 2, width, height };
  })();

  const save = async () => {
    if (saving || !candidates?.length || (requiresPick && !pick)) return;
    setSaving(true);
    try {
      // Keep the upright image the boxes were drawn on.
      // Close-up of the candidate the user looked at, else the most confident one.
      const box = pick ?? [...(candidates ?? [])].sort((a, b) => b.confidence - a.confidence)[0];
      const id = await saveCapture(uri ?? path, true, box);
      router.replace({ pathname: '/find/[id]', params: { id, fresh: '1' } });
    } catch (error) {
      console.warn('wide: save failed', error);
      Alert.alert(t.saveError);
      setSaving(false);
    }
  };

  const scanning = candidates === undefined;
  const pick = picked !== undefined && candidates ? candidates[picked] : undefined;
  const trialCount = candidates?.filter(c => c.focusTrial).length ?? 0;
  const confirmedCount = (candidates?.length ?? 0) - trialCount;
  const trialOnly = trialCount > 0 && confirmedCount === 0;
  const side = pick?.otherView ? Math.min(180, Math.floor((view.width - 52) / 2)) : ZOOM;
  const pairHint = comparing && !incomplete && !candidates?.some((c) => c.otherView) ? t.pairUnclear : '';
  const current = Math.min(progress[0] + 1, progress[1] || 1);
  const nextIndex = candidates?.length ? ((picked ?? -1) + 1) % candidates.length : 0;
  const status = scanning
    ? phase === 'wide' ? t.wideScanning(current, progress[1] || 1)
      : `${phase === 'zoom' ? t.pairZoom : t.pairMatch} ${current}/${progress[1]}`
    : candidates.length
      ? [confirmedCount > 0 && t.wideFound(confirmedCount), trialCount > 0 && `TEST · ${trialCount}`,
          incomplete ? t.widePartial : pairHint].filter(Boolean).join('\n')
      : incomplete ? t.widePartial : pairHint || t.wideNone;

  return (
    <View style={styles.container}>
      <View style={styles.photo} onLayout={(e: LayoutChangeEvent) => setView(e.nativeEvent.layout)}>
        <Image
          source={uri ? { uri } : undefined}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          onLoad={(e) => setAspect(e.source.width / e.source.height)}
          accessibilityIgnoresInvertColors
        />
        {fit && candidates
          ? candidates.map((c, i) => (
              <Pressable
                key={i}
                onPress={() => setPicked(i)}
                accessibilityRole="button"
                accessibilityLabel={`${c.focusTrial ? 'TEST · ' : ''}${c.otherView ? t.pairBoth : t.wideHint} ${i + 1}`}
                hitSlop={12}
                style={[
                  styles.box,
                  c.otherView && styles.pairedBox,
                  c.focusTrial && styles.focusBox,
                  {
                    left: fit.left + (c.x - c.width / 2) * fit.width,
                    top: fit.top + (c.y - c.height / 2) * fit.height,
                    width: c.width * fit.width,
                    height: c.height * fit.height,
                  },
                  picked === i && styles.boxPicked,
                ]}
              />
            ))
          : null}
      </View>

      <View style={[styles.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <Pressable onPress={() => router.back()} hitSlop={12} accessibilityRole="button" accessibilityLabel={t.close} style={styles.roundBtn}>
          <Ionicons name="close" size={24} color="#fff" />
        </Pressable>
        <View style={[styles.status, !scanning && candidates.length > 0 && styles.statusFound]} accessibilityLiveRegion="polite">
          {scanning ? <ActivityIndicator size="small" color="#fff" /> : null}
          <Text style={[styles.statusText, !scanning && candidates.length > 0 && styles.statusTextFound]}>{status}</Text>
        </View>
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + 20 }]}>
        {pick && aspect && uri && side > 0 ? (
          <>
            <View style={styles.previews} pointerEvents="none">
              <CloseUp uri={uri} box={pick} aspect={aspect} size={side} />
              {pick.otherView && other ? (
                <CloseUp uri={other.startsWith('file://') ? other : 'file://' + other} box={pick.otherView} aspect={aspect} size={side} />
              ) : null}
            </View>
            {pick.otherView ? <Text style={styles.hint}>{t.pairBoth}</Text> : null}
            {pick.focusTrial ? <Text style={styles.hint}>TEST · {t.wideHint}</Text> : null}
          </>
        ) : null}
        {!scanning && candidates.length ? (
          <>
            {requiresPick && (!pick || candidates.length > 1) ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t.wideHint} ${nextIndex + 1} / ${candidates.length}`}
                onPress={() => setPicked(nextIndex)}
                style={styles.nextCandidate}
              >
                <Ionicons name="search" size={18} color="#fff" />
                <Text style={styles.retryText}>{nextIndex + 1} / {candidates.length}</Text>
                <Ionicons name="chevron-forward" size={18} color="#fff" />
              </Pressable>
            ) : !pick ? <Text style={styles.hint}>{t.wideHint}</Text> : null}
            <PrimaryButton icon="heart" label={t.wideSave} onPress={save} loading={saving} disabled={requiresPick && !pick} />
          </>
        ) : null}
        {!scanning && !detail && (candidates.length === 0 || (recovered && !comparing) || (focusExperiment && compare !== '1' && !incomplete)) ? (
          <PrimaryButton
            icon="search"
            disabled={saving}
            label={t.wideDetail}
            onPress={() => {
              previous.current = { path, candidates };
              setCandidates(undefined);
              setProgress([0, 0]);
              setPhase('wide');
              setDetail(true);
            }}
          />
        ) : null}
        {!scanning ? (
          <Pressable onPress={() => router.back()} accessibilityRole="button" hitSlop={8} style={styles.retry}>
            <Text style={styles.retryText}>{t.wideRetry}</Text>
          </Pressable>
        ) : null}
      </View>
      <LuckBurst trigger={!comparing && !trialOnly && candidates?.length ? 1 : 0} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  photo: { ...StyleSheet.absoluteFillObject },
  box: { position: 'absolute', borderWidth: 3, borderRadius: 12, borderColor: CameraColors.lock },
  pairedBox: { borderColor: '#64D5FF', borderStyle: 'dashed' },
  focusBox: { borderColor: '#FFD36A', borderStyle: 'dashed' },
  previews: { flexDirection: 'row', justifyContent: 'center', gap: 12 },
  boxPicked: { borderWidth: 4, borderColor: '#fff' },
  top: { position: 'absolute', left: 16, right: 16, top: 0, flexDirection: 'row', alignItems: 'center', gap: 12 },
  roundBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: CameraColors.scrim, alignItems: 'center', justifyContent: 'center' },
  status: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: CameraColors.scrim,
  },
  statusFound: { backgroundColor: CameraColors.lock },
  statusText: { color: '#fff', fontSize: 15, fontFamily: FONT.cute, textAlign: 'center', flexShrink: 1 },
  statusTextFound: { color: '#10210F' },
  bottom: { position: 'absolute', left: 20, right: 20, bottom: 0, alignItems: 'stretch', gap: 12 },
  zoom: { alignSelf: 'center', borderRadius: 24, overflow: 'hidden', borderWidth: 3, borderColor: '#fff', backgroundColor: '#000' },
  hint: {
    fontFamily: FONT.body,
    color: '#fff',
    fontSize: 14,
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 4,
  },
  retry: { alignSelf: 'center', paddingVertical: 8, paddingHorizontal: 20, borderRadius: 18, backgroundColor: CameraColors.scrim },
  nextCandidate: { alignSelf: 'center', flexDirection: 'row', gap: 10, alignItems: 'center', paddingHorizontal: 16, minHeight: 44, borderRadius: 22, backgroundColor: CameraColors.scrim },
  retryText: { fontFamily: FONT.medium, color: '#fff', fontSize: 15 },
});
