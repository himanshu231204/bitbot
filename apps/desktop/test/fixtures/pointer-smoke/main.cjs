// Separate Windows-only Electron app; only a synthetic marker and no worker/media.
const assert = require("node:assert/strict");
const { app, BrowserWindow, ipcMain, screen } = require("electron");
const { PointerOverlay } = require("../../../dist/main/overlay/pointer-overlay.js");
const { mapTarget } = require("../../../dist/main/overlay/pointer-geometry.js");

// Diagnostics only: record what the manager's checks saw, since a failed
// window is destroyed before it can be inspected.
const trace = [];
const watch = (target, name, label) => {
  const original = target[name].bind(target);
  target[name] = (...args) => {
    const value = original(...args);
    trace.push(
      `${label}.${name}(${args.map((a) => JSON.stringify(a)).join(",")}) -> ${JSON.stringify(value)}`,
    );
    return value;
  };
};

app.on("window-all-closed", () => {});
app
  .whenReady()
  .then(async () => {
    if (process.platform !== "win32") throw new Error("Pointer Windows smoke requires Windows");
    const displays = screen.getAllDisplays().map((d) => ({
      id: String(d.id),
      physical: screen.dipToScreenRect(null, d.bounds),
      dip: d.bounds,
      scaleFactor: d.scaleFactor,
    }));
    const windows = [];
    const loaded = [];
    const overlay = new PointerOverlay({
      ipc: ipcMain,
      createWindow(options) {
        const win = new BrowserWindow(options);
        windows.push(win);
        const label = `win${windows.length - 1}`;
        for (const name of [
          "isContentProtected",
          "isFocused",
          "getOpacity",
          "getContentBounds",
          "isVisible",
        ])
          watch(win, name, label);
        for (const name of ["getURL", "getZoomFactor"]) watch(win.webContents, name, label);
        for (const event of [
          "did-start-navigation",
          "will-navigate",
          "will-redirect",
          "render-process-gone",
        ])
          win.webContents.on(event, (details) =>
            trace.push(
              `${label} event ${event} ${JSON.stringify({ url: details?.url, isMainFrame: details?.isMainFrame })}`,
            ),
          );
        for (const event of ["move", "resize", "closed"])
          win.on(event, () => trace.push(`${label} event ${event}`));
        loaded.push(
          new Promise((resolve, reject) => {
            win.webContents.once("did-finish-load", resolve);
            win.webContents.once("did-fail-load", () => reject(Error("Overlay load failed")));
          }),
        );
        return win;
      },
    });
    try {
      overlay.rebuild(displays, 0);
      let timer;
      await Promise.race([
        Promise.all(loaded),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("Overlay load timeout")), 4000);
        }),
      ]).finally(() => clearTimeout(timer));
      const display = displays.find((d) => d.id === String(screen.getPrimaryDisplay().id));
      assert.ok(display);
      const p = display.physical;
      const placement = mapTarget(
        { x: p.x + p.width / 2 - 20, y: p.y + p.height / 2 - 20, width: 40, height: 40 },
        displays,
      );
      assert.ok(placement);
      const result = await overlay.show(
        {
          kind: "show",
          generation: 1,
          commandId: "synthetic-smoke",
          placement,
          label: "BitBot synthetic guide",
        },
        new AbortController().signal,
      );
      assert.deepEqual(result, { ok: true });
      const visible = windows.filter((w) => !w.isDestroyed() && w.isVisible());
      assert.equal(visible.length, 1);
      assert.equal(visible[0].isContentProtected(), true);
      assert.equal(visible[0].isFocused(), false);
      assert.equal(visible[0].getOpacity(), 1);
      assert.deepEqual(visible[0].getContentBounds(), display.dip);
      const dom = await visible[0].webContents.executeJavaScript(
        '({label:document.getElementById("pointer-label").textContent, visibility:document.getElementById("pointer-annotation").getAttribute("visibility"), nodeVisible:typeof require!=="undefined",width:innerWidth,height:innerHeight,stroke:getComputedStyle(document.getElementById("pointer-ring")).stroke})',
      );
      assert.equal(dom.label, "BitBot synthetic guide");
      assert.equal(dom.visibility, "visible");
      assert.equal(dom.nodeVisible, false);
      assert.equal(dom.width, display.dip.width);
      assert.equal(dom.height, display.dip.height);
      assert.notEqual(dom.stroke, "none");
      // Same display, no clear: the window stays up and the cursor travels in place.
      const moved = mapTarget(
        { x: p.x + p.width / 2 + 100, y: p.y + p.height / 2 - 80, width: 40, height: 40 },
        displays,
      );
      assert.ok(moved);
      assert.deepEqual(
        await overlay.show(
          {
            kind: "show",
            generation: 2,
            commandId: "synthetic-travel",
            placement: moved,
            label: "BitBot travel guide",
            speed: "fast",
          },
          new AbortController().signal,
        ),
        { ok: true },
      );
      assert.equal(visible[0].isVisible(), true);
      assert.equal(visible[0].getOpacity(), 1);
      await new Promise((r) => setTimeout(r, 500));
      const travelled = await visible[0].webContents.executeJavaScript(
        '({label:document.getElementById("pointer-label").textContent, tip:document.getElementById("pointer-tip").getAttribute("transform"), tag:document.querySelector("#pointer-tag text").textContent})',
      );
      assert.equal(travelled.label, "BitBot travel guide");
      assert.equal(travelled.tag, "BitBot");
      assert.equal(travelled.tip, `translate(${moved.tip.x} ${moved.tip.y})`);
      assert.equal(visible[0].getOpacity(), 1);
      overlay.clear(3);
      assert.equal(
        windows.some((w) => !w.isDestroyed() && w.isVisible()),
        false,
      );
      assert.deepEqual(
        await overlay.show(
          {
            kind: "show",
            generation: 4,
            commandId: "synthetic-again",
            placement,
            label: "BitBot second guide",
          },
          new AbortController().signal,
        ),
        { ok: true },
      );
      assert.equal(
        await visible[0].webContents.executeJavaScript(
          'document.getElementById("pointer-label").textContent',
        ),
        "BitBot second guide",
      );
      overlay.clear(5);
      assert.equal(visible[0].isVisible(), false);
      console.log("BITBOT_POINTER_SMOKE ok");
    } finally {
      overlay.dispose();
    }
    app.exit(0);
  })
  .catch((e) => {
    console.error("pointer smoke failed:", e.message);
    console.error(
      `pointer smoke trace (expected page ${require("node:url").pathToFileURL(require("node:path").join(__dirname, "../../../dist/overlay/index.html"))}):`,
    );
    for (const line of trace.slice(-60)) console.error("  " + line);
    app.exit(1);
  });
