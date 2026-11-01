import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import panes from "../site/demo/fixtures/panes.json";
import { buildDemoApp } from "./demo-build.ts";
import { chromePath } from "./chrome-path.ts";

// The canvas on the demo's fictional roster: a frame per workspace, the demo Bots in a frame of
// their own, each pane card with its last lines, a frame dragged by its header that stays where it
// was put after a reload, and a card that opens its pane in the pane view. No live session is read.
const app = mkdtempSync(join(tmpdir(), "herdr-canvas-"));
const evidence = process.env["UI_EVIDENCE_DIR"];

const openCanvas = async (page: Page) => {
  await page.getByRole("link", { name: "Canvas", exact: true }).click();
  await page.locator(".canvas-view").waitFor();
  await page.locator(".canvas-frame:visible").first().waitFor();
};

try {
  await buildDemoApp(app);
  const index = join(app, "index.html");
  writeFileSync(index, readFileSync(index, "utf8").replace(/<script type="module"/, '<script src="./demo-transport.js"></script><script type="module"'));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    let file: string;
    try { file = decodeURIComponent(path.slice(1)); } catch { return new Response("bad path", { status: 400 }); }
    if (!file || file.endsWith("/")) file += "index.html";
    if (file.split("/").includes("..") || file.includes("\\")) return new Response("bad path", { status: 400 });
    const body = Bun.file(join(app, file));
    if (await body.exists()) return new Response(body);
    // a page's address (/canvas) is the app's shell, as the real server serves it
    return /\.[a-z0-9]+$/i.test(file) ? new Response("not found", { status: 404 }) : new Response(Bun.file(join(app, "index.html")), { headers: { "content-type": "text/html" } });
  } });
  try {
    const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
    try {
      for (const theme of ["dark", "light"] as const) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", colorScheme: theme });
        try {
          await context.addInitScript((value) => { if (!localStorage.getItem("ovis:settings")) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme: value })); }, theme);
          const page = await context.newPage();
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          await page.goto(`http://127.0.0.1:${server.port}/?pane=${encodeURIComponent(panes.shell)}`);
          await openCanvas(page);
          assert.equal(new URL(page.url()).pathname, "/canvas", "the canvas has its own address");
          assert.equal(await page.locator(".pane-column").isHidden(), true, "the canvas stands in for the pane column");

          // a frame per workspace of the roster, each pane a card in its workspace's frame
          const roster = await page.evaluate(async () => (await (await fetch("/api/machines")).json()) as { machines: { snapshot: { workspaces: unknown[]; panes: unknown[] } | null }[] });
          const workspaces = roster.machines.reduce((sum, machine) => sum + (machine.snapshot?.workspaces.filter((w) => (machine.snapshot!.panes as { workspace_id: string }[]).some((p) => p.workspace_id === (w as { workspace_id: string }).workspace_id)).length ?? 0), 0);
          const paneCount = roster.machines.reduce((sum, machine) => sum + (machine.snapshot?.panes.length ?? 0), 0);
          assert.equal(await page.locator(".canvas-frame.is-workspace").count(), workspaces, "one frame per workspace");
          assert.equal(await page.locator(".canvas-card.is-pane").count(), paneCount, "one card per pane");
          // the demo's Bots, in their own frame
          await page.locator(".canvas-frame.is-bots .canvas-card.is-bot").first().waitFor();

          // the cards on screen read their last lines
          await page.waitForFunction(() => [...document.querySelectorAll(".canvas-card.is-pane .canvas-preview")].some((pre) => (pre.textContent ?? "").trim().length > 0), undefined, { timeout: 15000 });

          // until something is moved, the layout follows the screen: a narrower window lays it out again and still shows it all
          const inside = async (what: string) => {
            const view = (await page.locator(".canvas-board").boundingBox())!;
            for (const one of await page.locator(".canvas-frame").all()) {
              const box = (await one.boundingBox())!;
              assert.ok(box.x >= view.x - 1 && box.y >= view.y - 1 && box.x + box.width <= view.x + view.width + 1 && box.y + box.height <= view.y + view.height + 1, `${what} shows every frame`);
            }
          };
          await inside("the first look");
          // the board at its new width, and two frames drawn since: the layout has followed it
          const resized = async (width: number) => {
            const board = await page.evaluate(() => document.querySelector(".canvas-board")!.clientWidth);
            await page.setViewportSize({ width, height: 900 });
            await page.waitForFunction((was) => document.querySelector(".canvas-board")!.clientWidth !== was, board);
            await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          };
          await resized(1200);
          await inside("a narrower window");
          await resized(1440);

          // drag a frame by its header: it moves, the others stay put, and it stays there after a reload
          const frame = page.locator(".canvas-frame.is-workspace").first();
          const other = page.locator(".canvas-frame.is-workspace").last();
          const otherBefore = (await other.boundingBox())!;
          const label = await frame.locator(".canvas-frame-head").textContent();
          const before = (await frame.boundingBox())!;
          const head = (await frame.locator(".canvas-frame-head").boundingBox())!;
          await page.mouse.move(head.x + 20, head.y + head.height / 2);
          await page.mouse.down();
          await page.mouse.move(head.x + 140, head.y + head.height / 2 + 90, { steps: 8 });
          await page.mouse.up();
          const after = (await frame.boundingBox())!;
          assert.ok(after.x - before.x > 60 && after.y - before.y > 40, `the frame moved (${before.x},${before.y} → ${after.x},${after.y})`);
          const otherAfter = (await other.boundingBox())!;
          assert.ok(Math.abs(otherAfter.x - otherBefore.x) < 2 && Math.abs(otherAfter.y - otherBefore.y) < 2, "the other frames stay where they were");
          // a pan of the board moves everything together
          const board = (await page.locator(".canvas-board").boundingBox())!;
          await page.mouse.move(board.x + board.width - 30, board.y + board.height - 30);
          await page.mouse.down();
          await page.mouse.move(board.x + board.width - 130, board.y + board.height - 30, { steps: 5 });
          await page.mouse.up();
          const panned = (await frame.boundingBox())!;
          assert.ok(Math.abs(after.x - panned.x - 100) < 3 && Math.abs(after.y - panned.y) < 3, "a drag on the board pans it");
          // the view is remembered once it stops moving: wait until the stored one is the one on screen
          await page.waitForFunction(() => {
            const stored = JSON.parse(localStorage.getItem("ovis:canvas") ?? "null") as { view: { x: number; y: number } | null } | null;
            const shown = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec((document.querySelector(".canvas-world") as HTMLElement).style.transform);
            return stored?.view != null && shown !== null && Math.abs(stored.view.x - Number(shown[1])) < 0.5 && Math.abs(stored.view.y - Number(shown[2])) < 0.5;
          });
          await page.reload();
          await page.locator(".canvas-frame").first().waitFor();
          const kept = page.locator(".canvas-frame.is-workspace").filter({ has: page.locator(".canvas-frame-head", { hasText: label! }) }).first();
          const reloaded = (await kept.boundingBox())!;
          assert.ok(Math.abs(reloaded.x - panned.x) < 3 && Math.abs(reloaded.y - panned.y) < 3, "the frame and the view are where they were left");

          // zoom: the buttons, then Fit everything, then Reset layout
          const zoom = page.locator(".canvas-zoom");
          const z0 = await zoom.textContent();
          await page.getByRole("button", { name: "Zoom the canvas in" }).click();
          assert.notEqual(await zoom.textContent(), z0, "zoomed in");
          await page.getByRole("button", { name: "Fit everything" }).click();
          await inside("Fit everything");
          await page.getByRole("button", { name: "Reset layout" }).click();
          assert.equal(await page.evaluate(() => localStorage.getItem("ovis:canvas")), JSON.stringify({ frames: {}, view: null }), "Reset layout forgets every place");

          await page.waitForFunction(() => [...document.querySelectorAll(".canvas-card.is-pane .canvas-preview")].filter((pre) => (pre.textContent ?? "").trim().length > 0).length >= 3, undefined, { timeout: 15000 });
          if (evidence) { mkdirSync(evidence, { recursive: true }); await page.screenshot({ path: join(evidence, `canvas-${theme}.png`) }); }

          // a card opens its pane in the pane view, and the canvas steps aside
          const card = page.locator(`.canvas-card.is-pane`).filter({ hasText: /./ }).first();
          await card.click();
          await page.locator(".canvas-view").waitFor({ state: "detached" });
          assert.equal(new URL(page.url()).pathname, "/", "back on the pane view");
          assert.equal(await page.locator(".pane-column").isVisible(), true);

          // Back returns to the canvas
          await page.goBack();
          await page.locator(".canvas-view").waitFor();
          assert.deepEqual(errors, [], "no page errors");
          console.log(`ok canvas ${theme}: ${workspaces} frames, ${paneCount} cards, previews, drag, pan, reload, zoom, fit, reset, open`);
        } finally { await context.close(); }
      }
      // a phone: the canvas opens from the drawer and fits its width
      const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "en-US" });
      try {
        await phone.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" })));
        const page = await phone.newPage();
        await page.goto(`http://127.0.0.1:${server.port}/?pane=${encodeURIComponent(panes.shell)}`);
        await page.getByRole("button", { name: "Open workspace list", exact: true }).click();
        await openCanvas(page);
        // the drawer closes itself when the canvas opens
        await page.waitForFunction(() => { const drawer = document.querySelector("aside"); return drawer === null || drawer.getBoundingClientRect().right <= 1; });
        // a phone gets one column that scrolls, as a page does: no board to pan, every pane a card
        await page.locator(".canvas-list").waitFor();
        assert.equal(await page.locator(".canvas-board").isHidden(), true, "no board on a phone");
        assert.equal(await page.getByRole("button", { name: "Fit everything" }).count(), 0, "no zoom tools on a phone");
        const phonePanes = await page.evaluate(async () => ((await (await fetch("/api/machines")).json()) as { machines: { snapshot: { panes: unknown[] } | null }[] }).machines.reduce((sum, m) => sum + (m.snapshot?.panes.length ?? 0), 0));
        assert.equal(await page.locator(".canvas-list .canvas-card.is-pane").count(), phonePanes, `every pane a card (${await page.locator(".canvas-list .canvas-card.is-pane").count()} of ${phonePanes})`);
        await page.waitForFunction(() => [...document.querySelectorAll(".canvas-list .canvas-preview")].some((pre) => (pre.textContent ?? "").trim().length > 0), undefined, { timeout: 15000 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll on a phone");
        if (evidence) await page.screenshot({ path: join(evidence, "canvas-phone.png") });
        console.log("ok canvas phone");
      } finally { await phone.close(); }
    } finally { await browser.close(); }
  } finally { server.stop(true); }
} finally {
  rmSync(app, { recursive: true, force: true });
}
