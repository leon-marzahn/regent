import { getAdapter } from "@/lib/db/driver.js";
import {
  addCustomModel,
  createCombo,
  createProviderConnection,
  createProviderNode,
  createProxyPool,
  updateProviderConnection,
  updateSettings,
} from "@/lib/db/index.js";
import { getMetaSync, setMetaSync } from "@/lib/db/helpers/metaStore.js";
import { openRow, sealRow } from "@/lib/db/helpers/credentialsSeal.js";
import { setBudget } from "@/lib/db/repos/budgetsRepo.js";
import { setKeyPlanId, setPricePlan } from "@/lib/db/repos/pricePlansRepo.js";
import { saveRequestUsage } from "@/lib/db/repos/usageRepo.js";
import { validatePipelines } from "@/lib/request-pipelines/config.js";

export const DEMO_SEED_VERSION = "1";
export const DEMO_META_SEEDED_KEY = "demoSeeded";
export const DEMO_CONNECTION_PREFIX = "demo-conn-";
export const DEMO_KEY_PREFIX = "demo-key-";
export const DEMO_NODE_ID = "openai-compatible-chat-demo";
export const DEMO_DETAIL_PREFIX = "demo-detail-";
export const DEMO_DEFAULT_MODEL = "demo-smart";
export const DEMO_GEMINI_MODEL = "gemini-2.5-flash";

export const DEMO_COMBO_NAMES = new Set([
  "demo-fast",
  "demo-smart",
  "coding",
  "cheap-bulk",
  "subscriptions",
  "search-combo",
]);

export const DEMO_MODELS = [
  "demo-smart",
  "demo-fast",
  "coding",
  "cheap-bulk",
  "subscriptions",
  "openai/gpt-4o-mini",
  "openai/gpt-4o",
  "anthropic/claude-sonnet-4-5",
  "groq/llama-3.3-70b-versatile",
  "gemini/gemini-2.5-flash",
];

function futureIso(hours) {
  return new Date(Date.now() + hours * 3600_000).toISOString();
}

export function buildDemoQuotaFixture(connectionId) {
  switch (connectionId) {
    case "demo-conn-claude-1":
      return {
        plan: "Max 20x",
        quotas: {
          "session (5h)": {
            used: 64,
            total: 100,
            remaining: 36,
            remainingPercentage: 36,
            resetAt: futureIso(2),
          },
          "weekly (7d)": {
            used: 41,
            total: 100,
            remaining: 59,
            remainingPercentage: 59,
            resetAt: futureIso(72),
          },
        },
      };
    case "demo-conn-claude-2":
      return {
        plan: "Pro",
        quotas: {
          "session (5h)": {
            used: 97,
            total: 100,
            remaining: 3,
            remainingPercentage: 3,
            resetAt: futureIso(1),
          },
          "weekly (7d)": {
            used: 78,
            total: 100,
            remaining: 22,
            remainingPercentage: 22,
            resetAt: futureIso(120),
          },
        },
      };
    case "demo-conn-codex-1":
      return {
        plan: "pro",
        limitReached: false,
        resetCredits: { availableCount: 0 },
        quotas: {
          session: {
            used: 18,
            total: 100,
            remaining: 82,
            remainingPercentage: 82,
            resetAt: futureIso(4),
          },
          weekly: {
            used: 35,
            total: 100,
            remaining: 65,
            remainingPercentage: 65,
            resetAt: futureIso(144),
          },
        },
      };
    case "demo-conn-groq-1":
      return {
        quotas: {
          "Requests / day": { used: 2310, total: 14400, resetAt: futureIso(9) },
          "Tokens / day": { used: 212000, total: 500000, resetAt: futureIso(9) },
        },
      };
    case "demo-conn-deepseek-1":
      return {
        plan: "DeepSeek",
        quotas: {
          "Balance (USD)": {
            used: 0,
            total: 18.42,
            remainingPercentage: 100,
            resetAt: null,
            unlimited: false,
          },
        },
      };
    default:
      return { plan: "Demo", quotas: {} };
  }
}

export const DEMO_API_KEYS = [
  ["demo-key-laptop", "Laptop (demo)", "sk-regent-demo-laptop-0000000000"],
  ["demo-key-ci", "CI runner (demo)", "sk-regent-demo-ci-000000000000000"],
  ["demo-key-team", "Team share (demo)", "sk-regent-demo-team-00000000000000"],
];

export class DemoRefusedError extends Error {
  constructor(message) {
    super(message);
    this.name = "DemoRefusedError";
  }
}

function listUserTables(db) {
  return db
    .all(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_meta' ORDER BY name`,
    )
    .map((row) => row.name);
}

function findNonEmptyTables(db) {
  const nonEmpty = [];
  for (const table of listUserTables(db)) {
    const row = db.get(`SELECT COUNT(*) AS c FROM "${table}"`);
    if ((row?.c ?? 0) > 0) nonEmpty.push(table);
  }
  return nonEmpty;
}

function findNonSeededEntities(db) {
  const unexpected = [];
  const badConn = db.get(`SELECT id FROM providerConnections WHERE id NOT LIKE ? LIMIT 1`, [
    `${DEMO_CONNECTION_PREFIX}%`,
  ]);
  if (badConn) unexpected.push(`providerConnections:${badConn.id}`);
  const badNode = db.get(`SELECT id FROM providerNodes WHERE id != ? LIMIT 1`, [DEMO_NODE_ID]);
  if (badNode) unexpected.push(`providerNodes:${badNode.id}`);
  const badKey = db.get(`SELECT id FROM apiKeys WHERE id NOT LIKE ? LIMIT 1`, [
    `${DEMO_KEY_PREFIX}%`,
  ]);
  if (badKey) unexpected.push(`apiKeys:${badKey.id}`);
  const badDetail = db.get(`SELECT id FROM requestDetails WHERE id NOT LIKE ? LIMIT 1`, [
    `${DEMO_DETAIL_PREFIX}%`,
  ]);
  if (badDetail) unexpected.push(`requestDetails:${badDetail.id}`);
  const combos = db.all(`SELECT name FROM combos`);
  const badCombo = combos.find((c) => !DEMO_COMBO_NAMES.has(c.name));
  if (badCombo) unexpected.push(`combos:${badCombo.name}`);
  const connCount = db.get(`SELECT COUNT(*) AS c FROM providerConnections`)?.c ?? 0;
  const keyCount = db.get(`SELECT COUNT(*) AS c FROM apiKeys`)?.c ?? 0;
  if (connCount === 0 || keyCount === 0) unexpected.push("missing-demo-seed-rows");
  return unexpected;
}

async function seedConnection(db, id, data) {
  const conn = await createProviderConnection({
    testStatus: "active",
    isActive: true,
    authType: "apikey",
    ...data,
  });
  const row = db.get(`SELECT data FROM providerConnections WHERE id = ?`, [conn.id]);
  const sealed = sealRow(
    "providerConnections",
    id,
    openRow("providerConnections", conn.id, JSON.parse(row.data)),
  );
  db.run(`UPDATE providerConnections SET id = ?, data = ? WHERE id = ?`, [
    id,
    JSON.stringify(sealed),
    conn.id,
  ]);
  return { ...conn, id };
}

export async function seedDemoDatabase(db, options = {}) {
  const adapter = db ?? (await getAdapter());
  const now = options.now ?? Date.now();
  const demoLlmUrl = options.demoLlmUrl || "https://llm.example.com/v1";
  const dayMs = 24 * 3600_000;
  const farFuture = new Date(now + 365 * dayMs).toISOString();

  const conns = [
    await seedConnection(adapter, "demo-conn-openai-1", {
      provider: "openai",
      name: "Demo OpenAI",
      apiKey: "sk-demo-openai-0000000000000000",
    }),
    await seedConnection(adapter, "demo-conn-openai-2", {
      provider: "openai",
      name: "Demo OpenAI (backup)",
      apiKey: "sk-demo-openai-1111111111111111",
    }),
    await seedConnection(adapter, "demo-conn-anthropic-1", {
      provider: "anthropic",
      name: "Demo Anthropic",
      apiKey: "sk-ant-demo-000000000000000000",
    }),
    await seedConnection(adapter, "demo-conn-openrouter-1", {
      provider: "openrouter",
      name: "Demo OpenRouter",
      apiKey: "sk-or-demo-000000000000000000",
    }),
    await seedConnection(adapter, "demo-conn-groq-1", {
      provider: "groq",
      name: "Demo Groq",
      apiKey: "gsk_demo_00000000000000000000",
    }),
  ];

  await createProviderNode({
    id: "openai-compatible-chat-demo",
    type: "openai-compatible",
    name: "Demo Compatible",
    prefix: "democ",
    apiType: "chat",
    baseUrl: demoLlmUrl,
  });
  await seedConnection(adapter, "demo-conn-compatible-1", {
    provider: "openai-compatible-chat-demo",
    name: "Demo Compatible",
    apiKey: "sk-demo-compatible-000000000000",
    providerSpecificData: {
      prefix: "democ",
      apiType: "chat",
      baseUrl: demoLlmUrl,
      nodeName: "Demo Compatible",
    },
  });
  await seedConnection(adapter, "demo-conn-groq-2", {
    provider: "groq",
    name: "Demo Groq (spare)",
    apiKey: "gsk_demo_11111111111111111111",
    testStatus: "unavailable",
    lastError: "429 rate limit reached (demo)",
    errorCode: 429,
  });
  await updateProviderConnection("demo-conn-groq-2", {
    "modelLock_llama-3.3-70b-versatile": new Date(now + 40 * 60_000).toISOString(),
  });
  await seedConnection(adapter, "demo-conn-deepseek-1", {
    provider: "deepseek",
    name: "Demo DeepSeek",
    apiKey: "sk-demo-deepseek-000000000000000",
  });
  await seedConnection(adapter, "demo-conn-gemini-1", {
    provider: "gemini",
    name: "Demo Gemini",
    apiKey: "AIza-demo-gemini-000000000000000",
  });
  await seedConnection(adapter, "demo-conn-mistral-1", {
    provider: "mistral",
    name: "Demo Mistral (paused)",
    apiKey: "demo-mistral-000000000000000000",
    isActive: false,
  });

  const seedOAuth = (provider, id, email, extra = {}) =>
    seedConnection(adapter, id, {
      provider,
      authType: "oauth",
      email,
      name: email,
      accessToken: `demo-access-token-${id}`,
      refreshToken: `demo-refresh-token-${id}`,
      expiresAt: farFuture,
      ...extra,
    });
  const claude1 = await seedOAuth("claude", "demo-conn-claude-1", "ada@example.com");
  const claude2 = await seedOAuth("claude", "demo-conn-claude-2", "grace@example.com");
  const codex1 = await seedOAuth("codex", "demo-conn-codex-1", "linus@example.com", {
    providerSpecificData: { chatgptAccountId: "demo-account-0001", chatgptPlanType: "pro" },
  });
  await seedOAuth("github", "demo-conn-github-1", "margaret@example.com", {
    providerSpecificData: { githubLogin: "demo-margaret" },
  });
  conns.push(claude1, claude2, codex1);

  const mediaConnections = [
    ["elevenlabs", "Demo ElevenLabs", "sk-demo-elevenlabs-000000000000"],
    ["deepgram", "Demo Deepgram", "demo-deepgram-00000000000000000"],
    ["voyage-ai", "Demo Voyage", "pa-demo-voyage-000000000000000"],
    ["tavily", "Demo Tavily", "tvly-demo-00000000000000000000"],
    ["firecrawl", "Demo Firecrawl", "fc-demo-00000000000000000000"],
    ["ollama", "Demo Ollama Cloud", "demo-ollama-000000000000000000"],
    ["sensenova", "Demo SenseNova", "demo-sensenova-000000000000000"],
  ];
  for (const [provider, name, apiKey] of mediaConnections) {
    await seedConnection(adapter, `demo-conn-${provider}-1`, { provider, name, apiKey });
  }
  await seedConnection(adapter, "demo-conn-jina-ai-1", {
    provider: "jina-ai",
    name: "Demo Jina",
    apiKey: "jina_demo_expired_000000000000",
    testStatus: "error",
    lastError: "401 invalid api key (demo)",
    errorCode: 401,
  });
  await createCombo({ name: "search-combo", kind: "webSearch", models: ["tavily", "exa"] });

  for (const [id, name, key] of DEMO_API_KEYS) {
    adapter.run(
      `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, key, name, "demo-machine", 1, "2026-01-01T00:00:00.000Z", 0, "[]"],
    );
  }

  await addCustomModel({
    providerAlias: "anthropic",
    id: "claude-opus-4-6-demo",
    name: "Claude Opus 4.6 (demo)",
    caps: { vision: true },
  });
  await addCustomModel({ providerAlias: "anthropic", id: "claude-haiku-demo-preview" });
  await addCustomModel({
    providerAlias: "anthropic",
    id: "claude-sonnet-4-5-20250929-extended-context-preview-demo",
    name: "Sonnet 4.5 extended context preview",
  });

  await createCombo({
    name: "demo-fast",
    models: ["groq/llama-3.3-70b-versatile", "openai/gpt-4o-mini"],
  });
  await createCombo({
    name: "demo-smart",
    models: ["anthropic/claude-sonnet-4-5", "openrouter/openai/gpt-4o"],
  });
  await createCombo({
    name: "coding",
    models: [
      "cc/claude-sonnet-4-5",
      "cx/gpt-5",
      "anthropic/claude-sonnet-4-5",
      "openrouter/openai/gpt-4o",
    ],
  });
  await createCombo({
    name: "cheap-bulk",
    models: ["groq/llama-3.3-70b-versatile", "gemini/gemini-2.5-flash"],
  });
  await createCombo({
    name: "subscriptions",
    models: ["cc/claude-opus-4-1", "cx/gpt-5"],
  });

  await setPricePlan("default", { name: "Default", markupPercent: 20, minFee: null, rates: [] });
  await setPricePlan("plan_demo_starter", {
    name: "Starter",
    markupPercent: 35,
    minFee: 0.002,
    rates: [],
  });
  await setPricePlan("plan_demo_pro", {
    name: "Pro",
    markupPercent: 15,
    minFee: null,
    rates: [{ model: "openai/gpt-4o-mini", input: 0.2, output: 0.8, cached: 0.1 }],
  });
  await setKeyPlanId("demo-key-laptop", "plan_demo_pro");
  await setKeyPlanId("demo-key-team", "plan_demo_starter");

  const models = [
    ["claude", "claude-sonnet-4-5", 5, 6],
    ["claude", "claude-sonnet-4-5", 6, 5],
    ["codex", "gpt-5", 7, 4],
    ["openai", "gpt-4o-mini", 0, 4],
    ["openai", "gpt-4o", 1, 2],
    ["anthropic", "claude-sonnet-4-5", 2, 3],
    ["openrouter", "openai/gpt-4o", 3, 1],
    ["groq", "llama-3.3-70b-versatile", 4, 2],
  ];
  const weighted = models.flatMap((m) => Array(m[3]).fill(m));
  let seed = 42;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const hourMs = 3600_000;
  const start = Math.floor(now / hourMs) * hourMs - 30 * dayMs;
  let usageRows = 0;
  for (let t = start; t < now - 5 * 60_000; t += hourMs) {
    const d = new Date(t);
    const weekday = d.getDay() !== 0 && d.getDay() !== 6;
    const h = d.getHours();
    const work = h >= 9 && h <= 19;
    const perHour = Math.round((weekday ? 1 : 0.35) * (work ? 5 : 0.6) * (0.5 + rand()));
    for (let k = 0; k < perHour; k++) {
      const [provider, model, ci] = weighted[Math.floor(rand() * weighted.length)];
      const prompt = 1500 + Math.floor(rand() * 28000);
      const agentic = provider === "claude" || provider === "codex";
      await saveRequestUsage({
        timestamp: new Date(t + Math.floor(rand() * hourMs)).toISOString(),
        provider,
        model,
        requestedModel: agentic ? "coding" : `${provider}/${model}`,
        connectionId: conns[ci].id,
        apiKey: DEMO_API_KEYS[Math.floor(rand() * DEMO_API_KEYS.length)][2],
        endpoint: provider === "claude" ? "/v1/messages" : "/v1/chat/completions",
        status: rand() < 0.04 ? "error" : "ok",
        tokens: {
          prompt_tokens: prompt,
          completion_tokens: 150 + Math.floor(rand() * 2200),
          cached_tokens: agentic ? Math.floor(prompt * (0.5 + rand() * 0.4)) : 0,
        },
      });
      usageRows++;
    }
  }

  await setBudget("key:demo-key-team", {
    enabled: true,
    period: "month",
    spendLimit: 60,
    tokenLimit: null,
    requestLimit: null,
    warnAt: [50, 80],
    hardStop: true,
    contactEmail: "team-lead@example.com",
  });
  await setBudget("global", {
    enabled: true,
    period: "month",
    spendLimit: 400,
    tokenLimit: null,
    requestLimit: null,
    warnAt: [80],
    hardStop: false,
    contactEmail: "",
  });

  for (let i = 0; i < 6; i++) {
    const [provider, model, ci] = models[i % models.length];
    const timestamp = new Date(now - (6 - i) * 600_000).toISOString();
    const record = {
      id: `demo-detail-${i}`,
      traceId: `tr_demo${i}trace`,
      provider,
      model,
      connectionId: conns[ci].id,
      timestamp,
      status: "success",
      latency: { ttft: 300 + i * 40, total: 1200 + i * 150 },
      tokens: {
        prompt_tokens: 12400 + i * 2310,
        completion_tokens: 640 + i * 155,
        cached_tokens: 8200 + i * 1900,
      },
      request: {
        model,
        messages: [{ role: "user", content: "Demo prompt: summarize the release notes." }],
        ...(i >= 4 && {
          regentHeaders: { "x-regent-pipeline": "demo-trim", "x-regent-token-saver": "off" },
        }),
      },
      providerRequest: {},
      providerResponse: {},
      response: { content: "Demo response.", finish_reason: "stop" },
    };
    adapter.run(
      `INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        timestamp,
        provider,
        model,
        record.connectionId,
        record.status,
        JSON.stringify(record),
      ],
    );
  }

  const ago = (ms) => new Date(now - ms).toISOString();
  const pools = [
    {
      name: "Office egress",
      proxyUrl: "http://proxy.example.internal:3128",
      noProxy: "localhost,127.0.0.1,.internal",
      testStatus: "active",
      lastTestedAt: ago(12 * 60_000),
    },
    {
      name: "Residential EU",
      proxyUrl: "socks5://demo:demo@eu.proxy.example:1080",
      strictProxy: true,
      testStatus: "active",
      lastTestedAt: ago(3 * 3600_000),
    },
    {
      name: "Datacenter US",
      proxyUrl: "http://us.proxy.example:8080",
      testStatus: "error",
      lastTestedAt: ago(40 * 60_000),
      lastError: "connect ETIMEDOUT",
    },
    {
      name: "Cloudflare relay",
      type: "cloudflare",
      proxyUrl: "https://demo-relay.example.workers.dev",
      testStatus: "active",
      lastTestedAt: ago(dayMs),
    },
    { name: "Vercel relay", type: "vercel", proxyUrl: "https://demo-relay.vercel.app/api/relay" },
    {
      name: "Old staging proxy",
      proxyUrl: "http://staging.proxy.example:3128",
      isActive: false,
      testStatus: "error",
      lastTestedAt: ago(5 * dayMs),
      lastError: "407 Proxy Authentication Required",
    },
  ];
  const poolIds = [];
  for (const pool of pools) poolIds.push((await createProxyPool(pool)).id);
  await updateProviderConnection("demo-conn-openai-1", {
    providerSpecificData: { proxyPoolId: poolIds[0] },
  });
  await updateProviderConnection("demo-conn-anthropic-1", {
    providerSpecificData: { proxyPoolId: poolIds[0] },
  });
  await updateProviderConnection("demo-conn-openrouter-1", {
    providerSpecificData: { proxyPoolId: poolIds[1] },
  });

  await updateSettings({
    customerViewEnabled: true,
    cavemanEnabled: true,
    cavemanLevel: "full",
    comboStrategies: {
      coding: { fallbackStrategy: "per-chat" },
      "cheap-bulk": { fallbackStrategy: "round-robin" },
      "demo-smart": {
        fallbackStrategy: "smart",
        routerModel: "ollama/clef-flash",
        smartPolicy: "smart",
        confidenceThreshold: 0.8,
      },
    },
    customPromptEnabled: true,
    customPrompt:
      "Answer in British English. Prefer small, focused functions and say which files you changed.",
    requestPipelines: validatePipelines([
      {
        name: "no-secrets",
        description: "Mask keys and tokens pasted into prompts or tool output.",
        rules: [{ kind: "redact", label: "Redact secrets" }],
        attach: { keys: ["demo-key-team"], combos: [] },
      },
      {
        name: "agent-trim",
        description: "Drop repeated reminders and scratchpads from older turns.",
        rules: [
          { kind: "tag", tag: "system-reminder", depth: 2, replacement: "" },
          { kind: "tag", tag: "scratchpad", depth: 1, replacement: "" },
        ],
        attach: { keys: [], combos: ["coding"] },
      },
      {
        name: "roleplay-summary",
        rules: [
          {
            kind: "markers",
            start: "<!-- GFX_START -->",
            end: "<!-- GFX_END -->",
            depth: 1,
            replacement: "",
          },
          { kind: "details", title: "Scene Plan", depth: 1, replacement: "" },
        ],
      },
    ]),
  });

  return {
    keys: DEMO_API_KEYS,
    combosCount: 6,
    usageRows,
  };
}

export async function ensureDemoDatabase(db, options = {}) {
  const adapter = db ?? (await getAdapter());
  const seededVersion = getMetaSync(adapter, DEMO_META_SEEDED_KEY, null);

  if (seededVersion) {
    if (seededVersion !== DEMO_SEED_VERSION) {
      throw new DemoRefusedError(
        "Refusing to start in demo mode: database marker is from another version. Point DATA_DIR at an empty directory.",
      );
    }
    const unexpected = findNonSeededEntities(adapter);
    if (unexpected.length > 0) {
      throw new DemoRefusedError(
        `Refusing to start in demo mode: database contains non-seeded data (${unexpected.join(", ")}). Point DATA_DIR at an empty directory.`,
      );
    }
    return { seeded: false, verified: true };
  }

  const nonEmpty = findNonEmptyTables(adapter);
  if (nonEmpty.length > 0) {
    throw new DemoRefusedError(
      `Refusing to start in demo mode: database already contains non-seeded data (${nonEmpty.join(", ")}). Point DATA_DIR at an empty directory.`,
    );
  }

  const summary = await seedDemoDatabase(adapter, options);
  setMetaSync(adapter, DEMO_META_SEEDED_KEY, DEMO_SEED_VERSION);
  return { seeded: true, verified: true, ...summary };
}
