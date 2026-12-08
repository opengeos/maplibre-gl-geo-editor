async (page) => {
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  await page.setViewportSize({ width: 1100, height: 760 });

  const load = async () => {
    await page.goto("http://127.0.0.1:5173/tests/browser/selection.html");
    await page.waitForFunction(() =>
      window.selectionTest?.map
        .queryRenderedFeatures()
        .some((f) => f.id === "target-polygon"),
    );
  };
  const useTool = async (mode) => {
    await page.locator(`[data-mode="${mode}"]`).click();
    await page.waitForFunction(
      (name) =>
        window.selectionTest.editor.getState().activeEditMode === name &&
        Object.keys(window.selectionTest.gm.actionInstances).some((key) =>
          key.startsWith("edit__"),
        ),
      mode,
    );
    // Geoman adds the vertex handles shortly after the mode starts.
    await page.waitForTimeout(500);
  };
  const drag = async (from, to) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 10 });
    await page.mouse.up();
  };
  const geometry = () =>
    page.evaluate(() =>
      JSON.stringify(
        window.selectionTest.editor
          .getFeatures()
          .features.map((f) => f.geometry),
      ),
    );
  const undoCount = () =>
    page.evaluate(
      () => window.selectionTest.editor.getHistoryState().undoCount,
    );
  const waitForUndoCount = (count) =>
    page.waitForFunction(
      (expected) =>
        window.selectionTest.editor.getHistoryState().undoCount === expected,
      count,
    );

  const tools = {
    drag: () => drag([400, 350], [600, 450]),
    change: () => drag([300, 250], [250, 200]),
    rotate: () => drag([300, 250], [350, 200]),
    cut: async () => {
      // Draw a cutting square over the polygon's top-right corner.
      const ring = [
        [450, 200],
        [600, 200],
        [600, 350],
        [450, 350],
        [450, 200],
      ];
      for (const [x, y] of ring) {
        await page.mouse.move(x, y, { steps: 4 });
        await page.mouse.click(x, y);
        await page.waitForTimeout(150);
      }
    },
  };

  const results = [];
  for (const [mode, act] of Object.entries(tools)) {
    await load();
    const start = await geometry();
    await useTool(mode);
    await act();
    await waitForUndoCount(1).catch(() => {});
    check((await undoCount()) === 1, `${mode}: edit not recorded`);
    const edited = await geometry();
    check(edited !== start, `${mode}: the tool changed nothing`);

    await page.evaluate(() => window.selectionTest.editor.undo());
    check((await geometry()) === start, `${mode}: undo missed the start`);
    await page.evaluate(() => window.selectionTest.editor.redo());
    check((await geometry()) === edited, `${mode}: redo missed the edit`);

    const errors = await page.evaluate(() => window.selectionTest.errors);
    check(errors.length === 0, `${mode}: ${errors.join("; ")}`);
    results.push({ tool: mode, undo: "restores the start", redo: "passed" });
  }

  // Pressing a vertex without moving it is not an edit.
  await load();
  await useTool("change");
  await page.mouse.move(300, 250);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(500);
  check((await undoCount()) === 0, "a press without a move was recorded");
  results.push({ tool: "change", press: "records nothing" });

  return results;
}
