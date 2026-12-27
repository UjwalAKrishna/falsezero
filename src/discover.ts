import { execFile } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const MAX_FILE_BYTES = 1024 * 1024;
const BINARY_PROBE_BYTES = 8000;

/** Skipped when walking a directory. Inside a git work tree, .gitignore decides instead. */
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  "coverage",
  "vendor",
  "venv",
  ".venv",
  "__pycache__",
  "target",
]);

/**
 * Compiles an --ignore glob. `*` and `?` stop at a slash and `**` does not. A pattern also covers
 * everything below a directory it matches, and a pattern without a slash matches at any depth.
 */
export function globToRegExp(glob: string): RegExp {
  const pattern = glob
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
  const body = pattern.replace(
    /\*\*\/|\*{2,}|\*|\?|[^*?]+/g,
    (token): string => {
      if (token === "**/") return "(?:[^/]+/)*";
      if (token.startsWith("**")) return ".*";
      if (token === "*") return "[^/]*";
      if (token === "?") return "[^/]";
      return token.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    },
  );
  const anyDepth = pattern.includes("/") ? "" : "(?:.*/)?";
  return new RegExp(`^${anyDepth}${body}(?:/.*)?$`);
}

/** Returns null when git is not installed or `root` is not inside a work tree. */
async function listWithGit(root: string): Promise<string[] | null> {
  // Git exports these to hooks, relative to the repository root. They would point `git -C <subdir>`
  // at the wrong place.
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, env, maxBuffer: 256 * 1024 * 1024 },
    );
    return stdout.split("\0").filter((file) => file !== "");
  } catch {
    return null;
  }
}

async function walk(
  root: string,
  isIgnored: (file: string) => boolean,
): Promise<string[]> {
  const files: string[] = [];
  const pending = [""];
  for (
    let directory = pending.pop();
    directory !== undefined;
    directory = pending.pop()
  ) {
    const entries = await readdir(join(root, directory), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      const file = directory + entry.name;
      if (entry.isFile()) {
        files.push(file);
      } else if (
        entry.isDirectory() &&
        !SKIPPED_DIRECTORIES.has(entry.name) &&
        !isIgnored(file)
      ) {
        pending.push(`${file}/`);
      }
    }
  }
  return files;
}

/** Workflows, composite actions and shell scripts. */
export function isTarget(file: string): boolean {
  return /(?:^|\/)\.github\/workflows\/[^/]+\.ya?ml$|(?:^|\/)action\.ya?ml$|\.(?:sh|bash)$/i.test(
    file,
  );
}

/** Lists the files to check under `root` as sorted, slash-separated relative paths. */
export async function discoverFiles(
  root: string,
  ignore: readonly string[],
): Promise<string[]> {
  const patterns = ignore.map(globToRegExp);
  const isIgnored = (file: string): boolean =>
    patterns.some((pattern) => pattern.test(file));
  const files = (await listWithGit(root)) ?? (await walk(root, isIgnored));
  // `falsezero .github` lists workflows/ci.yml, which only the full path shows to be a workflow.
  const prefix = root.replaceAll("\\", "/");
  // git lists an unmerged file once per stage.
  return [...new Set(files)]
    .filter((file) => isTarget(`${prefix}/${file}`) && !isIgnored(file))
    .sort();
}

export function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Reads a discovered file. Returns null for a link, a binary file, or a file that git still lists
 * but that is gone from disk. Files over 1 MB are refused, so that they are not passed over in silence.
 */
export async function readSource(
  root: string,
  file: string,
): Promise<string | null> {
  const path = join(root, file);
  try {
    const stats = await lstat(path);
    if (!stats.isFile()) return null;
    if (stats.size > MAX_FILE_BYTES) {
      throw new Error(`${file} is larger than 1 MB; skip it with --ignore`);
    }
    const content = await readFile(path);
    if (content.subarray(0, BINARY_PROBE_BYTES).includes(0)) return null;
    return content.toString("utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}
