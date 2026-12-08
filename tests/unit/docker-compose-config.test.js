import { describe, it, expect } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYAML } from "confbox";

const root = path.resolve(import.meta.dirname, "../..");
const composePath = path.join(root, "docker-compose.yml");

function dockerEnv() {
  return {
    ...process.env,
    DOCKER_CONFIG: process.env.DOCKER_CONFIG || path.join(os.userInfo().homedir, ".docker"),
  };
}

function hasDockerCompose() {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "pipe", env: dockerEnv() });
    return true;
  } catch {
    return false;
  }
}

describe("docker-compose.yml preserves .env forwarding and existing volume data", () => {
  const doc = parseYAML(fs.readFileSync(composePath, "utf8"));

  it("loads optional .env via env_file and guards required secrets", () => {
    const regent = doc.services.regent;
    expect(regent.env_file).toContainEqual({ path: ".env", required: false });
    expect(regent.environment.INITIAL_PASSWORD).toMatch(/^\$\{INITIAL_PASSWORD:\?/);
    expect(regent.environment.JWT_SECRET).toMatch(/^\$\{JWT_SECRET:\?/);
  });

  it("keeps the 9router-data volume name for existing Compose installs", () => {
    expect(doc.services.regent.volumes).toContain("regent-data:/app/data");
    expect(doc.volumes["regent-data"]?.name).toBe("9router-data");
  });

  it.skipIf(!hasDockerCompose())(
    "resolves CREDENTIALS_KEY from .env and preserves 9router-data in docker compose config",
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-compose-test-"));
      try {
        fs.copyFileSync(composePath, path.join(tmpDir, "docker-compose.yml"));
        fs.writeFileSync(
          path.join(tmpDir, ".env"),
          [
            "INITIAL_PASSWORD=test-pass",
            "JWT_SECRET=test-jwt-secret",
            "CREDENTIALS_KEY=test-credentials-key",
            "API_KEY_SECRET=test-api-key-secret",
          ].join("\n") + "\n",
        );
        const resolvedYaml = execFileSync("docker", ["compose", "config"], {
          cwd: tmpDir,
          encoding: "utf8",
          env: dockerEnv(),
        });
        const resolved = parseYAML(resolvedYaml);
        expect(resolved.services.regent.environment.CREDENTIALS_KEY).toBe("test-credentials-key");
        expect(resolved.services.regent.environment.API_KEY_SECRET).toBe("test-api-key-secret");
        expect(resolved.volumes["regent-data"]?.name).toBe("9router-data");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );
});
