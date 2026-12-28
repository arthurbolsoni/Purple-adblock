// T-708: the Chrome Web Store refused 2.11.0 for obfuscated code, base64 decoded with atob in app/bundle.js. The store
// takes minified code, not encoded code: the bundle, built here in memory with the release's Vite configs, decodes
// nothing and evaluates nothing.
import { beforeAll, describe, expect, test } from "bun:test";
import { build, type InlineConfig, type Plugin } from "vite";
import { pageConfig, workerConfig } from "../../serviceWorker/build";
import { silenceConsole } from "../../serviceWorker/test/harness/console";

silenceConsole();

const inMemory = async (config: InlineConfig, plugins: Plugin[] = []): Promise<string> => {
  const result: any = await build({ ...config, configFile: false, logLevel: "silent", plugins, build: { ...config.build, write: false } });
  return result.output[0].code;
};

let worker = "";
let bundle = "";

beforeAll(async () => {
  worker = await inMemory(workerConfig(false) as InlineConfig);
  // index.ts imports the built worker as text from serviceWorker/dist/, which only a full build writes
  const builtWorker: Plugin = {
    name: "built-worker",
    enforce: "pre",
    resolveId: (id) => (id.endsWith("app.worker.js?raw") ? "\0built-worker" : null),
    load: (id) => (id === "\0built-worker" ? `export default ${JSON.stringify(worker)}` : null),
  };
  bundle = await inMemory(pageConfig(false) as InlineConfig, [builtWorker]);
}, 60_000);

describe("app/bundle.js is readable by the stores' reviewers (T-708)", () => {
  test("it has the page code and the worker code", () => {
    expect(worker).toContain("moov");
    expect(bundle).toContain("window.Worker");
    expect(bundle).toContain("moov");
  });

  test.each([
    ["atob", /\batob\b/],
    ["Buffer's base64", /["']base64["']/],
    ["eval", /\beval\s*\(/],
    ["the Function constructor", /\bnew Function\b|\bFunction\s*\(\s*["'`]/],
    ["a long run of base64 or hex", /[A-Za-z0-9+/=]{200,}/],
    ["escaped characters in a row", /(?:\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}){8,}/],
  ])("no %s", (_, pattern) => {
    expect(bundle.match(pattern)?.[0].slice(0, 80)).toBeUndefined();
  });
});
