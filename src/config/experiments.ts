// Opt in on a field-test build only. The release default is the original scanner.
export const pairExperiment = __DEV__ || process.env.EXPO_PUBLIC_CLOVER_PAIR === '1';

// Manual detail scan only. Never show experimental candidates in release builds.
export const focusExperiment = __DEV__ && process.env.EXPO_PUBLIC_CLOVER_FOCUS === '1';
