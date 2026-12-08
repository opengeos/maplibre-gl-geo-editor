async (page) => {
  const check = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  await page.setViewportSize({ width: 1100, height: 760 });

  // Load the fixture and select the polygon, which opens the attribute panel.
  const selectPolygon = async () => {
    await page.goto("http://127.0.0.1:5173/tests/browser/selection.html");
    await page.waitForFunction(() =>
      window.selectionTest?.map
        .queryRenderedFeatures()
        .some((f) => f.id === "target-polygon"),
    );
    await page.locator('[data-mode="select"]').click();
    await page.mouse.click(400, 350);
    await page.waitForFunction(
      () => window.selectionTest.editor.getSelectedFeatures().length === 1,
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
  };
  const drag = async (from, to) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
  };
  // The highlight source, the selection and Geoman must all hold one geometry.
  const read = () =>
    page.evaluate(async () => {
      const t = window.selectionTest;
      const data = await t.map
        .getSource("geo-editor-selection-source")
        .getData();
      return {
        highlight: JSON.stringify(data.features.map((f) => f.geometry)),
        selected: JSON.stringify(
          t.editor.getSelectedFeatures().map((f) => f.geometry),
        ),
        actual: JSON.stringify(
          t.editor.getFeatures().features.map((f) => f.geometry),
        ),
        errors: t.errors,
      };
    });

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
    await selectPolygon();
    const before = await read();
    check(before.highlight === before.actual, `${mode}: no highlight`);
    await useTool(mode);
    await act();
    await page.waitForFunction(
      (start) =>
        JSON.stringify(
          window.selectionTest.editor
            .getFeatures()
            .features.map((f) => f.geometry),
        ) !== start,
      before.actual,
    );
    // Geoman reports the last step of an edit asynchronously; give the
    // selection a moment to catch up before judging it stale.
    await page
      .waitForFunction(
        () => {
          const { editor } = window.selectionTest;
          const geometries = (features) =>
            JSON.stringify(features.map((f) => f.geometry));
          return (
            geometries(editor.getSelectedFeatures()) ===
            geometries(editor.getFeatures().features)
          );
        },
        null,
        { timeout: 3000 },
      )
      .catch(() => {});
    const after = await read();
    check(after.errors.length === 0, `${mode}: ${after.errors.join("; ")}`);
    check(after.selected === after.actual, `${mode}: stale selection`);
    check(after.highlight === after.actual, `${mode}: stale highlight`);
    await page.screenshot({ path: `.playwright-cli/selection-${mode}.png` });
    results.push({ tool: mode, highlight: "follows the feature" });
  }
  return results;
}
