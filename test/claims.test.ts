/**
 * Runs the claims behind the rules for real: the reported script fails inside and exits 0, and the
 * fixed one does not. Needs bash, curl, jq and npm. A case whose tool is missing is skipped, and the
 * first test says which and why. CI sets REQUIRE_TOOLS so that nothing can be skipped there.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { checkFile } from "../src/check.ts";

const PORT = 18981;
const SITE = `http://127.0.0.1:${PORT}`;
const directory = mkdtempSync(join(tmpdir(), "falsezero-"));

function bash(script: string, ...flags: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(
      "bash",
      [...flags, "-c", script],
      { cwd: directory, timeout: 30_000 },
      (error) => {
        if (error === null) resolve(0);
        else if (typeof error.code === "number") resolve(error.code);
        else reject(error);
      },
    );
  });
}

async function has(tool: string): Promise<boolean> {
  try {
    // On Windows the first bash on PATH may be WSL, which has other files and another network.
    const native =
      process.platform !== "win32" ||
      (await bash(
        'case "$(uname -s)" in MINGW*|MSYS*) ;; *) exit 1 ;; esac',
      )) === 0;
    return native && (await bash(`command -v ${tool}`)) === 0;
  } catch {
    return false;
  }
}

const tools = {
  bash: await has("bash"),
  curl: await has("curl"),
  jq: await has("jq"),
  npm: await has("npm"),
};

interface Claim {
  rule: string;
  needs: (keyof typeof tools)[];
  /** Reported by the rule, and exits 0. */
  bad: string;
  /** Not reported, and exits with an error. */
  good: string;
  /** Runs before both, unseen by the checker. */
  setup?: string;
}

const failing = "npm() { echo 'not ok'; return 1; };";
const claims: Record<string, Claim> = {
  "a pipe hides a failed test": {
    rule: "pipefail",
    needs: ["bash"],
    setup: failing,
    bad: "npm test | tee test.log",
    good: "set -o pipefail\nnpm test | tee test.log",
  },
  "a failed download runs an empty installer": {
    rule: "pipefail",
    needs: ["bash", "curl"],
    bad: `curl -fsS ${SITE}/404 | bash`,
    good: `set -o pipefail\ncurl -fsS ${SITE}/404 | bash`,
  },
  // The path of the URL doubles as the name of the tool that was not installed.
  "a missing tool stops the step after a failed installer": {
    rule: "pipefail",
    needs: ["bash", "curl"],
    bad: `curl -fsS ${SITE}/404 | bash\necho finished`,
    good: `curl -fsS ${SITE}/404 | bash\n404\necho finished`,
  },
  "curl saves the error page": {
    rule: "curl-no-fail",
    needs: ["bash", "curl"],
    bad: `curl -sS -o page ${SITE}/404`,
    good: `curl -sS --fail -o page ${SITE}/404`,
  },
  "a rejected webhook call passes": {
    rule: "curl-no-fail",
    needs: ["bash", "curl"],
    bad: `curl -sS -X POST -d a=1 ${SITE}/500`,
    good: `curl -sS --fail-with-body -X POST -d a=1 ${SITE}/500`,
  },
  "an API error becomes the text null": {
    rule: "curl-no-fail",
    needs: ["bash", "curl", "jq"],
    bad: `tag=$(curl -sS ${SITE}/500 | jq -r .tag); echo "$tag"`,
    good: `set -o pipefail\ntag=$(curl -sSf ${SITE}/500 | jq -r .tag); echo "$tag"`,
  },
  "jq answers false and exits 0": {
    rule: "jq-null",
    needs: ["bash", "jq"],
    bad: `if jq '.ready == true' data.json; then exit 0; fi; exit 1`,
    good: `if jq -e '.ready == true' data.json; then exit 0; fi; exit 1`,
  },
  "a missing key is not empty": {
    rule: "jq-null",
    needs: ["bash", "jq"],
    bad: `v=$(jq -r .version data.json)\nif [ -z "$v" ]; then exit 1; fi`,
    good: `v=$(jq -r '.version // empty' data.json)\nif [ -z "$v" ]; then exit 1; fi`,
  },
  "export hides a failure": {
    rule: "masked-status",
    needs: ["bash"],
    setup: "gh() { return 1; };",
    bad: "export TAG=$(gh release view)",
    good: "TAG=$(gh release view)\nexport TAG",
  },
  "echo hides a failure": {
    rule: "masked-status",
    needs: ["bash"],
    setup: "gh() { return 1; };",
    bad: 'echo "tag=$(gh release view)" >> output',
    good: 'tag=$(gh release view)\necho "tag=$tag" >> output',
  },
  "$? belongs to the echo": {
    rule: "masked-status",
    needs: ["bash"],
    setup: failing,
    bad: "set +e\nnpm test\necho finished\nexit $?",
    good: "set +e\nnpm test\nstatus=$?\necho finished\nexit $status",
  },
  "&& hides a failed build": {
    rule: "and-list",
    needs: ["bash"],
    setup: failing,
    bad: "npm run build && echo built\necho finished",
    good: "npm run build\necho built\necho finished",
  },
  "a block that ends with && hides a failed build": {
    rule: "and-list",
    needs: ["bash"],
    setup: failing,
    bad: "if true; then npm run build && echo built; fi\necho finished",
    good: "(npm run build && echo built)\necho finished",
  },
  "a function that ends with && does not": {
    rule: "and-list",
    needs: ["bash"],
    setup: failing,
    bad: "f() { npm run build && echo built; echo finished; }\nf",
    good: "f() { npm run build && echo built; }\nf\necho finished",
  },
  "a missing directory skips the tests": {
    rule: "and-list",
    needs: ["bash"],
    setup: failing,
    bad: "cd missing && npm test\necho finished",
    good: "cd missing\nnpm test\necho finished",
  },
  "|| true passes": {
    rule: "or-true",
    needs: ["bash"],
    setup: failing,
    bad: "npm test || true",
    good: "npm test",
  },
  "--if-present passes without a script": {
    rule: "zero-tests",
    needs: ["bash", "npm"],
    bad: "npm run test --if-present",
    good: "npm run test",
  },
};

describe("claims, run for real", () => {
  const server = createServer((request, response) => {
    response.writeHead(Number(request.url?.slice(1)));
    response.end('{"message":"this is an error"}\n');
  });

  before(async () => {
    writeFileSync(join(directory, "data.json"), '{"ready":false}\n');
    writeFileSync(join(directory, "package.json"), '{"name":"x"}\n');
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(PORT, "127.0.0.1", resolve);
    });
  });
  after(() => {
    server.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("names the tools that are missing, and fails where CI requires them", (t) => {
    const missing = Object.entries(tools).flatMap(([tool, present]) =>
      present ? [] : [tool],
    );
    const skipped = Object.values(claims).filter(({ needs }) =>
      needs.some((tool) => !tools[tool]),
    ).length;
    if (skipped > 0) {
      t.diagnostic(
        `${skipped} of ${Object.keys(claims).length} claims NOT RUN: ${missing.join(", ")} not found on PATH. REQUIRE_TOOLS=1 turns this into a failure.`,
      );
    }
    if (process.env.REQUIRE_TOOLS !== "1") return;
    assert.deepEqual(tools, { bash: true, curl: true, jq: true, npm: true });
  });

  for (const [name, { rule, needs, bad, good, setup = "" }] of Object.entries(
    claims,
  )) {
    const missing = needs.filter((tool) => !tools[tool]);
    const skip =
      missing.length > 0 ? `${missing.join(", ")} not found on PATH` : false;
    it(name, { skip }, async () => {
      const rules = (script: string) =>
        checkFile("a.sh", `#!/bin/bash -e\n${script}\n`).findings.map(
          (finding) => finding.rule,
        );
      assert.deepEqual(rules(bad), [rule]);
      assert.deepEqual(rules(good), []);
      // The options of a workflow step without `shell`.
      assert.equal(await bash(`${setup}\n${bad}`, "-e"), 0);
      assert.notEqual(await bash(`${setup}\n${good}`, "-e"), 0);
    });
  }
});
