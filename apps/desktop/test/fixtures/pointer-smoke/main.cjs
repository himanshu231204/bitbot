// Separate Windows-only Electron app; only a synthetic marker and no worker/media.
const assert = require("node:assert/strict");
const { app, BrowserWindow, ipcMain, screen } = require("electron");
const { PointerOverlay } = require("../../../dist/main/pointer-overlay.js");
const { mapTarget } = require("../../../dist/main/pointer-geometry.js");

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
      overlay.clear(2);
      assert.equal(
        windows.some((w) => !w.isDestroyed() && w.isVisible()),
        false,
      );
      assert.deepEqual(
        await overlay.show(
          {
            kind: "show",
            generation: 3,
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
      overlay.clear(4);
      assert.equal(visible[0].isVisible(), false);
      console.log("BITBOT_POINTER_SMOKE ok");
    } finally {
      overlay.dispose();
    }
    app.exit(0);
  })
  .catch((e) => {
    console.error("pointer smoke failed:", e.message);
    app.exit(1);
  });
