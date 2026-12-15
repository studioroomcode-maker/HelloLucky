import { Platform } from 'react-native';
import { Asset } from 'expo-asset';
import { documentDirectory } from 'expo-file-system/legacy';
import { loadTensorflowModel, type TensorflowModel } from 'react-native-fast-tflite';
import independentAsset from './independentAsset';
import rankedDetectorAsset from './rankedDetectorAsset';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- Metro bundles .tflite assets via require
const MODEL = require('../../../assets/model/clover.tflite');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Metro bundles .tflite assets via require
const VERIFIER = require('../../../assets/model/clover_verifier.tflite');

let sharedDetector: Promise<TensorflowModel> | undefined;
let sharedVerifier: Promise<TensorflowModel> | undefined;
let fieldVerifier: Promise<TensorflowModel> | undefined;
let independentVerifier: Promise<TensorflowModel> | undefined;
let rankedDetector: Promise<TensorflowModel> | undefined;

export function rankedTrialEnabled() {
  return __DEV__ && typeof rankedDetectorAsset === 'number' && typeof independentAsset === 'number';
}

export function loadRankedDetector(): Promise<TensorflowModel> {
  if (!__DEV__ || typeof rankedDetectorAsset !== 'number') throw new Error('Ranked detector unavailable');
  rankedDetector ??= loadAsset(rankedDetectorAsset, 'ranked detector', false).catch((error) => {
    rankedDetector = undefined;
    throw error;
  });
  return rankedDetector;
}

export function independentTrialEnabled() {
  return __DEV__ && typeof independentAsset === 'number' && typeof rankedDetectorAsset !== 'number';
}

export function loadIndependentVerifier(): Promise<TensorflowModel> {
  if (!__DEV__ || typeof independentAsset !== 'number') throw new Error('Independent trial unavailable');
  independentVerifier ??= loadAsset(independentAsset, 'independent verifier', false).catch((error) => {
    independentVerifier = undefined;
    throw error;
  });
  return independentVerifier;
}

// The experimental weights live only in the development app's private files.
// No asset import, remote fetch or change to either bundled model.
export function fieldTrialEnabled() {
  return __DEV__ && process.env.EXPO_PUBLIC_CLOVER_FIELD === '1';
}

export function loadFieldVerifier(): Promise<TensorflowModel> {
  if (!fieldTrialEnabled() || !documentDirectory) throw new Error('Field trial unavailable');
  const url = documentDirectory + 'clover-field-b6d906c0.tflite';
  fieldVerifier ??= loadTensorflowModel({ url }, []).catch((error) => {
    fieldVerifier = undefined;
    throw error;
  });
  return fieldVerifier;
}

/** One detector instance for the live scanner and the wide scan (the model is ~10 MB in memory). */
export function loadDetector(): Promise<TensorflowModel> {
  sharedDetector ??= loadAsset(MODEL, 'detector', true).catch((error) => {
    sharedDetector = undefined; // let the next screen try again
    throw error;
  });
  return sharedDetector;
}

/** Stage-2 crop classifier (~3 MB): runs on CPU (XNNPACK, ~4 ms) so it never contends with the detector's GPU delegate. */
export function loadVerifier(): Promise<TensorflowModel> {
  sharedVerifier ??= loadAsset(VERIFIER, 'verifier', false).catch((error) => {
    sharedVerifier = undefined;
    throw error;
  });
  return sharedVerifier;
}

async function loadAsset(assetModule: number, label: string, useHardwareDelegate: boolean): Promise<TensorflowModel> {
  // fast-tflite can't read Android release raw resources itself; expo-asset copies it to a file:// URI.
  const [asset] = await Asset.loadAsync(assetModule);
  if (!asset.localUri) throw new Error(`${label}: model asset has no local file`);
  const source = { url: asset.localUri };
  if (!useHardwareDelegate) {
    return loadTensorflowModel(source, []);
  }
  const accelerated = Platform.OS === 'ios' ? 'core-ml' : 'android-gpu';
  try {
    return await loadTensorflowModel(source, [accelerated]);
  } catch (error) {
    // GPU/CoreML delegates are unavailable on some devices; CPU always works.
    console.warn(`${label}: ${accelerated} delegate failed, using CPU`, error);
    return loadTensorflowModel(source, []);
  }
}
