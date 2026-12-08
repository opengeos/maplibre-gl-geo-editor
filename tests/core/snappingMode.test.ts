import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GeoEditor } from "../../src/lib/core/GeoEditor";

/**
 * A stand-in for the parts of Geoman that toggle the snapping helper, with the
 * timing of Geoman 0.9 and 0.10: `enableMode` returns at once if the helper
 * exists, otherwise it waits for the mode event to pass through Geoman and
 * then throws "Action instance already exists" if another enable created the
 * helper in the meantime. `disableAllModes` also turns the helper off.
 *
 * The methods are plain functions rather than `vi.fn()`: a Vitest mock adds
 * its own handlers to the promises it returns, which would hide a rejection
 * the editor leaves unhandled.
 */
function makeGeoman() {
  const actionInstances: Record<string, object> = {};
  const isModeEnabled = (type: string, mode: string) =>
    `${type}__${mode}` in actionInstances;
  const modeEvent = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  const geoman = {
    calls: [] as string[],
    /** Make this method reject, the way a failing Geoman would. */
    reject: null as "enableMode" | "disableMode" | null,
    isModeEnabled,
    async enableMode(type: string, mode: string) {
      geoman.calls.push(`enableMode ${type}__${mode}`);
      if (geoman.reject === "enableMode") throw new Error("enable failed");
      if (isModeEnabled(type, mode)) return;
      await modeEvent();
      if (isModeEnabled(type, mode)) {
        // Geoman logs the clash, then throws it.
        console.error(`Action instance "${type}__${mode}" already exists`);
        throw new Error("Action instance already exists");
      }
      actionInstances[`${type}__${mode}`] = {};
    },
    async disableMode(type: string, mode: string) {
      geoman.calls.push(`disableMode ${type}__${mode}`);
      if (geoman.reject === "disableMode") throw new Error("disable failed");
      if (!isModeEnabled(type, mode)) return;
      await modeEvent();
      delete actionInstances[`${type}__${mode}`];
    },
    async disableAllModes() {
      geoman.calls.push("disableAllModes");
      for (const key of Object.keys(actionInstances)) {
        const [type, mode] = key.split("__");
        await geoman.disableMode(type, mode);
      }
    },
    setGlobalEventsListener: () => {},
  };
  return geoman;
}

function makeEditor(geoman = makeGeoman()) {
  const editor = new GeoEditor({ hideGeomanControl: false });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const internal = editor as any;
  // disableAllModes() and the Select tool reset the map cursor.
  internal.map = { getCanvas: () => document.createElement("canvas") };
  internal.updateToolbarState = () => {};
  // Snapping is on by default, so this enables the helper.
  editor.setGeoman(geoman);
  return { editor, geoman };
}

/**
 * Let every pending mode change settle. Node reports a rejection nobody
 * handled once the microtask queue drains, so it has been reported by then.
 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Geoman snapping helper toggling", () => {
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    unhandled = [];
    process.on("unhandledRejection", onUnhandled);
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    vi.restoreAllMocks();
  });

  it("handles a rejected enableMode instead of leaving it unhandled", async () => {
    const geoman = makeGeoman();
    geoman.reject = "enableMode";

    makeEditor(geoman);
    await settle();

    expect(geoman.calls).toContain("enableMode helper__snapping");
    expect(unhandled).toEqual([]);
  });

  it("handles a rejected disableMode instead of leaving it unhandled", async () => {
    const { editor, geoman } = makeEditor();
    await settle();
    geoman.reject = "disableMode";

    editor.setSnapping(false);
    await settle();

    expect(geoman.calls).toContain("disableMode helper__snapping");
    expect(unhandled).toEqual([]);
  });

  it("does not overlap enables when the Select tool disables all modes twice", async () => {
    const { editor, geoman } = makeEditor();
    await settle();
    expect(geoman.isModeEnabled("helper", "snapping")).toBe(true);

    // enableEditMode() and enableSelectMode() each call disableAllModes(),
    // and each re-applies snapping once Geoman's teardown settles.
    editor.enableEditMode("select");
    await settle();

    expect(geoman.calls.filter((call) => call === "disableAllModes")).toEqual([
      "disableAllModes",
      "disableAllModes",
    ]);
    expect(consoleError).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expect(geoman.isModeEnabled("helper", "snapping")).toBe(true);
  });

  it("ends up matching the last of two quick snapping toggles", async () => {
    const { editor, geoman } = makeEditor();
    await settle();

    // Turned back on while the disable is still running.
    editor.setSnapping(false);
    editor.setSnapping(true);
    await settle();
    expect(geoman.isModeEnabled("helper", "snapping")).toBe(true);

    // Turned off again while the enable is still running.
    editor.setSnapping(false);
    await settle();
    editor.setSnapping(true);
    editor.setSnapping(false);
    await settle();
    expect(geoman.isModeEnabled("helper", "snapping")).toBe(false);

    expect(consoleError).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  });

  it("enables snapping on a replacement Geoman without waiting for the old one", async () => {
    const previous = makeGeoman();
    // Still running when the Geoman is replaced.
    previous.enableMode = () => new Promise<void>(() => {});
    const { editor } = makeEditor(previous);

    const next = makeGeoman();
    editor.setGeoman(next);
    await settle();

    expect(next.isModeEnabled("helper", "snapping")).toBe(true);
  });
});
