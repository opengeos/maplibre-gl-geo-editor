import type { DrawMode, EditMode, ToolHelpInfo, ToolMode, ToolShortcutMap } from "./types";

/**
 * Concise hover help (inputs + completion gesture) and default keyboard
 * shortcuts for every GeoEditor draw and edit mode.
 */
export const TOOL_HELP_CATALOG: Record<ToolMode, ToolHelpInfo> = {
  // Draw modes
  polygon: {
    mode: "polygon",
    label: "Polygon",
    help: "Click to place vertices; click first vertex, double-click, or right-click to finish",
    defaultShortcut: "p",
  },
  massing: {
    mode: "massing",
    label: "Building massing",
    help: "Click to trace footprint; click first vertex, double-click, or right-click to finish",
    defaultShortcut: "b",
  },
  line: {
    mode: "line",
    label: "Line",
    help: "Click to add vertices; click start vertex to close, or click last vertex / double-click / right-click to finish",
    defaultShortcut: "l",
  },
  rectangle: {
    mode: "rectangle",
    label: "Rectangle",
    help: "Click first corner, then click opposite corner to finish",
    defaultShortcut: "r",
  },
  circle: {
    mode: "circle",
    label: "Circle",
    help: "Click center, then move and click to set radius",
    defaultShortcut: "o",
  },
  ellipse: {
    mode: "ellipse",
    label: "Ellipse",
    help: "Click center, then click to set axes",
    defaultShortcut: "e",
  },
  marker: {
    mode: "marker",
    label: "Marker",
    help: "Click map to place a point marker",
    defaultShortcut: "m",
  },
  circle_marker: {
    mode: "circle_marker",
    label: "Circle Marker",
    help: "Click map to place a circle marker",
    defaultShortcut: "k",
  },
  text_marker: {
    mode: "text_marker",
    label: "Text",
    help: "Click map to place a text label, then enter text",
    defaultShortcut: "t",
  },
  freehand: {
    mode: "freehand",
    label: "Freehand",
    help: "Press and drag to sketch; release to finish",
    defaultShortcut: "f",
  },
  // Edit modes
  select: {
    mode: "select",
    label: "Select",
    help: "Click a feature to select; Shift+click to toggle multi-selection",
    defaultShortcut: "s",
  },
  drag: {
    mode: "drag",
    label: "Drag",
    help: "Drag any feature to move it",
    defaultShortcut: "g",
  },
  change: {
    mode: "change",
    label: "Edit",
    help: "Drag vertices or midpoints to reshape geometry",
    defaultShortcut: "v",
  },
  rotate: {
    mode: "rotate",
    label: "Rotate",
    help: "Drag to rotate, or double-click / right-click for exact angle",
    defaultShortcut: "q",
  },
  cut: {
    mode: "cut",
    label: "Cut",
    help: "Draw a polygon across a feature to cut or punch a hole",
    defaultShortcut: "x",
  },
  delete: {
    mode: "delete",
    label: "Delete",
    help: "Click a feature to delete, or press Delete on selected features",
    defaultShortcut: "d",
  },
  scale: {
    mode: "scale",
    label: "Scale",
    help: "Select a feature, then drag corner or edge handles to scale",
    defaultShortcut: "a",
  },
  copy: {
    mode: "copy",
    label: "Copy",
    help: "Duplicate selected features (or use Ctrl+C / Ctrl+V)",
  },
  split: {
    mode: "split",
    label: "Split",
    help: "Select a line or polygon, then draw a cutting line across it",
  },
  union: {
    mode: "union",
    label: "Union",
    help: "Select 2+ polygons and press Enter to merge",
    defaultShortcut: "u",
  },
  difference: {
    mode: "difference",
    label: "Difference",
    help: "Select base polygon first, then 1+ polygons to subtract and press Enter",
  },
  simplify: {
    mode: "simplify",
    label: "Simplify",
    help: "Select features to reduce vertex count",
  },
  delete_ring: {
    mode: "delete_ring",
    label: "Delete Ring",
    help: "Click inside a polygon hole to remove that interior ring",
  },
  lasso: {
    mode: "lasso",
    label: "Lasso Select",
    help: "Drag a loop around features to select them",
    defaultShortcut: "w",
  },
};

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);
const RESERVED_GLOBAL_COMBOS = new Set([
  "ctrl+c",
  "ctrl+x",
  "ctrl+v",
  "ctrl+z",
  "ctrl+y",
  "ctrl+shift+z",
  "meta+c",
  "meta+x",
  "meta+v",
  "meta+z",
  "meta+y",
  "meta+shift+z",
]);

/**
 * Normalize a shortcut string like `"Shift+L"` or `" p "` into canonical
 * lowercase form (`"shift+l"`, `"p"`), or `null` if invalid/reserved.
 */
export function normalizeShortcut(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw
    .trim()
    .split("+")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const mods: string[] = [];
  let key: string | null = null;
  for (const part of parts) {
    if (part === "ctrl" || part === "control") {
      if (!mods.includes("ctrl")) mods.push("ctrl");
    } else if (part === "alt" || part === "option") {
      if (!mods.includes("alt")) mods.push("alt");
    } else if (part === "shift") {
      if (!mods.includes("shift")) mods.push("shift");
    } else if (part === "meta" || part === "cmd" || part === "command") {
      if (!mods.includes("meta")) mods.push("meta");
    } else {
      key = part;
    }
  }

  if (!key || key === "escape" || key === "enter" || key === "delete" || key === "backspace") {
    return null;
  }

  // Canonical modifier order: ctrl, alt, shift, meta
  const orderedMods = ["ctrl", "alt", "shift", "meta"].filter((m) =>
    mods.includes(m),
  );
  const canonical = [...orderedMods, key].join("+");
  if (RESERVED_GLOBAL_COMBOS.has(canonical)) {
    return null;
  }
  return canonical;
}

/**
 * Convert a KeyboardEvent into a normalized shortcut string, or null if the
 * event is only a modifier key or reserved key.
 */
export function shortcutFromKeyboardEvent(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("ctrl");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey) parts.push("shift");
  if (e.metaKey) parts.push("meta");
  parts.push(e.key.toLowerCase());
  return normalizeShortcut(parts.join("+"));
}

/**
 * Format a normalized shortcut for human display (e.g. `"shift+p"` -> `"Shift+P"`).
 */
export function formatShortcutLabel(shortcut: string): string {
  return shortcut
    .split("+")
    .map((part) => {
      if (part === "ctrl") return "Ctrl";
      if (part === "alt") return "Alt";
      if (part === "shift") return "Shift";
      if (part === "meta") return "Cmd";
      return part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1);
    })
    .join("+");
}

/**
 * Build the concise hover tooltip string for a tool button, combining label,
 * active shortcut (if any), and input/completion help.
 */
export function formatToolHoverTitle(
  info: ToolHelpInfo,
  shortcut?: string | null,
): string {
  const keyBadge = shortcut ? ` [${formatShortcutLabel(shortcut)}]` : "";
  return `${info.label}${keyBadge} (${info.help})`;
}

/**
 * Manage tool keyboard shortcut assignments with default values, conflict
 * resolution (reassigning a key clears its previous owner), and optional
 * localStorage persistence.
 */
export class ToolShortcutManager {
  private bindings = new Map<ToolMode, string>();
  private storageKey: string | null;

  constructor(
    initialOverrides?: ToolShortcutMap,
    storageKey: string | null = null,
  ) {
    this.storageKey = storageKey;
    this.loadDefaults();
    this.loadFromStorage();
    if (initialOverrides) {
      this.applyMap(initialOverrides, false);
    }
  }

  private loadDefaults(): void {
    this.bindings.clear();
    for (const info of Object.values(TOOL_HELP_CATALOG)) {
      const normalized = normalizeShortcut(info.defaultShortcut);
      if (normalized) {
        this.bindings.set(info.mode, normalized);
      }
    }
  }

  private loadFromStorage(): void {
    if (!this.storageKey) return;
    try {
      if (typeof globalThis.localStorage === "undefined") return;
      const raw = globalThis.localStorage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ToolShortcutMap;
      if (parsed && typeof parsed === "object") {
        this.applyMap(parsed, false);
      }
    } catch {
      // Ignore storage access errors (SSR / restricted environments).
    }
  }

  private saveToStorage(): void {
    if (!this.storageKey) return;
    try {
      if (typeof globalThis.localStorage === "undefined") return;
      globalThis.localStorage.setItem(
        this.storageKey,
        JSON.stringify(this.getAll()),
      );
    } catch {
      // Ignore storage errors.
    }
  }

  get(mode: ToolMode): string | undefined {
    return this.bindings.get(mode);
  }

  getAll(): Partial<Record<ToolMode, string>> {
    const result: Partial<Record<ToolMode, string>> = {};
    for (const [mode, shortcut] of this.bindings.entries()) {
      result[mode] = shortcut;
    }
    return result;
  }

  /**
   * Assign or clear a tool shortcut. Returns the normalized shortcut assigned
   * (or null when cleared/rejected).
   */
  set(mode: ToolMode, shortcut: string | null): string | null {
    if (shortcut === null || shortcut.trim() === "") {
      this.bindings.delete(mode);
      this.saveToStorage();
      return null;
    }
    const normalized = normalizeShortcut(shortcut);
    if (!normalized) {
      return this.bindings.get(mode) ?? null;
    }
    // Remove conflicting binding on another tool so every key maps unambiguously.
    for (const [otherMode, existing] of this.bindings.entries()) {
      if (otherMode !== mode && existing === normalized) {
        this.bindings.delete(otherMode);
      }
    }
    this.bindings.set(mode, normalized);
    this.saveToStorage();
    return normalized;
  }

  applyMap(map: ToolShortcutMap, persist = true): void {
    for (const [mode, shortcut] of Object.entries(map) as Array<
      [ToolMode, string | null | undefined]
    >) {
      if (shortcut === undefined) continue;
      if (shortcut === null || shortcut === "") {
        this.bindings.delete(mode);
      } else {
        const normalized = normalizeShortcut(shortcut);
        if (!normalized) continue;
        for (const [otherMode, existing] of this.bindings.entries()) {
          if (otherMode !== mode && existing === normalized) {
            this.bindings.delete(otherMode);
          }
        }
        this.bindings.set(mode, normalized);
      }
    }
    if (persist) this.saveToStorage();
  }

  reset(): void {
    this.loadDefaults();
    this.saveToStorage();
  }

  /**
   * Resolve the tool mode matching a KeyboardEvent among the currently enabled
   * draw and edit modes.
   */
  matchEvent(
    e: KeyboardEvent,
    enabledDrawModes: DrawMode[],
    enabledEditModes: EditMode[],
  ): { mode: ToolMode; type: "draw" | "edit" } | null {
    const pressed = shortcutFromKeyboardEvent(e);
    if (!pressed) return null;

    for (const mode of enabledDrawModes) {
      if (this.bindings.get(mode) === pressed) {
        return { mode, type: "draw" };
      }
    }
    for (const mode of enabledEditModes) {
      if (this.bindings.get(mode) === pressed) {
        return { mode, type: "edit" };
      }
    }
    return null;
  }
}
