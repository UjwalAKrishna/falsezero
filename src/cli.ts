#!/usr/bin/env node
import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { text as readAll } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { RULES } from "./analyze.ts";
import { checkFile, type FileResult } from "./check.ts";
import { discoverFiles, isNotFound, readSource } from "./discover.ts";
import { buildReport, renderJson, renderSarif, renderText } from "./report.ts";

const HELP = `Usage: falsezero [path...] [flags]

Finds commands in GitHub Actions workflows, composite actions and shell scripts
that can fail while the step still exits 0.

  path                     Files or directories (default: .); - reads stdin

Flags:
  --disable <rule>         Turn a rule off; repeatable
  --ignore <glob>          Skip matching paths (*, **, ?); repeatable
  --strict                 Exit 1 on warnings too
  --json                   Print a JSON report
  --sarif                  Print a SARIF 2.1.0 report
  -o, --output <file>      Write the JSON or SARIF report to a file, print text
  --stdin-filename <name>  Name for stdin; .yml means a workflow (default: stdin.sh)
  --no-color               Disable colour (also: NO_COLOR); FORCE_COLOR=1 forces it on
  -h, --help               Show this help
  -v, --version            Show the version

Rules:
${Object.entries(RULES)
  .map(
    ([id, { severity, summary }]) =>
      `  ${id.padEnd(18)} ${severity.padEnd(8)} ${summary}\n`,
  )
  .join("")}
Ignore one finding with a comment on the line, or on the line above:
  # falsezero-ignore <rule> -- reason

Exit codes: 0 nothing found, 1 findings, 2 usage error or something was not checked
`;

function parseArguments(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      disable: { type: "string", multiple: true, default: [] },
      ignore: { type: "string", multiple: true, default: [] },
      strict: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      sarif: { type: "boolean", default: false },
      output: { type: "string", short: "o" },
      "stdin-filename": { type: "string", default: "stdin.sh" },
      "no-color": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  for (const rule of values.disable) {
    if (!Object.hasOwn(RULES, rule)) {
      throw new Error(
        `Unknown rule "${rule}". Rules: ${Object.keys(RULES).join(", ")}`,
      );
    }
  }
  if (values.json && values.sarif) {
    throw new Error("Use --json or --sarif, not both");
  }
  if (values.output !== undefined && !values.json && !values.sarif) {
    throw new Error("--output needs --json or --sarif");
  }
  return { ...values, paths: positionals.length > 0 ? positionals : ["."] };
}

async function readVersion(): Promise<string> {
  const manifest: unknown = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("version" in manifest) ||
    typeof manifest.version !== "string"
  ) {
    throw new Error("Could not read the version from package.json");
  }
  return manifest.version;
}

/** Path for the report: relative to the current directory, with forward slashes. */
function displayPath(path: string): string {
  return relative(process.cwd(), path).replaceAll("\\", "/");
}

async function checkPath(
  path: string,
  ignore: readonly string[],
  disabled: ReadonlySet<string>,
  seen: Set<string>,
): Promise<FileResult[]> {
  const absolute = resolve(path);
  let isDirectory: boolean;
  try {
    isDirectory = (await stat(absolute)).isDirectory();
  } catch (error) {
    if (isNotFound(error)) throw new Error(`No such file: ${path}`);
    throw error;
  }
  const root = isDirectory ? absolute : dirname(absolute);
  const files = isDirectory
    ? await discoverFiles(absolute, ignore)
    : [basename(absolute)];
  const results: FileResult[] = [];
  for (const file of files) {
    const full = resolve(root, file);
    if (seen.has(full)) continue;
    seen.add(full);
    const source = await readSource(root, file);
    if (source === null) {
      if (isDirectory) continue;
      throw new Error(`Not a text file: ${path}`);
    }
    results.push(checkFile(displayPath(full), source, disabled));
  }
  return results;
}

async function run(args: string[]): Promise<number> {
  const options = parseArguments(args);
  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`${await readVersion()}\n`);
    return 0;
  }

  const disabled = new Set(options.disable);
  const seen = new Set<string>();
  const results: FileResult[] = [];
  for (const path of options.paths) {
    if (path === "-") {
      results.push(
        checkFile(
          options["stdin-filename"],
          await readAll(process.stdin),
          disabled,
        ),
      );
    } else {
      results.push(...(await checkPath(path, options.ignore, disabled, seen)));
    }
  }
  if (results.length === 0) {
    throw new Error(
      "Nothing to check: no workflows, composite actions or shell scripts found",
    );
  }

  const report = buildReport(results);
  const data = options.json
    ? renderJson(report)
    : options.sarif
      ? renderSarif(report, await readVersion())
      : null;
  if (data !== null && options.output !== undefined) {
    await writeFile(options.output, data);
  }
  if (data !== null && options.output === undefined) {
    process.stdout.write(data);
  } else {
    const { NO_COLOR, FORCE_COLOR } = process.env;
    const supportsColor = FORCE_COLOR
      ? FORCE_COLOR !== "0"
      : process.stdout.isTTY === true;
    process.stdout.write(
      renderText(report, supportsColor && !NO_COLOR && !options["no-color"]),
    );
  }

  const { errors, warnings, unchecked } = report;
  if (errors > 0 || (options.strict && warnings > 0)) return 1;
  return unchecked.length > 0 ? 2 : 0;
}

// Setting exitCode instead of calling process.exit lets piped output finish.
try {
  process.exitCode = await run(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(
    `falsezero: ${message}\nRun "falsezero --help" for usage.\n`,
  );
  process.exitCode = 2;
}
