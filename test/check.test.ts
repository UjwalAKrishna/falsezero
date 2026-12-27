import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkFile } from "../src/check.ts";
import { shellOptions } from "../src/workflow.ts";

function job(steps: string): string {
  return `on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;
}

function lines(file: string, text: string): string[] {
  return checkFile(file, text).findings.map(
    ({ line, column, rule }) => `${line}:${column} ${rule}`,
  );
}

describe("positions in YAML", () => {
  const cases: Record<string, [string, string[]]> = {
    "plain scalar": ["      - run: npm test || true\n", ["6:14 or-true"]],
    "quoted scalar": ['      - run: "npm test || true"\n', ["6:15 or-true"]],
    "literal block": [
      "      - run: |-\n\n          echo a\n\n          npm test || true\n",
      ["10:11 or-true"],
    ],
    "indented line in a block": [
      "      - run: |\n          if a; then\n            npm test || true\n          fi\n",
      ["8:13 or-true"],
    ],
    "folded block": [
      "      - run: >\n          echo a &&\n          npm test\n          || true\n",
      ["8:11 or-true"],
    ],
    "expression with quotes": [
      "      - run: |\n          echo ${{ github.event['a'] }}\n          npm test || true\n",
      ["8:11 or-true"],
    ],
  };
  for (const [name, [steps, expected]] of Object.entries(cases)) {
    it(name, () => {
      assert.deepEqual(lines("ci.yml", job(steps)), expected);
      const windows = job(steps).replaceAll("\n", "\r\n");
      assert.deepEqual(lines("ci.yml", windows), expected);
    });
  }

  it("follows YAML anchors", () => {
    const steps =
      "      - run: &a npm test || true\n      - run: *a\n      - name: b\n        run: *a\n";
    assert.equal(lines("ci.yml", job(steps)).length, 3);
  });
});

describe("shells", () => {
  it("knows the options GitHub sets", () => {
    const on = { errexit: true, pipefail: true };
    assert.deepEqual(shellOptions(null), { errexit: true, pipefail: false });
    assert.deepEqual(shellOptions("sh"), { errexit: true, pipefail: false });
    assert.deepEqual(shellOptions("bash"), on);
    assert.deepEqual(shellOptions("bash -euo pipefail {0}"), on);
    assert.deepEqual(shellOptions("bash -l {0}"), {
      errexit: false,
      pipefail: false,
    });
    assert.deepEqual(shellOptions("nix develop -c bash {0}"), {
      errexit: null,
      pipefail: null,
    });
    assert.equal(shellOptions("pwsh"), null);
    assert.equal(shellOptions("python"), null);
  });

  it("skips and counts steps for other shells", () => {
    const steps =
      "      - shell: pwsh\n        run: npm test || true\n      - shell: python\n        run: print(1)\n";
    const result = checkFile("ci.yml", job(steps));
    assert.equal(result.skipped, 2);
    assert.equal(result.scripts, 0);
    assert.deepEqual(result.findings, []);
  });

  it("reads composite actions", () => {
    const text =
      "name: x\nruns:\n  using: composite\n  steps:\n    - shell: sh\n      run: npm test | tee log\n";
    assert.deepEqual(lines("action.yml", text), ["6:12 pipefail"]);
  });

  it("reads shebang flags and set in scripts", () => {
    const body = "npm test | tee log\necho done\n";
    const count = (head: string) => lines("a.sh", `${head}\n${body}`).length;
    assert.equal(count("#!/bin/bash -e"), 1);
    assert.equal(count("#!/usr/bin/env -S bash -e"), 1);
    assert.equal(count("#!/bin/bash -eo pipefail"), 0);
    assert.equal(count("#!/bin/sh\nset -e"), 1);
    assert.equal(count("#!/bin/bash\nset -e\nset -o pipefail"), 0);
    assert.equal(count("#!/bin/bash\nset -e\n. ./common.sh"), 0);
    assert.equal(count("#!/bin/bash"), 0);
    assert.equal(checkFile("a.sh", `#!/usr/bin/env fish\n${body}`).skipped, 1);
  });

  it("keeps options set in a subshell inside it", () => {
    const text =
      "#!/bin/bash -e\n(set -o pipefail; npm test | tee a)\nnpm test | tee b\n";
    assert.deepEqual(lines("a.sh", text), ["3:1 pipefail"]);
  });
});

describe("ignore comments", () => {
  const check = (steps: string) => {
    const { findings, ignored } = checkFile("ci.yml", job(steps));
    return [findings.length, ignored];
  };

  it("work at the end of the line, in YAML and in shell", () => {
    assert.deepEqual(
      check(
        "      - run: npm test || true # falsezero-ignore or-true -- flaky\n",
      ),
      [0, 1],
    );
    assert.deepEqual(
      check("      - run: |\n          npm test || true # falsezero-ignore\n"),
      [0, 1],
    );
  });

  it("work above a statement, for a finding further down in it", () => {
    const script =
      "          # falsezero-ignore pipefail, or-true\n          # because\n          env A=1 \\\n            npm test |\n            tee log\n";
    assert.deepEqual(check(`      - run: |\n${script}`), [0, 1]);
  });

  it("work above the run key of a folded script", () => {
    assert.deepEqual(
      check(
        "        # falsezero-ignore or-true\n      - run: >-\n          npm test\n          || true\n",
      ),
      [0, 1],
    );
  });

  it("only cover the rules they name", () => {
    assert.deepEqual(
      check("      - run: npm test || true # falsezero-ignore pipefail\n"),
      [1, 0],
    );
  });

  it("do not reach past the next line of code", () => {
    assert.deepEqual(
      check(
        "      - run: |\n          # falsezero-ignore\n          echo a\n          npm test || true\n",
      ),
      [1, 0],
    );
  });
});

describe("files that cannot be read", () => {
  it("reports broken YAML and broken shell with a line", () => {
    const yaml = checkFile("ci.yml", "jobs:\n  a: [\n");
    assert.equal(yaml.unchecked.length, 1);
    assert.match(yaml.unchecked[0]?.reason ?? "", /^YAML: /);

    const steps =
      "      - run: |\n          echo a\n          echo 'b\n      - run: npm test || true\n";
    const shell = checkFile("ci.yml", job(steps));
    assert.equal(shell.unchecked[0]?.line, 8);
    assert.equal(shell.findings.length, 1);
  });

  it("has nothing to say about YAML that is not a workflow", () => {
    const result = checkFile("a.yml", "a: 1\n");
    assert.deepEqual([result.scripts, result.unchecked.length], [0, 0]);
  });
});
