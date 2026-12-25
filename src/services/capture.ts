import { cropClover } from './cloverCrop';
import type { FractionBox } from './detector/tiles';
import { addFind, getSettings, journalGeneration, updateFind } from './findsStore';
import { registerCapture } from './newCapture';
import { captureLocation } from './location';
import { temporaryPhotos } from './detector/scanPhotos';

/** Saves a camera photo as a find (with the spot, if allowed, and a clover close-up around `box`) and returns its id. */
const inFlight = new Map<string, Promise<string>>();
export function saveCapture(path: string, detected: boolean, box?: FractionBox) {
  const current = inFlight.get(path);
  if (current) return current;
  const files = temporaryPhotos();
  const result = persist(path, detected, detected ? box : undefined, files).finally(() => {
    files.release();
    inFlight.delete(path);
  });
  inFlight.set(path, result);
  return result;
}

async function persist(
  photoPath: string,
  aiDetected: boolean,
  box: FractionBox | undefined,
  files: ReturnType<typeof temporaryPhotos>,
): Promise<string> {
  const generation = journalGeneration();
  const tempPhotoUri = photoPath.startsWith('file://') ? photoPath : `file://${photoPath}`;
  const [location, clover] = await Promise.all([
    getSettings().saveLocation ? captureLocation() : null,
    // The close-up is a nicety: a failed crop still saves the find.
    box ? cropClover(tempPhotoUri, box, files).catch(() => undefined) : undefined,
  ]);
  const find = await addFind(
    {
      tempPhotoUri,
      tempCloverUri: clover?.uri,
      cloverBox: clover && box ? { x: box.x, y: box.y, width: box.width, height: box.height } : undefined,
      photoAspect: clover?.aspect,
      aiDetected,
      privateOnly: !aiDetected || undefined,
      locationConfirmed: location?.confirmed,
      latitude: location?.latitude,
      longitude: location?.longitude,
    },
    generation,
  );
  // Place names are a nicety; resolve after saving so capture never waits on the network.
  if (aiDetected && getSettings().autoPublish && location?.confirmed) registerCapture(find.id, generation);
  if (find.locationConfirmed !== undefined)
    location?.place
      .then((geo) => (geo?.place ? updateFind(find.id, { place: geo.place, city: geo.city }, generation) : undefined))
      .catch(() => {});
  return find.id;
}
