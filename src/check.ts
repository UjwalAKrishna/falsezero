/** Checks the text of one file. */
import {
  analyzeShell,
  RULES,
  type RuleId,
  type ShellFinding,
  type ShellOptions,
} from "./analyze.ts";
import { ShellSyntaxError } from "./shell.ts";
import {
  isYaml,
  type Job,
  readFlags,
  readWorkflow,
  WorkflowError,
} from "./workflow.ts";

export interface Finding {
  rule: RuleId;
  severity: "error" | "warning";
  file: string;
  line: number;
  column: number;
  message: string;
  /** The source line, trimmed. */
  snippet: string;
  /** `job / step` in a workflow, the step name in an action, null in a script. */
  context: string | null;
}

export interface FileResult {
  findings: Finding[];
  ignored: number;
  /** Scripts that were checked. */
  scripts: number;
  /** Scripts for a shell that is not supported, such as pwsh. */
  skipped: number;
  unchecked: { file: string; line: number; reason: string }[];
}

/** Actions that test or lint, for `continue-on-error`. */
const CHECK_ACTIONS =
  /^(?:golangci\/golangci-lint-action|cypress-io\/github-action|pre-commit\/action|(?:super-linter|github)\/super-linter|codespell-project\/actions-codespell|crate-ci\/typos|psf\/black|EmbarkStudios\/cargo-deny-action|astral-sh\/ruff-action|docker\/build-push-action|DavidAnson\/markdownlint-cli2-action)(?:\/|@|$)/i;

interface RawFinding {
  rule: RuleId;
  message: string;
  offset: number;
  /** File offsets of the lines where an ignore comment applies. */
  anchors: number[];
  context: string | null;
}

const IGNORE = /(?:^|\s)#\s*falsezero-ignore\b(?!-)([^\n]*)/;

/** Rules named in an ignore comment, or null when the line has none. An empty list means all. */
function readIgnore(line: string): string[] | null {
  const match = IGNORE.exec(line);
  if (match === null) return null;
  return ((match[1] as string).split(/\s--(?:\s|$)/)[0] as string)
    .split(/[\s,:]+/)
    .filter((name) => name !== "");
}

class FileReport {
  readonly result: FileResult = {
    findings: [],
    ignored: 0,
    scripts: 0,
    skipped: 0,
    unchecked: [],
  };
  private readonly file: string;
  private readonly lines: string[];
  private readonly starts: number[] = [0];
  private readonly disabled: ReadonlySet<string>;

  constructor(file: string, text: string, disabled: ReadonlySet<string>) {
    this.file = file;
    this.disabled = disabled;
    this.lines = text.split("\n");
    for (const line of this.lines) {
      this.starts.push((this.starts.at(-1) as number) + line.length + 1);
    }
  }

  lineAt(offset: number): number {
    const next = this.starts.findIndex((start) => start > offset);
    return next === -1 ? this.lines.length : next;
  }

  private isIgnored(rule: RuleId, line: number): boolean {
    const matches = (text: string | undefined): boolean => {
      const rules = readIgnore(text ?? "");
      return rules !== null && (rules.length === 0 || rules.includes(rule));
    };
    if (matches(this.lines[line - 1])) return true;
    for (let above = line - 2; above >= 0; above--) {
      const text = this.lines[above] as string;
      if (!/^\s*#/.test(text)) return false;
      if (matches(text)) return true;
    }
    return false;
  }

  add({ rule, message, offset, anchors, context }: RawFinding): void {
    if (this.disabled.has(rule)) return;
    const line = this.lineAt(offset);
    const lines = [line, ...anchors.map((anchor) => this.lineAt(anchor))];
    if (lines.some((candidate) => this.isIgnored(rule, candidate))) {
      this.result.ignored++;
      return;
    }
    this.result.findings.push({
      rule,
      severity: RULES[rule].severity,
      file: this.file,
      line,
      column: offset - (this.starts[line - 1] as number) + 1,
      message,
      snippet: (this.lines[line - 1] as string).trim(),
      context,
    });
  }

  /** Runs the shell rules. Returns the first test or build command in the script. */
  checkScript(
    source: string,
    options: ShellOptions,
    toFileOffset: (offset: number) => number,
    context: string | null,
    {
      extraAnchors = [],
      mayFail = false,
    }: { extraAnchors?: number[]; mayFail?: boolean } = {},
  ): string | null {
    let findings: ShellFinding[];
    let check: string | null;
    try {
      ({ findings, check } = analyzeShell(source, options));
    } catch (error) {
      if (!(error instanceof ShellSyntaxError)) throw error;
      this.result.unchecked.push({
        file: this.file,
        line: this.lineAt(toFileOffset(error.offset)),
        reason: `shell syntax: ${error.message}`,
      });
      return null;
    }
    this.result.scripts++;
    // Nothing reads the status of the step, so a lost one changes nothing.
    if (mayFail) return check;
    for (const { rule, message, offset, statement } of findings) {
      const anchors = [
        toFileOffset(statement.start),
        toFileOffset(Math.max(statement.end - 1, statement.start)),
        ...extraAnchors,
      ];
      this.add({
        rule,
        message,
        offset: toFileOffset(offset),
        anchors,
        context,
      });
    }
    return check;
  }

  finish(): FileResult {
    this.result.findings.sort((a, b) => a.line - b.line || a.column - b.column);
    return this.result;
  }
}

function checkJobs(report: FileReport, jobs: Job[]): void {
  const reportSwallowed = (
    { offset, context }: { offset: number; context: string },
    check: string,
    what: string,
  ): void => {
    report.add({
      rule: "continue-on-error",
      message: `"${check}" can fail and continue-on-error still shows the ${what} as passed. Give the step an id and act on steps.<id>.outcome, or remove it.`,
      offset,
      anchors: [],
      context,
    });
  };
  for (const { steps, continueOnError } of jobs) {
    let jobCheck: string | null = null;
    for (const { run, uses, continueOnError: swallowed } of steps) {
      let check =
        uses !== null && CHECK_ACTIONS.test(uses)
          ? uses.replace(/@.*$/, "")
          : null;
      if (run !== null && run.options === null) report.result.skipped++;
      else if (run?.options) {
        const { source, options, toFileOffset, context, keyOffset } = run;
        // A one-line or folded script has no line of its own for a comment above it.
        const extraAnchors = source.trimEnd().includes("\n") ? [] : [keyOffset];
        check = report.checkScript(source, options, toFileOffset, context, {
          extraAnchors,
          mayFail: swallowed !== null,
        });
      }
      jobCheck ??= check;
      if (swallowed !== null && check !== null) {
        reportSwallowed(swallowed, check, "step");
      }
    }
    if (continueOnError !== null && jobCheck !== null) {
      reportSwallowed(continueOnError, jobCheck, "workflow run");
    }
  }
}

/** Shell options at the start of a script file, or null when it is not for a supported shell. */
function scriptOptions(text: string): ShellOptions | null {
  const shebang = /^#!\s*(\S+)([^\n]*)/.exec(text);
  // Without a shebang the file may be sourced by a script that sets its own options.
  if (shebang === null) return { errexit: null, pipefail: null };
  const words = `${shebang[1]}${shebang[2]}`.trim().split(/\s+/);
  if (/\/env$/.test(words[0] as string)) {
    words.shift();
    while (words[0]?.startsWith("-") || words[0]?.includes("=")) words.shift();
  }
  if (!/(?:^|\/)(?:ba|da|a|k)?sh$/.test(words[0] ?? "")) return null;
  return readFlags(words.slice(1));
}

export function checkFile(
  file: string,
  text: string,
  disabled: ReadonlySet<string> = new Set(),
): FileResult {
  const report = new FileReport(file, text, disabled);
  if (isYaml(file)) {
    try {
      checkJobs(report, readWorkflow(text) ?? []);
    } catch (error) {
      if (!(error instanceof WorkflowError)) throw error;
      report.result.unchecked.push({
        file,
        line: report.lineAt(error.offset),
        reason: `YAML: ${error.message}`,
      });
    }
    return report.finish();
  }
  const options = scriptOptions(text);
  if (options === null) report.result.skipped++;
  else report.checkScript(text, options, (offset) => offset, null);
  return report.finish();
}
