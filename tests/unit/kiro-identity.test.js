import { createHash } from "crypto";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const proxyFetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => proxyFetchMock(...args),
}));

const { KIRO_IDE_VERSION } = await import("../../open-sse/config/kiroClient.js");
const { deriveKiroMachineId, buildKiroIdentityHeaders } =
  await import("../../open-sse/shared/kiroIdentity.js");
const { KiroExecutor } = await import("../../open-sse/executors/kiro.js");
const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
const { resolveKiroModels, clearKiroModelCache } =
  await import("../../open-sse/services/kiroModels.js");
const { getUsageForProvider } = await import("../../open-sse/services/usage.js");
const { getKiroUsage } = await import("../../open-sse/services/usage/kiro.js");
const { refreshKiroToken, refreshTokenByProvider, getAllAccessTokens } =
  await import("../../open-sse/services/tokenRefresh.js");
const { fetchKiroProfileArn } = await import("../../src/lib/oauth/providerHelpers.js");
const { pollForToken } = await import("../../src/lib/oauth/providers/index.js");
const { refreshKiroToken: refreshKiroTokenLocal } =
  await import("../../src/sse/services/tokenRefresh.js");

const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function extractMachineId(headers) {
  const ua = headers["User-Agent"] || headers["user-agent"] || "";
  const amz = headers["x-amz-user-agent"] || headers["X-Amz-User-Agent"] || "";
  const escapedVersion = KIRO_IDE_VERSION.replace(/\./g, "\\.");
  const uaMatch = ua.match(new RegExp(`KiroIDE-${escapedVersion}-([0-9a-f]{64})$`));
  const amzMatch = amz.match(
    new RegExp(`^aws-sdk-js/1\\.0\\.0 KiroIDE-${escapedVersion}-([0-9a-f]{64})$`),
  );
  expect(uaMatch).not.toBeNull();
  expect(amzMatch).not.toBeNull();
  expect(uaMatch[1]).toBe(amzMatch[1]);
  return uaMatch[1];
}

function okJson(body) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function assertNoRawSecretsInIdentity(headers, secrets) {
  const ua = headers["User-Agent"] || headers["user-agent"] || "";
  const amz = headers["x-amz-user-agent"] || headers["X-Amz-User-Agent"] || "";
  const combined = `${ua}\n${amz}`;
  for (const secret of secrets) {
    if (secret) expect(combined).not.toContain(secret);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  proxyFetchMock.mockReset();
  clearKiroModelCache();
});

describe("Kiro stable per-connection machine id", () => {
  it("derives the machine id with deterministic precedence and never exposes raw tokens", () => {
    expect(
      deriveKiroMachineId({
        connectionId: "conn-1",
        providerSpecificData: { clientId: "client-1", profileArn: "arn:1" },
        refreshToken: "rt-1",
        apiKey: "ak-1",
        accessToken: "at-1",
      }),
    ).toBe(sha256("client-1"));

    expect(
      deriveKiroMachineId({
        connectionId: "conn-1",
        providerSpecificData: { profileArn: "arn:1" },
        refreshToken: "rt-1",
      }),
    ).toBe(sha256("conn-1"));

    expect(deriveKiroMachineId({ providerSpecificData: { profileArn: "arn:1" } })).toBe(
      sha256("arn:1"),
    );
    expect(deriveKiroMachineId({ refreshToken: "rt-1" })).toBe(sha256("rt-1"));
    expect(deriveKiroMachineId({ apiKey: "ak-1" })).toBe(sha256("ak-1"));
    expect(deriveKiroMachineId({ accessToken: "at-1" })).toBe(sha256("at-1"));
    expect(deriveKiroMachineId({ id: "unused-row-id" })).toBe(sha256("kiro-anonymous"));
    expect(deriveKiroMachineId({ clientId: "unused-top-level-client" })).toBe(
      sha256("kiro-anonymous"),
    );
    expect(deriveKiroMachineId(null)).toBe(sha256("kiro-anonymous"));

    const headers = buildKiroIdentityHeaders({
      connectionId: "conn-secret-1",
      accessToken: "at-secret-1",
      refreshToken: "rt-secret-1",
      apiKey: "ak-secret-1",
      providerSpecificData: { clientId: "cid-secret-1" },
    });
    assertNoRawSecretsInIdentity(headers, [
      "conn-secret-1",
      "at-secret-1",
      "rt-secret-1",
      "ak-secret-1",
      "cid-secret-1",
    ]);
  });

  it("assigns distinct machine ids to distinct connections", () => {
    const firstSocial = deriveKiroMachineId({ connectionId: "conn-alpha" });
    const secondSocial = deriveKiroMachineId({ connectionId: "conn-beta" });
    expect(firstSocial).not.toBe(secondSocial);

    const firstOidc = deriveKiroMachineId({
      connectionId: "conn-oidc-1",
      providerSpecificData: { clientId: "oidc-client-1" },
    });
    const secondOidc = deriveKiroMachineId({
      connectionId: "conn-oidc-2",
      providerSpecificData: { clientId: "oidc-client-2" },
    });
    expect(firstOidc).not.toBe(secondOidc);
  });

  it("keeps IDC/Builder-ID login-time profile lookup and runtime calls on the same clientId machine id", async () => {
    const clientId = "oidc-client-stable-1";
    const expectedMachineId = sha256(clientId);
    const runtimeConnection = {
      id: "conn-oidc-99",
      connectionId: "conn-oidc-99",
      provider: "kiro",
      authType: "oauth",
      accessToken: "at-rotated",
      refreshToken: "rt-rotated",
      providerSpecificData: { authMethod: "builder-id", clientId },
    };

    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes("/token")) {
        return okJson({
          accessToken: "at-login",
          refreshToken: "rt-login",
          expiresIn: 3600,
        });
      }
      return okJson({
        profiles: [{ arn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/OIDC" }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const polled = await pollForToken("kiro", "device-code-1", null, {
      _clientId: clientId,
      _clientSecret: "oidc-secret-1",
    });
    expect(polled.success).toBe(true);
    expect(polled.tokens.providerSpecificData.profileArn).toBe(
      "arn:aws:codewhisperer:us-east-1:123456789012:profile/OIDC",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain("ListAvailableProfiles");
    expect(extractMachineId(fetchMock.mock.calls[1][1].headers)).toBe(expectedMachineId);

    const chatHeaders = new KiroExecutor().buildHeaders(
      runtimeConnection,
      true,
      "https://q.us-east-1.amazonaws.com/generateAssistantResponse",
    );
    expect(extractMachineId(chatHeaders)).toBe(expectedMachineId);
  });

  it("accepts a single credentials object in refreshKiroToken, getKiroUsage, and DefaultExecutor.refreshKiro", async () => {
    const credentials = {
      connectionId: "conn-single-arg",
      accessToken: "at-single",
      refreshToken: "rt-single",
      providerSpecificData: {
        authMethod: "google",
        profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/S1",
      },
    };
    const expectedMachineId = sha256("conn-single-arg");

    proxyFetchMock.mockImplementation(async (url) => {
      if (String(url).includes("refreshToken")) {
        return okJson({
          accessToken: "at-refreshed",
          refreshToken: "rt-refreshed",
          expiresIn: 3600,
        });
      }
      return okJson({
        subscriptionInfo: { subscriptionTitle: "Kiro Pro" },
        usageBreakdownList: [],
      });
    });

    const refreshed = await refreshKiroToken(credentials, null);
    expect(refreshed?.accessToken).toBe("at-refreshed");

    const refreshedLocal = await refreshKiroTokenLocal({
      ...credentials,
      refreshToken: "rt-single-2",
    });
    expect(refreshedLocal?.accessToken).toBe("at-refreshed");

    const usage = await getKiroUsage(credentials);
    expect(usage?.plan).toBe("Kiro Pro");

    const defaultExecutor = new DefaultExecutor("kiro", {});
    const defaultRefreshed = await defaultExecutor.refreshKiro({
      ...credentials,
      refreshToken: "rt-single-3",
    });
    expect(defaultRefreshed?.accessToken).toBe("at-refreshed");

    expect(proxyFetchMock).toHaveBeenCalledTimes(4);
    for (const [, init] of proxyFetchMock.mock.calls) {
      expect(extractMachineId(init.headers)).toBe(expectedMachineId);
      assertNoRawSecretsInIdentity(init.headers, [
        "conn-single-arg",
        "at-single",
        "rt-single",
        "rt-single-2",
        "rt-single-3",
      ]);
    }
  });

  it("sends the same machine id across chat, model list, refresh, usage, and profile lookup before and after token rotation", async () => {
    const connectionId = "conn-kiro-social-1";
    const expectedMachineId = sha256(connectionId);
    const allSecrets = [
      "at-initial",
      "rt-initial",
      "at-rotated",
      "rt-rotated",
      "rt-rotated-2",
      "rt-rotated-3",
      connectionId,
    ];

    const initialConnection = {
      id: connectionId,
      connectionId,
      provider: "kiro",
      authType: "oauth",
      isActive: true,
      accessToken: "at-initial",
      refreshToken: "rt-initial",
      providerSpecificData: { authMethod: "google" },
    };

    const rotatedConnection = {
      ...initialConnection,
      accessToken: "at-rotated",
      refreshToken: "rt-rotated",
    };

    const kiroExecutor = new KiroExecutor();
    const chatBeforeHeaders = kiroExecutor.buildHeaders(
      initialConnection,
      true,
      "https://q.us-east-1.amazonaws.com/generateAssistantResponse",
    );
    const chatAfterHeaders = kiroExecutor.buildHeaders(
      rotatedConnection,
      true,
      "https://q.us-east-1.amazonaws.com/generateAssistantResponse",
    );
    expect(extractMachineId(chatBeforeHeaders)).toBe(expectedMachineId);
    expect(extractMachineId(chatAfterHeaders)).toBe(expectedMachineId);
    assertNoRawSecretsInIdentity(chatBeforeHeaders, allSecrets);
    assertNoRawSecretsInIdentity(chatAfterHeaders, allSecrets);

    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes("ListAvailableModels")) {
        return okJson({ models: [{ modelId: "auto", modelName: "Auto" }] });
      }
      if (String(url).includes("ListAvailableProfiles")) {
        return okJson({
          profiles: [{ arn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/P1" }],
        });
      }
      return okJson({});
    });
    vi.stubGlobal("fetch", fetchMock);

    await resolveKiroModels(initialConnection, { forceRefresh: true });
    await resolveKiroModels(rotatedConnection, { forceRefresh: true });
    await fetchKiroProfileArn(initialConnection);
    await fetchKiroProfileArn(rotatedConnection);

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(String(fetchMock.mock.calls[0][0])).toContain("ListAvailableModels");
    expect(String(fetchMock.mock.calls[1][0])).toContain("ListAvailableModels");
    expect(String(fetchMock.mock.calls[2][0])).toContain("ListAvailableProfiles");
    expect(String(fetchMock.mock.calls[3][0])).toContain("ListAvailableProfiles");
    for (const [, init] of fetchMock.mock.calls) {
      expect(extractMachineId(init.headers)).toBe(expectedMachineId);
      assertNoRawSecretsInIdentity(init.headers, allSecrets);
    }

    proxyFetchMock.mockImplementation(async (url) => {
      if (String(url).includes("refreshToken")) {
        return okJson({
          accessToken: "at-rotated",
          refreshToken: "rt-rotated",
          expiresIn: 3600,
        });
      }
      return okJson({
        subscriptionInfo: { subscriptionTitle: "Kiro Pro" },
        usageBreakdownList: [],
      });
    });

    await getUsageForProvider(initialConnection);
    await getUsageForProvider(rotatedConnection);
    await kiroExecutor.refreshCredentials(initialConnection);
    await refreshTokenByProvider("kiro", rotatedConnection);
    await refreshKiroTokenLocal({ ...rotatedConnection, refreshToken: "rt-rotated-3" });
    await getAllAccessTokens({
      connections: [{ ...rotatedConnection, refreshToken: "rt-rotated-2" }],
    });

    const defaultExecutor = new DefaultExecutor("kiro", {});
    await defaultExecutor.refreshCredentials(initialConnection);
    await defaultExecutor.refreshCredentials(rotatedConnection);

    expect(proxyFetchMock).toHaveBeenCalledTimes(8);
    expect(String(proxyFetchMock.mock.calls[0][0])).toContain("getUsageLimits");
    expect(String(proxyFetchMock.mock.calls[1][0])).toContain("getUsageLimits");
    for (let i = 2; i < 8; i += 1) {
      expect(String(proxyFetchMock.mock.calls[i][0])).toContain("refreshToken");
    }
    for (const [, init] of proxyFetchMock.mock.calls) {
      expect(extractMachineId(init.headers)).toBe(expectedMachineId);
      assertNoRawSecretsInIdentity(init.headers, allSecrets);
    }

    expect(fetchMock).toHaveBeenCalledTimes(8);
    for (let i = 4; i < 8; i += 1) {
      expect(String(fetchMock.mock.calls[i][0])).toContain("ListAvailableProfiles");
      expect(extractMachineId(fetchMock.mock.calls[i][1].headers)).toBe(expectedMachineId);
      assertNoRawSecretsInIdentity(fetchMock.mock.calls[i][1].headers, allSecrets);
    }
  });

  it("preserves the connection machine id when resolveKiroModels refreshes after a 401", async () => {
    const connectionId = "conn-kiro-401";
    const expectedMachineId = sha256(connectionId);
    const credentials = {
      connectionId,
      accessToken: "at-expired",
      refreshToken: "rt-before",
      providerSpecificData: {
        authMethod: "google",
        profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/P2",
      },
    };

    let modelCalls = 0;
    const fetchMock = vi.fn(async () => {
      modelCalls += 1;
      if (modelCalls === 1) {
        return { ok: false, status: 401, statusText: "Unauthorized", text: async () => "expired" };
      }
      return okJson({ models: [{ modelId: "auto", modelName: "Auto" }] });
    });
    vi.stubGlobal("fetch", fetchMock);

    proxyFetchMock.mockResolvedValueOnce(
      okJson({
        accessToken: "at-fresh",
        refreshToken: "rt-after",
        expiresIn: 3600,
      }),
    );

    const result = await resolveKiroModels(credentials, { forceRefresh: true });
    expect(result?.models?.length).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(proxyFetchMock).toHaveBeenCalledTimes(1);

    for (const [, init] of fetchMock.mock.calls) {
      expect(extractMachineId(init.headers)).toBe(expectedMachineId);
    }
    expect(extractMachineId(proxyFetchMock.mock.calls[0][1].headers)).toBe(expectedMachineId);
  });
});
