// Opt in on a field-test build only. The release default is the original scanner.
export const pairExperiment = __DEV__ || process.env.EXPO_PUBLIC_CLOVER_PAIR === '1';

// Manual detail scan only. Never show experimental candidates in release builds.
export const focusExperiment = __DEV__ && process.env.EXPO_PUBLIC_CLOVER_FOCUS === '1';

// Every third live frame looks at the central 2/3 (docs/clover-live-zoom.md). Standalone field-test builds may enable it too.
export const liveZoomExperiment = process.env.EXPO_PUBLIC_CLOVER_ZOOM === '1';
// scripts/verify_export.mjs refuses a release bundle that contains this text. It exists only when the flag is on.
export const liveZoomBuildMark = process.env.EXPO_PUBLIC_CLOVER_ZOOM === '1' ? 'CLOVER_ZOOM_FIELD_BUILD' : undefined;
