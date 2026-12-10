import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vite-plus/test";
import { instanceEnv, ServerProcess, stopOnSignals } from "../../scripts/pr-shots/instance.mjs";

const base = { tmp: "/tmp/pr-shots-x", port: 4100, password: "pw" };

describe("instanceEnv", () => {
  it("isolates data and home in the temp dir and binds loopback", () => {
    const env = instanceEnv(base);
    expect(env.DATA_DIR).toBe("/tmp/pr-shots-x/data");
    expect(env.HOME).toBe("/tmp/pr-shots-x/home");
    expect(env.USERPROFILE).toBe(env.HOME);
    expect(env.APPDATA).toBe(env.HOME);
    expect(env.HOSTNAME).toBe("127.0.0.1");
    expect(env.NEXT_PUBLIC_BASE_URL).toBe("http://127.0.0.1:4100");
  });

  it("logs in with the random password outside demo mode", () => {
    const env = instanceEnv({ ...base, parent: { INITIAL_PASSWORD: "from-caller" } });
    expect(env.INITIAL_PASSWORD).toBe("pw");
    expect(env.REGENT_DEMO).toBeUndefined();
  });

  it("runs demo mode without a password so the server seeds itself and serves read-only", () => {
    const env = instanceEnv({ ...base, demo: true });
    expect(env.REGENT_DEMO).toBe("1");
    expect(env.INITIAL_PASSWORD).toBeUndefined();
  });

  it("drops a password inherited from the caller in demo mode", () => {
    const env = instanceEnv({ ...base, demo: true, parent: { INITIAL_PASSWORD: "123456" } });
    expect(env.INITIAL_PASSWORD).toBeUndefined();
  });

  it("drops a REGENT_DEMO inherited from the caller unless demo is asked for", () => {
    const env = instanceEnv({ ...base, parent: { REGENT_DEMO: "1", PATH: "/bin" } });
    expect(env.REGENT_DEMO).toBeUndefined();
    expect(env.PATH).toBe("/bin");
  });
});

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const IGNORE_SIGTERM =
  "process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000);";

function spawnServer(leaderScript) {
  const server = ServerProcess.spawn(process.execPath, ["-e", leaderScript], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const firstLine = new Promise((resolve) =>
    server.child.stdout.once("data", (d) => resolve(String(d).trim())),
  );
  return { server, firstLine };
}

describe("ServerProcess", () => {
  it("kills children left in the group after the leader exits on SIGTERM", async () => {
    const leader = `
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", ${JSON.stringify(IGNORE_SIGTERM)}], { stdio: ["ignore", "pipe", "ignore"] });
      child.stdout.once("data", (d) => console.log(String(d).trim()));
      process.on("SIGTERM", () => process.exit(0));
      setInterval(() => {}, 1000);`;
    const { server, firstLine } = spawnServer(leader);
    const childPid = Number(await firstLine);
    expect(isAlive(childPid)).toBe(true);

    await server.stop(2_000);

    await vi.waitFor(() => expect(isAlive(childPid)).toBe(false), { timeout: 2_000 });
  });

  it("escalates to SIGKILL when the leader ignores SIGTERM", async () => {
    const { server, firstLine } = spawnServer(IGNORE_SIGTERM);
    const pid = Number(await firstLine);

    const started = Date.now();
    await server.stop(300);

    expect(isAlive(pid)).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("stopOnSignals", () => {
  const fakeProcess = () => Object.assign(new EventEmitter(), { exit: vi.fn() });

  it.each(["SIGINT", "SIGTERM"])("stops, then exits 130 on %s", async (signal) => {
    const proc = fakeProcess();
    const stop = vi.fn(async () => {});
    stopOnSignals(stop, vi.fn(), proc);

    proc.emit(signal, signal);

    await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledWith(130));
    expect(stop).toHaveBeenCalledOnce();
  });

  it("still exits 130 when stopping fails", async () => {
    const proc = fakeProcess();
    stopOnSignals(async () => Promise.reject(new Error("rm failed")), vi.fn(), proc);

    proc.emit("SIGINT", "SIGINT");

    await vi.waitFor(() => expect(proc.exit).toHaveBeenCalledWith(130));
  });

  it("runs the synchronous cleanup when the process exits another way", () => {
    const proc = fakeProcess();
    const stopNow = vi.fn();
    stopOnSignals(vi.fn(), stopNow, proc);

    proc.emit("exit", 130);

    expect(stopNow).toHaveBeenCalledOnce();
  });

  it("removes every hook once released", () => {
    const proc = fakeProcess();
    const stop = vi.fn();
    const stopNow = vi.fn();
    const release = stopOnSignals(stop, stopNow, proc);

    release();
    proc.emit("SIGINT", "SIGINT");
    proc.emit("exit", 0);

    expect(stop).not.toHaveBeenCalled();
    expect(stopNow).not.toHaveBeenCalled();
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
});
