import type { GeomanFeatureData } from "../types";

/**
 * Run `callback` with the feature Geoman imported. Geoman's
 * `importGeoJsonFeature` returns a Promise at runtime even though older
 * typings declare a plain value, so reading `.id` straight off the result
 * yields `undefined` and a later redo cannot find the feature.
 *
 * @param imported - The value or Promise `importGeoJsonFeature` returned.
 * @param callback - Called with the imported feature once it exists.
 */
export function whenImported(
  imported: GeomanFeatureData | null | Promise<GeomanFeatureData | null>,
  callback: (featureData: GeomanFeatureData) => void,
): void {
  if (imported && typeof (imported as Promise<unknown>).then === "function") {
    (imported as Promise<GeomanFeatureData | null>).then(
      (featureData) => {
        if (featureData) callback(featureData);
      },
      () => {
        // Import failed: there is no feature to track.
      },
    );
    return;
  }
  if (imported) callback(imported as GeomanFeatureData);
}
