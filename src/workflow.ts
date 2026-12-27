/** Reads run steps, their shell options and their place in the file from workflow and action YAML. */
import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  type Node,
  type Pair,
  parseDocument,
  Scalar,
  type YAMLMap,
} from "yaml";
import type { ShellOptions } from "./analyze.ts";

export interface RunScript {
  source: string;
  /** Null when the step uses a shell that is not checked, such as pwsh. */
  options: ShellOptions | null;
  /** Offset in the YAML file for an offset in `source`. */
  toFileOffset: (offset: number) => number;
  /** Offset of the `run` key. */
  keyOffset: number;
  /** `job / step`, for reports. */
  context: string;
}

export interface Step {
  run: RunScript | null;
  uses: string | null;
  /** `continue-on-error: true` whose outcome nothing in the file reads. */
  continueOnError: { offset: number; context: string } | null;
}

export interface Job {
  steps: Step[];
  continueOnError: { offset: number; context: string } | null;
}

export class WorkflowError extends Error {
  readonly offset: number;

  constructor(message: string, offset: number) {
    super(message);
    this.name = "WorkflowError";
    this.offset = offset;
  }
}

/** What GitHub runs for each value of `shell`. Null means a shell that is not checked. */
export function shellOptions(shell: string | null): ShellOptions | null {
  // No shell: `bash -e {0}`, or `sh -e {0}` where bash is missing.
  if (shell === null || shell === "sh") {
    return { errexit: true, pipefail: false };
  }
  if (shell === "bash") return { errexit: true, pipefail: true };
  if (shell.includes("${{")) return { errexit: null, pipefail: null };
  const words = shell.trim().split(/\s+/);
  const program = words.findIndex((word) =>
    /^(?:.*[/\\])?(?:ba|da|a|k)?sh(?:\.exe)?$/.test(word),
  );
  if (program === -1) return null;
  const options = readFlags(words.slice(program + 1));
  // Something else starts the shell, for example `nix develop -c bash {0}`.
  return program === 0
    ? options
    : {
        errexit: options.errexit || null,
        pipefail: options.pipefail || null,
      };
}

/** Options from words such as `-euo pipefail`. */
export function readFlags(words: readonly string[]): ShellOptions {
  const options = { errexit: false, pipefail: false };
  words.forEach((word, index) => {
    if (!/^-[A-Za-z]+$/.test(word)) return;
    if (word.includes("e")) options.errexit = true;
    if (!word.includes("o")) return;
    if (words[index + 1] === "pipefail") options.pipefail = true;
    if (words[index + 1] === "errexit") options.errexit = true;
  });
  return options;
}

class Reader {
  private readonly text: string;
  private readonly document: ReturnType<typeof parseDocument>;

  constructor(text: string) {
    this.text = text;
    this.document = parseDocument(text, {
      prettyErrors: false,
      uniqueKeys: false,
    });
    const [error] = this.document.errors;
    if (error !== undefined) {
      throw new WorkflowError(error.message, error.pos[0]);
    }
  }

  get root(): unknown {
    return this.document.contents;
  }

  private resolve(node: unknown): unknown {
    return isAlias(node) ? node.resolve(this.document) : node;
  }

  map(node: unknown): YAMLMap | null {
    const value = this.resolve(node);
    return isMap(value) ? value : null;
  }

  items(node: unknown): unknown[] {
    const value = this.resolve(node);
    return isSeq(value) ? value.items : [];
  }

  pair(map: YAMLMap | null, key: string): Pair | null {
    const pair = map?.items.find(
      (item) => isScalar(item.key) && String(item.key.value) === key,
    );
    return pair ?? null;
  }

  get(map: YAMLMap | null, key: string): unknown {
    return this.pair(map, key)?.value ?? null;
  }

  string(node: unknown): string | null {
    const value = this.resolve(node);
    if (!isScalar(value) || value.value === null) return null;
    return String(value.value);
  }

  offset(node: unknown): number {
    return (node as Node | null)?.range?.[0] ?? 0;
  }

  isTrue(node: unknown): boolean {
    return /^(?:true|\$\{\{\s*true\s*\}\})$/.test(this.string(node) ?? "");
  }

  /** Maps offsets in a scalar's value to offsets in the file. */
  mapOffsets(node: unknown): (offset: number) => number {
    const scalar = this.resolve(node);
    if (!isScalar(scalar) || !scalar.range) return () => 0;
    const value = String(scalar.value);
    const [start, end] = scalar.range;
    const isBlock =
      scalar.type === Scalar.BLOCK_LITERAL ||
      scalar.type === Scalar.BLOCK_FOLDED;
    let from = isBlock ? this.text.indexOf("\n", start) + 1 : start;
    const segments: { value: number; file: number }[] = [];
    let cursor = 0;
    // Each source line appears in the value in order, without its indentation.
    while (from < end) {
      const newline = this.text.indexOf("\n", from);
      const to = newline === -1 || newline > end ? end : newline;
      const line = this.text.slice(from, to);
      const text = isBlock
        ? line.trim()
        : line.trim().replace(/^["']|["']$/g, "");
      if (text !== "") {
        const at = value.indexOf(text, cursor);
        if (at !== -1) {
          segments.push({ value: at, file: from + line.indexOf(text) });
          cursor = at + text.length;
        }
      }
      from = to + 1;
    }
    return (offset) => {
      const segment = segments.findLast((item) => item.value <= offset);
      return segment === undefined
        ? start
        : segment.file + offset - segment.value;
    };
  }
}

export function isYaml(file: string): boolean {
  return /\.ya?ml$/i.test(file);
}

/** Reads a workflow or a composite action. Returns null for other YAML files. */
export function readWorkflow(text: string): Job[] | null {
  const reader = new Reader(text);
  const root = reader.map(reader.root);
  const jobs = reader.map(reader.get(root, "jobs"));
  if (jobs !== null) {
    const shell = defaultShell(reader, root);
    return jobs.items.map((item) =>
      readJob(reader, text, String((item.key as Scalar).value), item, shell),
    );
  }
  const runs = reader.map(reader.get(root, "runs"));
  if (runs === null) return null;
  const steps = reader
    .items(reader.get(runs, "steps"))
    .map((step, index) =>
      readStep(reader, text, reader.map(step), `step ${index + 1}`, null),
    );
  return [{ steps, continueOnError: null }];
}

function defaultShell(reader: Reader, map: YAMLMap | null): string | null {
  const defaults = reader.map(reader.get(map, "defaults"));
  return reader.string(
    reader.get(reader.map(reader.get(defaults, "run")), "shell"),
  );
}

function readJob(
  reader: Reader,
  text: string,
  id: string,
  item: Pair,
  inherited: string | null,
): Job {
  const job = reader.map(item.value);
  const runsOn = reader.get(job, "runs-on");
  const labels = [reader.string(runsOn), ...reader.items(runsOn).map(String)];
  const isWindows = labels.some((label) => /^windows/i.test(label ?? ""));
  const shell =
    defaultShell(reader, job) ?? inherited ?? (isWindows ? "pwsh" : null);
  const steps = reader
    .items(reader.get(job, "steps"))
    .map((step, index) =>
      readStep(
        reader,
        text,
        reader.map(step),
        `${id} / step ${index + 1}`,
        shell,
        id,
      ),
    );
  const isRead = new RegExp(
    `needs\\.(?:${escapeRegExp(id)}|\\*)\\.(?:result|outputs)`,
  );
  const flag = reader.pair(job, "continue-on-error");
  return {
    steps,
    continueOnError:
      flag !== null && reader.isTrue(flag.value) && !isRead.test(text)
        ? { offset: reader.offset(flag.key), context: id }
        : null,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function readStep(
  reader: Reader,
  text: string,
  step: YAMLMap | null,
  fallbackName: string,
  inheritedShell: string | null,
  job?: string,
): Step {
  const name = reader.string(reader.get(step, "name"));
  const context =
    name === null
      ? fallbackName
      : job === undefined
        ? name
        : `${job} / ${name}`;
  const run = reader.pair(step, "run");
  const source = reader.string(run?.value);
  const shell = reader.string(reader.get(step, "shell")) ?? inheritedShell;
  const id = reader.string(reader.get(step, "id"));
  const flag = reader.pair(step, "continue-on-error");
  const outcome = new RegExp(
    `steps\\.(?:\\*${id === null ? "" : `|${escapeRegExp(id)}`})\\.(?:outcome|outputs)|toJSON\\(steps\\)`,
    "i",
  );
  return {
    run:
      run === null || source === null
        ? null
        : {
            source,
            options: shellOptions(shell),
            toFileOffset: reader.mapOffsets(run.value),
            keyOffset: reader.offset(run.key),
            context,
          },
    uses: reader.string(reader.get(step, "uses")),
    continueOnError:
      flag !== null && reader.isTrue(flag.value) && !outcome.test(text)
        ? { offset: reader.offset(flag.key), context }
        : null,
  };
}
