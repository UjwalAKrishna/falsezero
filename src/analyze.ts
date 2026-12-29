/** The shell rules. Text in, findings out. */
import {
  type Invocation,
  isBooleanFilter,
  isCheck,
  isPlainPath,
  packageScript,
  readCurl,
  readJq,
  unwrap,
} from "./commands.ts";
import {
  type AndOr,
  type Command,
  EXPRESSION,
  type FunctionCommand,
  maskExpressions,
  type Pipeline,
  parseShell,
  type SimpleCommand,
  type Substitution,
  type Word,
} from "./shell.ts";

export const RULES = {
  "curl-no-fail": {
    severity: "error",
    summary: "curl without --fail exits 0 on HTTP errors",
  },
  "jq-null": {
    severity: "error",
    summary: "jq without -e exits 0 and prints null for a missing value",
  },
  pipefail: {
    severity: "error",
    summary: "a pipeline without pipefail reports only its last command",
  },
  "masked-status": {
    severity: "error",
    summary: "another command replaces the exit status",
  },
  // A warning: in about four of ten cases a later command fails because of it anyway.
  "and-list": {
    severity: "warning",
    summary: "set -e does not act on a failure before &&",
  },
  "or-true": {
    severity: "warning",
    summary: "|| true discards the result of a test, lint or build",
  },
  "continue-on-error": {
    severity: "warning",
    summary: "continue-on-error turns a failed check green",
  },
  "zero-tests": {
    severity: "warning",
    summary: "a flag makes a run without tests pass",
  },
} as const;

export type RuleId = keyof typeof RULES;

/** Null means that it cannot be known from the text. */
export interface ShellOptions {
  errexit: boolean | null;
  pipefail: boolean | null;
}

export interface ShellFinding {
  rule: RuleId;
  message: string;
  offset: number;
  /** Range of the whole statement, where an ignore comment also applies. */
  statement: { start: number; end: number };
}

/** Where the exit status of a list of statements goes. */
type Destination =
  /** The script or an enclosing block. */
  | { kind: "script" }
  | { kind: "body" }
  | { kind: "if" }
  | { kind: "loop" }
  /** `NAME=$(...)` */
  | { kind: "assignment"; name: string; statementEnd: number }
  /** `echo "$(...)"`, `export NAME=$(...)` and other places where it is lost. */
  | { kind: "lost" };

interface Place {
  destination: Destination;
  /** True when nothing after this pipeline in the list can overwrite its status. */
  isFinal: boolean;
  /** True when a failure of the whole statement stops the script, also when it ends an enclosing block. */
  escapes: boolean;
  /** The pipeline that runs when this one fails. */
  handler: Pipeline | null;
  /** True when `&&` or `||` follows. */
  isTested: boolean;
  background: boolean;
  pipeline: Pipeline;
  statement: AndOr;
  /** The statements after this one in the same list. */
  later: AndOr[];
  pipefail: boolean | null;
}

const ALWAYS_SUCCEEDS = new Set([
  "echo",
  "printf",
  "true",
  ":",
  "set",
  "shopt",
  "unset",
]);
const DECLARATIONS = new Set([
  "export",
  "local",
  "declare",
  "readonly",
  "typeset",
]);
const FILTERS = new Set([
  "awk",
  "cat",
  "column",
  "cut",
  "egrep",
  "go-junit-report",
  "gotestfmt",
  "grep",
  "head",
  "jq",
  "sed",
  "sort",
  "tail",
  "tap-spec",
  "tee",
  "tr",
  "ts",
  "uniq",
  "wc",
  "xcbeautify",
  "xcpretty",
]);
/** Tools with an install script that GitHub's runner images already contain. */
const PREINSTALLED = new Set([
  "aws",
  "az",
  "bazel",
  "brew",
  "bun",
  "cargo",
  "composer",
  "conda",
  "deno",
  "docker",
  "dotnet",
  "gh",
  "git",
  "go",
  "helm",
  "kind",
  "kubectl",
  "kustomize",
  "minikube",
  "node",
  "npm",
  "nvm",
  "pnpm",
  "pulumi",
  "python",
  "rust",
  "rustup",
  "terraform",
  "uv",
  "yarn",
]);
const INTERPRETERS = /^(?:ba|da|z|k)?sh$|^(?:python|perl|ruby|node)[\d.]*$/;
/** Commands that fail by themselves when a download is an error page or empty. */
const VERIFIERS =
  /^(?:tar|bsdtar|unzip|gunzip|gzip|bunzip2|bzip2|xz|unxz|zstd|7z|7za|sha\d+sum|shasum|md5sum|gpg|gpgv|cosign|minisign|dpkg|apt|apt-get|rpm|dnf|yum|installer|grep|egrep|jq|cmp|diff|openssl|apt-key|docker|podman|ar|cpio|hdiutil|test|\[)$/;
/** Commands whose success on their own output says nothing about what was piped into them. */
const HARMLESS_SOURCES =
  /^(?:|echo|printf|cat|ls|date|env|printenv|yes|true|seq|head|tail|sed|awk|tr|sort|cut|grep|git|jq|uname|hostname|whoami|id|set|find|base64|envsubst|hexdump|xxd|cowsay|figlet|declare|export|history|ps|df|free)$/;

function isSimple(command: Command | undefined): command is SimpleCommand {
  return command?.type === "simple";
}

function firstCommand(statement: AndOr | undefined): Command | undefined {
  return statement?.first.commands[0];
}

function isDevNull(word: Word): boolean {
  return word.value === "/dev/null";
}

/** The file that receives standard output, or null. */
function outputFile(command: Command): Word | null {
  for (const { op, fd, target } of command.redirects) {
    if ((op === ">" || op === ">>" || op === ">|") && /^1?$/.test(fd)) {
      return target;
    }
    if (op === "&>" || op === "&>>") return target;
  }
  return null;
}

function alwaysSucceeds(command: Command | undefined): boolean {
  if (!isSimple(command)) return false;
  if (command.words.length === 0) {
    return command.assignments.every(
      ({ value }) => value.substitutions.length === 0,
    );
  }
  return ALWAYS_SUCCEEDS.has((command.words[0] as Word).value);
}

/** `|| true`, `|| :`, `|| exit 0` and a plain message. Writing the result to a file is not one. */
function swallows(handler: Pipeline): boolean {
  const [command] = handler.commands;
  if (handler.commands.length !== 1 || !isSimple(command)) return false;
  const name = command.words[0]?.value;
  if (name === "true" || name === ":") return true;
  if (name === "exit") return command.words[1]?.value === "0";
  if (name !== "echo" && name !== "printf") return false;
  const file = outputFile(command);
  return file === null || isDevNull(file) || /^&2$|^2$/.test(file.value);
}

class Analyzer {
  private readonly findings: ShellFinding[] = [];
  private readonly source: string;
  private options: ShellOptions;
  private readonly functions: FunctionCommand[] = [];
  private readonly definedNames = new Set<string>();
  private readonly commands: { command: SimpleCommand; run: Invocation }[] = [];
  private readonly tests: { raw: string; words: Word[]; start: number }[] = [];
  /** Variables that hold the output of `jq <plain path>`, with the statement that set them. */
  private readonly nullable: {
    name: string;
    filter: string;
    jq: SimpleCommand;
    place: Place;
  }[] = [];
  private readonly curls: {
    command: SimpleCommand;
    run: Invocation;
    place: Place;
    position: number;
  }[] = [];
  private outerStatement: AndOr | null = null;
  /** Inside a condition, or before `&&` or `||`, where `set -e` is off for every command. */
  private isErrexitIgnored = false;

  constructor(source: string, options: ShellOptions) {
    this.source = source;
    this.options = { ...options };
  }

  run(): ShellAnalysis {
    const script = parseShell(this.source);
    this.visitList(script, { kind: "script" });
    // Function bodies run after the options at the top level of the script are set.
    const { options } = this;
    for (
      let definition = this.functions.shift();
      definition !== undefined;
      definition = this.functions.shift()
    ) {
      this.options = { ...options };
      this.outerStatement = null;
      this.isErrexitIgnored = false;
      this.visitCommand(definition.body, null);
    }
    this.checkCurls();
    this.checkNullable();
    const check = this.commands.find(({ run }) => isCheck(run));
    return {
      findings: this.findings.sort((a, b) => a.offset - b.offset),
      check: check === undefined ? null : describe(check.run),
    };
  }

  private report(rule: RuleId, message: string, offset: number, node: AndOr) {
    const statement = this.outerStatement ?? node;
    this.findings.push({
      rule,
      message,
      offset,
      statement: { start: statement.start, end: statement.end },
    });
  }

  private inScope(visit: () => void): void {
    const saved = { ...this.options };
    visit();
    this.options = saved;
  }

  private ignoringErrexit(visit: () => void): void {
    const saved = this.isErrexitIgnored;
    this.isErrexitIgnored = true;
    visit();
    this.isErrexitIgnored = saved;
  }

  /** `escapes`: a failure of the last statement still stops the script. */
  private visitList(
    list: AndOr[],
    destination: Destination,
    escapes = destination.kind === "script",
  ): void {
    const isNested =
      destination.kind === "assignment" || destination.kind === "lost";
    list.forEach((statement, index) => {
      const isLast = index === list.length - 1;
      if (!isNested) this.outerStatement = statement;
      this.checkStaleStatus(list, index);
      if (!isNested && !(isLast && escapes)) {
        this.checkAndList(statement, list[index + 1]);
      }
      const pipelines = [
        statement.first,
        ...statement.rest.map(({ pipeline }) => pipeline),
      ];
      pipelines.forEach((pipeline, at) => {
        const following = statement.rest.slice(at);
        const failure = following.findIndex(({ op }) => op === "||");
        // `|| echo x && y` goes on after the message, so the message is not the end of it.
        const handler =
          failure !== -1 && failure === following.length - 1
            ? (following[failure]?.pipeline ?? null)
            : null;
        const place: Place = {
          destination: isLast ? destination : { kind: "body" },
          isFinal: isLast && following.length === 0,
          escapes: isLast && escapes,
          handler,
          isTested: following.length > 0,
          background: statement.background,
          pipeline,
          statement,
          later: list.slice(index + 1),
          pipefail: this.options.pipefail,
        };
        if (following.length > 0 || pipeline.negated) {
          this.ignoringErrexit(() => this.visitPipeline(pipeline, place));
        } else this.visitPipeline(pipeline, place);
        if (!isNested) this.outerStatement = statement;
      });
    });
  }

  private visitPipeline(pipeline: Pipeline, place: Place): void {
    this.checkPipefail(pipeline, place);
    this.checkOrTrue(pipeline, place);
    pipeline.commands.forEach((command, position) => {
      if (pipeline.commands.length > 1) {
        this.inScope(() => this.visitCommand(command, place, position));
      } else this.visitCommand(command, place, position);
    });
  }

  private visitCommand(
    command: Command,
    place: Place | null,
    position = 0,
  ): void {
    const isPiped =
      place !== null && position < place.pipeline.commands.length - 1;
    const inner: Destination = isPiped
      ? { kind: "lost" }
      : place?.isFinal
        ? place.destination
        : { kind: "body" };
    // A function call and a subshell are commands of their own, so set -e sees how they end. A
    // group, `if` or `case` that ends with a failed `a && b` does not stop the script.
    const escapes =
      place === null ||
      isPiped ||
      command.type === "subshell" ||
      (place.isFinal && place.escapes);
    switch (command.type) {
      case "simple":
        if (place !== null) this.visitSimple(command, place, position);
        break;
      case "test":
        this.tests.push(command);
        this.visitWords(command.words, { kind: "lost" });
        break;
      case "group":
        this.visitList(command.body, inner, escapes);
        break;
      case "subshell":
        this.inScope(() => this.visitList(command.body, inner, escapes));
        break;
      case "if":
        for (const { condition, body } of command.branches) {
          this.ignoringErrexit(() =>
            this.visitList(condition, { kind: "if" }, false),
          );
          this.visitList(body, inner, escapes);
        }
        this.visitList(command.otherwise, inner, escapes);
        break;
      case "loop":
        this.ignoringErrexit(() =>
          this.visitList(command.condition, { kind: "loop" }, false),
        );
        this.visitWords(command.words, { kind: "lost" });
        this.visitList(command.body, { kind: "body" }, false);
        break;
      case "case":
        this.visitWords([command.subject], { kind: "lost" });
        for (const arm of command.arms) {
          this.visitList(arm, inner, escapes);
        }
        break;
      case "function":
        this.definedNames.add(command.name);
        this.functions.push(command);
        break;
    }
  }

  private visitWords(words: readonly Word[], destination: Destination): void {
    for (const { substitutions } of words) {
      for (const { body } of substitutions) {
        this.inScope(() => this.visitList(body, destination));
      }
    }
  }

  private visitSimple(
    command: SimpleCommand,
    place: Place,
    position: number,
  ): void {
    const { words, assignments, redirects } = command;
    for (const { name, value } of assignments) {
      this.visitWords(
        [value],
        words.length === 0
          ? {
              kind: "assignment",
              name,
              statementEnd: place.statement.end,
            }
          : { kind: "lost" },
      );
      this.noteNullable(name, value, place);
    }
    if (words.length > 0) {
      const name = (words[0] as Word).value;
      if (DECLARATIONS.has(name)) {
        for (const word of words.slice(1)) {
          const variable = /^([A-Za-z_]\w*)=/.exec(word.value)?.[1];
          if (variable !== undefined) this.noteNullable(variable, word, place);
        }
      }
      this.applyOptions(words);
      this.checkMasked(command, place);
      if (name === "[" || name === "test") {
        this.tests.push({
          raw: this.source.slice(command.start, command.end),
          words,
          start: command.start,
        });
      }
      const run = unwrap(command);
      this.commands.push({ command, run });
      if (run.name === "curl" && this.isStatusUsed(place)) {
        this.curls.push({ command, run, place, position });
      } else if (run.name === "jq") {
        this.checkJqCondition(command, run, place, position);
      }
      this.checkZeroTests(command, run, place);
    }
    this.visitWords(words, { kind: "lost" });
    this.visitWords(
      redirects.map(({ target }) => target),
      { kind: "lost" },
    );
  }

  /** False in a script without `set -e`, where a failure in the middle changes nothing anyway. */
  private isStatusUsed(place: Place): boolean {
    return (
      this.options.errexit === true ||
      place.isTested ||
      place.destination.kind === "if" ||
      (place.destination.kind === "script" && place.isFinal)
    );
  }

  /** Follows `set -e`, `set -euo pipefail`, `set +e` and so on. */
  private applyOptions(words: readonly Word[]): void {
    const name = (words[0] as Word).value;
    if (name === "source" || name === ".") {
      // The sourced file may turn options on.
      this.options.errexit ||= null;
      this.options.pipefail ||= null;
      return;
    }
    if (name !== "set") return;
    for (let index = 1; index < words.length; index++) {
      const { value } = words[index] as Word;
      if (value === "--" || !/^[-+][A-Za-z]+$/.test(value)) return;
      const on = value.startsWith("-");
      if (value.includes("e")) this.options.errexit = on;
      if (value.includes("o")) {
        const option = words[++index]?.value;
        if (option === "errexit") this.options.errexit = on;
        if (option === "pipefail") this.options.pipefail = on;
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // pipefail

  private checkPipefail(pipeline: Pipeline, place: Place): void {
    const { commands, negated } = pipeline;
    if (commands.length < 2 || negated || place.background) return;
    if (this.options.pipefail !== false) return;
    if (this.source.includes("PIPESTATUS")) return;
    const { destination, handler } = place;
    if (destination.kind === "loop" || destination.kind === "lost") return;
    if (handler !== null && swallows(handler)) return;
    const isCondition = place.isTested || destination.kind === "if";
    if (!this.isStatusUsed(place)) return;

    const last = commands[commands.length - 1];
    if (!isSimple(last)) return;
    const sink = unwrap(last);
    const readsScript = readsScriptFromInput(sink);
    if (!FILTERS.has(sink.name) && !readsScript) return;
    if (
      sink.name === "go-junit-report" &&
      sink.args.some(({ value }) => /^--?set-exit-code/.test(value))
    ) {
      return;
    }

    // grep decides by itself. With -v it only hides lines.
    if (
      /grep$/.test(sink.name) &&
      !sink.args.some(({ value }) =>
        /^-[a-zA-Z]*v|^--invert-match$/.test(value),
      )
    ) {
      return;
    }
    // With -e, jq fails when it gets nothing to read.
    if (sink.name === "jq" && readJq(sink.args).exitStatus) return;
    const log = teeTarget(last) ?? outputFile(last)?.value ?? null;
    if (log !== null && this.isLogExamined(log, place.statement.end)) return;

    for (const command of commands.slice(0, -1)) {
      if (!isSimple(command)) continue;
      const run = unwrap(command);
      if (this.definedNames.has(run.name)) continue;
      const check = isCheck(run);
      const isDownload =
        (run.name === "curl" && readCurl(run.args).fail) ||
        (run.name === "wget" && !readsHelp(run));
      // `COUNT=$(npm run lint | sed ...)` wants the output of a command that may well fail.
      const isLoss =
        (check && (destination.kind !== "assignment" || sink.name === "tee")) ||
        (!isCondition && isDownload) ||
        (!isCondition &&
          sink.name === "tee" &&
          run.name !== "curl" &&
          !HARMLESS_SOURCES.test(run.name) &&
          !readsHelp(run));
      if (!isLoss) continue;
      if (readsScript && isDownload && this.isToolNeeded(run, place.later)) {
        return;
      }
      const effect = readsScript
        ? `if it fails, ${sink.name} runs an empty script and exits 0`
        : `if it fails, the pipeline still has the exit status of ${sink.name}`;
      this.report(
        "pipefail",
        `"${describe(run)}" is piped into ${sink.name} without pipefail: ${effect}. Add "set -o pipefail", or "shell: bash" to a workflow step.`,
        command.start,
        place.statement,
      );
      return;
    }
  }

  /**
   * `curl https://get.k3s.io | sh` followed by `k3s ...`: without the installer the tool is missing,
   * and set -e stops there. Only for tools that are not on the runner already, because an old
   * version there would hide the failed download.
   */
  private isToolNeeded(download: Invocation, later: AndOr[]): boolean {
    if (this.options.errexit !== true || this.isErrexitIgnored) return false;
    const url = download.args.find(({ value }) => /^https?:/.test(value));
    if (url === undefined || url.dynamic) return false;
    const names = new Set(url.value.split(/[^A-Za-z0-9]+/));
    for (const { first, rest, background } of later) {
      const [command] = first.commands;
      if (!isSimple(command)) continue;
      const { name, args } = unwrap(command);
      if (/^(?:set|exit|return|exec)$/.test(name)) return false;
      if (first.negated || background || first.commands.length > 1) continue;
      if (rest.length > 0) continue;
      if (names.has(name) && !PREINSTALLED.has(name)) return true;
      // `chmod` on a file that only the installer creates.
      if (!/^(?:chmod|chown)$/.test(name)) continue;
      const path = args[args.length - 1]?.value ?? "";
      const base = path.replace(/^.*\//, "");
      if (
        path.startsWith("/") &&
        names.has(base) &&
        !PREINSTALLED.has(base) &&
        !args.some(({ value }) =>
          /^(?:-[a-zA-Z]*f|--silent|--quiet)/.test(value),
        ) &&
        !this.source.includes(`mkdir -p ${path}`)
      ) {
        return true;
      }
    }
    return false;
  }

  /** `cmd | tee log` followed by `grep ... log`: the log decides, not the status. */
  private isLogExamined(file: string, after: number): boolean {
    const name = file.replace(/^.*\//, "");
    if (name === "" || isDevNullName(file)) return false;
    return this.source
      .slice(after)
      .split("\n")
      .some(
        (line) =>
          line.includes(name) &&
          /\b(?:e?grep|rg|diff|cmp|jq|awk|test)\b|\[/.test(line),
      );
  }

  // -------------------------------------------------------------------------------------------
  // and-list

  /** `a && b` where a failure of `a` neither runs `b` nor stops the script. */
  private checkAndList(statement: AndOr, next: AndOr | undefined): void {
    const { first, rest, background } = statement;
    if (this.options.errexit !== true || this.isErrexitIgnored) return;
    if (rest.length === 0 || background) return;
    if (rest.some(({ op }) => op === "||")) return;
    if (next !== undefined && readsStatus(next) !== null) return;
    const pipelines = [first, ...rest.map(({ pipeline }) => pipeline)];
    // `a && found=1` and `a && exit 0` ask a question. "No" is a normal answer.
    if (pipelines.slice(1).some(recordsAnswer)) return;
    const lost =
      this.lostCommand(pipelines, (command) => this.mustSucceed(command)) ??
      // `cd api && npm test`: without the directory the tests do not run.
      this.lostCommand(
        pipelines,
        (command, index) =>
          pipelines
            .slice(index + 1)
            .some(({ commands }) =>
              commands.some((later) => this.mustSucceed(later)),
            ) && entersDirectory(command, pipelines.slice(0, index)),
      );
    if (lost === null) return;
    this.report(
      "and-list",
      `If "${describe(unwrap(lost))}" fails, the rest of the && list is skipped and the script goes on: set -e does not act on a command before &&. Put the commands on separate lines.`,
      lost.start,
      statement,
    );
  }

  /** The first match among the commands whose failure `&&` hides, which are all but the last. */
  private lostCommand(
    pipelines: Pipeline[],
    matches: (command: Command, index: number) => boolean,
  ): SimpleCommand | null {
    for (const [index, pipeline] of pipelines.slice(0, -1).entries()) {
      const { commands, negated } = pipeline;
      const last = commands[commands.length - 1];
      // grep decides by itself.
      if (negated || !isSimple(last) || /grep$/.test(unwrap(last).name)) {
        continue;
      }
      const candidates = this.options.pipefail === true ? commands : [last];
      const lost = candidates.find((command) => matches(command, index));
      if (isSimple(lost)) return lost;
    }
    return null;
  }

  /** A command that does work of its own, as opposed to one that asks a question. */
  private mustSucceed(command: Command): boolean {
    if (!isSimple(command) || command.words.length === 0) return false;
    const isProbe = command.redirects.some(
      ({ op, fd, target }) =>
        isDevNull(target) && (fd === "2" || op === "&>" || op === "&>>"),
    );
    const run = unwrap(command);
    if (isProbe || this.definedNames.has(run.name)) return false;
    return isCheck(run) || isWork(run);
  }

  // -------------------------------------------------------------------------------------------
  // or-true

  private checkOrTrue(pipeline: Pipeline, place: Place): void {
    const { handler, destination } = place;
    if (handler === null || !swallows(handler)) return;
    if (/^(?:if|loop|assignment|lost)$/.test(destination.kind)) return;
    const last = pipeline.commands[pipeline.commands.length - 1] as Command;
    const log = teeTarget(last);
    if (log !== null && this.isLogExamined(log, place.statement.end)) return;
    for (const command of pipeline.commands) {
      if (!isSimple(command)) continue;
      const run = unwrap(command);
      if (!isCheck(run)) continue;
      const file = outputFile(command);
      // The output is handed to a later command, which may be what decides.
      if (file !== null && !isDevNull(file)) return;
      const text = this.source.slice(handler.start, handler.end);
      this.report(
        "or-true",
        `"${describe(run)}" can fail and "|| ${shorten(text)}" makes the step pass anyway.`,
        command.start,
        place.statement,
      );
      return;
    }
  }

  // -------------------------------------------------------------------------------------------
  // curl-no-fail

  private checkCurls(): void {
    if (this.definedNames.has("curl")) return;
    for (const { command, run, place, position } of this.curls) {
      const options = readCurl(run.args);
      if (options.fail || options.showsStatus || options.unknown) continue;
      if (options.urls.length === 0) continue;
      if (options.urls.some((url) => /^(?:file|ftp|telnet|smtp)s?:/.test(url)))
        continue;
      const { destination, handler, pipeline } = place;
      // Waiting for a port to open, or for a service to go away.
      if (destination.kind === "loop" || pipeline.negated) continue;
      if (handler !== null && swallows(handler)) continue;
      if (place.background) continue;
      const isCondition = place.isTested || destination.kind === "if";
      const isLocal = options.urls.every((url) =>
        /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])\b/.test(
          url,
        ),
      );
      // Is anything listening yet?
      if (isCondition && isLocal) continue;
      const next = pipeline.commands[position + 1];
      if (next !== undefined && this.readsBody(next)) continue;
      if (this.isInspectedLater(destination, pipeline)) continue;
      const file =
        options.output ??
        outputFile(command)?.value ??
        (next === undefined ? null : teeTarget(next));
      if (file !== null && this.isFileVerified(file, command.end)) continue;
      const fix =
        destination.kind === "lost"
          ? " and assign the output to a variable first, because the status is lost inside the outer command"
          : next !== undefined && place.pipefail !== true
            ? ' and "set -o pipefail"'
            : "";
      this.report(
        "curl-no-fail",
        `curl without --fail exits 0 on a 404 or 500${consequence(options.output ?? outputFile(command)?.value ?? null, next)}. Add --fail${fix}.`,
        command.start,
        place.statement,
      );
    }
  }

  /** The command after curl in the pipeline fails, or decides, by itself on an error page. */
  private readsBody(next: Command): boolean {
    if (!isSimple(next)) return true;
    const run = unwrap(next);
    if (run.name === "jq") return readJq(run.args).exitStatus;
    if (INTERPRETERS.test(run.name)) return !readsScriptFromInput(run);
    return run.name !== "tee" && run.name !== "cat";
  }

  /** `BODY=$(curl ...)` followed by a test on `$BODY`: the script looks at the answer itself. */
  private isInspectedLater(
    destination: Destination,
    pipeline: Pipeline,
  ): boolean {
    if (destination.kind !== "assignment") return false;
    const usesJq = pipeline.commands.some(
      (part) => isSimple(part) && unwrap(part).name === "jq",
    );
    const variable = `\\$\\{?${destination.name}\\b`;
    const rest = this.source.slice(destination.statementEnd);
    const decision = new RegExp(
      `(?:\\[\\[?|\\btest|\\bcase|\\bgrep|\\bjq)\\s[^\\n]*${variable}|${variable}[^\\n]*\\|\\s*(?:jq|e?grep|python3?|node)\\b`,
    );
    const match = decision.exec(rest);
    if (match === null) return false;
    // A test for an empty value does not catch the "null" that jq prints for an error answer.
    return !(
      usesJq &&
      /\s-[nz]\s/.test(match[0]) &&
      !new RegExp(`${variable}[^\\n]*\\bnull\\b`).test(rest)
    );
  }

  private isFileVerified(file: string, after: number): boolean {
    const name = file.replace(/^.*\//, "");
    if (name === "" || isDevNullName(file)) return false;
    return this.commands.some(
      ({ command, run }) =>
        command.start >= after &&
        VERIFIERS.test(run.name) &&
        (command.words.some(({ value }) => value.includes(name)) ||
          command.redirects.some(({ target }) => target.value.includes(name)) ||
          /^sha\d+sum$|^shasum$/.test(run.name)),
    );
  }

  // -------------------------------------------------------------------------------------------
  // jq-null

  private checkJqCondition(
    command: SimpleCommand,
    run: Invocation,
    place: Place,
    position: number,
  ): void {
    if (position !== place.pipeline.commands.length - 1) return;
    const { destination, handler } = place;
    const isCondition =
      place.isTested ||
      destination.kind === "if" ||
      destination.kind === "loop";
    if (!isCondition || destination.kind === "assignment") return;
    if (handler !== null && swallows(handler)) return;
    const { exitStatus, filter } = readJq(run.args);
    if (exitStatus || filter === null) return;
    const file = outputFile(command);
    if (file !== null && !isDevNull(file)) return;
    const isHidden = file !== null;
    if (!isBooleanFilter(filter) && !(isHidden && isPlainPath(filter))) return;
    this.report(
      "jq-null",
      `jq exits 0 whether '${shorten(filter)}' is true, false or null, so this condition always holds. Add -e (--exit-status).`,
      command.start,
      place.statement,
    );
  }

  private noteNullable(name: string, value: Word, place: Place): void {
    const jq = plainJq(value.substitutions);
    if (jq === null) return;
    this.nullable.push({ name, filter: jq.filter, jq: jq.command, place });
  }

  /** `X=$(jq -r .a)` followed by `[ -z "$X" ]`: the test sees the text `null`, not nothing. */
  private checkNullable(): void {
    for (const { name, filter, jq, place } of this.nullable) {
      const reference = `\\$\\{?${name}\\b`;
      const knowsNull = new RegExp(
        `${reference}[^\\n]*\\bnull\\b|\\bnull\\b[^\\n]*${reference}`,
      );
      if (knowsNull.test(this.source)) continue;
      const test = this.tests.find(
        ({ words, start }) =>
          start > jq.end &&
          words.some(
            ({ value }, index) =>
              /^-[nz]$/.test(value) &&
              new RegExp(`^\\$(?:${name}|\\{${name}\\})$`).test(
                words[index + 1]?.value ?? "",
              ),
          ),
      );
      if (test === undefined) continue;
      this.outerStatement = null;
      this.report(
        "jq-null",
        `jq prints the text "null" when '${shorten(filter)}' is missing, so the later test for an empty ${name} never catches it. Use jq -e, or add '// empty' to the filter.`,
        jq.start,
        place.statement,
      );
    }
    for (const { words } of this.tests) {
      words.forEach(({ value }, index) => {
        const operand = words[index + 1];
        if (!/^-[nz]$/.test(value) || operand === undefined) return;
        const jq = plainJq(operand.substitutions);
        if (jq === null) return;
        this.findings.push({
          rule: "jq-null",
          message: `jq prints the text "null" when '${shorten(jq.filter)}' is missing, so a test for an empty value never catches it. Use jq -e, or add '// empty' to the filter.`,
          offset: jq.command.start,
          statement: { start: operand.start, end: operand.end },
        });
      });
    }
  }

  // -------------------------------------------------------------------------------------------
  // masked-status

  private checkMasked(command: SimpleCommand, place: Place): void {
    if (this.options.errexit !== true || place.isTested) return;
    if (/^(?:if|loop|lost)$/.test(place.destination.kind)) return;
    const name = (command.words[0] as Word).value;
    const isDeclaration = DECLARATIONS.has(name);
    if (!isDeclaration && name !== "echo" && name !== "printf") return;
    if (!isDeclaration) {
      const file = outputFile(command);
      if (file === null || isDevNull(file) || /^&?2$/.test(file.value)) return;
    }
    for (const word of command.words.slice(1)) {
      for (const substitution of word.substitutions) {
        const lost = this.fallibleCommand(substitution);
        if (lost === null) continue;
        this.report(
          "masked-status",
          isDeclaration
            ? `The exit status of "${describe(lost)}" is replaced by that of ${name}, so set -e does not stop here. Put the assignment and ${name} on separate lines.`
            : `The exit status of "${describe(lost)}" is lost inside ${name}, so a failure writes an empty value and the step goes on. Assign the output to a variable first.`,
          command.start,
          place.statement,
        );
        return;
      }
    }
  }

  /** The command in `$(...)` that decides its status, if it is one that fails in practice. */
  private fallibleCommand({ kind, body }: Substitution): Invocation | null {
    const last = body[body.length - 1];
    if (kind !== "command" || last === undefined) return null;
    if (last.rest.some(({ op }) => op === "||")) return null;
    const { commands } =
      last.rest[last.rest.length - 1]?.pipeline ?? last.first;
    const candidates =
      this.options.pipefail === true ? commands : commands.slice(-1);
    for (const command of candidates) {
      if (!isSimple(command) || command.words.length === 0) continue;
      const run = unwrap(command);
      if (isFallible(run)) return run;
    }
    return null;
  }

  /** `cmd; echo done; if [ $? -ne 0 ]` and `local x=$(cmd); if [ $? -ne 0 ]`. */
  private checkStaleStatus(list: AndOr[], index: number): void {
    const statement = list[index] as AndOr;
    const previous = list[index - 1];
    if (previous === undefined || previous.rest.length > 0) return;
    const reader = readsStatus(statement);
    if (reader === null) return;
    const command = firstCommand(previous);
    if (previous.first.commands.length !== 1 || !isSimple(command)) return;
    const name = command.words[0]?.value ?? "";
    if (DECLARATIONS.has(name)) {
      const hides = command.words.some(({ substitutions }) =>
        substitutions.some(({ kind }) => kind === "command"),
      );
      if (!hides) return;
      this.report(
        "masked-status",
        `$? here is the status of ${name}, which succeeds even when the command inside $( ) fails. Put the assignment and ${name} on separate lines.`,
        reader,
        statement,
      );
      return;
    }
    // With set -e a failure has already ended the script.
    if (this.options.errexit !== false || !alwaysSucceeds(command)) return;
    const earlier = list[index - 2];
    if (earlier === undefined || alwaysSucceeds(firstCommand(earlier))) return;
    if (earlier.background || readsStatus(earlier) !== null) return;
    const earlierCommand = firstCommand(earlier);
    if (!isSimple(earlierCommand) || earlier.rest.length > 0) return;
    this.report(
      "masked-status",
      `$? here is the status of "${name === "" ? "the assignment" : name}" on the line before, which always succeeds, not of "${describe(unwrap(earlierCommand))}". Read $? directly after the command.`,
      reader,
      statement,
    );
  }

  // -------------------------------------------------------------------------------------------
  // zero-tests

  private checkZeroTests(
    command: SimpleCommand,
    run: Invocation,
    place: Place,
  ): void {
    const values = command.words.map(({ value }) => value);
    const name = values[0];
    if (name === "echo" || name === "printf") return;
    let flag = values.find((value) =>
      /^--(?:passWithNoTests|pass-with-no-tests)(?:=true)?$|^--no-tests=(?:pass|warn|ignore)$|^-D(?:surefire\.|failsafe\.)?failIfNoTests=false$/.test(
        value,
      ),
    );
    // `-Dtest=Name` in a build of several modules needs failIfNoTests=false.
    if (
      flag?.startsWith("-D") &&
      values.some((value) => /^-D(?:it\.)?test=/.test(value))
    ) {
      return;
    }
    if (flag === undefined && values.includes("--if-present")) {
      const script = packageScript(run);
      const isTest =
        script !== null &&
        /^(?:tests?|lint|typecheck|type-check|check|e2e|unit)(?:$|[:._-])/.test(
          script,
        );
      const isWorkspaceRun = values.some((value) =>
        /^(?:-r|-ws|-w|--workspaces?|--recursive|--filter|-F)(?:=|$)/.test(
          value,
        ),
      );
      if (isTest && !isWorkspaceRun) flag = "--if-present";
    }
    if (flag === undefined) return;
    this.report(
      "zero-tests",
      flag === "--if-present"
        ? `"${describe(run)}" passes without running anything when package.json has no such script, because of --if-present.`
        : `"${flag}" makes this command pass when it finds no tests, for example after a rename or a wrong pattern.`,
      command.start,
      place.statement,
    );
  }
}

/** `| bash`, `| bash -x`, `| sh -s -- args`, `| python -`: the pipe is the program. */
function readsScriptFromInput({ name, args }: Invocation): boolean {
  if (!INTERPRETERS.test(name)) return false;
  if (/sh$/.test(name) && args.some(({ value }) => value === "-s")) return true;
  return args.every(({ value }) => /^-[a-z]*$/.test(value) && value !== "-c");
}

function isDevNullName(file: string): boolean {
  return file === "/dev/null" || file === "-";
}

function teeTarget(command: Command): string | null {
  if (!isSimple(command)) return null;
  const run = unwrap(command);
  if (run.name !== "tee") return null;
  return run.args.find(({ value }) => !value.startsWith("-"))?.value ?? null;
}

function consequence(file: string | null, next: Command | undefined): string {
  if (next !== undefined && isSimple(next)) {
    return `, and pipes the error page into ${unwrap(next).name || "the next command"}`;
  }
  if (file !== null && !isDevNullName(file)) {
    return ", and saves the error page";
  }
  return "";
}

/** The jq call and filter when a word is `$(... jq '<plain path>')` without -e. */
function plainJq(
  substitutions: readonly Substitution[],
): { command: SimpleCommand; filter: string } | null {
  const [only] = substitutions;
  if (substitutions.length !== 1 || only?.body.length !== 1) return null;
  const statement = only.body[0] as AndOr;
  const { commands } = statement.first;
  const command = commands[commands.length - 1];
  if (statement.rest.length > 0 || !isSimple(command)) return null;
  const run = unwrap(command);
  if (run.name !== "jq") return null;
  const { exitStatus, filter } = readJq(run.args);
  if (exitStatus || filter === null || !isPlainPath(filter)) return null;
  return { command, filter };
}

/** `&& exit 0`, `&& break`, `&& found=1`, `&& echo found=1 >> file`, `&& :`. */
function recordsAnswer({ commands }: Pipeline): boolean {
  const [command] = commands;
  if (command?.type === "group") {
    return command.body.some(({ first, rest }) =>
      [first, ...rest.map(({ pipeline }) => pipeline)].some(recordsAnswer),
    );
  }
  if (!isSimple(command)) return false;
  const name = command.words[0]?.value;
  if (name === undefined) return true;
  if (name === "echo" || name === "printf") {
    return /GITHUB_(?:OUTPUT|ENV)/.test(outputFile(command)?.value ?? "");
  }
  return /^(?:exit|return|break|continue|true|:)$/.test(name);
}

/** `cd dir`, unless `mkdir dir` comes before it in the same list. */
function entersDirectory(command: Command, before: Pipeline[]): boolean {
  if (
    !isSimple(command) ||
    !/^(?:cd|pushd)$/.test(command.words[0]?.value ?? "")
  )
    return false;
  const directory = command.words[1]?.value;
  if (directory === undefined || directory === "-") return false;
  return !before.some(({ commands: [made] }) => {
    if (!isSimple(made)) return false;
    const { name, args } = unwrap(made);
    return name === "mkdir" && args.some(({ value }) => value === directory);
  });
}

/** Offset of `$?` when the statement starts by testing or saving it. */
function readsStatus(statement: AndOr): number | null {
  let command = firstCommand(statement);
  if (command?.type === "if") {
    command = firstCommand(command.branches[0]?.condition[0]);
  }
  if (command === undefined) return null;
  if (command.type === "test") {
    return /\$\?/.test(command.raw) ? command.start : null;
  }
  if (command.type !== "simple") return null;
  const [name] = command.words;
  if (name === undefined) {
    return command.assignments.some(({ value }) => value.value === "$?")
      ? command.start
      : null;
  }
  if (!/^(?:\[|test|exit|return)$/.test(name.value)) return null;
  return command.words.some(({ value }) => value === "$?")
    ? command.start
    : null;
}

function readsHelp({ args }: Invocation): boolean {
  return args.some(({ value }) =>
    /^(?:--?version|--help|-h|-V|version|help)$/.test(value),
  );
}

function isFallible(run: Invocation): boolean {
  if (readsHelp(run)) return false;
  if (isCheck(run)) return true;
  const { name, args } = run;
  const first = args.find(({ value }) => !value.startsWith("-"))?.value;
  const values = args.map(({ value }) => value);
  switch (name) {
    case "curl":
      return readCurl(args).fail;
    case "jq":
      return readJq(args).exitStatus;
    case "wget":
    case "gh":
    case "aws":
    case "gcloud":
    case "az":
    case "kubectl":
      return true;
    case "terraform":
    case "tofu":
      return first === "output";
    case "npm":
      return first === "view";
    case "git":
      return (
        first === "describe" &&
        !values.some((value) => /^--(?:always|all)$/.test(value))
      );
    case "node":
    case "python":
    case "python3":
    case "ruby":
      // Inline code that loads nothing, such as printing the time, has no reason to fail.
      return (
        args.length > 0 &&
        (!/^-[a-z]*[cep]$/.test(values[0] ?? "") ||
          /\brequire\(|\bopen\(|readFile/.test(values.join(" ")))
      );
    default:
      return /\.(?:sh|bash|py|js|mjs|rb)$/.test(name);
  }
}

/**
 * Scripts, uploads and build configuration. Downloads and package installs are left out: when one
 * fails, a later command nearly always misses the file and fails as well.
 */
function isWork(run: Invocation): boolean {
  if (readsHelp(run)) return false;
  const { name, args } = run;
  const values = args.map(({ value }) => value);
  const text = values.join(" ");
  switch (name) {
    case "cmake":
      return values[0] !== "-E";
    case "configure":
      return true;
    case "aws":
      return /\bs3 (?:cp|sync|mv)\b/.test(text);
    case "gh":
      return /^(?:release (?:create|upload)|workflow run)\b/.test(text);
    case "node":
    case "python":
    case "python3":
    case "ruby":
      return /\.(?:py|js|mjs|cjs|ts|rb)$/.test(values[0] ?? "");
    default:
      return /\.(?:sh|bash|py|js|mjs|rb)$/.test(name);
  }
}

function shorten(text: string, length = 40): string {
  const line = text
    .replace(new RegExp(`${EXPRESSION}+`, "g"), "<expression>")
    .replace(/\s+/g, " ");
  return line.length > length ? `${line.slice(0, length - 3)}...` : line;
}

/** Program and first words, enough to recognise the command in a message. */
function describe({ name, args }: Invocation): string {
  const words: string[] = [];
  for (const { raw } of args) {
    if (words.length === 2 || /[\n$"'`]/.test(raw)) break;
    words.push(raw);
  }
  return shorten([name || "the command", ...words].join(" "));
}

export interface ShellAnalysis {
  findings: ShellFinding[];
  /** The first test, lint or build command in the script, or null. */
  check: string | null;
}

/** Checks a script. Throws ShellSyntaxError when it cannot be parsed. */
export function analyzeShell(
  source: string,
  options: ShellOptions,
): ShellAnalysis {
  return new Analyzer(maskExpressions(source), options).run();
}
