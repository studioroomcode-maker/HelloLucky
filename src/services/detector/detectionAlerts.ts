import type { DetectionTrackerSnapshot } from '../detectionTracker';

type DetectionAlertState = {
  wasLocked: boolean;
  lastStableAt: ReadonlyMap<string, number>;
};

export const initialDetectionAlertState: DetectionAlertState = {
  wasLocked: false,
  lastStableAt: new Map(),
};

export function advanceDetectionAlerts(previous: DetectionAlertState, snapshot: DetectionTrackerSnapshot, now = Date.now()) {
  const lastStableAt = new Map<string, number>();
  // A brief flicker shares an alert. A prolonged weak track can alert again.
  for (const { id } of snapshot.state.tracks) {
    const last = previous.lastStableAt.get(id);
    if (last !== undefined && now >= last && now - last < 2000) lastStableAt.set(id, last);
  }

  const shouldAlert = !previous.wasLocked && snapshot.stableTracks.some(({ id }) => !lastStableAt.has(id));
  for (const { id } of snapshot.stableTracks) {
    if (shouldAlert || lastStableAt.has(id)) lastStableAt.set(id, now);
  }

  const state: DetectionAlertState = { wasLocked: snapshot.stableTracks.length > 0, lastStableAt };
  return { state, shouldAlert };
}
