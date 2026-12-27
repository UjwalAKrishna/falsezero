import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { RULES } from "../src/analyze.ts";
import { checkFile } from "../src/check.ts";

const FIXTURES = fileURLToPath(new URL("fixtures/", import.meta.url));

/** `# want <rule>` stands on the line above each expected finding. */
function wanted(text: string): string[] {
  return text.split("\n").flatMap((line, index) => {
    const rule = /# want (\S+)/.exec(line)?.[1];
    return rule === undefined ? [] : [`${index + 2} ${rule}`];
  });
}

for (const rule of Object.keys(RULES)) {
  describe(rule, () => {
    const files = readdirSync(`${FIXTURES}${rule}`);

    it("has a failing and a passing fixture", () => {
      assert.ok(files.some((file) => file.startsWith("bad")));
      assert.ok(files.some((file) => file.startsWith("good")));
    });

    for (const file of files) {
      const text = readFileSync(`${FIXTURES}${rule}/${file}`, "utf8");
      const expected = wanted(text);

      it(`${file}: ${expected.length} findings`, () => {
        assert.equal(expected.length > 0, file.startsWith("bad"));
        const { findings, unchecked } = checkFile(file, text);
        assert.deepEqual(unchecked, []);
        assert.deepEqual(
          findings.map((finding) => `${finding.line} ${finding.rule}`),
          expected,
        );
      });

      if (!file.startsWith("bad")) continue;

      it(`${file}: an ignore comment above each finding silences it`, () => {
        const ignoring = text.replaceAll("# want ", "# falsezero-ignore ");
        const result = checkFile(file, ignoring);
        assert.deepEqual(result.findings, []);
        assert.equal(result.ignored, expected.length);
      });

      it(`${file}: --disable turns the rule off`, () => {
        const { findings } = checkFile(file, text, new Set([rule]));
        assert.deepEqual(findings, []);
      });
    }
  });
}
