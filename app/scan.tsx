import { safety } from '@/src/i18n/safety';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  GestureResponderEvent,
  LayoutChangeEvent,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Camera, useCameraDevice, useCameraFormat, useCameraPermission } from 'react-native-vision-camera';
import { useKeepAwake } from 'expo-keep-awake';
import { Gyroscope } from 'expo-sensors';
import { useSharedValue } from 'react-native-reanimated';

import { CameraColors, FONT } from '@/constants/theme';
import { liveZoomBuildMark, liveZoomExperiment, pairExperiment } from '@/src/config/experiments';
import { t } from '@/src/i18n';
import { VIEW_DURATION_MS, ViewSequence, type ViewAnchor } from '@/src/services/detector/bestView';
import { focalLength, integrate, motionAt, type MotionSample } from '@/src/services/detector/cameraMotion';
import { advanceDetectionAlerts, initialDetectionAlertState } from '@/src/services/detector/detectionAlerts';
import { projectToView, scanGuide } from '@/src/services/detector/frameMapping';
import { takePhotoPair } from '@/src/services/detector/pairCapture';
import { advanceLiveDetectionTracker, createEmptyLiveDetectionSnapshot } from '@/src/services/detector/liveDetections';
import { runStillInference } from '@/src/services/detector/inferenceRuntime';
import { checkScan, type PhotoScope } from '@/src/services/detector/scanLifecycle';
import { cameraPhotoHandoffs, temporaryPhotos } from '@/src/services/detector/scanPhotos';
import { chooseShutterPhoto } from '@/src/services/detector/shutter';
import { useCloverFrameProcessor, type FrameDetections, type PreviewImage } from '@/src/services/detector/useCloverFrameProcessor';
import { findInPhoto, recheckVideoFrame } from '@/src/services/detector/wideScan';
import { saveCapture } from '@/src/services/capture';
import { PrimaryButton } from '@/src/ui/PrimaryButton';
import { LuckBurst } from '@/src/ui/LuckBurst';
import { TrackBox } from '@/src/ui/TrackBox';

// The OS takes the camera away when the app is hidden or another app grabs it; just reopen it.
const TRANSIENT_CAMERA_ERRORS = new Set(['system/camera-is-restricted', 'device/camera-already-in-use', 'system/max-cameras-in-use']);

function useAppActive() {
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setActive(next === 'active'));
    return () => sub.remove();
  }, []);
  return active;
}

export default function Scan() {
  const { hasPermission, requestPermission } = useCameraPermission();
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    // The user tapped "find", so asking right away is the expected next step.
    if (!hasPermission) requestPermission().then((granted) => setBlocked(!granted));
  }, [hasPermission, requestPermission]);

  if (!hasPermission) {
    return (
      <PermissionGate
        blocked={blocked}
        onPress={async () => {
          if (blocked) {
            Linking.openSettings();
          } else {
            setBlocked(!(await requestPermission()));
          }
        }}
      />
    );
  }
  return <Scanner />;
}

// Expo Router mounts this for errors thrown while rendering the scan route (no boundary = the app aborts in release).
export function ErrorBoundary({ retry }: { error: Error; retry: () => Promise<void> }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.gate, { paddingTop: insets.top, paddingBottom: insets.bottom + 24 }]}>
      <View style={styles.gateBody}>
        <Text style={styles.gateTitle}>{t.cameraError}</Text>
        <Text style={styles.gateText}>{safety.error}</Text>
      </View>
      <PrimaryButton label={t.cameraPermissionButton} onPress={() => void retry()} />
    </View>
  );
}

function PermissionGate({ blocked, onPress }: { blocked: boolean; onPress: () => void }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.gate, { paddingTop: insets.top, paddingBottom: insets.bottom + 24 }]}>
      <CloseButton onPress={() => router.back()} />
      <View style={styles.gateBody}>
        <Ionicons name="camera-outline" size={64} color="#fff" />
        <Text style={styles.gateTitle}>{t.cameraPermissionTitle}</Text>
        <Text style={styles.gateText}>{t.cameraPermissionBody}</Text>
      </View>
      <PrimaryButton label={blocked ? t.openSettings : t.cameraPermissionButton} onPress={onPress} />
    </View>
  );
}

function CloseButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} hitSlop={12} accessibilityRole="button" accessibilityLabel={t.close} style={styles.roundBtn}>
      <Ionicons name="close" size={26} color="#fff" />
    </Pressable>
  );
}

function Scanner() {
  // Sweeping a clover patch takes minutes without touching the screen; don't let it dim or lock.
  useKeepAwake();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const isFocused = useIsFocused();
  const appActive = useAppActive();
  const device = useCameraDevice('back');
  // Preview, frames and photos all use the sensor's 4:3. On Android a 16:9 analysis size made a Galaxy S25 squeeze
  // the 4:3 view (clovers 25% thinner, boxes off), so frames follow the photo's aspect (patches/react-native-vision-camera)
  // at 1920×1440; iOS has native 4:3 video formats. Video recording stays off, so the preview follows the photo too.
  const format = useCameraFormat(device, [
    { photoAspectRatio: 4 / 3 },
    { photoResolution: { width: 4032, height: 3024 } },
    { videoAspectRatio: 4 / 3 },
    { videoResolution: { width: 1920, height: 1440 } },
  ]);
  const camera = useRef<Camera>(null);
  const tracker = useRef(createEmptyLiveDetectionSnapshot().state);
  const detectionAlerts = useRef(initialDetectionAlertState);
  const [burst, setBurst] = useState(0);

  const [torch, setTorch] = useState(false);
  const [cameraKey, setCameraKey] = useState(0);
  // Set when the device has no usable 4:3 format (see patches/react-native-vision-camera, iPhone 17 Bayer-only formats).
  const [defaultFormat, setDefaultFormat] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [saving, setSaving] = useState(false);
  const [pairing, setPairing] = useState(false);
  const cameraJob = useRef<AbortController | null>(null);
  const sequence = useRef<ViewSequence<PreviewImage> | null>(null);
  const latest = useRef<ViewAnchor | undefined>(undefined);
  const [zoomCheck, setZoomCheck] = useState(liveZoomExperiment);
  const zoomChecking = useRef(liveZoomExperiment);
  const focused = useRef(false);
  const [shutterStatus, setShutterStatus] = useState('');
  const taking = useRef(false);
  const [view, setView] = useState({ width: 0, height: 0 });
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [tracking, setTracking] = useState(createEmptyLiveDetectionSnapshot);

  // Gyro follow: boxes ride along with the scene between detector frames (see cameraMotion.ts).
  const motion = useSharedValue({ x: 0, y: 0 });
  const history = useRef<MotionSample[]>([{ t: Date.now(), x: 0, y: 0 }]);
  const focal = useRef(0);
  const [anchor, setAnchor] = useState({ x: 0, y: 0 });

  const onDetections = useCallback((result: FrameDetections) => {
    // A zoom frame finishing after the switch was turned off would leave a track no later frame can expire.
    if (result.view === 'zoom' && !zoomChecking.current) return;
    const ids: string[] = [];
    const next = advanceLiveDetectionTracker(tracker.current, result.boxes, result.extraBoxes, ids, liveZoomExperiment ? result.view : undefined);
    tracker.current = next.state;
    const { at, rotation, imageWidth: width, imageHeight: height, details, image } = result;
    // The shutter's recheck compares whole views, so a zoom frame leaves its reference alone.
    if (result.view === 'wide') {
      const target = next.primary.stableTracks[0] ?? next.primary.candidateTracks.find((track) => next.shown.includes(track))
        ?? (next.primary.tracks.length === 1 ? next.primary.tracks[0] : undefined);
      // -1 also when the target was only seen by the zoom and is being held through this frame.
      const index = target ? ids.indexOf(target.id) : -1;
      const detail = details[index];
      latest.current = target && detail
        ? { id: target.id, box: result.boxes[index], detail, at, rotation, width, height }
        : undefined;
    }
    if (image) {
      sequence.current?.observe({ id: result.id, at, rotation, details, image }, result.boxes, ids, next.primary.tracks, width, height);
    }
    const alert = advanceDetectionAlerts(detectionAlerts.current, next.primary);
    detectionAlerts.current = alert.state;
    if (alert.shouldAlert) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setBurst((n) => n + 1);
    }
    setFrame({ width: result.imageWidth, height: result.imageHeight });
    // The boxes describe a frame captured ~100 ms ago (inference + pipeline); pin them to the motion at that moment.
    setAnchor(motionAt(history.current, Date.now() - 100));
    setTracking(next);
  }, []);

  const { frameProcessor, modelState, retryModel, paused, watchFrom, waitForLastFrame } =
    useCloverFrameProcessor(onDetections, isFocused && appActive, cameraKey, zoomCheck);
  useEffect(() => {
    focused.current = isFocused;
    return () => { focused.current = false; };
  }, [isFocused]);
  useEffect(() => {
    if (!isFocused || !appActive) return;
    const job = new AbortController();
    cameraJob.current = job;
    if (!taking.current) paused.value = false;
    return () => {
      job.abort();
      watchFrom.value = 0;
      sequence.current = null;
      latest.current = undefined;
    };
  }, [isFocused, appActive, cameraKey, paused, watchFrom]);

  const zoomPresets = useMemo(() => {
    if (!device) return [];
    const base = Math.max(1, device.neutralZoom);
    return [1, 2, 3]
      .map((factor) => Math.min(base * factor, device.maxZoom))
      .filter((value, index, all) => all.indexOf(value) === index)
      .map((value, index) => ({ label: `${index + 1}x`, value }));
  }, [device]);

  useEffect(() => {
    if (device) setZoom(Math.max(1, device.neutralZoom));
  }, [device]);

  focal.current = focalLength(view.height, format?.fieldOfView ?? 70, zoom / Math.max(1, device?.neutralZoom ?? 1));
  useEffect(() => {
    if (!isFocused || !appActive) return;
    Gyroscope.setUpdateInterval(16);
    const sub = Gyroscope.addListener((rate) => {
      const prev = history.current[history.current.length - 1];
      const next = integrate(prev, rate, Date.now(), focal.current);
      history.current.push(next);
      if (history.current.length > 90) history.current.shift();
      motion.value = { x: next.x, y: next.y };
    });
    return () => sub.remove();
  }, [isFocused, appActive, motion]);

  const { primary, shown } = tracking;
  const locked = primary.stableTracks.length > 0;
  const status = cameraError
    ? t.cameraError
    : modelState === 'loading'
      ? t.scanLoadingModel
      : modelState === 'error'
        ? t.scanModelError
        : locked
          ? t.scanLocked
          : shown.length > 0
            ? t.scanCandidate
            : t.scanIdle;

  const bounds=scanGuide(frame.width,frame.height,view.width,view.height);
  const overlay =
    frame.width && view.width
      ? shown.map((track) => ({
          track,
          // Supplemental tracks are hints. Only primary locks drive the shutter.
          confirmed: primary.stableTracks.includes(track),
          rect: (({ left, top, width, height }) => ({ left: left - anchor.x, top: top - anchor.y, width, height }))(
            projectToView(track, frame.width, frame.height, view.width, view.height),
          ),
        }))
      : [];

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setView({ width, height });
  };

  const onTapToFocus = (event: GestureResponderEvent) => {
    if (!device?.supportsFocus || saving) return;
    camera.current?.focus({ x: event.nativeEvent.locationX, y: event.nativeEvent.locationY }).catch(() => {});
  };

  const toggleZoomCheck = () => {
    zoomChecking.current = !zoomCheck;
    setZoomCheck(!zoomCheck);
    const empty = createEmptyLiveDetectionSnapshot();
    tracker.current = empty.state;
    detectionAlerts.current = initialDetectionAlertState;
    latest.current = undefined;
    setTracking(empty);
  };

  const openWide = (files: PhotoScope, path: string, other?: string, compare = false) => {
    const handoff = cameraPhotoHandoffs.offer({ path, other }, files);
    try {
      router.push({ pathname: '/wide', params: { path, other: other ?? '', compare: compare ? '1' : '', capture: handoff.id } });
    } catch (error) {
      handoff.cancel();
      throw error;
    }
  };

  const captureWide = async (compare = false) => {
    const cam = camera.current;
    const signal = cameraJob.current?.signal;
    if (!cam || !signal || signal.aborted || taking.current) return;
    taking.current = true;
    const files = temporaryPhotos();
    let leaving = false;
    setSaving(true);
    setPairing(compare);
    paused.value = true;
    if (!compare) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const shutter = async () => {
      const photo = await cam.takePhoto({ flash: 'off', enableShutterSound: false });
      return { path: files.own(photo.path) };
    };
    try {
      const pair = compare ? await takePhotoPair(shutter, signal, () => {}) : await shutter();
      if (!pair || signal.aborted) return;
      openWide(files, pair.path, 'other' in pair && typeof pair.other==='string' ? pair.other : undefined, compare);
      leaving = true;
    } catch {
      if (!signal.aborted) Alert.alert(t.cameraError);
      console.warn('scan failed');
    } finally {
      files.release();
      taking.current = false;
      if (!leaving) paused.value = false;
      setPairing(false);
      setSaving(false);
    }
  };

  const capture = async () => {
    const cam = camera.current;
    const signal = cameraJob.current?.signal;
    if (!cam || !signal || signal.aborted || taking.current) return;
    taking.current = true;
    const files = temporaryPhotos();
    setSaving(true);
    setShutterStatus(t.saving);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    let original: string | undefined;
    let writing=false;
    const offer=async(failed:boolean)=>{
      if(!original||signal.aborted||!focused.current)return;
      const choice=await new Promise<'cancel'|'private'|'inspect'>(resolve=>{
        const cancel=()=>resolve('cancel');
        signal.addEventListener('abort',cancel,{once:true});
        const choose=(value:'cancel'|'private'|'inspect')=>{signal.removeEventListener('abort',cancel);resolve(value);};
        Alert.alert(failed?t.wideError:t.wideNone,safety.privateNote,[
          {text:t.cancel,style:'cancel',onPress:()=>choose('cancel')},
          {text:failed?safety.restartAI:t.wideButton,onPress:()=>choose('inspect')},
          {text:safety.privateSave,onPress:()=>choose('private')},
        ],{cancelable:true,onDismiss:()=>choose('cancel')});
      });
      if(signal.aborted||!focused.current)return;
      if(choice==='inspect'){
        if(failed)retryModel();
        openWide(files, original);
      } else if(choice==='private'){
        writing=true;
        try {
          const id=await saveCapture(original,false);
          if(focused.current)router.replace({pathname:'/find/[id]',params:{id}});
        } catch {if(focused.current)Alert.alert(t.saveError);}
      }
    };
    let leaving = false;
    try {
      const reference = latest.current;
      const best = frame.width ? primary.stableTracks[0] : undefined;
      // Expose immediately, before asking the user to change the angle.
      const path = files.own((await cam.takePhoto({ flash: 'off', enableShutterSound: false })).path);
      original = path;
      if (signal.aborted) return;
      if(modelState==='error'){await offer(true);return;}
      const live = best && {
        x: best.x / frame.width,
        y: best.y / frame.height,
        width: best.width / frame.width,
        height: best.height / frame.height,
      };
      if (modelState === 'ready' && reference && (!best || best.id === reference.id) && Date.now() - reference.at <= 600) {
        const start = Date.now();
        sequence.current = new ViewSequence(start, reference);
        setShutterStatus(t.scanTracking);
        watchFrom.value = start;
        await new Promise<void>((resolve) => setTimeout(resolve, VIEW_DURATION_MS));
        if (signal.aborted) return;
      }
      paused.value = true;
      setShutterStatus(t.saving);
      const chosen = await runStillInference(signal, async (active) => {
        const release = files.retain();
        try {
          const delivered = await waitForLastFrame(active);
          checkScan(active);
          watchFrom.value = 0;
          const selected = delivered ? sequence.current?.finish() : undefined;
          sequence.current = null;
          return await chooseShutterPhoto({
            signal: active, original: path, live, selected,
            checkPhoto: (source, box) => findInPhoto(source, box, undefined, active),
            exportView: async ({ image, rotation }) => {
              checkScan(active);
              setShutterStatus(t.scanRechecking);
              const raw = image.unbox();
              const upright = rotation ? await raw.rotateAsync(rotation, false) : raw;
              checkScan(active);
              return files.own(await upright.saveToTemporaryFileAsync('jpg', 95));
            },
            recheck: (source, box) => recheckVideoFrame(source, box, active),
            discard: () => {},
          });
        } finally {
          release();
        }
      });
      if (!focused.current || signal.aborted) return;
      if (!chosen) {
        await offer(false);
        return;
      }
      writing = true;
      const id = await saveCapture(chosen.path, true, chosen.box);
      // A location permission sheet can briefly make the app inactive during an authorized save.
      if (!focused.current) return;
      router.replace({ pathname: '/find/[id]', params: { id, fresh: '1' } });
      leaving = true;
    } catch {
      if (!signal.aborted) {
        if(!original)Alert.alert(t.cameraError);
        else if(writing)Alert.alert(t.saveError);
        else await offer(true);
      }
    } finally {
      taking.current=false;
      files.release();
      watchFrom.value = 0;
      sequence.current = null;
      if (!leaving) {
        paused.value = false;
        setShutterStatus('');
        setSaving(false);
      }
    }
  };

  if (!device) {
    return (
      <View style={[styles.gate, { paddingTop: insets.top }]}>
        <CloseButton onPress={() => router.back()} />
        <View style={styles.gateBody}>
          <Text style={styles.gateTitle}>{t.noCamera}</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {/* The whole 4:3 frame, uncropped like a camera app: sharper (the preview stream is ~1440×1080) and exactly
          what the AI analyzes and the photo keeps. The controls sit on the dark margins. */}
      {/* A real native view (not flattened): on iOS the camera preview otherwise lost this box's offset and sat at the top. */}
      <View style={styles.viewfinder} onLayout={onLayout} collapsable={false}>
        <Camera
          key={cameraKey}
          ref={camera}
          style={StyleSheet.absoluteFill}
          device={device}
          format={defaultFormat ? undefined : format}
          isActive={isFocused && appActive}
          photo
          video={false}
          zoom={zoom}
          torch={torch && device.hasTorch ? 'on' : 'off'}
          resizeMode="cover"
          // Photos follow the portrait preview, not how the phone happens to be tilted (flat over a patch).
          outputOrientation="preview"
          androidPreviewViewType="texture-view"
          photoQualityBalance="balanced"
          frameProcessor={frameProcessor}
          onError={(error) => {

            if ((error.code === 'format/invalid-format' || error.code === 'device/pixel-format-not-supported') && !defaultFormat) {
              setDefaultFormat(true);
              setCameraKey((k) => k + 1);
              return;
            }
            if (TRANSIENT_CAMERA_ERRORS.has(error.code)) {
              setTimeout(() => setCameraKey((k) => k + 1), 1000);
              return;
            }
            setCameraError(t.cameraError);
          }}
        />

        <Pressable style={StyleSheet.absoluteFill} onPress={onTapToFocus} accessible={false} />

        <View pointerEvents="none" style={styles.overlay}>
          {bounds&&modelState==='ready'&&!saving&&(
            <View style={[bounds,{position:'absolute'}]} accessible={false}>
              {([0,1,2,3] as const).map(i=>(
                <View key={i} style={[{position:'absolute',width:26,height:26,borderColor:'rgba(255,255,255,0.9)'},
                  i%2?{right:0,borderRightWidth:2}:{left:0,borderLeftWidth:2},
                  i<2?{top:0,borderTopWidth:2}:{bottom:0,borderBottomWidth:2}]}/>
              ))}
            </View>
          )}
          {overlay.map(({ track, rect, confirmed }) => (
            <TrackBox
              key={track.id}
              rect={rect}
              motion={motion}
              stable={confirmed}
              label={confirmed ? `${Math.round(track.confidence * 100)}%` : '?'}
            />
          ))}
        </View>
      </View>
      <LuckBurst trigger={burst} />

      <View style={[styles.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <CloseButton onPress={() => router.back()} />
        <View style={[styles.status, locked && styles.statusLocked]} accessibilityLiveRegion="polite">
          {modelState === 'loading' ? <ActivityIndicator size="small" color="#fff" /> : null}
          <Text style={[styles.statusText, locked && styles.statusTextLocked]}>{pairing ? t.pairMove : shutterStatus || status}</Text>
        </View>
        <Pressable
          onPress={() => setTorch((value) => !value)}
          disabled={!device.hasTorch || saving}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={torch ? t.torchOff : t.torchOn}
          style={[styles.roundBtn, !device.hasTorch && styles.disabled, torch && styles.roundBtnActive]}
        >
          <Ionicons name={torch ? 'flash' : 'flash-outline'} size={22} color={torch ? '#10210F' : '#fff'} />
        </Pressable>
      </View>

      <View style={[styles.bottom, { paddingBottom: insets.bottom + 24 }]} pointerEvents="box-none">
        {modelState==='error'&&!saving?<PrimaryButton label={safety.restartAI} onPress={retryModel}/>:null}
        <Text style={styles.tip}>{modelState==='error'?safety.privateSave:!shown.length?safety.center+' · '+t.scanTip:t.scanTip}</Text>
        {zoomPresets.length > 1 ? (
          <View style={styles.zoomRow}>
            {zoomPresets.map((preset) => {
              const selected = Math.abs(zoom - preset.value) < 0.05;
              return (
                <Pressable
                  key={preset.label}
                  disabled={saving}
                  onPress={() => setZoom(preset.value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={[styles.zoomChip, selected && styles.zoomChipSelected]}
                >
                  <Text style={[styles.zoomText, selected && styles.zoomTextSelected]}>{preset.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {liveZoomExperiment ? (
          <View style={styles.zoomRow} testID={liveZoomBuildMark}>
            <Pressable
              disabled={saving}
              onPress={toggleZoomCheck}
              accessibilityRole="switch"
              accessibilityState={{ checked: zoomCheck, disabled: saving }}
              style={[styles.zoomChip, { paddingHorizontal: 12 }, zoomCheck && styles.zoomChipSelected]}
            >
              <Text style={[styles.zoomText, zoomCheck && styles.zoomTextSelected]}>{zoomCheck ? '확대 검사 켬' : '확대 검사 끔'}</Text>
            </Pressable>
          </View>
        ) : null}
        <View style={styles.shutterRow}>
          {pairExperiment ? (
            <Pressable
              onPress={() => Alert.alert(t.pairButton + ' β', t.pairGuide, [
                { text: t.cancel, style: 'cancel' },
                { text: t.pairButton, onPress: () => void captureWide(true) },
              ])}
              disabled={saving || modelState !== 'ready'}
              accessibilityRole="button"
              accessibilityLabel={t.pairButton}
              style={({ pressed }) => [styles.side, (pressed || saving || modelState !== 'ready') && styles.disabled]}
            >
              <View style={styles.wideIcon}>
                <Ionicons name="images-outline" size={24} color="#fff" />
              </View>
              <Text style={styles.wideText}>{t.pairButton}</Text>
            </Pressable>
          ) : <View style={styles.side} />}
          <Pressable
            onPress={capture}
            disabled={saving}
            accessibilityRole="button"
            accessibilityLabel={t.shutter}
            style={({ pressed }) => [styles.shutter, locked && styles.shutterLocked, pressed && styles.shutterPressed]}
          >
            {saving ? <ActivityIndicator color="#10210F" /> : <View style={[styles.shutterInner, locked && styles.shutterInnerLocked]} />}
          </Pressable>
          <Pressable
            onPress={() => captureWide()}
            disabled={saving || modelState !== 'ready'}
            accessibilityRole="button"
            accessibilityLabel={t.wideButton}
            style={({ pressed }) => [styles.side, { opacity: pressed ? 0.6 : 1 }]}
          >
            <View style={styles.wideIcon}>
              <Ionicons name="grid-outline" size={24} color="#fff" />
            </View>
            <Text style={styles.wideText}>
              {t.wideButton}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000', justifyContent: 'center' },
  viewfinder: { width: '100%', aspectRatio: 3 / 4, overflow: 'hidden' },
  // Camera coordinates: Arabic must not mirror them.
  overlay: { ...StyleSheet.absoluteFillObject, direction: 'ltr' },
  gate: { flex: 1, backgroundColor: '#0D130F', paddingHorizontal: 24 },
  gateBody: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
  gateTitle: { color: '#fff', fontSize: 22, fontFamily: FONT.cute, textAlign: 'center' },
  gateText: { fontFamily: FONT.body, color: 'rgba(255,255,255,0.8)', fontSize: 16, lineHeight: 24, textAlign: 'center' },
  roundBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: CameraColors.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundBtnActive: { backgroundColor: CameraColors.lock },
  disabled: { opacity: 0.4 },
  top: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'flex-start', paddingHorizontal: 16, gap: 10 },
  status: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: CameraColors.scrim,
  },
  statusLocked: { backgroundColor: CameraColors.lock },
  statusText: { color: '#fff', fontSize: 15, fontFamily: FONT.cute, textAlign: 'center', flexShrink: 1 },
  statusTextLocked: { color: '#10210F' },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', gap: 16 },
  tip: {
    fontFamily: FONT.body,
    color: '#fff',
    fontSize: 15,
    backgroundColor: CameraColors.scrim,
    paddingVertical: 5,
    borderRadius: 10,
    textAlign: 'center',
    paddingHorizontal: 24,
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 4,
  },
  zoomRow: { flexDirection: 'row', gap: 8, backgroundColor: CameraColors.scrim, borderRadius: 22, padding: 4 },
  zoomChip: { minWidth: 44, minHeight: 44, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  zoomChipSelected: { backgroundColor: 'rgba(255,255,255,0.9)' },
  zoomText: { color: '#fff', fontSize: 14, fontFamily: FONT.cute },
  zoomTextSelected: { color: '#10210F' },
  shutter: { width: 80, height: 80, borderRadius: 40, borderWidth: 4, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  shutterLocked: { borderColor: CameraColors.lock },
  shutterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 24 },
  side: { width: 76, alignItems: 'center', gap: 4 },
  wideIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: CameraColors.scrim,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wideText: {
    fontFamily: FONT.medium,
    color: '#fff',
    fontSize: 14,
    textAlign: 'center',
    textShadowColor: 'rgba(0,0,0,0.6)',
    textShadowRadius: 4,
  },
  shutterPressed: { transform: [{ scale: 0.94 }] },
  shutterInner: { width: 62, height: 62, borderRadius: 31, backgroundColor: '#fff' },
  shutterInnerLocked: { backgroundColor: CameraColors.lock },
});
