import { usePreventRemove } from '@react-navigation/native';
import { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import Share from 'react-native-share';
import { captureRef } from 'react-native-view-shot';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import { usePalette, useScene, FONT } from '@/constants/theme';
import { CHEVRON_BACK, formatDate, t } from '@/src/i18n';
import { safety } from '@/src/i18n/safety';
import { mutateJournal, journalGeneration, deleteFind, MAP_RULES, updateFind, updateSettings, useFinds, useSettings } from '@/src/services/findsStore';
import { linkedJourneys } from '@/src/services/journeyLinks';
import { currentUserId, myJourneys, shareWithFriend, canShare, shareFind, sharingAvailable, unshareFind } from '@/src/services/sharing';
import { projectToView } from '@/src/services/detector/frameMapping';
import { SHARE_URL } from '@/src/config/links';
import { copyShareText } from '@/src/shareText';
import { PrimaryButton } from '@/src/ui/PrimaryButton';
import { fortuneFor } from '@/src/fortune';
import { POT_SPOT, potSide, potStage } from '@/src/pot';
import { FoundPopup } from '@/src/ui/FoundPopup';
import { LuckBurst } from '@/src/ui/LuckBurst';
import { LuckPot } from '@/src/ui/LuckPot';
import { SendLuckSheet } from '@/src/ui/SendLuckSheet';
import { CornerFrame } from '@/src/ui/TrackBox';
import { Words, wordEms } from '@/src/ui/Words';

/** Google Maps on both platforms: the app when installed (universal link), otherwise the website. */
function mapUrl(latitude: number, longitude: number) {
  return `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
}

export default function FindDetail() {
  const { id, fresh } = useLocalSearchParams<{ id: string; fresh?: string }>();
  const [celebrate, setCelebrate] = useState(!!fresh);
  const autoPinPending = useRef(!!fresh);
  const router = useRouter();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const scene = useScene();
  const { width, fontScale } = useWindowDimensions();
  const finds = useFinds();
  const find = finds.find((item) => item.id === id);
  const [note, setNote] = useState(find?.note ?? '');
  const scrollRef = useRef<ScrollView>(null);
  const noteTop = useRef(0);
  const shareRef = useRef<View>(null);
  const [shareNote, setShareNote] = useState('');
  const settings = useSettings();
  const generation=journalGeneration();
  const [journeyBusy,setJourneyBusy]=useState(false);
  const [mapBusy, setMapBusy] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);

  const navigation=useNavigation();
  const savingNote=useRef(false);
  const dirty=!!find&&note.trim()!==find.note.trim();
  const draft=useRef<{value:string;work:Promise<void>}|undefined>(undefined);
  const persistNote=()=>{
    if(!find||!dirty)return Promise.resolve();
    const value=note.trim();
    if(draft.current?.value===value)return draft.current.work;
    const work=updateFind(find.id,{note:value},generation).finally(()=>{
      if(draft.current?.work===work)draft.current=undefined;
    });
    draft.current={value,work};
    return work;
  };
  usePreventRemove(dirty,({data})=>{
    if(!find||savingNote.current)return;
    savingNote.current=true;
    void persistNote().then(()=>{
      requestAnimationFrame(()=>navigation.dispatch(data.action));
    },()=>Alert.alert(t.saveError,safety.retry)).finally(()=>{savingNote.current=false;});
  });
  const goHome = () => (router.canGoBack() ? router.back() : router.replace('/'));

  if (!find) {
    return (
      <View style={[styles.missing, { paddingTop: insets.top }]}>
        <Text style={[styles.missingText, { color: palette.muted }]}>{t.notFound}</Text>
        <PrimaryButton label={t.done} onPress={goHome} variant="secondary" />
      </View>
    );
  }

  const openJourney=async()=>{
    if(journeyBusy)return;
    setJourneyBusy(true);
    try{
      const owner=await currentUserId();
      if(!owner){Alert.alert(safety.noOwner);return;}
      const journeys=await myJourneys(false);
      if(await currentUserId()!==owner||journalGeneration()!==generation)throw Error('Expired journey');
      // A pre-upgrade link is usable only after the server confirms this account started it.
      const verified={...settings.journeyOwners};
      for(const j of journeys)if(j.started_by_me&&!j.chain.startsWith('sample-')&&
        settings.journeyFinds[j.chain]===find.id&&!verified[j.chain])verified[j.chain]=owner;
      if(Object.keys(verified).length!==Object.keys(settings.journeyOwners??{}).length){
        await mutateJournal('verify journeys',d=>({...d,settings:{...d.settings,
          journeyOwners:{...verified,...d.settings.journeyOwners}}}),generation);
      }
      const matches=linkedJourneys(find,owner,{...settings,journeyOwners:verified},journeys);
      const open=(chain:string)=>router.push({pathname:'/journey/[chain]',params:{chain}});
      if(!matches.length)Alert.alert(safety.noOwner,t.journeyNoMap,[
        {text:t.cancel,style:'cancel'},{text:t.journeyTitle,onPress:()=>router.push({pathname:'/letters',params:{tab:'journeys'}})}]);
      else if(matches.length===1)open(matches[0].chain);
      else Alert.alert(safety.journey,undefined,[
        ...matches.slice(0,2).map(j=>({text:formatDate(j.updated_at)+(j.came_home?' · '+t.cameHome:''),onPress:()=>open(j.chain)})),
        {text:t.journeyTitle,onPress:()=>router.push({pathname:'/letters',params:{tab:'journeys'}})}]);
    }catch{Alert.alert(t.mapError,undefined,[{text:t.cancel,style:'cancel'},{text:safety.retry,onPress:openJourney}]);}
    finally{setJourneyBusy(false);}
  };
  const fortune = fortuneFor(find);
  const hasLocation = find.latitude != null && find.longitude != null;

  // The photo as the share card draws it: styles.photo at full width.
  const photoView = { width, height: Math.min((width * 4) / 3, 520) };
  const frame =
    find.cloverBox && find.photoAspect
      ? projectToView(
          {
            x: find.cloverBox.x * find.photoAspect,
            y: find.cloverBox.y,
            width: find.cloverBox.width * find.photoAspect,
            height: find.cloverBox.height,
            confidence: 1,
          },
          find.photoAspect,
          1,
          photoView.width,
          photoView.height,
        )
      : undefined;
  const photo = (
    <>
      <Image source={{ uri: find.photoUri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} />
      {/* Where the AI saw the clover, on the photo as it is drawn ("cover"); shared images keep it too. */}
      {frame ? <CornerFrame rect={frame} /> : null}
    </>
  );
  // The hills cover the bottom of the photo on screen, so it slides up until the clover sits in the open part.
  const k = Math.min(width, 440) / 390;
  const sceneHeight = Math.round(402 * k);
  const cloverY = frame ? frame.top + frame.height / 2 : photoView.height / 2;
  const lift = Math.min(Math.max(cloverY - sceneHeight * 0.45, 0), Math.max(photoView.height - sceneHeight, 0));
  const { stage } = potStage(finds.length);
  const potAt = potSide(frame && { ...frame, top: frame.top - lift }, { width, height: sceneHeight, k }, stage);

  // Share the photo (with its watermark) with the message drawn under it, plus an invite line, so friends can find the app.
  const share = async (note: string) => {
    setSendOpen(false);
    try {
      await shareWithFriend(find.id,async()=>{
      setShareNote(note);
      // Let the share card re-render with the new note before it is captured.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const uri = await captureRef(shareRef, { format: 'jpg', quality: 0.92, result: 'tmpfile' });
      const message = [note, t.shareLink(SHARE_URL)].filter(Boolean).join('\n\n');
      await copyShareText(message);
      const result = await Share.open({
        url: uri.startsWith('file://') ? uri : `file://${uri}`,
        type: 'image/jpeg',
        message,
        failOnCancel: false,
      });
      return result.success===true && result.message!=='CANCELED' && !result.dismissedAction;
      },generation);
    } catch {
      Alert.alert(safety.sendUnknown);
    }
  };

  // The largest text on the screen, shrunk only until its longest word fits on a line.
  const fontSize = Math.min(fortune.length > 40 ? 26 : 30, (width - 48) / (wordEms(fortune) * Math.min(fontScale, 1.4)));

  const publish = async () => {
    setMapBusy(true);
    try {
      await shareFind(find);
    } catch (error) {
      Alert.alert(/rate_limit/.test(String((error as Error)?.message)) ? t.shareRateLimit : t.shareError);
    } finally {
      setMapBusy(false);
    }
  };

  const shareToMap = () => {
    if (settings.mapRules === MAP_RULES) return Alert.alert(t.rulesTitle,safety.publicOnce,[
      {text:t.cancel,style:'cancel'},{text:t.rulesAgree,onPress:publish}]);
    Alert.alert(t.rulesTitle, t.rulesBody+'\n'+safety.publicOnce, [
      { text: t.cancel, style: 'cancel' },
      {
        text: t.rulesAgree,
        onPress: async () => {
          await updateSettings({ mapRules: MAP_RULES });
          publish();
        },
      },
    ]);
  };

  const autoPin = async () => {
    if (!autoPinPending.current) return;
    autoPinPending.current = false;
    if (!settings.autoPublish || !find.locationConfirmed || settings.mapRules !== MAP_RULES || !canShare(find) || find.sharedId) return;
    setMapBusy(true);
    await shareFind(find,true).catch(() => Alert.alert(t.shareError));
    setMapBusy(false);
  };

  const closeCelebrate = (send: boolean) => {
    setCelebrate(false);
    autoPin();
    // iOS drops a modal presented while another one is still fading out.
    if (send) setTimeout(() => setSendOpen(true), 400);
  };

  const stopSharing = () => {
    Alert.alert(t.unshareConfirm, undefined, [
      { text: t.cancel, style: 'cancel' },
      {
        text: t.unshare,
        style: 'destructive',
        onPress: async () => {
          setMapBusy(true);
          await unshareFind(find).then(done=>Alert.alert(done?safety.synced:safety.pending),()=>Alert.alert(t.shareError,safety.noOwner));
          setMapBusy(false);
        },
      },
    ]);
  };

  const confirmDelete = () => {
    Alert.alert(t.deleteConfirmTitle, t.deleteConfirmBody, [
      { text: t.cancel, style: 'cancel' },
      {
        text: t.delete,
        style: 'destructive',
        onPress: async () => {
          try {
            if(generation!==journalGeneration())throw Error('Expired deletion');
            const done=await unshareFind(find,true);
            await deleteFind(find.id,generation);
            requestAnimationFrame(goHome);
            if(!done)Alert.alert(safety.pending);
          } catch {Alert.alert(t.saveError,safety.noOwner);}
        },
      },
    ]);
  };

  return (
    // Android 15+ is edge-to-edge, so adjustResize no longer shrinks the window: pad on both platforms.
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <ScrollView
        ref={scrollRef}
        style={[styles.flex, { backgroundColor: palette.surface }]}
        contentContainerStyle={styles.page}
        keyboardShouldPersistTaps="handled"
      >
        <View style={[styles.scene, { height: sceneHeight }]}>
          {/* Placed by the photo's own left and right, which Arabic would otherwise mirror. */}
          <View style={[StyleSheet.absoluteFill, styles.ltr]}>
            <View style={[styles.photo, styles.lifted, { top: -lift }]}>{photo}</View>
            <Svg style={styles.hill} width={width} height={84 * k} viewBox="0 318 390 84" preserveAspectRatio="none">
              <Path d="M0 392C90 340 190 378 250 358S350 328 390 342V402H0Z" fill={scene.mid} />
            </Svg>
            {potAt ? (
              <View style={[styles.pot, { bottom: POT_SPOT[potAt] * k, [potAt]: POT_SPOT.side * k }]}>
                <LuckPot stage={stage} size={POT_SPOT.size * k} />
              </View>
            ) : null}
            <Svg style={styles.hill} width={width} height={63 * k} viewBox="0 340 390 63" preserveAspectRatio="none">
              <Path d="M0 402Q195 314 390 402V403H0Z" fill={palette.surface} />
            </Svg>
          </View>
          <Pressable
            onPress={confirmDelete}
            accessibilityRole="button"
            accessibilityLabel={t.delete}
            style={({ pressed }) => [styles.round, { right: 14, top: insets.top + 8, backgroundColor: palette.surface }, pressed && styles.pressed]}
          >
            <Ionicons name="trash-outline" size={21} color={palette.text} />
          </Pressable>
        </View>

        <View style={[styles.content, { backgroundColor: palette.surface }]}>
          <View style={styles.fortune}>
            <Text style={[styles.lead, { color: palette.primary }]}>{fresh ? t.newFindTitle : t.fortuneLabel}</Text>
            <Words text={fortune} style={{ ...styles.fortuneText, color: palette.text, fontSize, lineHeight: fontSize * 1.3 }} center header />
            <Text style={[styles.meta, { color: palette.muted }]}>
              {[formatDate(find.createdAt), find.aiDetected ? t.aiFound : ''].filter(Boolean).join(' · ')}
            </Text>
          </View>

          <View style={styles.row}>
            <Ionicons name="location" size={22} color={hasLocation ? palette.primary : palette.muted} />
            <Text style={[styles.rowText, { color: hasLocation ? palette.text : palette.muted }]}>
              {find.place ??
                (hasLocation ? `${find.latitude!.toFixed(4)}, ${find.longitude!.toFixed(4)}` : t.noPlace)}
            </Text>
            {hasLocation ? (
              <Pressable
                onPress={() => Linking.openURL(mapUrl(find.latitude!, find.longitude!)).catch(() => Alert.alert(t.mapError))}
                accessibilityRole="link"
                style={styles.linkBtn}
              >
                <Text style={[styles.link, { color: palette.primary }]}>{t.openMap}</Text>
              </Pressable>
            ) : null}
          </View>

          {sharingAvailable && find.sharedId ? (
            <View style={styles.row}>
              {/* What the map shows: the clover close-up, never this photo. */}
              {find.cloverUri ? (
                <Image source={{ uri: find.cloverUri }} style={styles.cloverThumb} contentFit="cover" />
              ) : (
                <Ionicons name="earth" size={22} color={palette.primary} />
              )}
              <Text style={[styles.rowText, { color: palette.text }]}>{t.sharedOnMap}</Text>
              <Pressable onPress={stopSharing} disabled={mapBusy} accessibilityRole="button" style={styles.linkBtn}>
                <Text style={[styles.link, { color: palette.danger }]}>{t.unshare}</Text>
              </Pressable>
            </View>
          ) : null}

          <View style={[styles.row, styles.noteRow]} onLayout={(event) => { noteTop.current = event.nativeEvent.layout.y; }}>
            <Ionicons name="pencil" size={21} color={palette.primary} style={styles.noteIcon} />
            <TextInput
              value={note}
              onChangeText={setNote}
              onBlur={()=>void persistNote().catch(()=>{if(!savingNote.current)Alert.alert(t.saveError);})}
              // Once the keyboard is up, the note goes just under the top of what is left of the screen.
              onFocus={() => setTimeout(() => scrollRef.current?.scrollTo({ y: sceneHeight + noteTop.current - insets.top - 64, animated: true }), 300)}
              placeholder={t.notePlaceholder}
              placeholderTextColor={palette.muted}
              multiline
              maxLength={500}
              accessibilityLabel={t.noteLabel}
              style={[styles.note, { color: palette.text }]}
            />
          </View>

          {!find.privateOnly&&Object.values(settings.journeyFinds).includes(find.id)&&
            <PrimaryButton flat label={safety.journey} icon="map-outline" variant="secondary" loading={journeyBusy} onPress={openJourney}/>}
        </View>

        <Svg width={width} height={31 * k} viewBox="0 0 390 31" preserveAspectRatio="none">
          <Path d="M0 30Q195 -26 390 30V31H0Z" fill={scene.bar} />
        </Svg>
        <View style={[styles.actions, { backgroundColor: scene.bar, paddingBottom: insets.bottom + 16 }]}>
          {find.privateOnly ? (
            <Text style={[styles.hint, { color: palette.text }]}>{safety.privateNote}</Text>
          ) : (
            <PrimaryButton flat icon="paper-plane" label={t.share} onPress={() => setSendOpen(true)} />
          )}
          {!sharingAvailable || find.sharedId ? null : settings.saveLocation && canShare(find) ? (
            <Pressable
              onPress={shareToMap}
              disabled={mapBusy}
              accessibilityRole="button"
              accessibilityState={{ disabled: mapBusy, busy: mapBusy }}
              accessibilityLabel={t.shareToMap}
              style={({ pressed }) => [styles.pin, pressed && styles.pressed]}
            >
              {mapBusy ? (
                <ActivityIndicator color={scene.tabOn} />
              ) : (
                <>
                  <Ionicons name="earth" size={19} color={scene.tabOn} />
                  <Text style={[styles.pinText, { color: scene.tabOn }]}>{t.shareToMap}</Text>
                </>
              )}
            </Pressable>
          ) : (
            <Text style={[styles.hint, { color: scene.tabOff }]}>
              {find.aiDetected ? t.shareNeedsLocation : t.shareNeedsAi}
            </Text>
          )}
        </View>
      </ScrollView>

      {/* Off-screen card the friend share captures: KakaoTalk and others drop a share's text, so the message rides in the image. */}
      <View
        ref={shareRef}
        collapsable={false}
        pointerEvents="none"
        style={[styles.shareCard, { width: photoView.width, backgroundColor: palette.surface }]}
      >
        <View style={styles.photo}>
          {photo}
          <Image source={require('@/assets/logo.png')} style={styles.watermark} contentFit="contain" accessible={false} />
        </View>
        {shareNote ? <Text style={[styles.shareNote, { color: palette.text }]}>{shareNote}</Text> : null}
        <View style={styles.stores}>
          {(
            [
              ['logo-apple', 'App Store'],
              ['logo-google-playstore', 'Google Play'],
            ] as const
          ).map(([icon, label]) => (
            <View key={label} style={[styles.store, { backgroundColor: palette.text }]}>
              <Ionicons name={icon} size={17} color={palette.surface} />
              <Text style={[styles.storeText, { color: palette.surface }]}>{label}</Text>
            </View>
          ))}
        </View>
      </View>

      <Pressable
        onPress={() => {
          goHome();
        }}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={t.close}
        style={[styles.round, { left: 14, top: insets.top + 8, backgroundColor: palette.surface }]}
      >
        <Ionicons name={CHEVRON_BACK} size={25} color={palette.text} />
      </Pressable>
      {/* A fresh find gets one more pop of clovers on arrival. */}
      <LuckBurst trigger={fresh&&!find.privateOnly ? 1 : 0} />
      <FoundPopup
        visible={celebrate&&!find.privateOnly}
        find={find}
        fortune={fortune}
        onClose={() => closeCelebrate(false)}
        onSend={() => closeCelebrate(true)}
      />
      <SendLuckSheet
        photoUri={find.photoUri}
        fortune={fortune}
        // Finds sent to a stranger before luckSent existed are known by the journeys they started.
        sent={find.luckSent || Object.values(settings.journeyFinds).includes(find.id)}
        findId={find.id} generation={generation}
        visible={sendOpen&&!find.privateOnly}
        onClose={() => setSendOpen(false)}
        onSend={share}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20, padding: 24 },
  missingText: { fontFamily: FONT.body, fontSize: 16 },
  photo: { width: '100%', aspectRatio: 3 / 4, maxHeight: 520, backgroundColor: '#000' },
  watermark: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    width: '15%',
    aspectRatio: 366 / 290,
    opacity: 0.55,
  },
  shareCard: { position: 'absolute', left: -10000, top: 0, paddingBottom: 20 },
  shareNote: { fontFamily: FONT.cute, fontSize: 18, lineHeight: 27, paddingHorizontal: 20, paddingTop: 18 },  stores: { flexDirection: 'row', justifyContent: 'center', gap: 10, paddingTop: 16 },
  store: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 },
  storeText: { fontFamily: FONT.medium, fontSize: 14 },
  page: { flexGrow: 1 },
  scene: { overflow: 'hidden' },
  ltr: { direction: 'ltr' },
  lifted: { position: 'absolute', left: 0 },
  hill: { position: 'absolute', left: 0, bottom: 0 },
  pot: { position: 'absolute' },
  round: {
    position: 'absolute',
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
  // Overlaps the hill by a pixel: on odd widths a hairline showed between them.
  content: { flexGrow: 1, marginTop: -1, paddingHorizontal: 28, paddingBottom: 16 },
  fortune: { gap: 4, marginHorizontal: -4, marginBottom: 16 },
  lead: { fontFamily: FONT.medium, fontSize: 16, lineHeight: 23, textAlign: 'center' },
  fortuneText: { fontFamily: FONT.cute, fontSize: 30 },
  meta: { fontFamily: FONT.medium, fontSize: 15, lineHeight: 22, textAlign: 'center', marginTop: 6 },
  row: { flexDirection: 'row', alignItems: 'center', columnGap: 12, minHeight: 52 },
  rowText: { flex: 1, fontFamily: FONT.medium, fontSize: 16, lineHeight: 23 },
  linkBtn: { minHeight: 44, maxWidth: '45%', justifyContent: 'center' },
  link: { fontSize: 15, fontFamily: FONT.cute, textAlign: 'right' },
  cloverThumb: { width: 40, height: 40, borderRadius: 14 },
  noteRow: { alignItems: 'flex-start' },
  noteIcon: { marginTop: 10 },
  note: { flex: 1, minHeight: 60, paddingHorizontal: 0, paddingVertical: 8, fontFamily: FONT.medium, fontSize: 16, lineHeight: 25, textAlignVertical: 'top' },
  actions: { marginTop: -1, paddingHorizontal: 24, gap: 4 },
  pin: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  pinText: { flexShrink: 1, fontFamily: FONT.cute, fontSize: 16, textAlign: 'center' },
  hint: { fontFamily: FONT.medium, fontSize: 14, lineHeight: 20, textAlign: 'center', paddingVertical: 10 },
});
