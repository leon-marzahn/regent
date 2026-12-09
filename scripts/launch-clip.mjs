#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { root, settle, startInstance, VIEWPORTS } from "./pr-shots/instance.mjs";

const USAGE = `Records the launch demo clip from a throwaway demo-mode instance (REGENT_DEMO=1).

  node scripts/launch-clip.mjs [--out docs/images/launch] [--keep]

Writes demo.mp4 (1440 wide, H.264, muted, captions burned in), demo-poster.png
and demo.gif to --out. Needs ffmpeg and ffprobe with libx264 on PATH and Chromium
for playwright-core 1.63 (bunx playwright@1.63.0 install chromium).`;

const [, VIEWPORT] = VIEWPORTS.find(([name]) => name === "desktop");
const FPS = 30;
const MAX_SECONDS = 60;
const MAX_MP4_BYTES = 8_000_000;
const MAX_GIF_BYTES = 5_000_000;
const GIF_WIDTH = 800;
const GIF_FPS = 6;
const DEMO_KEY = "sk-regent-demo-laptop-0000000000";
const DEMO_MODEL = "demo-smart";
const DEMO_PROMPT = "Hello from Regent";
const TITLE_CARD = {
  title: "Elizabeth's Proxy",
  subtitle:
    "One endpoint for every AI provider.\nSelf-hosted and open source.\ngithub.com/leon-marzahn/regent",
};

const OVERLAY_FONT = `system-ui, -apple-system, "Segoe UI", sans-serif`;
const CAPTION_CSS = `
  #clip-caption { position: fixed; left: 50%; bottom: 40px; transform: translateX(-50%);
    z-index: 2147483647; max-width: 1100px; padding: 18px 30px; border-radius: 14px;
    background: rgba(20, 16, 18, 0.88); color: #fff; text-align: center;
    font: 600 34px/1.25 ${OVERLAY_FONT}; box-shadow: 0 12px 40px rgba(0, 0, 0, 0.3);
    transition: opacity 0.35s ease; pointer-events: none; }
  #clip-caption:empty { opacity: 0; }
  #clip-caption.top { bottom: auto; top: 20px; }`;
const CURSOR_CSS = `
  #clip-cursor { position: fixed; z-index: 2147483647; width: 22px; height: 22px;
    margin: -11px 0 0 -11px; border-radius: 50%; background: rgba(20, 16, 18, 0.35);
    border: 2px solid #fff; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35); pointer-events: none;
    transition: transform 0.12s ease; }
  #clip-cursor.down { transform: scale(0.7); }
  body:has(#clip-title, #clip-terminal) #clip-cursor { display: none; }`;
const TERMINAL_CSS = `
  #clip-terminal { position: fixed; left: 50%; top: 130px; transform: translateX(-50%);
    width: 1040px; z-index: 2147483646; border-radius: 14px; overflow: hidden;
    background: #17141a; color: #ece6e9; box-shadow: 0 24px 70px rgba(0, 0, 0, 0.4);
    pointer-events: none; font: 500 19px/1.55 ui-monospace, "SF Mono", Menlo, monospace; }
  #clip-terminal .bar { height: 34px; background: #26222a; }
  #clip-terminal pre { margin: 0; padding: 22px 30px 28px; white-space: pre-wrap; font: inherit; }
  #clip-terminal .reply { color: #9fe3b8; }`;
const TITLE_CSS = `
  #clip-title { position: fixed; inset: 0; z-index: 2147483646; display: flex;
    flex-direction: column; align-items: center; justify-content: center; gap: 28px;
    padding: 0 120px; text-align: center; background: rgba(20, 16, 18, 0.82); color: #fff;
    animation: clip-fade 0.5s ease both; }
  #clip-title h1 { margin: 0; font: 700 136px/1.05 Georgia, "Times New Roman", serif;
    letter-spacing: -0.02em; }
  #clip-title p { margin: 0; white-space: pre-line; font: 500 58px/1.3 ${OVERLAY_FONT};
    color: #f1d9e1; }
  @keyframes clip-fade { from { opacity: 0; } to { opacity: 1; } }`;

const { values: args } = parseArgs({
  options: {
    out: { type: "string", default: "docs/images/launch" },
    keep: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}

async function main() {
  const outDir = resolve(root, args.out);
  mkdirSync(outDir, { recursive: true });
  const instance = await startInstance({ demo: true, mode: "prod", keep: args.keep });
  try {
    const framesDir = join(instance.scratch, "frames");
    const recording = await recordStory(instance, framesDir);
    const mp4 = join(outDir, "demo.mp4");
    encodeMp4(recording, framesDir, mp4);
    encodeGif(mp4, join(outDir, "demo.gif"));
    await renderPoster(instance, join(outDir, "demo-poster.png"));
    report(outDir);
  } finally {
    await instance.stop();
    if (args.keep) console.log(`kept ${instance.scratch}`);
  }
}

function installCaption(css) {
  const mount = () => {
    if (document.getElementById("clip-caption")) return;
    const style = document.createElement("style");
    style.textContent = css;
    const caption = document.createElement("div");
    caption.id = "clip-caption";
    caption.textContent = sessionStorage.getItem("clip-caption") ?? "";
    caption.classList.toggle("top", sessionStorage.getItem("clip-caption-place") === "top");
    document.head.append(style);
    document.body.append(caption);
  };
  window.__clipCaption = (text, place) => {
    mount();
    sessionStorage.setItem("clip-caption", text);
    sessionStorage.setItem("clip-caption-place", place);
    const caption = document.getElementById("clip-caption");
    caption.textContent = text;
    caption.classList.toggle("top", place === "top");
  };
  addEventListener("DOMContentLoaded", mount);
}

function installCursor(css) {
  const cursor = () => document.getElementById("clip-cursor");
  const mount = () => {
    if (cursor()) return;
    const style = document.createElement("style");
    style.textContent = css;
    const dot = document.createElement("div");
    dot.id = "clip-cursor";
    const [x, y] = JSON.parse(sessionStorage.getItem("clip-cursor") ?? "[720, 450]");
    dot.style.left = `${x}px`;
    dot.style.top = `${y}px`;
    document.head.append(style);
    document.body.append(dot);
  };
  addEventListener("DOMContentLoaded", mount);
  addEventListener("mousemove", (e) => {
    mount();
    sessionStorage.setItem("clip-cursor", JSON.stringify([e.clientX, e.clientY]));
    cursor().style.left = `${e.clientX}px`;
    cursor().style.top = `${e.clientY}px`;
  });
  addEventListener("mousedown", () => cursor()?.classList.add("down"));
  addEventListener("mouseup", () => cursor()?.classList.remove("down"));
}

async function showTerminal({ css, command, reply }) {
  const box = document.createElement("div");
  box.id = "clip-terminal";
  const style = document.createElement("style");
  style.textContent = css;
  const bar = document.createElement("div");
  bar.className = "bar";
  const pre = document.createElement("pre");
  const typed = document.createTextNode("");
  const answer = document.createElement("span");
  answer.className = "reply";
  pre.append(typed, answer);
  box.append(style, bar, pre);
  document.body.append(box);
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  for (const word of command.split(/(?<=[ \n])/)) {
    typed.data += word;
    await pause(word.endsWith("\n") ? 220 : 45);
  }
  await pause(600);
  answer.textContent = `\n\n${reply}`;
}

function showTitleCard({ css, title, subtitle }) {
  const scrim = document.createElement("div");
  scrim.id = "clip-title";
  const style = document.createElement("style");
  style.textContent = css;
  const heading = document.createElement("h1");
  heading.textContent = title;
  const line = document.createElement("p");
  line.textContent = subtitle;
  scrim.append(style, heading, line);
  document.body.append(scrim);
}

class Director {
  constructor(page) {
    this.page = page;
  }

  caption(text, place = "bottom") {
    return this.page.evaluate(([t, p]) => window.__clipCaption(t, p), [text, place]);
  }

  hold(ms) {
    return this.page.waitForTimeout(ms);
  }

  async point(selector) {
    const box = await this.page.locator(selector).first().boundingBox({ timeout: 15_000 });
    if (!box) throw new Error(`not visible: ${selector}`);
    await this.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 25 });
    await this.hold(250);
  }

  async click(selector) {
    await this.point(selector);
    await this.page.mouse.down();
    await this.hold(90);
    await this.page.mouse.up();
  }

  async navTo(href) {
    await this.click(`aside a[href='${href}'], nav a[href='${href}']`);
    await this.page.waitForURL(`**${href}*`);
    await this.hold(300);
  }

  centerOn(selector) {
    return this.page
      .locator(selector)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "smooth" }));
  }

  async terminal({ command, reply }) {
    await this.page.evaluate(showTerminal, { css: TERMINAL_CSS, command, reply });
  }

  closeTerminal() {
    return this.page.evaluate(() => document.getElementById("clip-terminal")?.remove());
  }

  titleCard() {
    return this.page.evaluate(showTitleCard, { css: TITLE_CSS, ...TITLE_CARD });
  }
}

function scenes(request) {
  return [
    {
      caption: "Elizabeth's Proxy: one OpenAI-compatible endpoint for 40+ AI providers",
      act: async (d) => {
        await d.hold(800);
        await d.point("text=/v1");
        await d.hold(1_800);
      },
    },
    {
      caption: "Any OpenAI client works: send a request with a Regent key",
      act: async (d) => {
        await d.terminal(request);
        await d.hold(2_800);
        await d.closeTerminal();
      },
    },
    {
      route: "/dashboard/providers",
      caption: "Behind it: your API keys and subscription accounts, each with its status",
      act: async (d) => {
        await d.hold(800);
        await d.click("main button[data-id] >> nth=1");
        await d.hold(3_000);
      },
    },
    {
      route: "/dashboard/combos",
      caption: "Combos fall back to the next model or account when one runs out",
      act: async (d) => {
        await d.click("text=coding");
        await d.hold(3_500);
      },
    },
    {
      route: "/dashboard/endpoint",
      caption: "Give a teammate or customer their own key, with a price plan and a budget",
      place: "top",
      act: async (d) => {
        await d.centerOn("text=Team share (demo)");
        await d.hold(800);
        await d.point("text=/charged/");
        await d.hold(3_000);
      },
    },
    {
      route: "/dashboard/usage",
      caption: "Every request is logged: tokens, cost, latency and the route it took",
      act: async (d) => {
        await d.click("text=7d");
        await d.hold(1_500);
        await d.click("button[data-req]:not([disabled])");
        await d.hold(4_000);
      },
    },
    {
      caption: "",
      act: async (d) => {
        await d.titleCard();
        await d.hold(3_000);
      },
    },
  ];
}

async function recordStory(instance, framesDir) {
  mkdirSync(framesDir, { recursive: true });
  const request = await sendDemoRequest(instance.base);
  const context = await instance.newContext("desktop", "light", {
    reducedMotion: "no-preference",
  });
  await context.addInitScript(installCaption, CAPTION_CSS);
  await context.addInitScript(installCursor, CURSOR_CSS);
  const page = await context.newPage();
  await page.goto(`${instance.base}/dashboard/endpoint`, { waitUntil: "load" });
  await settle(page);

  const director = new Director(page);
  const recorder = await startScreencast(context, page, framesDir);
  for (const scene of scenes(request)) {
    if (scene.route) {
      await director.caption("");
      await director.navTo(scene.route);
    }
    await director.caption(scene.caption, scene.place);
    await scene.act(director);
  }
  const recording = await recorder.stop();
  await context.close();
  return recording;
}

async function sendDemoRequest(base) {
  const url = `${base}/v1/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${DEMO_KEY}` },
    body: JSON.stringify({
      model: DEMO_MODEL,
      messages: [{ role: "user", content: DEMO_PROMPT }],
    }),
  });
  if (!res.ok) throw new Error(`demo request failed: ${res.status} ${await res.text()}`);
  const body = await res.json();
  const command = [
    `$ curl ${url} \\`,
    `    -H "Authorization: Bearer ${DEMO_KEY}" \\`,
    `    -d '{"model": "${DEMO_MODEL}", "messages": [{"role": "user", "content": "${DEMO_PROMPT}"}]}'`,
  ].join("\n");
  const reply = [
    `"model": "${body.model}",`,
    `"content": "${body.choices[0].message.content}",`,
    `"usage": { "total_tokens": ${body.usage.total_tokens} }`,
  ].join("\n");
  return { command, reply };
}

async function startScreencast(context, page, dir) {
  const cdp = await context.newCDPSession(page);
  const frames = [];
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = join(dir, `${String(frames.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, at: metadata.timestamp });
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: VIEWPORT.width,
    maxHeight: VIEWPORT.height,
    everyNthFrame: 1,
  });
  return {
    async stop() {
      const end = Date.now() / 1000;
      await cdp.send("Page.stopScreencast");
      await cdp.detach();
      if (frames.length === 0) throw new Error("screencast captured no frames");
      return { frames, end };
    },
  };
}

function encodeMp4({ frames, end }, framesDir, out) {
  const list = frames
    .map((f, i) => {
      const next = frames[i + 1]?.at ?? end;
      return `file '${f.file}'\nduration ${Math.max(next - f.at, 1 / FPS).toFixed(4)}`;
    })
    .concat(`file '${frames.at(-1).file}'`)
    .join("\n");
  const listFile = join(framesDir, "frames.txt");
  writeFileSync(listFile, `ffconcat version 1.0\n${list}\n`);
  run("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listFile,
    "-vf",
    `fps=${FPS},scale=${VIEWPORT.width}:-2:flags=lanczos:out_range=tv,format=yuv420p`,
    "-color_range",
    "tv",
    "-c:v",
    "libx264",
    "-preset",
    "slow",
    "-crf",
    "24",
    "-tune",
    "stillimage",
    "-movflags",
    "+faststart",
    "-an",
    out,
  ]);
}

function encodeGif(mp4, out) {
  const filters = `fps=${GIF_FPS},scale=${GIF_WIDTH}:-1:flags=lanczos`;
  run("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    mp4,
    "-filter_complex",
    `${filters},split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`,
    "-loop",
    "0",
    out,
  ]);
}

async function renderPoster(instance, out) {
  const context = await instance.newContext("desktop", "light");
  const page = await context.newPage();
  await page.goto(`${instance.base}/dashboard/providers`, { waitUntil: "load" });
  await page.locator("main button[data-id]").first().waitFor({ timeout: 60_000 });
  await settle(page);
  await page.evaluate(showTitleCard, { css: TITLE_CSS, ...TITLE_CARD });
  await page.screenshot({ path: out });
  await context.close();
}

function run(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (r.error) throw new Error(`${cmd} could not run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} exited ${r.status}`);
  return r.stdout;
}

function report(dir) {
  const probe = run("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration:stream=width",
    "-of",
    "json",
    join(dir, "demo.mp4"),
  ]);
  const info = JSON.parse(probe);
  const seconds = Number(info.format.duration);
  const { width } = info.streams[0];
  const mp4Bytes = statSync(join(dir, "demo.mp4")).size;
  const gifBytes = statSync(join(dir, "demo.gif")).size;
  const mb = (bytes) => (bytes / 1_000_000).toFixed(2);
  console.log(
    `demo.mp4 ${seconds.toFixed(1)}s ${width}px ${mb(mp4Bytes)} MB; demo.gif ${mb(gifBytes)} MB`,
  );
  const problems = [
    seconds > MAX_SECONDS && `clip is ${seconds}s, over ${MAX_SECONDS}s`,
    width !== VIEWPORT.width && `clip is ${width}px wide, not ${VIEWPORT.width}`,
    mp4Bytes > MAX_MP4_BYTES && `demo.mp4 is over ${mb(MAX_MP4_BYTES)} MB`,
    gifBytes > MAX_GIF_BYTES && `demo.gif is over ${mb(MAX_GIF_BYTES)} MB`,
  ].filter(Boolean);
  if (problems.length) throw new Error(problems.join("; "));
}

await main();
