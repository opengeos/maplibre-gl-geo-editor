import { describe, it, expect, vi, afterEach } from "vitest";
import { GeoEditor } from "../../src/lib/core/GeoEditor";
import {
  TOOL_HELP_CATALOG,
  ToolShortcutManager,
  formatToolHoverTitle,
  normalizeShortcut,
} from "../../src/lib/core/toolHelpAndShortcuts";

function makeEditor(options = {}) {
  const editor = new GeoEditor({ hideGeomanControl: false, ...options });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const anyEditor = editor as any;
  const hostEl = document.createElement("div");
  document.body.appendChild(hostEl);
  anyEditor.map = {
    getCanvas: () => ({ style: { cursor: "" } }),
    getContainer: () => hostEl,
  };
  anyEditor.container = document.createElement("div");
  anyEditor.createToolbar();
  anyEditor.setupKeyboardShortcuts();
  const enableDrawMode = vi.spyOn(editor, "enableDrawMode").mockImplementation(() => {});
  const enableEditMode = vi.spyOn(editor, "enableEditMode").mockImplementation(() => {});
  return { editor, anyEditor, hostEl, enableDrawMode, enableEditMode };
}

let active: ReturnType<typeof makeEditor> | null = null;

afterEach(() => {
  if (active) {
    active.editor.closeHelpPanel();
    active.anyEditor.removeKeyboardShortcuts();
    active = null;
  }
  document.body.innerHTML = "";
});

describe("ToolShortcutManager and tool help catalog (#75)", () => {
  it("provides concise input and completion help for every draw and edit mode", () => {
    for (const [mode, info] of Object.entries(TOOL_HELP_CATALOG)) {
      expect(info.mode).toBe(mode);
      expect(info.label.length).toBeGreaterThan(0);
      expect(info.help.length).toBeGreaterThan(10);
    }
    const lineHover = formatToolHoverTitle(TOOL_HELP_CATALOG.line, "l");
    expect(lineHover).toContain("Line");
    expect(lineHover).toContain("[L]");
    expect(lineHover).toContain("double-click");
  });

  it("normalizes shortcuts, rejects reserved global combos, and resolves conflicts", () => {
    expect(normalizeShortcut(" Shift + P ")).toBe("shift+p");
    expect(normalizeShortcut("Ctrl+Z")).toBeNull();
    expect(normalizeShortcut("Escape")).toBeNull();

    const mgr = new ToolShortcutManager();
    expect(mgr.get("polygon")).toBe("p");
    expect(mgr.get("line")).toBe("l");

    // Reassigning "p" to line clears "p" from polygon so bindings stay unambiguous.
    mgr.set("line", "P");
    expect(mgr.get("line")).toBe("p");
    expect(mgr.get("polygon")).toBeUndefined();

    // Clearing a shortcut removes it cleanly.
    mgr.set("line", null);
    expect(mgr.get("line")).toBeUndefined();

    // Resetting restores defaults.
    mgr.reset();
    expect(mgr.get("polygon")).toBe("p");
    expect(mgr.get("line")).toBe("l");
  });
});

describe("GeoEditor tool hover help, shortcuts, and help panel (#75)", () => {
  it("renders concise hover help and shortcut badges in button titles while preserving aria-label", () => {
    active = makeEditor();
    const lineBtn = active.anyEditor.container.querySelector(
      '[data-mode="line"]',
    ) as HTMLButtonElement;
    expect(lineBtn.getAttribute("aria-label")).toBe("Line");
    expect(lineBtn.title).toContain("Line [L]");
    expect(lineBtn.title).toContain("click start vertex to close");
  });

  it("selects draw and edit tools via keyboard shortcuts and ignores text fields", () => {
    active = makeEditor();
    const { enableDrawMode, enableEditMode } = active;

    // Default shortcut "p" selects polygon draw mode.
    const polyEvent = new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true });
    document.body.dispatchEvent(polyEvent);
    expect(polyEvent.defaultPrevented).toBe(true);
    expect(enableDrawMode).toHaveBeenCalledWith("polygon");

    // Default shortcut "s" selects select edit mode.
    const selectEvent = new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true });
    document.body.dispatchEvent(selectEvent);
    expect(enableEditMode).toHaveBeenCalledWith("select");

    // Shortcuts do not fire while typing in an input.
    enableDrawMode.mockClear();
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true, cancelable: true }));
    expect(enableDrawMode).not.toHaveBeenCalled();
  });

  it("supports customizing shortcuts programmatically and interactively via the help panel", () => {
    const onShortcutsChange = vi.fn();
    active = makeEditor({ onShortcutsChange });
    const { editor, anyEditor, hostEl, enableDrawMode } = active;

    // Open help panel via toolbar '?' button.
    const helpBtn = anyEditor.container.querySelector('[data-helper="help"]') as HTMLButtonElement;
    expect(helpBtn).not.toBeNull();
    helpBtn.click();

    const panel = hostEl.querySelector(".geo-editor-help-panel");
    expect(panel).not.toBeNull();
    expect(panel?.textContent).toContain("Tool Help & Shortcuts");

    // Click the Polygon shortcut button to enter recording mode and press "1".
    const polyShortcutBtn = panel?.querySelector(
      '[data-shortcut-mode="polygon"]',
    ) as HTMLButtonElement;
    polyShortcutBtn.click();
    expect(panel?.querySelector('[data-shortcut-mode="polygon"]')?.textContent).toBe(
      "Press key...",
    );

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true }),
    );

    expect(editor.getToolShortcuts().polygon).toBe("1");
    expect(onShortcutsChange).toHaveBeenCalled();

    // Button hover tooltip updates immediately to reflect [1].
    const polyToolBtn = anyEditor.container.querySelector(
      '[data-mode="polygon"]',
    ) as HTMLButtonElement;
    expect(polyToolBtn.title).toContain("[1]");

    // Pressing "1" now activates polygon mode, while old "p" does not.
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true }),
    );
    expect(enableDrawMode).not.toHaveBeenCalled();

    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true }),
    );
    expect(enableDrawMode).toHaveBeenCalledWith("polygon");

    // Clicking Reset defaults restores "p".
    const resetBtn = panel?.querySelector(".geo-editor-help-reset-btn") as HTMLButtonElement;
    resetBtn.click();
    expect(editor.getToolShortcuts().polygon).toBe("p");
  });
});
