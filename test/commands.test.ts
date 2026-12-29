import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isPlainPath } from "../src/commands.ts";

describe("isPlainPath", () => {
  for (const filter of [
    ".version",
    ' .a.b_c[0]."d e"["f"].[1] ',
    '.["a"].b',
    '."@type"',
    ".[-1]",
  ]) {
    it(`accepts ${filter}`, () => assert.ok(isPlainPath(filter)));
  }

  for (const filter of [".", ".[]", ".a[]", ".a | .b", ".a // empty", "a"]) {
    it(`rejects ${filter}`, () => assert.ok(!isPlainPath(filter)));
  }

  it("rejects a long name at once", () => {
    const started = performance.now();
    assert.ok(!isPlainPath(`.${"closingIssuesReferences".repeat(20)}[]`));
    assert.ok(performance.now() - started < 1000);
  });
});
