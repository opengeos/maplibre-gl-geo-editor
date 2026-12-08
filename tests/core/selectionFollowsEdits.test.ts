import { describe, it, expect, vi } from "vitest";
import type { Feature, Geometry } from "geojson";
import { GeoEditor } from "../../src/lib/core/GeoEditor";

const square = (x: number): Geometry => ({
  type: "Polygon",
  coordinates: [
    [
      [x, 0],
      [x + 1, 0],
      [x + 1, 1],
      [x, 1],
      [x, 0],
    ],
  ],
});

/**
 * A stand-in for a Geoman feature. Like the real one, `getGeoJson` returns the
 * feature as it is now, and `updateGeometry` sends no event.
 */
function makeFeatureData(id: string, x: number) {
  let geoJson: Feature = {
    type: "Feature",
    id,
    properties: { name: id },
    geometry: square(x),
  };
  return {
    id,
    shape: "polygon",
    getGeoJson: () => geoJson,
    updateGeometry: (geometry: Geometry) => {
      geoJson = { ...geoJson, geometry };
    },
    delete: () => {},
  };
}

/** Create an editor on a fake Geoman, with the selected feature `a`. */
function makeEditor() {
  const editor = new GeoEditor({ enableAttributeEditing: true });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyEditor = editor as any;
  const a = makeFeatureData("a", 0);
  const b = makeFeatureData("b", 5);
  let listener: (event: unknown) => void = () => {};
  anyEditor.geoman = {
    features: {
      forEach: (cb: (fd: unknown) => void) => [a, b].forEach(cb),
    },
    setGlobalEventsListener: (cb: (event: unknown) => void) => {
      listener = cb;
    },
  };
  anyEditor.container = document.createElement("div");
  anyEditor.updateSelectionHighlight = vi.fn();
  anyEditor.logSelectedFeatureCollection = vi.fn();
  anyEditor.setupGeomanEvents();

  const selected = a.getGeoJson();
  anyEditor.state.selectedFeatures = [
    { id: "a", feature: selected, layerId: "default", geomanData: a },
  ];
  // The attribute panel is open on the selected feature.
  anyEditor.currentEditingFeature = selected;

  return {
    editor,
    anyEditor,
    a,
    b,
    fire: (event: unknown) => listener(event),
    highlight: anyEditor.updateSelectionHighlight as ReturnType<typeof vi.fn>,
  };
}

describe("selection follows Geoman's own edit tools", () => {
  it.each([
    ["drag", "gm:drag"],
    ["edit", "gm:edit"],
    ["rotate", "gm:rotate"],
    ["cut", "gm:cut"],
  ])("redraws the highlight while the %s tool updates it", (_tool, name) => {
    const { editor, anyEditor, a, fire, highlight } = makeEditor();

    a.updateGeometry(square(3));
    fire({ name, action: "feature_updated", sourceFeatures: [a] });

    expect(editor.getSelectedFeatures()[0].geometry).toEqual(square(3));
    expect(highlight).toHaveBeenCalledTimes(1);
    // The attribute panel now saves against the moved feature.
    expect(anyEditor.currentEditingFeature.geometry).toEqual(square(3));
  });

  it("picks up the final geometry when the edit ends", () => {
    const { editor, a, fire, highlight } = makeEditor();

    a.updateGeometry(square(4));
    fire({ name: "gm:dragend", action: "feature_edit_end", feature: a });

    expect(editor.getSelectedFeatures()[0].geometry).toEqual(square(4));
    expect(highlight).toHaveBeenCalledTimes(1);
  });

  it("leaves the highlight alone when another feature is edited", () => {
    const { editor, b, fire, highlight } = makeEditor();
    const before = editor.getSelectedFeatures()[0];

    b.updateGeometry(square(9));
    fire({ name: "gm:drag", action: "feature_updated", sourceFeatures: [b] });

    expect(editor.getSelectedFeatures()[0]).toBe(before);
    expect(highlight).not.toHaveBeenCalled();
  });

  it("redraws the highlight after undo and redo", () => {
    const { editor, anyEditor, a, highlight } = makeEditor();
    const original = a.getGeoJson();

    a.updateGeometry(square(3));
    anyEditor.recordEditOperation(original, a.getGeoJson());
    anyEditor.refreshSelectionFromGeoman();
    highlight.mockClear();

    expect(editor.undo()).toBe(true);
    expect(editor.getSelectedFeatures()[0].geometry).toEqual(square(0));
    expect(editor.redo()).toBe(true);
    expect(editor.getSelectedFeatures()[0].geometry).toEqual(square(3));
    expect(highlight).toHaveBeenCalledTimes(2);
  });
});

describe("undo of Geoman's own edit tools", () => {
  /** An editor in drag mode with nothing selected. */
  function makeDragEditor() {
    const made = makeEditor();
    made.anyEditor.state.selectedFeatures = [];
    made.anyEditor.state.activeEditMode = "drag";
    return made;
  }

  it("restores the geometry from before the pointer went down", () => {
    const { editor, anyEditor, a, fire } = makeDragEditor();

    anyEditor.captureEditBaseline();
    // Geoman's start event arrives late: the feature has already moved.
    a.updateGeometry(square(2));
    fire({ name: "gm:dragstart", action: "feature_edit_start", feature: a });
    a.updateGeometry(square(6));
    fire({ name: "gm:dragend", action: "feature_edit_end", feature: a });

    expect(editor.undo()).toBe(true);
    expect(a.getGeoJson().geometry).toEqual(square(0));
    expect(editor.redo()).toBe(true);
    expect(a.getGeoJson().geometry).toEqual(square(6));
  });

  it("keeps each feature's own start when two are edited together", () => {
    const { editor, anyEditor, a, b, fire } = makeDragEditor();

    anyEditor.captureEditBaseline();
    fire({ name: "gm:dragstart", action: "feature_edit_start", feature: a });
    fire({ name: "gm:dragstart", action: "feature_edit_start", feature: b });
    a.updateGeometry(square(1));
    b.updateGeometry(square(6));
    fire({ name: "gm:dragend", action: "feature_edit_end", feature: a });
    fire({ name: "gm:dragend", action: "feature_edit_end", feature: b });

    expect(editor.getHistoryState()?.undoCount).toBe(2);
    editor.undo();
    editor.undo();
    expect(a.getGeoJson().geometry).toEqual(square(0));
    expect(b.getGeoJson().geometry).toEqual(square(5));
  });

  it("records a cut, which sends no start or end event", () => {
    const { editor, anyEditor, a, fire } = makeDragEditor();
    anyEditor.state.activeEditMode = "cut";

    anyEditor.captureEditBaseline();
    a.updateGeometry(square(3));
    fire({
      name: "gm:cut",
      action: "feature_updated",
      mode: "cut",
      sourceFeatures: [a],
      targetFeatures: [a],
    });

    expect(editor.getHistoryState()?.undoCount).toBe(1);
    expect(editor.undo()).toBe(true);
    expect(a.getGeoJson().geometry).toEqual(square(0));
  });

  it("records nothing for a press that moves nothing", () => {
    const { editor, anyEditor, a, fire } = makeDragEditor();

    anyEditor.captureEditBaseline();
    fire({ name: "gm:editstart", action: "feature_edit_start", feature: a });
    fire({ name: "gm:editend", action: "feature_edit_end", feature: a });

    expect(editor.canUndo()).toBe(false);
  });
});
