import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAdapter } from "@/lib/db/driver.js";
import { initDb } from "@/lib/db/index.js";
import { seedDemoDatabase } from "@/lib/demo/seed.js";

if (!process.env.DATA_DIR || !process.env.HOME?.includes("pr-shots-")) {
  console.error("seed.mjs must run with a throwaway DATA_DIR and HOME (use scripts/pr-shots.mjs)");
  process.exit(1);
}

await initDb?.();
const db = await getAdapter();
const { keys, combosCount, usageRows } = await seedDemoDatabase(db, {
  demoLlmUrl: process.env.PR_SHOTS_DEMO_LLM_URL,
});

const base = `http://localhost:${process.env.PORT || 20128}`;
const home = process.env.HOME;
const write = (rel, text) => {
  const file = join(home, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};
write(
  ".claude/settings.json",
  JSON.stringify(
    {
      env: {
        ANTHROPIC_BASE_URL: `${base}/v1`,
        ANTHROPIC_AUTH_TOKEN: keys[0][2],
        ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/claude-opus-4-1",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "coding",
        ANTHROPIC_DEFAULT_HAIKU_MODEL: "demo-fast",
      },
    },
    null,
    2,
  ),
);
write(
  ".codex/config.toml",
  `model_provider = "regent"\nmodel = "cx/gpt-5"\n\n[model_providers.regent]\nname = "regent"\nbase_url = "${base}/v1"\nwire_api = "responses"\nhttp_headers = { Authorization = "Bearer ${keys[0][2]}" }\n`,
);
write(
  ".config/opencode/opencode.json",
  JSON.stringify(
    {
      provider: {
        regent: {
          npm: "@ai-sdk/openai-compatible",
          name: "regent",
          options: { baseURL: `${base}/v1`, apiKey: keys[0][2] },
          models: { coding: { name: "coding" } },
        },
      },
      model: "regent/coding",
    },
    null,
    2,
  ),
);

{
  const { PXPIPE_INTEGRITY, PXPIPE_VERSION } = await import("@/lib/pxpipe/pin.js");
  const host = join(process.env.DATA_DIR, "pxpipe");
  const root = join(host, "node_modules", "pxpipe-proxy");
  mkdirSync(join(root, "dist", "core"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "pxpipe-proxy", version: PXPIPE_VERSION, type: "module" }),
  );
  writeFileSync(join(root, "dist", "core", "library.js"), "// demo: not the pinned release\n");
  writeFileSync(
    join(host, "package-lock.json"),
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "node_modules/pxpipe-proxy": { version: PXPIPE_VERSION, integrity: PXPIPE_INTEGRITY },
      },
    }),
  );
}

console.log(
  `seeded connections, ${keys.length} API keys, ${combosCount} combos, ${usageRows} usage rows`,
);
process.exit(0);
