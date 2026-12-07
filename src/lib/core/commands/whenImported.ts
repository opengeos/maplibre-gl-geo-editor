import type { GeomanFeatureData } from '../types';

/**
 * Hand `onImported` the feature Geoman stored for an `importGeoJsonFeature`
 * call, whether Geoman returned it directly (older versions) or as a Promise
 * (0.9 and later).
 *
 * Reading `.id` straight off the Promise gave the string "undefined", so a
 * command lost track of the feature it had just restored and the next undo or
 * redo could not find it.
 */
export function whenImported(
  result: GeomanFeatureData | null | Promise<GeomanFeatureData | null>,
  onImported: (feature: GeomanFeatureData) => void,
): void {
  if (result instanceof Promise) {
    result.then(
      (feature) => {
        if (feature) onImported(feature);
      },
      () => {
        // Geoman reports its own import failures.
      },
    );
  } else if (result) {
    onImported(result);
  }
}
