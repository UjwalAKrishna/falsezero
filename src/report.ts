/** Text, JSON and SARIF output. */
import { RULES } from "./analyze.ts";
import type { FileResult, Finding } from "./check.ts";

export interface Report extends FileResult {
  files: number;
  errors: number;
  warnings: number;
}

const REPOSITORY = "https://github.com/UjwalAKrishna/falsezero";
const WIDTH = 96;

export function buildReport(results: readonly FileResult[]): Report {
  const findings = results.flatMap((result) => result.findings);
  const sum = (key: "ignored" | "scripts" | "skipped"): number =>
    results.reduce((total, result) => total + result[key], 0);
  const errors = findings.filter(({ severity }) => severity === "error").length;
  return {
    findings,
    files: results.length,
    errors,
    warnings: findings.length - errors,
    ignored: sum("ignored"),
    scripts: sum("scripts"),
    skipped: sum("skipped"),
    unchecked: results.flatMap((result) => result.unchecked),
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function wrap(text: string, indent: string): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && indent.length + line.length + word.length + 1 > WIDTH) {
      lines.push(line);
      line = word;
    } else line = line === "" ? word : `${line} ${word}`;
  }
  return [...lines, line].map((item) => `${indent}${item}\n`).join("");
}

export function renderText(report: Report, color: boolean): string {
  const paint = (code: string, text: string): string =>
    color ? `\u001b[${code}m${text}\u001b[0m` : text;
  const label = ({ severity }: Finding): string =>
    severity === "error" ? paint("31", "error") : paint("33", "warning");
  let output = "";
  for (const finding of report.findings) {
    const { file, line, rule, context, snippet, message } = finding;
    const place = context === null ? "" : paint("2", `  ${context}`);
    const source =
      snippet.length > WIDTH - 4
        ? `${snippet.slice(0, WIDTH - 7)}...`
        : snippet;
    output += `${paint("1", `${file}:${line}`)}  ${label(finding)}  ${rule}${place}\n`;
    output += `    ${paint("36", source)}\n${wrap(message, "    ")}\n`;
  }
  for (const { file, line, reason } of report.unchecked) {
    output += `${paint("1", `${file}:${line}`)}  ${paint("31", "not checked")}  ${reason}\n\n`;
  }
  const { errors, warnings, scripts, files, ignored, skipped } = report;
  const counts =
    errors + warnings === 0
      ? paint("32", "No false greens found")
      : `${paint(errors > 0 ? "31" : "0", plural(errors, "error"))}, ${paint(warnings > 0 ? "33" : "0", plural(warnings, "warning"))}`;
  const notes = [
    ignored > 0 ? `${ignored} ignored` : "",
    skipped > 0 ? `${skipped} skipped (other shells)` : "",
    report.unchecked.length > 0 ? `${report.unchecked.length} not checked` : "",
  ].filter((note) => note !== "");
  const extra = notes.length > 0 ? `; ${notes.join(", ")}` : "";
  return `${output}${counts} in ${plural(scripts, "script")} from ${plural(files, "file")}${extra}\n`;
}

export function renderJson(report: Report): string {
  const {
    files,
    scripts,
    skipped,
    errors,
    warnings,
    ignored,
    findings,
    unchecked,
  } = report;
  const summary = { files, scripts, skipped, errors, warnings, ignored };
  return `${JSON.stringify({ version: 1, summary, findings, unchecked }, null, 2)}\n`;
}

export function renderSarif(report: Report, version: string): string {
  const ids = Object.keys(RULES) as (keyof typeof RULES)[];
  const toUri = (file: string): string =>
    file.split("/").map(encodeURIComponent).join("/");
  const locate = (file: string, startLine: number, startColumn: number) => ({
    physicalLocation: {
      artifactLocation: { uri: toUri(file) },
      region: { startLine, startColumn },
    },
  });
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "falsezero",
            version,
            informationUri: REPOSITORY,
            rules: ids.map((id) => ({
              id,
              shortDescription: { text: RULES[id].summary },
              helpUri: `${REPOSITORY}#${id}`,
              defaultConfiguration: { level: RULES[id].severity },
            })),
          },
        },
        invocations: [
          {
            executionSuccessful: report.unchecked.length === 0,
            toolExecutionNotifications: report.unchecked.map(
              ({ file, line, reason }) => ({
                level: "error",
                message: { text: reason },
                locations: [locate(file, line, 1)],
              }),
            ),
          },
        ],
        results: report.findings.map((finding) => ({
          ruleId: finding.rule,
          ruleIndex: ids.indexOf(finding.rule),
          level: finding.severity,
          message: { text: finding.message },
          locations: [locate(finding.file, finding.line, finding.column)],
        })),
      },
    ],
  };
  return `${JSON.stringify(sarif, null, 2)}\n`;
}
