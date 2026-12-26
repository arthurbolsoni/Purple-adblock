// T-003: tests run on this machine before every commit. T-884: and on GitHub Actions at every push.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const pkg = JSON.parse(read("package.json"));

describe("local checks", () => {
  test("package scripts run bun test", () => {
    expect(pkg.scripts.test).toBe("bun test");
    expect(pkg.scripts["test:coverage"]).toBe("bun test --coverage");
    expect(pkg.scripts.check).toStartWith("bun test");
    expect(pkg.scripts["hooks:install"]).toBe("git config core.hooksPath .githooks");
  });

  // T-006: the sim/ server's tests (Rust) run with the rest
  test("check runs bun test, then cargo test for sim/", () => {
    expect(pkg.scripts.check).toBe("bun test && cargo test --quiet --manifest-path sim/Cargo.toml");
  });

  test("the pre-commit hook runs the checks", () => {
    const hook = read(".githooks/pre-commit");
    expect(hook).toStartWith("#!/bin/sh\n");
    expect(hook).toContain("bun run check");
    expect(hook).not.toContain("\r");
    // checked out with LF on Windows too (the `lf` macro of .gitattributes since T-705), so /bin/sh can run it
    const attrs = Bun.spawnSync(["git", "check-attr", "text", "eol", "--", ".githooks/pre-commit"], { cwd: ROOT }).stdout.toString();
    expect(attrs).toBe(".githooks/pre-commit: text: set\n.githooks/pre-commit: eol: lf\n");
    // git on Linux and macOS skips a hook that is not executable, with a hint only: a clone would commit without it
    expect(Bun.spawnSync(["git", "ls-files", "-s", "--", ".githooks/pre-commit"], { cwd: ROOT }).stdout.toString()).toStartWith("100755 ");
  });

  test("the bun npm package, while present, is not older than the runtime", () => {
    // `bun run` puts node_modules/.bin first on PATH (docs/findings/2026-10-03-bun-test.md)
    const pinned = pkg.dependencies?.bun ?? pkg.devDependencies?.bun;
    if (!pinned) return;
    const [major, minor] = pinned.replace(/^[\^~]/, "").split(".").map(Number);
    const [runtimeMajor, runtimeMinor] = Bun.version.split(".").map(Number);
    expect(major * 1000 + minor).toBeGreaterThanOrEqual(runtimeMajor * 1000 + runtimeMinor);
  });
});

// T-884, the maintainer's decision of 2026-12-26: levels 1 and 2 run on GitHub Actions too, besides the hook. Level 3
// opens twitch.tv and never runs there
describe("GitHub Actions", () => {
  const dir = join(ROOT, ".github", "workflows");
  const load = (file: string): any => Bun.YAML.parse(readFileSync(join(dir, file), "utf8"));
  const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  const tests = load("tests.yml");
  const steps = (workflow: any) => Object.values(workflow.jobs).flatMap((job: any) => job.steps ?? []);
  const runs = (workflow: any): string[] => steps(workflow).map((step: any) => step.run ?? "");

  test("tests.yml runs on every push to a branch and on pull requests", () => {
    expect(tests.on.push).toEqual({ branches: ["**"] });
    expect("pull_request" in tests.on).toBe(true);
  });

  test("level 1 is the hook's command; level 2 runs on Chrome and on Firefox, every part of it", () => {
    expect(runs({ jobs: { level1: tests.jobs.level1 } })).toContain("bun run check");
    const { browser, part } = tests.jobs.level2.strategy.matrix;
    expect(browser).toEqual(["chromium", "firefox"]);
    const command = runs({ jobs: { level2: tests.jobs.level2 } }).find((run) => run.includes("e2e/run.py"))!;
    expect(command).toContain("e2e/run.py level2 --browser ${{ matrix.browser }}");
    const of = Number(/--shard \$\{\{ matrix\.part \}\}\/(\d+)/.exec(command)![1]);
    expect(part).toEqual(Array.from({ length: of }, (_, i) => i + 1));
    expect(tests.jobs.level2.strategy["fail-fast"]).toBe(false);
  });

  test("no workflow runs level 3, or reads or writes more than the code", () => {
    for (const file of workflows) {
      const workflow = load(file);
      expect([file, runs(workflow).filter((run) => /L3-|run\.py all|soak\.py|record\.py|probes\//.test(run))]).toEqual([file, []]);
      expect([file, workflow.permissions]).toEqual([file, { contents: "read" }]);
      expect([file, readFileSync(join(dir, file), "utf8").includes("secrets.")]).toEqual([file, false]);
    }
  });

  test("every action from outside the repository is pinned to a commit", () => {
    const setup: any = Bun.YAML.parse(read(".github/actions/setup/action.yml"));
    const used = [...workflows.flatMap((file) => steps(load(file))), ...setup.runs.steps].map((step: any) => step.uses).filter((uses) => uses && !uses.startsWith("./"));
    expect(used.length).toBeGreaterThan(0);
    for (const uses of used) expect(uses).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
  });
});

// T-705: the issue templates are GitHub issue forms; a form GitHub cannot read falls back to a blank issue
describe("issue forms", () => {
  const dir = join(ROOT, ".github", "ISSUE_TEMPLATE");
  const files = readdirSync(dir);
  const forms = files.filter((file) => file !== "config.yml");
  const TYPES = ["markdown", "textarea", "input", "dropdown", "checkboxes"];
  // the pinned issue where ads that got through are reported, one comment each
  const ADS_ISSUE = "https://github.com/arthurbolsoni/Purple-adblock/issues/111";

  test("only forms, a bug report and an idea, and the chooser's config", () => {
    expect(files.sort()).toEqual(["bug-report.yml", "config.yml", "feature-request.yml"]);
  });

  test("an ad that got through goes to the pinned issue, from the chooser and from the bug report", () => {
    const config: any = Bun.YAML.parse(readFileSync(join(dir, "config.yml"), "utf8"));
    expect(config.contact_links.map((link: any) => link.url)).toEqual([ADS_ISSUE]);
    const bug: any = Bun.YAML.parse(readFileSync(join(dir, "bug-report.yml"), "utf8"));
    expect(bug.name).not.toMatch(/\bad\b/i);
    expect(bug.body[0]).toEqual({ type: "markdown", attributes: { value: expect.stringContaining(ADS_ISSUE) } });
  });

  test.each(forms)("%s: name, description, labels and a body of known fields with unique ids", (file) => {
    const form: any = Bun.YAML.parse(readFileSync(join(dir, file), "utf8"));
    expect(typeof form.name).toBe("string");
    expect(typeof form.description).toBe("string");
    expect(Array.isArray(form.labels)).toBe(true);
    expect(form.body.length).toBeGreaterThan(0);
    for (const field of form.body) {
      expect(TYPES).toContain(field.type);
      // a markdown field has text and no label or id
      expect(typeof field.attributes[field.type === "markdown" ? "value" : "label"]).toBe("string");
    }
    const ids = form.body.filter((field: any) => field.type !== "markdown").map((field: any) => field.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(form.body.some((field: any) => field.validations?.required)).toBe(true);
  });
});
