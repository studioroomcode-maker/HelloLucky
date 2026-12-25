import { DETECTOR } from '../../config/detector';
import {
  advanceDetectionTracker,
  createDetectionTrackerState,
  createEmptyDetectionTrackerSnapshot,
  type CloverDetectionBox,
  type DetectionTrack,
  type DetectionTrackerSnapshot,
  type DetectionTrackerState,
  type DetectionView,
} from '../detectionTracker';
import { decodeYolo, type YoloDecodeConfig } from './yoloDecode';

const EXTRA_TRACK_LIMIT = 3;
const EXTRA_TRACKER = { ...DETECTOR.tracker, maxTracks: EXTRA_TRACK_LIMIT };
const EXTRA_ID_PREFIX = 'extra-';

export function decodeLiveDetections(output: Float32Array, config: YoloDecodeConfig) {
  'worklet';
  // Greedy NMS keeps the same first five boxes when allowed to continue to eight.
  const ranked = decodeYolo(output, { ...config, maxBoxes: config.maxBoxes + EXTRA_TRACK_LIMIT });
  return {
    primary: ranked.slice(0, config.maxBoxes),
    extra: ranked.slice(config.maxBoxes).filter(
      (box) => box.confidence >= 0.35 && Math.max(box.width, box.height) <= config.inputSize * 0.12,
    ),
  };
}

type LiveDetectionState = { primary: DetectionTrackerState; extra: DetectionTrackerState };

type LiveDetectionSnapshot = {
  state: LiveDetectionState;
  primary: DetectionTrackerSnapshot;
  shown: DetectionTrack[];
};

export function createEmptyLiveDetectionSnapshot(): LiveDetectionSnapshot {
  const primary = createEmptyDetectionTrackerSnapshot();
  return { state: { primary: primary.state, extra: createDetectionTrackerState() }, primary, shown: [] };
}

function prefixExtraId(track: DetectionTrack): DetectionTrack {
  return track.id.startsWith(EXTRA_ID_PREFIX) ? track : { ...track, id: `${EXTRA_ID_PREFIX}${track.id}` };
}

function overlapsPrimary(a: CloverDetectionBox, b: CloverDetectionBox) {
  const width = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
  const height = Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2);
  if (width <= 0 || height <= 0) return false;
  const intersection = width * height;
  const union = a.width * a.height + b.width * b.height - intersection;
  return intersection / union >= DETECTOR.tracker.iouThreshold;
}

export function advanceLiveDetectionTracker(
  state: LiveDetectionState,
  primaryBoxes: CloverDetectionBox[],
  extraBoxes: CloverDetectionBox[],
  primaryIds?: string[],
  view?: DetectionView,
): LiveDetectionSnapshot {
  const primary = advanceDetectionTracker(state.primary, primaryBoxes, DETECTOR.tracker, primaryIds, view);
  const extra = advanceDetectionTracker(state.extra, extraBoxes, EXTRA_TRACKER, undefined, view);
  const visiblePrimary = primary.tracks.filter(
    (track) => track.isStable || (track.streak >= DETECTOR.hint.minStreak && track.confidence >= DETECTOR.hint.minConfidence),
  );
  const visibleExtra = primary.stableTracks.length > 0
    ? extra.stableTracks.filter((track) => !visiblePrimary.some((other) => overlapsPrimary(track, other))).map(prefixExtraId)
    : [];
  return {
    state: { primary: primary.state, extra: { ...extra.state, tracks: extra.state.tracks.map(prefixExtraId) } },
    primary,
    shown: [...visiblePrimary, ...visibleExtra],
  };
}
