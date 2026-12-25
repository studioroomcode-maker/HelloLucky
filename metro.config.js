// Expo 기본 Metro 설정 + 커스텀 asset 확장자.
// react-native-fast-tflite 로 .tflite 모델을 require/번들하려면
// assetExts 에 'tflite' 를 추가해야 합니다.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

if (!config.resolver.assetExts.includes('tflite')) {
  config.resolver.assetExts.push('tflite');
}

// Metro's transform cache ignores env values: a normal export after a field-test build would reuse the enabled flag.
if (process.env.EXPO_PUBLIC_CLOVER_ZOOM) config.cacheVersion = `${config.cacheVersion ?? ''}-clover-zoom`;

// Only the named local development trial can see an unbundled training artifact.
// Normal builds and production exports resolve independentAsset.ts to null.
const trial = process.env.HELLOLUCKY_VERIFIER;
if (['fresh_b0_32', 'mobile_real', 'b0_real', 'ranked_small'].includes(trial)) {
  const path = require('node:path');
  const fallback = config.resolver.resolveRequest;
  const source = path.resolve(__dirname, 'src/services/detector/model.ts');
  const verifier = trial === 'ranked_small' ? 'fresh_b0_32' : trial;
  const asset = path.resolve(__dirname, 'training/work/field_round1', verifier, 'clover_verifier.tflite');
  const detector = path.resolve(__dirname, 'training/work/round2/small_field/detector.tflite');
  config.resolver.resolveRequest = (context, name, platform) => {
    if (context.dev && path.resolve(context.originModulePath) === source) {
      if (name === './independentAsset') return { type: 'assetFiles', filePaths: [asset] };
      if (trial === 'ranked_small' && name === './rankedDetectorAsset') {
        return { type: 'assetFiles', filePaths: [detector] };
      }
    }
    return (fallback ?? context.resolveRequest)(context, name, platform);
  };
}

module.exports = config;
