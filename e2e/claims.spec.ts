// e2e/claims.py tells a soak session which channels the other sessions watch (current.txt in each session directory).
// Here it runs on a temporary recordings root through the module's JSON entry point, as break-metrics.spec.ts does;
// a claim's age is set with utimes.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const PYTHON = Bun.which("python3") ?? Bun.which("python");

const run = (fn: string, args: unknown[]) => {
  const out = Bun.spawnSync([PYTHON!, join(import.meta.dir, "claims.py")], { stdin: Buffer.from(JSON.stringify({ fn, args })) });
  if (out.exitCode !== 0) throw new Error(out.stderr.toString());
  return JSON.parse(out.stdout.toString());
};

const session = (root: string, run: string, name: string, channel: string | null, ageSeconds = 0) => {
  const dir = join(root, run, name);
  mkdirSync(dir, { recursive: true });
  if (channel !== null) {
    const path = join(dir, "current.txt");
    writeFileSync(path, channel);
    const at = Date.now() / 1000 - ageSeconds;
    utimesSync(path, at, at);
  }
  return dir;
};

describe.skipIf(!PYTHON)("soak channel claims", () => {
  test("the other sessions' channels renewed in the last 10 min count; stale, empty and own claims do not", () => {
    const root = mkdtempSync(join(tmpdir(), "claims-"));
    try {
      const own = session(root, "run-a", "mine", "/mine");
      session(root, "run-a", "fresh", "/fresh", 30);
      session(root, "run-b", "other-run", "/other", 590);
      session(root, "run-b", "killed", "/stale", 610);
      session(root, "run-c", "old", "/old", 86400 * 9);
      session(root, "run-c", "idle", "");
      session(root, "run-c", "none", null);
      expect(run("channels_in_use", [own])).toEqual(["/fresh", "/other"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("renew brings a stale claim back; claim writes the channel and clears it", () => {
    const root = mkdtempSync(join(tmpdir(), "claims-"));
    try {
      const own = session(root, "run", "mine", null);
      const other = session(root, "run", "watcher", "/kept", 3600);
      expect(run("channels_in_use", [own])).toEqual([]);
      run("renew", [other]);
      expect(Date.now() / 1000 - statSync(join(other, "current.txt")).mtimeMs / 1000).toBeLessThan(60);
      expect(run("channels_in_use", [own])).toEqual(["/kept"]);
      run("claim", [other, null]);
      expect(readFileSync(join(other, "current.txt"), "utf8")).toBe("");
      expect(run("channels_in_use", [own])).toEqual([]);
      run("renew", [own]);
      expect(() => statSync(join(own, "current.txt"))).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
