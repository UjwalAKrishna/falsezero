/**
 * A small parser for the POSIX and bash grammar found in CI scripts. It keeps the offsets of every
 * command so that findings can point at a line, and it never evaluates anything.
 */

/** Stands for one character of a `${{ }}` expression, so that offsets do not move. */
export const EXPRESSION = "\u0001";

export interface Word {
  start: number;
  end: number;
  /** Source text, quotes included. */
  raw: string;
  /** Text without quotes. Expansions stay as written, for example `$NAME`. */
  value: string;
  /** True when the value holds an expansion or a `${{ }}` expression. */
  dynamic: boolean;
  /** Command and process substitutions, in order. */
  substitutions: Substitution[];
}

export interface Substitution {
  kind: "command" | "process";
  body: AndOr[];
  start: number;
}

export interface Assignment {
  name: string;
  value: Word;
}

export interface Redirect {
  op: string;
  fd: string;
  target: Word;
}

interface Base {
  start: number;
  end: number;
  redirects: Redirect[];
}

export interface SimpleCommand extends Base {
  type: "simple";
  assignments: Assignment[];
  words: Word[];
}

export interface TestCommand extends Base {
  /** `[[ ... ]]` or `(( ... ))` */
  type: "test";
  raw: string;
  words: Word[];
}

export interface Group extends Base {
  type: "group" | "subshell";
  body: AndOr[];
}

export interface IfCommand extends Base {
  type: "if";
  branches: { condition: AndOr[]; body: AndOr[] }[];
  otherwise: AndOr[];
}

export interface LoopCommand extends Base {
  type: "loop";
  /** Empty for `for` and `select`. */
  condition: AndOr[];
  words: Word[];
  body: AndOr[];
}

export interface CaseCommand extends Base {
  type: "case";
  subject: Word;
  arms: AndOr[][];
}

export interface FunctionCommand extends Base {
  type: "function";
  name: string;
  body: Command;
}

export type Command =
  | SimpleCommand
  | TestCommand
  | Group
  | IfCommand
  | LoopCommand
  | CaseCommand
  | FunctionCommand;

export interface Pipeline {
  start: number;
  end: number;
  negated: boolean;
  commands: Command[];
}

/** `first (&& | ||) pipeline ...`, which is also how a single command is stored. */
export interface AndOr {
  start: number;
  end: number;
  first: Pipeline;
  rest: { op: "&&" | "||"; pipeline: Pipeline }[];
  background: boolean;
}

export class ShellSyntaxError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(message);
    this.name = "ShellSyntaxError";
    this.offset = offset;
  }
}

const MAX_DEPTH = 200;
const RESERVED_ENDS = new Set([
  "then",
  "do",
  "done",
  "fi",
  "elif",
  "else",
  "esac",
  "}",
]);
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;

/** Replaces `${{ ... }}` with placeholders of the same length. */
export function maskExpressions(source: string): string {
  return source.replace(/\$\{\{[\s\S]*?\}\}/g, (text) =>
    text.replace(/[^\n]/g, EXPRESSION),
  );
}

class Parser {
  private readonly source: string;
  private readonly end: number;
  private position: number;
  private depth = 0;
  private heredocs: { delimiter: string; stripTabs: boolean }[] = [];

  constructor(source: string, start = 0, end = source.length, depth = 0) {
    this.source = source;
    this.position = start;
    this.end = end;
    this.depth = depth;
  }

  parseScript(): AndOr[] {
    const list = this.parseList(new Set());
    if (this.position < this.end) {
      this.fail(`unexpected "${this.source[this.position]}"`);
    }
    return list;
  }

  private fail(message: string, offset = this.position): never {
    throw new ShellSyntaxError(message, Math.min(offset, this.source.length));
  }

  private at(offset = 0): string {
    const index = this.position + offset;
    return index < this.end ? (this.source[index] as string) : "";
  }

  private startsWith(text: string): boolean {
    return (
      this.position + text.length <= this.end &&
      this.source.startsWith(text, this.position)
    );
  }

  private skipBlanks(): void {
    while (this.position < this.end) {
      const char = this.at();
      if (char === " " || char === "\t" || char === "\r") this.position++;
      else if (this.startsWith("\\\n")) this.position += 2;
      else if (this.startsWith("\\\r\n")) this.position += 3;
      else if (char === "#") {
        while (this.position < this.end && this.at() !== "\n") this.position++;
      } else return;
    }
  }

  private takeNewline(): void {
    this.position++;
    const pending = this.heredocs;
    this.heredocs = [];
    for (const { delimiter, stripTabs } of pending) {
      for (;;) {
        // bash accepts the end of the script in place of a missing delimiter.
        if (this.position >= this.end) return;
        const newline = this.source.indexOf("\n", this.position);
        const lineEnd =
          newline === -1 || newline > this.end ? this.end : newline;
        const text = this.source
          .slice(this.position, lineEnd)
          .replace(/\r$/, "");
        this.position = Math.min(lineEnd + 1, this.end);
        if ((stripTabs ? text.replace(/^\t+/, "") : text) === delimiter) break;
      }
    }
  }

  private skipSeparators(): void {
    for (;;) {
      this.skipBlanks();
      if (this.at() === "\n") this.takeNewline();
      else return;
    }
  }

  /** The reserved word at the current position, if the word is one of `words`. */
  private peekReserved(words: ReadonlySet<string>): string | null {
    const match = /^(?:[a-z]+|[{}!])(?=[\s;&|<>()]|$)/.exec(
      this.source.slice(this.position, Math.min(this.position + 12, this.end)),
    );
    return match && words.has(match[0]) ? match[0] : null;
  }

  private expectReserved(word: string): void {
    this.skipSeparators();
    if (this.peekReserved(new Set([word])) === null) {
      this.fail(`expected "${word}"`);
    }
    this.position += word.length;
  }

  /** Parses statements up to one of `ends`, which is left unread. */
  private parseList(ends: ReadonlySet<string>): AndOr[] {
    const list: AndOr[] = [];
    if (++this.depth > MAX_DEPTH) this.fail("nesting is too deep");
    for (;;) {
      this.skipSeparators();
      if (this.position >= this.end) break;
      if (this.at() === ")" && ends.has(")")) break;
      if (this.startsWith(";;") || this.startsWith(";&")) {
        if (ends.has(";;")) break;
        this.fail('unexpected ";;"');
      }
      const reserved = this.peekReserved(RESERVED_ENDS);
      if (reserved !== null) {
        if (ends.has(reserved)) break;
        this.fail(`unexpected "${reserved}"`);
      }
      const statement = this.parseAndOr();
      list.push(statement);
      this.skipBlanks();
      const char = this.at();
      if (char === "&") {
        statement.background = true;
        this.position++;
      } else if (char === ";" && this.at(1) !== ";" && this.at(1) !== "&") {
        this.position++;
      } else if (
        char !== "" &&
        char !== "\n" &&
        !(char === ")" && ends.has(")")) &&
        !(char === ";" && ends.has(";;"))
      ) {
        this.fail(`unexpected "${char}"`);
      }
    }
    this.depth--;
    return list;
  }

  private parseAndOr(): AndOr {
    const first = this.parsePipeline();
    const node: AndOr = {
      start: first.start,
      end: first.end,
      first,
      rest: [],
      background: false,
    };
    for (;;) {
      this.skipBlanks();
      const op = this.startsWith("&&")
        ? "&&"
        : this.startsWith("||")
          ? "||"
          : null;
      if (op === null) return node;
      this.position += 2;
      this.skipSeparators();
      const pipeline = this.parsePipeline();
      node.rest.push({ op, pipeline });
      node.end = pipeline.end;
    }
  }

  private parsePipeline(): Pipeline {
    this.skipBlanks();
    const start = this.position;
    let negated = false;
    while (this.peekReserved(new Set(["!"])) !== null) {
      negated = !negated;
      this.position++;
      this.skipBlanks();
    }
    const commands = [this.parseCommand()];
    for (;;) {
      this.skipBlanks();
      if (this.at() !== "|" || this.at(1) === "|") break;
      this.position += this.at(1) === "&" ? 2 : 1;
      this.skipSeparators();
      commands.push(this.parseCommand());
    }
    const last = commands[commands.length - 1] as Command;
    return { start, end: last.end, negated, commands };
  }

  private parseCommand(): Command {
    this.skipBlanks();
    const start = this.position;
    const base = { start, end: start, redirects: [] as Redirect[] };
    let command: Command;
    if (this.startsWith("((")) {
      this.skipArithmetic();
      const raw = this.source.slice(start, this.position);
      command = { ...base, type: "test", raw, words: [] };
    } else if (this.at() === "(") {
      this.position++;
      const body = this.parseList(new Set([")"]));
      this.expect(")");
      command = { ...base, type: "subshell", body };
    } else if (/^\[\[\s/.test(this.source.slice(start, start + 3))) {
      command = this.parseDoubleBracket(base);
    } else {
      const keyword = this.peekReserved(
        new Set([
          "{",
          "if",
          "while",
          "until",
          "for",
          "select",
          "case",
          "function",
          "time",
        ]),
      );
      if (keyword === null) return this.parseSimple(base);
      this.position += keyword.length;
      if (keyword === "time") {
        this.skipBlanks();
        if (this.startsWith("-p ")) this.position += 3;
        return this.parseCommand();
      }
      command = this.parseCompound(keyword, base);
    }
    this.parseRedirects(command.redirects);
    command.end = this.position;
    return command;
  }

  private parseCompound(keyword: string, base: Base): Command {
    switch (keyword) {
      case "{": {
        const body = this.parseList(new Set(["}"]));
        this.expectReserved("}");
        return { ...base, type: "group", body };
      }
      case "if": {
        const branches: IfCommand["branches"] = [];
        let otherwise: AndOr[] = [];
        for (;;) {
          const condition = this.parseList(new Set(["then"]));
          this.expectReserved("then");
          const body = this.parseList(new Set(["elif", "else", "fi"]));
          branches.push({ condition, body });
          if (this.peekReserved(new Set(["elif"])) === null) break;
          this.position += 4;
        }
        if (this.peekReserved(new Set(["else"])) !== null) {
          this.position += 4;
          otherwise = this.parseList(new Set(["fi"]));
        }
        this.expectReserved("fi");
        return { ...base, type: "if", branches, otherwise };
      }
      case "while":
      case "until": {
        const condition = this.parseList(new Set(["do"]));
        return {
          ...base,
          type: "loop",
          condition,
          words: [],
          body: this.parseDoGroup(),
        };
      }
      case "for":
      case "select": {
        const words = this.parseForHeader();
        return {
          ...base,
          type: "loop",
          condition: [],
          words,
          body: this.parseDoGroup(),
        };
      }
      case "case":
        return this.parseCase(base);
      default: {
        this.skipBlanks();
        const name = this.readWord().value;
        this.skipBlanks();
        if (this.at() === "(") {
          this.position++;
          this.skipBlanks();
          this.expect(")");
        }
        this.skipSeparators();
        return { ...base, type: "function", name, body: this.parseCommand() };
      }
    }
  }

  private parseDoGroup(): AndOr[] {
    this.skipSeparators();
    // bash also accepts braces around the body of a for loop.
    if (this.at() === "{") {
      this.position++;
      const body = this.parseList(new Set(["}"]));
      this.expectReserved("}");
      return body;
    }
    this.expectReserved("do");
    const body = this.parseList(new Set(["done"]));
    this.expectReserved("done");
    return body;
  }

  private parseForHeader(): Word[] {
    this.skipBlanks();
    const words: Word[] = [];
    if (this.startsWith("((")) {
      this.skipArithmetic();
    } else {
      this.readWord();
      this.skipSeparators();
      if (this.peekReserved(new Set(["in"])) !== null) {
        this.position += 2;
        for (;;) {
          this.skipBlanks();
          if (/^[;\n]?$/.test(this.at())) break;
          const before = this.position;
          words.push(this.readWord());
          if (this.position === before) this.fail(`unexpected "${this.at()}"`);
        }
      }
    }
    this.skipBlanks();
    if (this.at() === ";") this.position++;
    return words;
  }

  private parseCase(base: Base): CaseCommand {
    this.skipBlanks();
    const subject = this.readWord();
    this.skipSeparators();
    this.expectReserved("in");
    const arms: AndOr[][] = [];
    for (;;) {
      this.skipSeparators();
      if (this.peekReserved(new Set(["esac"])) !== null) break;
      if (this.at() === "(") this.position++;
      for (;;) {
        this.skipBlanks();
        this.readWord();
        this.skipBlanks();
        if (this.at() !== "|") break;
        this.position++;
      }
      this.expect(")");
      arms.push(this.parseList(new Set([";;", "esac"])));
      const end = /^(?:;;&|;;|;&)/.exec(
        this.source.slice(this.position, this.position + 3),
      );
      if (end) this.position += end[0].length;
    }
    this.expectReserved("esac");
    return { ...base, type: "case", subject, arms };
  }

  private parseDoubleBracket(base: Base): TestCommand {
    const start = this.position;
    this.position += 2;
    const words: Word[] = [];
    for (;;) {
      while (/^\s$/.test(this.at())) this.position++;
      if (this.position >= this.end) this.fail('"[[" is not closed', start);
      if (/^\]\](?:[\s;&|)]|$)/.test(this.rest(3))) break;
      const before = this.position;
      // Operators and regular expressions may hold characters that end a word elsewhere.
      if (/^[()<>|&;]$/.test(this.at())) this.position++;
      else words.push(this.readWord());
      if (this.position === before) this.position++;
    }
    this.position += 2;
    const raw = this.source.slice(start, this.position);
    return { ...base, type: "test", raw, words };
  }

  private rest(length: number): string {
    return this.source.slice(
      this.position,
      Math.min(this.position + length, this.end),
    );
  }

  private parseSimple(base: Base): Command {
    const assignments: Assignment[] = [];
    const words: Word[] = [];
    const { start, redirects } = base;
    let end = start;
    for (;;) {
      this.skipBlanks();
      if (this.parseRedirect(redirects)) {
        end = this.position;
        continue;
      }
      const char = this.at();
      if (char === "" || /^[\n;&|()]$/.test(char)) break;
      if (words.length === 0) {
        const assignment = this.parseAssignment();
        if (assignment !== null) {
          assignments.push(assignment);
          end = this.position;
          continue;
        }
      }
      words.push(this.readWord());
      end = this.position;
      if (words.length === 1 && assignments.length === 0) {
        this.skipBlanks();
        if (this.at() === "(") {
          this.position++;
          this.skipBlanks();
          this.expect(")");
          this.skipSeparators();
          const body = this.parseCommand();
          const name = (words[0] as Word).value;
          return { ...base, type: "function", name, body, end: body.end };
        }
      }
    }
    if (
      words.length === 0 &&
      assignments.length === 0 &&
      redirects.length === 0
    ) {
      this.fail(
        this.at() === ""
          ? "unexpected end of script"
          : `unexpected "${this.at()}"`,
      );
    }
    return { ...base, type: "simple", assignments, words, end };
  }

  private parseAssignment(): Assignment | null {
    const match =
      /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]\n]*\])?\+?=/.exec(
        this.source.slice(
          this.position,
          Math.min(this.position + 200, this.end),
        ),
      ) ?? null;
    if (match === null) return null;
    this.position += match[0].length;
    return { name: match[1] as string, value: this.readWord(true) };
  }

  /** Reads `(a b c)` after `NAME=`. */
  private readArray(word: Word): void {
    const start = this.position;
    this.position++;
    for (;;) {
      this.skipSeparators();
      if (this.at() === ")") break;
      if (this.position >= this.end) this.fail('"(" is not closed', start);
      const before = this.position;
      word.substitutions.push(...this.readWord().substitutions);
      if (this.position === before) this.fail(`unexpected "${this.at()}"`);
    }
    this.position++;
    word.value += this.source.slice(start, this.position);
    word.dynamic = true;
  }

  private parseRedirects(into: Redirect[]): void {
    do this.skipBlanks();
    while (this.parseRedirect(into));
  }

  private parseRedirect(into: Redirect[]): boolean {
    const match =
      /^(\d+|\{[A-Za-z_]\w*\})?(<<<|<<-|<<|<>|>>|>\||&>>|&>|>&|<&|<(?!\()|>(?!\())/.exec(
        this.rest(40),
      );
    if (match === null) return false;
    this.position += match[0].length;
    this.skipBlanks();
    const op = match[2] as string;
    const before = this.position;
    const target = this.readWord();
    if (this.position === before) this.fail(`"${op}" needs a target`);
    if (op === "<<" || op === "<<-") {
      this.heredocs.push({ delimiter: target.value, stripTabs: op === "<<-" });
    }
    into.push({ op, fd: match[1] ?? "", target });
    return true;
  }

  private expect(char: string): void {
    if (this.at() !== char) {
      this.fail(
        this.position >= this.end
          ? `expected "${char}" before the end of the script`
          : `expected "${char}", found "${this.at()}"`,
      );
    }
    this.position++;
  }

  /** Skips `(( ... ))` or the same part of `$(( ... ))`. */
  private skipArithmetic(): void {
    const start = this.position;
    let level = 0;
    while (this.position < this.end) {
      const char = this.at();
      this.position++;
      if (char === "\\") this.position++;
      else if (char === "(") level++;
      else if (char === ")" && --level === 0) return;
    }
    this.fail('"((" is not closed', start);
  }

  private readWord(isValue = false): Word {
    const start = this.position;
    const word: Word = {
      start,
      end: start,
      raw: "",
      value: "",
      dynamic: false,
      substitutions: [],
    };
    while (this.position < this.end) {
      const char = this.at();
      // Not \s, which also matches a byte order mark and a no-break space. The shell does not.
      if (/^[ \t\r\n;&|]$/.test(char)) break;
      if ((char === "<" || char === ">") && this.at(1) === "(") {
        this.position += 2;
        this.readSubstitution(word, "process");
      } else if (char === "<" || char === ">" || char === ")") {
        break;
      } else if (char === "(") {
        if (
          isValue
            ? this.position === start
            : /^[A-Za-z_]\w*\+?=$/.test(word.value)
        ) {
          this.readArray(word);
        } else if (/[@?*+!]$/.test(word.value)) {
          // Extended globs such as !(a|b); elsewhere a parenthesis ends the word.
          this.skipBalanced(word);
        } else break;
      } else if (char === "'") {
        const close = this.source.indexOf("'", this.position + 1);
        if (close === -1 || close >= this.end) this.fail("' is not closed");
        this.addLiteral(word, this.source.slice(this.position + 1, close));
        this.position = close + 1;
      } else if (char === '"') {
        this.position++;
        this.readDoubleQuoted(word);
      } else if (char === "\\") {
        if (this.at(1) === "\n") this.position += 2;
        else {
          this.addLiteral(word, this.at(1));
          this.position += 2;
        }
      } else if (!this.readExpansion(word)) {
        this.addLiteral(word, char);
        this.position++;
      }
    }
    this.position = Math.min(this.position, this.end);
    word.end = this.position;
    word.raw = this.source.slice(start, this.position);
    return word;
  }

  private addLiteral(word: Word, text: string): void {
    word.value += text;
    if (text.includes(EXPRESSION)) word.dynamic = true;
  }

  private skipBalanced(word: Word): void {
    const start = this.position;
    let level = 0;
    while (this.position < this.end) {
      const char = this.at();
      this.position++;
      if (char === "(") level++;
      else if (char === ")" && --level === 0) {
        word.value += this.source.slice(start, this.position);
        return;
      }
    }
    this.fail('"(" is not closed', start);
  }

  private readDoubleQuoted(word: Word): void {
    const start = this.position - 1;
    while (this.position < this.end) {
      const char = this.at();
      if (char === '"') {
        this.position++;
        return;
      }
      if (char === "\\") {
        const next = this.at(1);
        if (next !== "\n") {
          this.addLiteral(word, /[$`"\\]/.test(next) ? next : `\\${next}`);
        }
        this.position += 2;
      } else if (!this.readExpansion(word, true)) {
        this.addLiteral(word, char);
        this.position++;
      }
    }
    this.fail('" is not closed', start);
  }

  /** Reads one `$...` or backquoted expansion. Returns false when there is none here. */
  private readExpansion(word: Word, quoted = false): boolean {
    const start = this.position;
    const char = this.at();
    if (char === "`") {
      this.readBackquoted(word);
    } else if (char !== "$") {
      return false;
    } else if (this.startsWith("$((")) {
      const closed = this.tryArithmetic();
      if (!closed) {
        this.position = start + 2;
        this.readSubstitution(word, "command");
      }
    } else if (this.at(1) === "(") {
      this.position += 2;
      this.readSubstitution(word, "command");
    } else if (this.at(1) === "{") {
      this.position += 2;
      this.readParameter(word, start, quoted);
    } else if (this.at(1) === "'" && !quoted) {
      this.position += 2;
      while (this.position < this.end && this.at() !== "'") {
        this.position += this.at() === "\\" ? 2 : 1;
      }
      if (this.position >= this.end) this.fail("$' is not closed", start);
      this.position++;
      word.value += this.source.slice(start + 2, this.position - 1);
      return true;
    } else if (this.at(1) === '"' && !quoted) {
      this.position++;
      return true;
    } else {
      NAME.lastIndex = this.position + 1;
      const name = NAME.exec(this.source)?.[0];
      if (name !== undefined) this.position += 1 + name.length;
      else if (/^[0-9@*#?$!-]$/.test(this.at(1))) this.position += 2;
      else return false;
    }
    word.value += this.source.slice(start, this.position);
    word.dynamic = true;
    return true;
  }

  /** `$((` starts arithmetic only if the matching `))` is there; otherwise it is `$( (`. */
  private tryArithmetic(): boolean {
    let level = 0;
    for (let index = this.position + 1; index < this.end; index++) {
      const char = this.source[index];
      if (char === "\\") index++;
      else if (char === "(") level++;
      else if (char === ")" && --level === 0) {
        if (this.source[index - 1] !== ")") return false;
        this.position = index + 1;
        return true;
      }
    }
    return false;
  }

  private readSubstitution(word: Word, kind: Substitution["kind"]): void {
    const start = this.position - 2;
    // Heredocs opened on the outer line are read after that line, not inside the substitution.
    const outer = this.heredocs;
    this.heredocs = [];
    const body = this.parseList(new Set([")"]));
    this.expect(")");
    this.heredocs = outer;
    word.substitutions.push({ kind, body, start });
  }

  private readBackquoted(word: Word): void {
    const start = this.position;
    let close = start + 1;
    while (close < this.end && this.source[close] !== "`") {
      close += this.source[close] === "\\" ? 2 : 1;
    }
    if (close >= this.end) this.fail("` is not closed", start);
    if (this.depth >= MAX_DEPTH) this.fail("nesting is too deep");
    // Escaped quotes inside old-style backquotes would need a second reading; the text is
    // parsed as written, which keeps offsets right.
    const body = new Parser(
      this.source,
      start + 1,
      close,
      this.depth + 1,
    ).parseScript();
    word.substitutions.push({ kind: "command", body, start });
    this.position = close + 1;
  }

  private readParameter(word: Word, start: number, quoted: boolean): void {
    while (this.position < this.end) {
      const char = this.at();
      if (char === "}") {
        this.position++;
        return;
      }
      if (char === "\\") this.position += 2;
      // An apostrophe in "${x:-it's}" is literal; outside double quotes it opens a string.
      else if (char === "'" && !quoted) {
        const close = this.source.indexOf("'", this.position + 1);
        if (close === -1 || close >= this.end) this.fail("' is not closed");
        this.position = close + 1;
      } else if (char === '"') {
        this.position++;
        this.readDoubleQuoted({ ...word, value: "" });
      } else if (!this.readExpansion({ ...word, value: "" }, quoted))
        this.position++;
    }
    this.fail('"${" is not closed', start);
  }
}

/** Parses a script. Throws ShellSyntaxError when the text is not valid shell. */
export function parseShell(source: string): AndOr[] {
  return new Parser(source).parseScript();
}
