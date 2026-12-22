// End-to-end milestone cases (#16): the built desktop app with the Python
// worker's fake Live session, driven through its window. Each test starts its
// own app, so a failure leaves nothing behind for the next one.
//   npm run e2e -w @bitbot/desktop        (Windows, macOS, or Linux with a display)
//   xvfb-run -a npm run e2e -w @bitbot/desktop   (headless Linux)
// Needs Python with the worker's test requirements. No credentials, mic or network.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  ask,
  expectEventually,
  finish,
  fixture,
  launch,
  nodeIds,
  recordSpeechAudio,
  startSession,
  waitForNodes,
} from "./harness.mjs";

let session;
afterEach(async (t) => {
  if (session) await finish(session, !t.passed);
  session = undefined;
});

const text = (page, selector) => page.locator(selector).textContent();

/** Where each edge starts and ends on screen, and where its nodes' handles are. */
function readEdges(page) {
  return page.evaluate(() => {
    const centre = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    return [...document.querySelectorAll("#canvas .react-flow__edge")].map((edge) => {
      // The edge's label for assistive tech names its nodes by ID: "Edge from mic to live".
      const [, from, to] = /^Edge from (.+) to (.+)$/.exec(edge.getAttribute("aria-label")) ?? [];
      const path = edge.querySelector("path.react-flow__edge-path");
      const m = path.getScreenCTM();
      const at = (len) => {
        const p = path.getPointAtLength(len);
        return { x: p.x * m.a + m.e, y: p.y * m.d + m.f };
      };
      const handle = (id, kind) =>
        centre(
          document.querySelector(`.react-flow__node[data-id="${id}"] .react-flow__handle.${kind}`),
        );
      return {
        from,
        to,
        start: at(0),
        end: at(path.getTotalLength()),
        sourceHandle: handle(from, "source"),
        targetHandle: handle(to, "target"),
      };
    });
  });
}

const near = (a, b, px = 8) => Math.hypot(a.x - b.x, a.y - b.y) <= px;

test("a first run explains the choices, and the demo starts without a key", async () => {
  session = await launch({}, { welcome: true });
  const { page } = session;
  assert.match(await text(page, "#welcome"), /Nothing is captured or sent/);
  assert.equal(await page.locator("#dry-run-badge").isVisible(), true);
  await page.getByRole("button", { name: "Try the demo" }).click();
  await page.locator("#welcome").waitFor({ state: "detached" });
  await expectEventually(page, "the demo session", async () => {
    const seen = await text(page, "#status");
    return { ok: /listening/i.test(seen), seen };
  });
  assert.equal(await page.evaluate(() => window.bitbot.welcomeNeeded()), false);
});

test("a fixed transcript draws the diagram, and an edge follows its node when it moves", async () => {
  session = await launch();
  const { page } = session;
  assert.equal(await page.locator("#bar-expand").getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator("#ask-text").isVisible(), false);
  assert.equal(await page.locator("#screen-status").isVisible(), true);
  assert.equal(await page.locator("#mic-status").isVisible(), true);
  if (process.env.BITBOT_E2E_COMPACT_SCREENSHOT) {
    await page.screenshot({ path: process.env.BITBOT_E2E_COMPACT_SCREENSHOT });
  }
  await startSession(page);
  await page.locator("#bar-expand").click();
  await page.evaluate(() => window.bitbot.sendText("Mic se model tak ka flow draw karo"));
  await waitForNodes(page, ["mic", "live", "model"]);
  assert.equal(await page.locator("#bar-expand").getAttribute("aria-expanded"), "true");
  await page.locator("#canvas").scrollIntoViewIfNeeded();
  await expectEventually(page, "expanded window bounds", async () => {
    const height = await page.evaluate(() => window.outerHeight);
    return { ok: height > 180, seen: height };
  });
  if (process.env.BITBOT_E2E_EXPANDED_SCREENSHOT) {
    await page.screenshot({ path: process.env.BITBOT_E2E_EXPANDED_SCREENSHOT });
  }

  const before = await expectEventually(page, "both edges to be drawn", async () => {
    const edges = await readEdges(page);
    return { ok: edges.length === 2, seen: edges.length, value: edges };
  });
  assert.deepEqual(
    before.map((e) => [e.from, e.to]),
    [
      ["mic", "live"],
      ["live", "model"],
    ],
  );
  for (const e of before) {
    assert.ok(near(e.start, e.sourceHandle), `edge ${e.from}->${e.to} starts at its source`);
    assert.ok(near(e.end, e.targetHandle), `edge ${e.from}->${e.to} ends at its target`);
  }

  // Drag the middle node well below the others.
  const box = await page.locator('#canvas .react-flow__node[data-id="live"]').boundingBox();
  const grab = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 10, grab.y + 40, { steps: 4 });
  await page.mouse.move(grab.x + 20, grab.y + 100, { steps: 6 });
  await page.mouse.up();

  const after = await expectEventually(page, "the moved node's edges to be redrawn", async () => {
    const edges = await readEdges(page);
    const moved = await page.locator('#canvas .react-flow__node[data-id="live"]').boundingBox();
    return { ok: moved.y - box.y > 50, seen: { dy: moved.y - box.y }, value: edges };
  });
  assert.deepEqual(
    after.map((e) => [e.from, e.to]),
    [
      ["mic", "live"],
      ["live", "model"],
    ],
    "the same two edges, still named by node ID",
  );
  for (const e of after) {
    assert.ok(near(e.start, e.sourceHandle), `edge ${e.from}->${e.to} still starts at its source`);
    assert.ok(near(e.end, e.targetHandle), `edge ${e.from}->${e.to} still ends at its target`);
  }
  assert.notDeepEqual(after[0].end, before[0].end, "the edge into the moved node moved with it");
  const node = page.locator('#canvas .react-flow__node[data-id="live"]');
  const transform = await node.evaluate((el) => el.style.transform);
  await page.locator("#bar-expand").click();
  assert.equal(await node.isVisible(), false);
  await page.locator("#bar-expand").click();
  assert.equal(
    await node.evaluate((el) => el.style.transform),
    transform,
    "local node position is retained",
  );
});

test("an invalid edge shows a recoverable error and the session keeps working", async () => {
  session = await launch();
  const { page } = session;
  await startSession(page);
  await ask(page, "broken diagram please");
  await expectEventually(page, "the error notice", async () => {
    const notice = (await text(page, "#notice")).trim();
    return { ok: notice !== "", seen: notice };
  });
  assert.deepEqual(await nodeIds(page), [], "the broken diagram was not drawn");
  assert.match(await text(page, "#notice"), /broken arrow/);

  // Recoverable: the next request still works.
  await ask(page, "Mic se model tak ka flow draw karo");
  await waitForNodes(page, ["mic", "live", "model"]);
});

test("Stop during speech, then a new request: the late old result is dropped", async () => {
  session = await launch({ BITBOT_FAKE_SCRIPT: fixture("e2e-stale.json") });
  const { page } = session;
  await startSession(page);
  const speech = await recordSpeechAudio(page);

  await ask(page, "give me the old answer");
  await expectEventually(page, "the old answer to start playing", async () => {
    const events = await speech();
    return { ok: events.includes("chunk"), seen: events };
  });
  // The request itself already flushed playback; only a new flush counts for Stop.
  const beforeStop = await speech();
  assert.equal(beforeStop.filter((e) => e === "chunk").length, 1, "only the first chunk arrived");
  // click() waits until the Stop button is enabled, which it is while BitBot speaks.
  await page.locator("#stop").click();
  await expectEventually(page, "a new Stop flush and Listening state", async () => {
    const events = await speech();
    const status = await text(page, "#status");
    return {
      ok: events.slice(beforeStop.length).includes("flush") && /listening/i.test(status),
      seen: { events, status },
    };
  });

  await ask(page, "now the new answer");
  await waitForNodes(page, ["new-a", "new-b"]);

  // The old turn's late audio (1.2 s) and diagram (1.3 s) arrive in this window.
  await page.waitForTimeout(2500);
  assert.deepEqual(
    await nodeIds(page),
    ["new-a", "new-b"],
    "the old diagram never replaced the new one",
  );
  assert.doesNotMatch(await page.locator("#canvas").innerText(), /Old [AB]/);
  const events = await speech();
  assert.ok(
    !events.slice(beforeStop.length).includes("chunk"),
    `the old answer's late audio was played after Stop: ${JSON.stringify(events)}`,
  );
});

test("a worker that cannot start is reported, and BitBot stays open", async () => {
  // Node cannot run `-m bitbot_worker`, so the worker process exits straight away.
  session = await launch({ BITBOT_PYTHON: process.execPath });
  const { page } = session;
  await page.locator("#session").click();
  await expectEventually(page, "a worker failure message", async () => {
    const notice = (await text(page, "#notice")).trim();
    const status = (await text(page, "#status")).trim();
    return {
      ok: /worker stopped/i.test(notice),
      seen: { notice, status },
    };
  });
  assert.equal(await page.locator("#session").isEnabled(), true, "the window still responds");
  assert.deepEqual(await nodeIds(page), []);
});
