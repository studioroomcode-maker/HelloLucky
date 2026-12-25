import { deleteAsync } from 'expo-file-system/legacy';
import { createPhotoHandoffs, createPhotoScope } from './scanLifecycle';

export function temporaryPhotos() {
  return createPhotoScope((uri) => {
    void deleteAsync(uri, { idempotent: true }).catch(() => {});
  });
}

export const cameraPhotoHandoffs = createPhotoHandoffs();
