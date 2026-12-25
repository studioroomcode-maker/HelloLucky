import { Worklets } from 'react-native-worklets-core';
import { createInferenceGate } from './scanLifecycle';

export const stillOwner = Worklets.createSharedValue(0);
export const liveOwner = Worklets.createSharedValue(0);
type BusyFlag = { value: boolean };
const liveFrames = new Map<BusyFlag, number>();
let nextLiveOwner = 0;

export function activateLiveFrames(busy: BusyFlag) {
  const id = ++nextLiveOwner;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  liveFrames.set(busy, id);
  const activate = () => {
    if (stopped || id !== nextLiveOwner) return;
    if ([...liveFrames.keys()].some((frame) => frame !== busy && frame.value)) {
      timer = setTimeout(activate, 12);
      return;
    }
    liveOwner.value = id;
  };
  // Retire the previous worklet before a replacement may enter the interpreter.
  liveOwner.value = 0;
  activate();
  return {
    id,
    stop() {
      stopped = true;
      clearTimeout(timer);
      if (liveOwner.value === id) liveOwner.value = 0;
      const retire = () => {
        if (liveFrames.get(busy) !== id) return;
        if (busy.value) setTimeout(retire, 12);
        else liveFrames.delete(busy);
      };
      retire();
    },
  };
}

export const runStillInference = createInferenceGate(
  (id) => { stillOwner.value = id; },
  () => [...liveFrames.keys()].some((frame) => frame.value),
);
