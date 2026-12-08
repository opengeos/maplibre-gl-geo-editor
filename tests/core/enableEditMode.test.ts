import { describe, it, expect } from "vitest";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import type { DrawMode, EditMode } from "../../src/lib/core/types";

/**
 * Build a GeoEditor whose map-dependent side effects are stubbed out and whose
 * `disableAllModes` hands back a fresh, caller-controlled promise on every call
 * (as in enableDrawMode.test.ts). `calls` records every Geoman tool started, in
 * order, so a test can settle teardowns one by one and see which tool starts.
 */
function makeEditor() {
  const editor = new GeoEditor();
  const calls: string[] = [];
  const teardowns: Array<() => void> = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyEditor = editor as any;
  anyEditor.disableAllModes = () =>
    new Promise<void>((resolve) => {
      teardowns.push(resolve);
    });
  anyEditor.geoman = {
    enableDraw: (mode: DrawMode) => calls.push(`draw:${mode}`),
    enableGlobalDragMode: () => calls.push("drag"),
    enableGlobalEditMode: () => calls.push("change"),
    enableGlobalRotateMode: () => calls.push("rotate"),
    enableGlobalCutMode: () => calls.push("cut"),
    enableGlobalRemovalMode: () => calls.push("delete"),
  };
  anyEditor.updateToolbarState = () => {};
  anyEditor.applyVertexMarkerStyles = () => {};

  return { editor, anyEditor, calls, teardowns };
}

/** Flush the resolved teardown promise plus the follow-up .then microtask. */
async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("enableEditMode tool-switch sequencing", () => {
  it.each([
    ["drag", "drag"],
    ["change", "change"],
    ["rotate", "rotate"],
    ["cut", "cut"],
    ["delete", "delete"],
  ] as Array<[EditMode, string]>)(
    "starts Geoman's %s tool only once disableAllModes has settled",
    async (mode, call) => {
      const { editor, anyEditor, calls, teardowns } = makeEditor();

      editor.enableEditMode(mode);

      // The mode state is set at once, but Geoman's tool must not start until
      // the old tool has finished ending.
      expect(calls).toEqual([]);
      expect(anyEditor.state.activeEditMode).toBe(mode);

      teardowns[0]();
      await flush();

      expect(calls).toEqual([call]);
    },
  );

  it("drops the stale start when a newer edit tool supersedes it mid-teardown", async () => {
    const { editor, calls, teardowns } = makeEditor();

    editor.enableEditMode("delete");
    editor.enableEditMode("rotate");

    teardowns[0]();
    await flush();
    expect(calls).toEqual([]);

    teardowns[1]();
    await flush();
    expect(calls).toEqual(["rotate"]);
  });

  it("drops a pending edit tool when a draw tool is picked, and the reverse", async () => {
    const { editor, calls, teardowns } = makeEditor();

    editor.enableEditMode("delete");
    editor.enableDrawMode("line");
    teardowns[0]();
    teardowns[1]();
    await flush();
    expect(calls).toEqual(["draw:line"]);

    editor.enableDrawMode("polygon");
    editor.enableEditMode("change");
    teardowns[2]();
    teardowns[3]();
    await flush();
    expect(calls).toEqual(["draw:line", "change"]);
  });

  it("deletes the selection at once instead of starting the Delete tool", async () => {
    const { editor, anyEditor, calls, teardowns } = makeEditor();
    let deleted = 0;
    anyEditor.state.selectedFeatures = [{}];
    anyEditor.deleteSelectedFeatures = () => {
      deleted += 1;
    };

    editor.enableEditMode("delete");
    expect(deleted).toBe(1);

    teardowns[0]();
    await flush();
    expect(calls).toEqual([]);
  });
});
