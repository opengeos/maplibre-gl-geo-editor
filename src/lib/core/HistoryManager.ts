import type { Command, HistoryAdapter, HistoryState } from './types';

/**
 * HistoryManager - Manages undo/redo functionality using the Command Pattern.
 * Maintains two stacks (undo and redo) and provides methods to record,
 * undo, and redo commands. Implements {@link HistoryAdapter} so a single
 * instance can be shared between a host application and GeoEditor.
 */
export class HistoryManager implements HistoryAdapter {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private maxSize: number;
  private isExecuting: boolean = false;
  private revision: number = 0;
  private onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void;
  private subscribers = new Set<(state: HistoryState) => void>();

  /**
   * Create a new HistoryManager.
   * @param maxSize - Maximum number of history entries (default: 50)
   * @param onHistoryChange - Callback when history state changes
   */
  constructor(
    maxSize: number = 50,
    onHistoryChange?: (canUndo: boolean, canRedo: boolean) => void,
  ) {
    this.maxSize = maxSize;
    this.onHistoryChange = onHistoryChange;
  }

  /**
   * Subscribe to history state changes.
   * @returns Unsubscribe function
   */
  subscribe(listener: (state: HistoryState) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  /**
   * Monotonic revision incremented on every record, undo, redo, or clear.
   */
  getRevision(): number {
    return this.revision;
  }

  /**
   * Record a command to the undo stack without executing it.
   * Clears the redo stack since a new action was performed.
   * @param command - The command to record
   */
  record(command: Command): void {
    // Don't record if we're in the middle of an undo/redo operation
    if (this.isExecuting) {
      return;
    }

    this.undoStack.push(command);

    // Enforce max history size
    while (this.undoStack.length > this.maxSize) {
      this.undoStack.shift();
    }

    // Clear redo stack when a new action is performed
    this.redoStack = [];
    this.revision++;

    this.notifyChange();
  }

  /**
   * Undo the last command.
   * @returns true if undo was successful, false if nothing to undo
   */
  undo(): boolean {
    if (!this.canUndo() || this.isExecuting) {
      return false;
    }

    const command = this.undoStack.pop()!;

    this.isExecuting = true;
    try {
      command.undo();
    } catch (error) {
      // Restore the command on failure so the stack stays consistent.
      this.undoStack.push(command);
      throw error;
    } finally {
      this.isExecuting = false;
    }

    this.redoStack.push(command);
    this.revision++;
    this.notifyChange();

    return true;
  }

  /**
   * Redo the last undone command.
   * @returns true if redo was successful, false if nothing to redo
   */
  redo(): boolean {
    if (!this.canRedo() || this.isExecuting) {
      return false;
    }

    const command = this.redoStack.pop()!;

    this.isExecuting = true;
    try {
      command.execute();
    } catch (error) {
      // Restore the command on failure so the stack stays consistent.
      this.redoStack.push(command);
      throw error;
    } finally {
      this.isExecuting = false;
    }

    this.undoStack.push(command);
    this.revision++;
    this.notifyChange();

    return true;
  }

  /**
   * Check if undo is available.
   */
  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /**
   * Check if redo is available.
   */
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /**
   * Check if currently executing a command (during undo/redo).
   * Used to prevent recursive recording during undo/redo operations.
   */
  isExecutingCommand(): boolean {
    return this.isExecuting;
  }

  /**
   * Get the current history state.
   */
  getState(): HistoryState {
    return {
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
    };
  }

  /**
   * Clear all history.
   */
  clear(): void {
    if (this.undoStack.length === 0 && this.redoStack.length === 0) {
      return;
    }
    this.undoStack = [];
    this.redoStack = [];
    this.revision++;
    this.notifyChange();
  }

  /**
   * Get the description of the next undo action.
   */
  getUndoDescription(): string | null {
    if (this.undoStack.length === 0) {
      return null;
    }
    return this.undoStack[this.undoStack.length - 1].description;
  }

  /**
   * Get the description of the next redo action.
   */
  getRedoDescription(): string | null {
    if (this.redoStack.length === 0) {
      return null;
    }
    return this.redoStack[this.redoStack.length - 1].description;
  }

  /**
   * Notify listeners of history state change.
   */
  private notifyChange(): void {
    const state = this.getState();
    if (this.onHistoryChange) {
      this.onHistoryChange(state.canUndo, state.canRedo);
    }
    for (const subscriber of this.subscribers) {
      subscriber(state);
    }
  }
}
