/**
 * On-device four-leaf detector: VisionCamera frame → resize (square center crop,
 * float32 RGB) → TFLite YOLOv8 → decode + NMS → boxes in upright frame pixels.
 * No frame ever leaves the device.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { runAtTargetFps, useFrameProcessor } from 'react-native-vision-camera';
import { useRunOnJS, useSharedValue, Worklets } from 'react-native-worklets-core';
import { NitroModules, type BoxedHybridObject } from 'react-native-nitro-modules';
import { Images, type Image } from 'react-native-nitro-image';
import type { TensorflowModel } from 'react-native-fast-tflite';
import { useResizePlugin } from 'vision-camera-resize-plugin';

import { DETECTOR } from '../../config/detector';
import type { CloverDetectionBox } from '../detectionTracker';
import { inspectLeaves, VIEW_DURATION_MS, type LeafDetail, type ViewAnchor } from './bestView';
import { modelBoxToUpright, uprightRotation, uprightSize } from './frameMapping';
import { decodeLiveDetections } from './liveDetections';
import { loadDetector } from './model';

export type ModelState = 'loading' | 'ready' | 'error';
export type PreviewImage = BoxedHybridObject<Image>;
const android = Platform.OS === 'android';
// The TFLite model is a singleton even if a scanner unmounts mid-check and a new one opens.
const stillBusy = Worklets.createSharedValue(false);
const liveBusy = Worklets.createSharedValue(false);

export type FrameDetections = {
  boxes: CloverDetectionBox[];
  extraBoxes: CloverDetectionBox[];
  imageWidth: number;
  imageHeight: number;
  at: number;
  id: number;
  rotation: ViewAnchor['rotation'];
  details: (LeafDetail | null)[];
  image?: PreviewImage;
};

export function useCloverFrameProcessor(onDetections: (result: FrameDetections) => void) {
  const { resize } = useResizePlugin();
  const [model, setModel] = useState<TensorflowModel>();
  const [state, setState] = useState<ModelState>('loading');

  useEffect(() => {
    let cancelled = false;
    loadDetector()
      .then((loaded) => {
        if (cancelled) return;
        setModel(loaded);
        setState('ready');
      })
      .catch((error) => {
        console.warn('detector: model failed to load', error);
        if (!cancelled) setState('error');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const boxedModel = useMemo(() => (model ? NitroModules.box(model) : undefined), [model]);
  const delivered = useRef(0);
  const issued = useSharedValue(0);
  const deliver = useRunOnJS((result: FrameDetections) => {
    onDetections(result);
    delivered.current = result.at;
  }, [onDetections]);
  // The live scanner and the shutter's photo check share one interpreter; it must not run twice at once.
  const paused = useSharedValue(false);
  // Zero outside the shutter's one-second window. A timestamp also isolates late deliveries.
  const watchFrom = useSharedValue(0);
  const factory = useMemo(() => NitroModules.box(Images), []);
  const nitro = useMemo(() => NitroModules.box(NitroModules), []);

  const frameProcessor = useFrameProcessor(
    (frame) => {
      'worklet';
      if (boxedModel == null || paused.value || stillBusy.value) return;

      // Sync on purpose: runAsync crashes (SIGSEGV in worklets-core 1.6 on the new architecture).
      runAtTargetFps(DETECTOR.targetFps, () => {
        'worklet';
        liveBusy.value = true;
        try {
          if (paused.value || stillBusy.value) return;
          const at = Date.now();
          const id = watchFrom.value;
          const { inputSize, decode } = DETECTOR;
          const resized = resize(frame, {
            scale: { width: inputSize, height: inputSize },
            pixelFormat: 'rgb',
            dataType: 'float32',
          });
          const input = resized.buffer.slice(resized.byteOffset, resized.byteOffset + resized.byteLength) as ArrayBuffer;
          const [output] = boxedModel.unbox().runSync([input]);
          const decoded = decodeLiveDetections(new Float32Array(output), decode);

          const rotation = uprightRotation(frame.orientation);
          const size = uprightSize(frame.width, frame.height, rotation);
          const boxes = decoded.primary.map((box) => modelBoxToUpright(box, frame.width, frame.height, rotation, inputSize));
          const extraBoxes = decoded.extra.map((box) => modelBoxToUpright(box, frame.width, frame.height, rotation, inputSize));
          const collecting = id > 0 && at >= id && at - id < VIEW_DURATION_MS && watchFrom.value === id;
          const details = decoded.primary.map((box) => inspectLeaves(resized, inputSize, box, collecting));
          const result: FrameDetections = {
            boxes, extraBoxes, imageWidth: size.width, imageHeight: size.height, at, id, rotation, details,
          };
          if (collecting) {
            try {
              if (details.some((detail) => detail != null)) {
                // Same sensor frame as the boxes, including the margins outside the detector square.
                // Copy into an owned native image. Never send a Frame or a plugin-owned buffer across runtimes.
                const scale = Math.min(1, 1280 / Math.max(frame.width, frame.height));
                const width = Math.round(frame.width * scale);
                const height = Math.round(frame.height * scale);
                const pixels = resize(frame, {
                  crop: { x: 0, y: 0, width: frame.width, height: frame.height },
                  scale: { width, height },
                  // Android libyuv names 32-bit registers (ABGR = RGBA bytes). Nitro Image's
                  // BGRA fast path copies these bytes directly into an Android ARGB_8888 bitmap.
                  pixelFormat: android ? 'abgr' : 'rgba',
                  dataType: 'uint8',
                });
                if (pixels.byteLength === width * height * 4) {
                  const image = factory.unbox().loadFromRawPixelData({
                    buffer: pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + pixels.byteLength) as ArrayBuffer,
                    width, height, pixelFormat: android ? 'BGRA' : 'RGBA',
                  }, false);
                  result.image = nitro.unbox().box(image);
                }
              }
            } catch {
              // Optional frame unavailable. Keep delivering the original live detections.
            }
          }
          issued.value = at;
          deliver(result);
        } finally {
          liveBusy.value = false;
        }
      });
    },
    [boxedModel, resize, deliver, paused, issued, watchFrom, factory, nitro],
  );

  return {
    // Always attached: adding a frame processor later makes the camera rebuild its session (a visible flash).
    // Until the model is ready the worklet just returns.
    frameProcessor,
    modelState: state,
    paused,
    watchFrom,
    stillBusy,
    async waitForLastFrame(signal: AbortSignal) {
      const until = Date.now() + 2500;
      while (liveBusy.value && !signal.aborted) {
        if (Date.now() >= until) throw new Error('Detector did not finish');
        await new Promise<void>((resolve) => setTimeout(resolve, 12));
      }
      // The camera thread has queued the final callback, which can arrive after the timer.
      const deadline = Date.now() + 200;
      while (issued.value !== delivered.current && !signal.aborted && Date.now() < deadline) {
        await new Promise<void>((resolve) => setTimeout(resolve, 8));
      }
      return delivered.current === issued.value;
    },
  };
}
