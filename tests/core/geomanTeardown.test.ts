import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GeoEditor } from "../../src/lib/core/GeoEditor";

type ModeType = "draw" | "edit" | "helper";

/**
 * A stand-in for the Geoman modes and MarkerPointer state that GeoEditor's
 * teardown touches. As in Geoman 0.9 and 0.10, the snapping helper turns the
 * pointer's snapping on and off, the Delete tool pauses snapping while it
 * runs and resumes it when it ends, `disableAllModes` ends modes in the order
 * they started, and two overlapping `disableMode` calls end the same mode
 * twice. The console messages are the ones Geoman logs in those cases.
 */
function makeGeoman() {
  const instances = new Map<string, { ended: boolean }>();
  const pointer = {
    snapping: false,
    oldSnapping: undefined as boolean | undefined,
    setSnapping(on: boolean) {
      if (on && !instances.has("helper__snapping")) {
        console.error("MarkerPointer: snapping is not available");
      } else {
        pointer.snapping = on;
      }
    },
    pauseSnapping() {
      pointer.oldSnapping = pointer.snapping;
      pointer.setSnapping(false);
    },
    resumeSnapping() {
      if (pointer.oldSnapping === undefined) {
        console.error(
          "MarkerPointer: resumeSnapping is called before pauseSnapping",
        );
        pointer.setSnapping(true);
      } else {
        pointer.setSnapping(pointer.oldSnapping);
        pointer.oldSnapping = undefined;
      }
    },
  };
  const onStart: Record<string, () => void> = {
    helper__snapping: () => pointer.setSnapping(true),
    edit__delete: () => pointer.pauseSnapping(),
  };
  const onEnd: Record<string, () => void> = {
    helper__snapping: () => pointer.setSnapping(false),
    edit__delete: () => pointer.resumeSnapping(),
  };
  const modeEvent = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  const active = (type: ModeType) =>
    [...instances.keys()]
      .filter((key) => key.startsWith(`${type}__`))
      .map((key) => key.slice(type.length + 2));

  const geoman = {
    pointer,
    /** Every mode that ended, in order, once per time it ended. */
    ended: [] as string[],
    isModeEnabled: (type: ModeType, mode: string) =>
      instances.has(`${type}__${mode}`),
    async enableMode(type: ModeType, mode: string) {
      const key = `${type}__${mode}`;
      if (instances.has(key)) return;
      await modeEvent();
      instances.set(key, { ended: false });
      onStart[key]?.();
    },
    async disableMode(type: ModeType, mode: string) {
      const key = `${type}__${mode}`;
      const instance = instances.get(key);
      if (!instance) return;
      await modeEvent();
      if (instance.ended) {
        // Geoman detaches the mode's event handlers a second time.
        console.warn(`MapEvents: handler not found ${key}`);
      }
      instance.ended = true;
      geoman.ended.push(key);
      onEnd[key]?.();
      if (instances.get(key) === instance) instances.delete(key);
    },
    async disableAllModes() {
      for (const key of [...instances.keys()]) {
        const [type, mode] = key.split("__") as [ModeType, string];
        await geoman.disableMode(type, mode);
      }
    },
    getActiveDrawModes: () => active("draw"),
    getActiveEditModes: () => active("edit"),
    getActiveHelperModes: () => active("helper"),
    enableDraw: (mode: string) => geoman.enableMode("draw", mode),
    enableGlobalRemovalMode: () => geoman.enableMode("edit", "delete"),
    setGlobalEventsListener: () => {},
  };
  return geoman;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeEditor(geoman: any = makeGeoman()) {
  const editor = new GeoEditor({ hideGeomanControl: false });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const internal = editor as any;
  // disableAllModes() and the Select tool reset the map cursor.
  internal.map = { getCanvas: () => document.createElement("canvas") };
  internal.updateToolbarState = () => {};
  // enableDrawMode() restyles Geoman's vertex markers on the map.
  internal.applyVertexMarkerStyles = () => {};
  // Snapping is on by default, so this starts the snapping helper.
  editor.setGeoman(geoman);
  return { editor, geoman };
}

/** Let every pending mode change settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ending Geoman modes when switching tools", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  let consoleWarn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ends the Delete tool before the snapping helper it resumes", async () => {
    const { editor, geoman } = makeEditor();
    await settle();
    // Delete started after the snapping helper. In the toolbar this happens
    // when Delete is picked while a draw tool is active (Line, then Delete).
    await geoman.enableMode("edit", "delete");

    editor.disableAllModes();
    await settle();

    expect(geoman.ended).toEqual(["edit__delete", "helper__snapping"]);
    expect(consoleError).not.toHaveBeenCalled();
    // Snapping is turned back on once the teardown has settled.
    expect(geoman.isModeEnabled("helper", "snapping")).toBe(true);
    expect(geoman.pointer.snapping).toBe(true);
  });

  it("ends each mode once when Select overlaps two teardowns", async () => {
    const { editor, geoman } = makeEditor();
    await settle();
    editor.enableEditMode("delete");
    await settle();
    expect(geoman.isModeEnabled("edit", "delete")).toBe(true);
    geoman.ended.length = 0;

    // enableEditMode() and enableSelectMode() each call disableAllModes().
    editor.enableEditMode("select");
    await settle();

    expect(geoman.ended).toEqual(["edit__delete", "helper__snapping"]);
    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleWarn).not.toHaveBeenCalled();
  });

  it("does not end a mode that starts while the teardown runs", async () => {
    const { editor, geoman } = makeEditor();
    await settle();
    await geoman.enableMode("draw", "line");

    editor.disableAllModes();
    // Started on Geoman directly while the teardown is still ending Line.
    void geoman.enableMode("edit", "delete");
    await settle();

    expect(geoman.ended).toEqual(["draw__line", "helper__snapping"]);
    expect(geoman.isModeEnabled("edit", "delete")).toBe(true);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("ends modes on a replacement Geoman without waiting for the old one", async () => {
    const previous = makeGeoman();
    const { editor } = makeEditor(previous);
    await settle();
    await previous.enableMode("edit", "delete");
    // The old Geoman never finishes ending its Delete tool.
    previous.disableMode = () => new Promise<void>(() => {});
    editor.disableAllModes();

    const next = makeGeoman();
    editor.setGeoman(next);
    await settle();
    await next.enableMode("edit", "delete");
    editor.disableAllModes();
    await settle();

    expect(next.ended).toEqual(["edit__delete", "helper__snapping"]);
  });

  it.each([
    [
      "an edit tool",
      (editor: GeoEditor) => editor.enableEditMode("delete"),
      "edit",
      "delete",
    ],
    [
      "a draw tool",
      (editor: GeoEditor) => editor.enableDrawMode("line"),
      "draw",
      "line",
    ],
  ] as const)(
    "does not start %s turned off before its teardown settled",
    async (_tool, pick, type, mode) => {
      const { editor, geoman } = makeEditor();
      await settle();

      // The tool waits for the teardown that ends the snapping helper. The
      // tools are turned off in the same task, before that teardown settles,
      // as a host app might do.
      pick(editor);
      editor.disableAllModes();
      await settle();

      expect(geoman.isModeEnabled(type, mode)).toBe(false);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it("falls back to disableAllModes() for a Geoman without the mode lists", async () => {
    const geoman = {
      enableMode: async () => {},
      disableMode: async () => {},
      disableAllModes: vi.fn(async () => {}),
      setGlobalEventsListener: () => {},
    };
    const { editor } = makeEditor(geoman);

    editor.disableAllModes();
    await settle();

    expect(geoman.disableAllModes).toHaveBeenCalledOnce();
  });
});
