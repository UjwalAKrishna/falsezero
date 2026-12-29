import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  maskExpressions,
  parseShell,
  ShellSyntaxError,
  type SimpleCommand,
} from "../src/shell.ts";

function words(source: string): string[][] {
  return parseShell(source).map(({ first }) =>
    (first.commands[0] as SimpleCommand).words.map(({ value }) => value),
  );
}

describe("parseShell", () => {
  it("splits words and removes quotes", () => {
    assert.deepEqual(words(`a 'b c' "d e"f \\g h\\ i "\\"q\\"" # not this`), [
      ["a", "b c", "d ef", "g", "h i", '"q"'],
    ]);
  });

  it("joins continued lines and separates statements", () => {
    assert.deepEqual(words("a \\\n  b; c\nd & e"), [
      ["a", "b"],
      ["c"],
      ["d"],
      ["e"],
    ]);
  });

  it("keeps a # inside a word", () => {
    assert.deepEqual(words("a b#c ${#d} $#"), [["a", "b#c", "${#d}", "$#"]]);
  });

  it("reads && and || lists with their pipelines", () => {
    const [statement] = parseShell("a | b && ! c || d");
    assert.equal(statement?.first.commands.length, 2);
    assert.deepEqual(
      statement?.rest.map(({ op, pipeline }) => [op, pipeline.negated]),
      [
        ["&&", true],
        ["||", false],
      ],
    );
  });

  it("skips heredoc bodies, whatever they hold", () => {
    assert.deepEqual(
      words(
        "cat <<'EOF' > f\nif ( ' unbalanced\nEOF\nnext <<-X\n\tone\n\tX\nend",
      ),
      [["cat"], ["next"], ["end"]],
    );
  });

  it("parses command substitutions at every nesting level", () => {
    const [statement] = parseShell(`x="$(a "$(b)" \`c\`)" y`);
    const command = statement?.first.commands[0] as SimpleCommand;
    const outer = command.assignments[0]?.value.substitutions[0];
    const inner = outer?.body[0]?.first.commands[0] as SimpleCommand;
    assert.deepEqual(
      inner.words.map(({ substitutions }) => substitutions.length),
      [0, 1, 1],
    );
  });

  const valid: Record<string, string> = {
    "if, elif and else": "if a; then b; elif c; then d; else e; fi > f",
    loops: "for i in a b; do c; done; while a; do b; done; until a\ndo b\ndone",
    "arithmetic for": "for ((i = 0; i < 3; i++)); do a; done",
    "for without in": "for arg; do a; done",
    case: 'case "$x" in a|b) c ;; (d) ;; *.txt) e ;& *) f; esac',
    functions: "a() { b; }; function c { d; }; function e() ( f )",
    "groups and subshells": "{ a; b; }; (c; d) | e",
    "double brackets":
      '[[ $a =~ ^(x|y)[0-9]+$ && ( -n "$b" || $c < d ) ]] && e',
    arithmetic: "((a++)); b=$((c << 2)); d=$(( (1 + 2) * 3 ))",
    "subshell in a substitution": "a=$( (b; c) | d )",
    arrays:
      'a=(b "$c" $(d)); a+=(e); a[1]=f; local g=(h i); declare -A k=([x]=1)',
    "extended globs": "rm !(a|b) @(c|d)*",
    redirections: "a > b 2>&1 < c >> d &> e 2>/dev/null <<< f >| g",
    "process substitution": "diff <(a | b) >(c)",
    "parameter expansion":
      "echo ${a:-$(b)} ${c//\\//-} ${d%'}'} \"${e:-it's}\"",
    "ansi quotes": "a $'it\\'s' $\"b\"",
    coloured: "time a | b; time -p c",
    "carriage returns": "a \\\r\n b\r\nif c\r\nthen d\r\nfi\r\n",
    "reserved words as arguments": "echo if then done fi esac { }",
    empty: "# only a comment\n\n",
  };
  for (const [name, source] of Object.entries(valid)) {
    it(`accepts ${name}`, () => {
      assert.doesNotThrow(() => parseShell(source));
    });
  }

  const invalid: Record<string, [string, number]> = {
    "a missing fi": ["if a; then b", 12],
    "an open quote": ["a 'b", 2],
    "an open substitution": ["a $(b", 5],
    "a stray done": ["a; done", 3],
    "a stray parenthesis": ["a )", 2],
    "a missing command": ["a && ", 5],
    "a pipe in a for list": ["for a in b | c; do d; done", 11],
    "a parenthesis in a for list": ["for a in b (c); do d; done", 11],
  };
  for (const [name, [source, offset]] of Object.entries(invalid)) {
    it(`reports ${name}`, () => {
      assert.throws(
        () => parseShell(source),
        (error) => error instanceof ShellSyntaxError && error.offset === offset,
      );
    });
  }

  // Both once made the parser add empty words until the memory was full.
  it("takes a byte order mark and a no-break space as part of a word", () => {
    assert.deepEqual(words("\uFEFFecho a"), [["\uFEFFecho", "a"]]);
    assert.deepEqual(words("echo a\u00A0b"), [["echo", "a\u00A0b"]]);
  });

  it("refuses endless nesting instead of overflowing the stack", () => {
    assert.throws(() => parseShell("$(".repeat(5000)), ShellSyntaxError);
  });
});

describe("maskExpressions", () => {
  it("keeps length and line breaks, and hides quotes from the parser", () => {
    const source = "a ${{ github.event['x'] }} b\n${{ x\n}} c";
    const masked = maskExpressions(source);
    assert.equal(masked.length, source.length);
    assert.equal(masked.split("\n").length, 3);
    assert.doesNotThrow(() => parseShell(masked));
  });
});
