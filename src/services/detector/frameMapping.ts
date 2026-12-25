import type { Orientation } from 'react-native-vision-camera';

import type { CloverDetectionBox } from '../detectionTracker';

/**
 * Clockwise rotation that makes a frame upright, per VisionCamera's
 * Frame.orientation (Android: reversed CameraX rotationDegrees).
 */
export function uprightRotation(orientation: Orientation): 0 | 90 | 180 | 270 {
  'worklet';
  switch (orientation) {
    case 'landscape-right':
      return 90;
    case 'portrait-upside-down':
      return 180;
    case 'landscape-left':
      return 270;
    default:
      return 0;
  }
}

/**
 * Centered square covering 2/3 of the detector's square, in raw (unrotated) frame pixels.
 * Even numbers keep YUV chroma aligned; an odd remainder shifts it from the center by at most 1 px.
 */
export function zoomCrop(frameWidth: number, frameHeight: number) {
  'worklet';
  const side = 4 * Math.floor(Math.min(frameWidth, frameHeight) / 6);
  return { x: 2 * Math.floor((frameWidth - side) / 4), y: 2 * Math.floor((frameHeight - side) / 4), width: side, height: side };
}

/** A box ending within 1% of the input's border is probably a plant cut by the crop. */
export function touchesEdge(box: CloverDetectionBox, inputSize: number) {
  'worklet';
  const margin = inputSize * 0.01;
  return Math.min(box.x - box.width / 2, box.y - box.height / 2) <= margin
    || Math.max(box.x + box.width / 2, box.y + box.height / 2) >= inputSize - margin;
}

/**
 * The resize plugin center-crops the raw (unrotated) frame to a square before
 * scaling to the model input. Map a model-space box back to the upright frame.
 */
export function modelBoxToUpright(
  box: CloverDetectionBox,
  frameWidth: number,
  frameHeight: number,
  rotation: 0 | 90 | 180 | 270,
  inputSize: number,
  side = Math.min(frameWidth, frameHeight),
): CloverDetectionBox {
  'worklet';
  const k = side / inputSize;
  const x = (frameWidth - side) / 2 + box.x * k;
  const y = (frameHeight - side) / 2 + box.y * k;
  const w = box.width * k;
  const h = box.height * k;

  switch (rotation) {
    case 90:
      return { x: frameHeight - y, y: x, width: h, height: w, confidence: box.confidence };
    case 180:
      return { x: frameWidth - x, y: frameHeight - y, width: w, height: h, confidence: box.confidence };
    case 270:
      return { x: y, y: frameWidth - x, width: h, height: w, confidence: box.confidence };
    default:
      return { x, y, width: w, height: h, confidence: box.confidence };
  }
}

export function uprightSize(frameWidth: number, frameHeight: number, rotation: number) {
  'worklet';
  return rotation === 90 || rotation === 270
    ? { width: frameHeight, height: frameWidth }
    : { width: frameWidth, height: frameHeight };
}

/** The actual square sampled by the resize plugin, in preview coordinates. */
export function scanGuide(width:number,height:number,viewWidth:number,viewHeight:number,rotation:0|90|180|270=0) {
  if(Math.min(width,height,viewWidth,viewHeight)<=0)return undefined;
  const box=modelBoxToUpright({x:.5,y:.5,width:1,height:1,confidence:1},width,height,rotation,1);
  const size=uprightSize(width,height,rotation);
  return projectToView(box,size.width,size.height,viewWidth,viewHeight);
}

/** Project an upright-frame box onto a view showing the frame with resizeMode="cover". */
export function projectToView(
  box: CloverDetectionBox,
  imageWidth: number,
  imageHeight: number,
  viewWidth: number,
  viewHeight: number,
) {
  const scale = Math.max(viewWidth / imageWidth, viewHeight / imageHeight);
  const offsetX = (viewWidth - imageWidth * scale) / 2;
  const offsetY = (viewHeight - imageHeight * scale) / 2;
  return {
    left: offsetX + (box.x - box.width / 2) * scale,
    top: offsetY + (box.y - box.height / 2) * scale,
    width: box.width * scale,
    height: box.height * scale,
  };
}
