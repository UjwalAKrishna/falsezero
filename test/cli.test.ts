import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const WORKFLOW = (run: string) =>
  `on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Unit tests\n        run: ${run}\n`;

const ESC = "\u001b";
let root = "";

function falsezero(args: string[], input = "", env = {}) {
  // Node itself warns on stderr when both are set, even to nothing.
  const { NO_COLOR, FORCE_COLOR, ...inherited } = process.env;
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: root,
    input,
    encoding: "utf8",
    env: { ...inherited, ...env },
  });
  return { ...result, code: result.status };
}

function write(file: string, text: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

describe("cli", () => {
  before(() => {
    root = mkdtempSync(join(tmpdir(), "falsezero-cli-"));
    write("bad/.github/workflows/ci.yml", WORKFLOW("npm test | tee log"));
    write("bad/.github/other.yml", WORKFLOW("npm test | tee log"));
    write("bad/node_modules/x/a.sh", "#!/bin/sh -e\nnpm test | tee log\n");
    write("warn/.github/workflows/ci.yaml", WORKFLOW("npm test || true"));
    write("good/scripts/a.sh", "#!/bin/sh -e\nnpm test\n");
    write("broken/a.sh", "#!/bin/sh\nif true\n");
    write("empty/readme.md", "x\n");
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it("prints findings and exits 1", () => {
    const { code, stdout } = falsezero(["bad"]);
    assert.equal(code, 1);
    assert.match(
      stdout,
      /^bad\/\.github\/workflows\/ci\.yml:7 {2}error {2}pipefail {2}test \/ Unit tests\n {4}run: npm test \| tee log\n/,
    );
    assert.match(stdout, /1 error, 0 warnings in 1 script from 1 file\n$/);
  });

  it("exits 0 on a clean directory", () => {
    const { code, stdout } = falsezero(["good"]);
    assert.equal(code, 0);
    assert.equal(stdout, "No false greens found in 1 script from 1 file\n");
  });

  it("exits 0 on warnings, and 1 with --strict", () => {
    assert.equal(falsezero(["warn"]).code, 0);
    assert.equal(falsezero(["warn", "--strict"]).code, 1);
    assert.equal(
      falsezero(["warn", "--strict", "--disable", "or-true"]).code,
      0,
    );
  });

  it("exits 2 when it could not check a file", () => {
    const { code, stdout } = falsezero(["broken"]);
    assert.equal(code, 2);
    assert.match(stdout, /broken\/a\.sh:3 {2}not checked {2}shell syntax: /);
    assert.equal(falsezero(["broken", "bad"]).code, 1);
  });

  it("exits 2 when there is nothing to check", () => {
    const { code, stderr } = falsezero(["empty"]);
    assert.equal(code, 2);
    assert.match(stderr, /Nothing to check/);
    assert.equal(falsezero(["good", "--ignore", "*.sh"]).code, 2);
  });

  it("exits 2 on usage errors", () => {
    for (const args of [
      ["--nope"],
      ["missing"],
      ["--disable", "nope"],
      ["--json", "--sarif"],
      ["-o", "x"],
    ]) {
      const { code, stderr } = falsezero(args);
      assert.equal(code, 2, args.join(" "));
      assert.match(stderr, /^falsezero: /);
    }
  });

  it("reads a script from stdin", () => {
    const { code, stdout } = falsezero(["-"], "#!/bin/sh -e\nnpm t | tee a\n");
    assert.equal(code, 1);
    assert.match(stdout, /^stdin\.sh:2 /);
  });

  it("reads a workflow from stdin", () => {
    const { code, stdout } = falsezero(
      ["-", "--stdin-filename", "ci.yml", "--json"],
      WORKFLOW("npm test | tee log"),
    );
    assert.equal(code, 1);
    assert.equal(JSON.parse(stdout).findings[0].context, "test / Unit tests");
  });

  it("prints JSON", () => {
    const { code, stdout } = falsezero(["bad", "warn", "--json"]);
    assert.equal(code, 1);
    const report = JSON.parse(stdout);
    assert.equal(report.version, 1);
    assert.deepEqual(report.summary, {
      files: 2,
      scripts: 2,
      skipped: 0,
      errors: 1,
      warnings: 1,
      ignored: 0,
    });
    assert.equal(report.findings[0].file, "bad/.github/workflows/ci.yml");
    assert.deepEqual(report.unchecked, []);
  });

  it("writes SARIF to a file and still prints text", () => {
    const { code, stdout } = falsezero([
      "bad",
      "broken",
      "--sarif",
      "-o",
      "out.sarif",
    ]);
    assert.equal(code, 1);
    assert.match(stdout, /1 error/);
    const sarif = JSON.parse(readFileSync(join(root, "out.sarif"), "utf8"));
    assert.equal(sarif.version, "2.1.0");
    const [run] = sarif.runs;
    const [result] = run.results;
    assert.equal(result.ruleId, "pipefail");
    assert.equal(run.tool.driver.rules[result.ruleIndex].id, "pipefail");
    assert.deepEqual(result.locations[0].physicalLocation, {
      artifactLocation: { uri: "bad/.github/workflows/ci.yml" },
      region: { startLine: 7, startColumn: 14 },
    });
    assert.equal(run.invocations[0].executionSuccessful, false);
  });

  it("checks a file once, however often it is named", () => {
    const { stdout } = falsezero(["bad", "bad/.github/workflows/ci.yml"]);
    assert.match(stdout, /1 error, 0 warnings in 1 script from 1 file/);
  });

  it("finds workflows from inside .github", () => {
    for (const path of ["bad/.github", "bad/.github/workflows"]) {
      const { stdout } = falsezero([path]);
      assert.match(stdout, /1 error, 0 warnings in 1 script from 1 file/);
    }
  });

  it("colours on request only", () => {
    assert.ok(!falsezero(["bad"]).stdout.includes(ESC));
    const color = { FORCE_COLOR: "1" };
    assert.ok(falsezero(["bad"], "", color).stdout.includes(`${ESC}[31m`));
    assert.ok(
      !falsezero(["bad", "--no-color"], "", color).stdout.includes(ESC),
    );
  });

  it("prints help and version", () => {
    assert.match(falsezero(["--help"]).stdout, /curl-no-fail/);
    assert.match(falsezero(["--version"]).stdout, /^\d+\.\d+\.\d+\n$/);
  });
});
