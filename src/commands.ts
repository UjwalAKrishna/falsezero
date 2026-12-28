/** What a command is, read from its words. Nothing here looks at the file system or runs anything. */
import type { SimpleCommand, Word } from "./shell.ts";
import { EXPRESSION } from "./shell.ts";

export interface Invocation {
  /** Program name without its directory, for example `npm`. Empty when it is not a literal. */
  name: string;
  args: Word[];
}

const RUNNERS = new Set(["npx", "bunx", "pnpx", "xvfb-run"]);
const WRAPPERS = new Set([
  "sudo",
  "doas",
  "env",
  "command",
  "exec",
  "nice",
  "nohup",
  "stdbuf",
  "time",
  "timeout",
  "gtimeout",
  "unbuffer",
]);
/** `<tool> run <command>` and `<tool> exec <command>` for tools that only set up an environment. */
const ENVIRONMENT_TOOLS = new Set([
  "bundle",
  "conda",
  "hatch",
  "mamba",
  "micromamba",
  "pdm",
  "pipenv",
  "pixi",
  "poetry",
  "rye",
  "uv",
]);
const WRAPPER_OPTIONS_WITH_VALUE =
  /^(?:-[ugCnkspo]|--(?:user|group|signal|kill-after|adjustment|project|directory|with|python|extra|group|server-args)|-ws)$/;

function baseName(word: Word): string {
  const name = word.value.replace(/^.*[/\\]/, "").replace(/\.(?:exe|cmd)$/, "");
  const isKnown =
    !word.dynamic || !/[$`]/.test(name.replaceAll(EXPRESSION, "$"));
  return isKnown ? name : "";
}

/** Skips a wrapper's own options, `NAME=value` words and a leading duration. */
function skipOptions(words: readonly Word[], from: number): number {
  let index = from;
  for (; index < words.length; index++) {
    const { value } = words[index] as Word;
    if (WRAPPER_OPTIONS_WITH_VALUE.test(value)) index++;
    else if (!/^-|^[A-Za-z_]\w*=|^\d+(?:\.\d+)?[smhd]?$/.test(value)) break;
  }
  return index;
}

/** Looks through wrappers such as `sudo`, `npx`, `poetry run` and `python -m`. */
export function unwrap(command: SimpleCommand): Invocation {
  const { words } = command;
  let index = 0;
  while (index < words.length) {
    const name = baseName(words[index] as Word);
    const next = words[index + 1]?.value ?? "";
    if (WRAPPERS.has(name) || RUNNERS.has(name)) {
      const inner = skipOptions(words, index + 1);
      if (inner >= words.length) break;
      index = inner;
    } else if (
      (ENVIRONMENT_TOOLS.has(name) && (next === "run" || next === "exec")) ||
      ((name === "npm" || name === "pnpm" || name === "yarn") &&
        (next === "exec" || next === "dlx"))
    ) {
      const inner = skipOptions(words, index + 2);
      if (inner >= words.length) break;
      index = inner;
    } else if (/^python[\d.]*$/.test(name) && next === "-m") {
      index += 2;
    } else {
      return {
        name: name.replace(/@.*$/, ""),
        args: words.slice(index + 1),
      };
    }
  }
  return { name: "", args: [] };
}

const CHECK_SCRIPT =
  /^(?:test|tests|lint|check|checks|typecheck|type-check|types|tsc|build|validate|verify|e2e|unit|ci|coverage|format-check)(?:$|[:._-])/;
const HARMLESS_TARGET =
  /^(?:(?:dist|very)?clean.*|.*[-_:]clean|uninstall|stop|down|help|.*[-_:](?:down|stop|teardown|cleanup))$/;

/** Programs whose whole purpose is to test, lint or build. */
const CHECK_PROGRAMS = new Set([
  "actionlint",
  "ava",
  "bats",
  "clang-tidy",
  "clippy-driver",
  "codespell",
  "commitlint",
  "cppcheck",
  "ctest",
  "eslint",
  "flake8",
  "golangci-lint",
  "gotestsum",
  "govulncheck",
  "hadolint",
  "jest",
  "karma",
  "markdownlint",
  "markdownlint-cli2",
  "mocha",
  "mypy",
  "ninja",
  "nosetests",
  "nox",
  "phpstan",
  "phpunit",
  "pip-audit",
  "psalm",
  "pylint",
  "pyright",
  "pytest",
  "py.test",
  "rspec",
  "rubocop",
  "shellcheck",
  "staticcheck",
  "stylelint",
  "tox",
  "tsc",
  "unittest",
  "vitest",
  "vue-tsc",
  "xcodebuild",
  "yamllint",
]);

/** First argument that makes a program with subcommands a test, lint, build or deploy command. */
const CHECK_SUBCOMMANDS: Record<string, RegExp> = {
  "ansible-playbook": /./,
  bazel: /^(?:build|test|coverage)$/,
  bazelisk: /^(?:build|test|coverage)$/,
  biome: /^(?:check|ci|lint)$/,
  cargo:
    /^(?:audit|bench|build|check|clippy|deny|doc|hack|llvm-cov|miri|nextest|publish|test|tarpaulin)$/,
  cypress: /^run$/,
  deno: /^(?:check|lint|test)$/,
  dotnet: /^(?:build|pack|publish|test)$/,
  go: /^(?:build|generate|install|test|vet)$/,
  helm: /^(?:install|lint|upgrade)$/,
  kubectl: /^(?:apply|rollout)$/,
  nx: /^(?:affected|build|lint|run|run-many|test)/,
  playwright: /^test$/,
  "pre-commit": /^run$/,
  ruff: /^check$/,
  swift: /^(?:build|test)$/,
  terraform: /^(?:apply|init|plan|validate)$/,
  tofu: /^(?:apply|init|plan|validate)$/,
  turbo: /^(?:build|lint|run|test)/,
  twine: /^(?:check|upload)$/,
};

/** npm and friends: the package script that runs, or null. */
export function packageScript({ name, args }: Invocation): string | null {
  if (!/^(?:npm|pnpm|yarn|bun)$/.test(name)) return null;
  const words: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const value = (args[index] as Word).value;
    if (value === "--") break;
    if (
      /^(?:-C|-F|-w|--prefix|--filter|--workspace|--cwd|--dir)$/.test(value)
    ) {
      index++;
    } else if (!value.startsWith("-")) words.push(value);
  }
  const [first, second] = words;
  if (first === undefined) return null;
  if (first === "run" || first === "run-script") return second ?? null;
  if (first === "workspace") return words[2] ?? null;
  if (first === "t" || first === "tst") return "test";
  if (first === "test" || name === "yarn" || name === "pnpm") return first;
  return null;
}

function subcommand(args: readonly Word[]): string {
  return args.find(({ value }) => !/^[-+]/.test(value))?.value ?? "";
}

/** True for a command whose exit status is the point of running it: tests, linters, builds. */
export function isCheck(invocation: Invocation): boolean {
  const { name, args } = invocation;
  const values = args.map(({ value }) => value);
  if (
    values.some((value) =>
      /^(?:--?version|--help|-h|-V|-showsdks|-list)$/.test(value),
    )
  ) {
    return false;
  }
  if (CHECK_PROGRAMS.has(name)) return true;
  const script = packageScript(invocation);
  if (script !== null) return CHECK_SCRIPT.test(script);
  const pattern = CHECK_SUBCOMMANDS[name];
  if (pattern !== undefined) return pattern.test(subcommand(args));
  switch (name) {
    case "node":
      return values.includes("--test");
    case "black":
    case "isort":
    case "prettier":
    case "rustfmt":
    case "gofmt":
      return values.some((value) => /^(?:--check(?:-only)?|-c)$/.test(value));
    case "cmake":
      return values.includes("--build");
    case "make":
    case "gmake":
    case "just":
    case "task":
    case "rake":
    case "composer":
    case "gradle":
    case "gradlew":
    case "mvn":
    case "mvnw":
      return isTaskCheck(name, values);
    case "docker":
    case "podman":
    case "buildah":
      return (
        /^(?:build|buildx|push|bud)$/.test(subcommand(args)) &&
        !values.some((value) =>
          /^(?:create|inspect|ls|rm|use|version|imagetools)$/.test(value),
        )
      );
    default:
      return false;
  }
}

function isTaskCheck(name: string, values: readonly string[]): boolean {
  const targets = values.filter((value) => !/^-|=/.test(value));
  if (name === "composer") {
    const script = targets[0] === "run" || targets[0] === "run-script";
    return CHECK_SCRIPT.test(targets[script ? 1 : 0] ?? "");
  }
  if (name === "just" || name === "task" || name === "rake") {
    return targets.some((target) => CHECK_SCRIPT.test(target));
  }
  if (/^(?:gradlew?|mvnw?)$/.test(name)) {
    return targets.some((target) =>
      /(?:^|:)(?:assemble|build|check|compile|deploy|install|lint|package|publish|test|verify)/i.test(
        target,
      ),
    );
  }
  // make without a target builds; `make -C dir clean` does not.
  return !targets.some((target) => HARMLESS_TARGET.test(target));
}

// ---------------------------------------------------------------------------------------------
// curl

export interface CurlOptions {
  fail: boolean;
  /** `--write-out`, `--head`, `--include` or `--dump-header`: the script reads the status itself. */
  showsStatus: boolean;
  /** Options that cannot be read from the text, such as `$CURL_OPTS`. */
  unknown: boolean;
  /** `--output` value, or the last part of the URL for `--remote-name`. */
  output: string | null;
  urls: string[];
}

const CURL_SHORT_WITH_VALUE = new Set([..."AbcCdDeEFHKmoPQrtTuUwxXyYz"]);
const CURL_LONG_WITH_VALUE =
  /^--(?:cacert|capath|cert|connect-timeout|connect-to|cookie|cookie-jar|data|data-ascii|data-binary|data-raw|data-urlencode|dump-header|form|form-string|header|interface|json|key|limit-rate|max-redirs|max-time|noproxy|oauth2-bearer|output|output-dir|pass|proto|proto-redir|proxy|proxy-user|range|referer|request|resolve|retry|retry-delay|retry-max-time|speed-limit|speed-time|unix-socket|upload-file|url-query|user|user-agent|variable|write-out|aws-sigv4|config|url|ciphers|tls-max|tls13-ciphers|time-cond|expect100-timeout|keepalive-time|engine|key-type|cert-type|parallel-max|quote|continue-at)$/;

export function readCurl(args: readonly Word[]): CurlOptions {
  const options: CurlOptions = {
    fail: false,
    showsStatus: false,
    unknown: false,
    output: null,
    urls: [],
  };
  let remoteName = false;
  let dynamicWords = 0;
  for (let index = 0; index < args.length; index++) {
    const word = args[index] as Word;
    const { value } = word;
    const next = args[index + 1]?.value;
    if (value.startsWith("--")) {
      const [name = "", attached] = value.split(/=(.*)/s);
      if (/^--fail(?:-with-body)?$/.test(name)) options.fail = true;
      if (/^--(?:write-out|head|include|dump-header|version|help)$/.test(name))
        options.showsStatus = true;
      if (name === "--config") options.unknown = true;
      if (/^--remote-name(?:-all)?$/.test(name)) remoteName = true;
      if (name === "--output") options.output = attached ?? next ?? null;
      if (name === "--url") options.urls.push(attached ?? next ?? "");
      if (attached === undefined && CURL_LONG_WITH_VALUE.test(name)) index++;
    } else if (/^-[^-]/.test(value)) {
      for (let at = 1; at < value.length; at++) {
        const flag = value[at] as string;
        if (flag === "f") options.fail = true;
        else if (/[iIVwDh]/.test(flag)) options.showsStatus = true;
        else if (flag === "K") options.unknown = true;
        else if (flag === "O") remoteName = true;
        if (CURL_SHORT_WITH_VALUE.has(flag)) {
          const attached = value.slice(at + 1);
          if (flag === "o") options.output = attached || (next ?? null);
          if (attached === "") index++;
          break;
        }
      }
    } else if (/^\$(?:[@*]|\{[@*A-Za-z_]\w*(?:\[[@*]\])|\{[@*])/.test(value)) {
      options.unknown = true;
    } else if (
      new RegExp(`^(?:\\$|\`|${EXPRESSION})`).test(value) &&
      !/^[^/]*\//.test(value)
    ) {
      // One expansion on its own is the URL. A second one, or a name such as $CURL_OPTS, may
      // hold options.
      dynamicWords++;
      if (/opt|arg|flag|param|auth|header/i.test(value)) options.unknown = true;
      if (word.raw.startsWith("$") && /[+-]/.test(value))
        options.unknown = true;
      options.urls.push(value);
    } else options.urls.push(value);
  }
  if (
    dynamicWords > 1 ||
    (dynamicWords > 0 && options.urls.length > dynamicWords)
  ) {
    options.unknown = true;
  }
  if (remoteName && options.output === null) {
    options.output =
      options.urls[0]?.replace(/[?#].*$/, "").replace(/^.*\//, "") ?? null;
  }
  return options;
}

// ---------------------------------------------------------------------------------------------
// jq

export interface JqOptions {
  exitStatus: boolean;
  /** Null when the filter comes from a file or an expansion. */
  filter: string | null;
}

export function readJq(args: readonly Word[]): JqOptions {
  const options: JqOptions = { exitStatus: false, filter: null };
  let filterSeen = false;
  for (let index = 0; index < args.length; index++) {
    const word = args[index] as Word;
    const { value } = word;
    if (/^--(?:arg|argjson|slurpfile|rawfile)$/.test(value)) index += 2;
    else if (/^--indent$|^-L$/.test(value)) index++;
    else if (value === "--exit-status") options.exitStatus = true;
    else if (value === "--from-file" || value === "--args") filterSeen = true;
    else if (/^-[a-zA-Z]+$/.test(value)) {
      if (value.includes("e")) options.exitStatus = true;
      if (value.includes("f")) filterSeen = true;
    } else if (!value.startsWith("--") && !filterSeen) {
      filterSeen = true;
      if (!new RegExp(`${EXPRESSION}|\\$\\(|\``).test(value)) {
        options.filter = value;
      }
    }
  }
  return options;
}

/** `.a.b`, `.["a"]`, `.a[0]`: prints `null` when the key is missing. Iterators print nothing. */
export function isPlainPath(filter: string): boolean {
  // Each step starts with its own character. With an optional dot before a name, the time to reject
  // a filter doubles with every letter.
  return /^\s*\.(?:"[^"]*"|\["[^"]*"\]|[A-Za-z_]\w*|\[-?\d+\])(?:\."[^"]*"|\.?\["[^"]*"\]|\.[A-Za-z_]\w*|\.?\[-?\d+\])*\s*$/.test(
    filter,
  );
}

/** A filter that answers yes or no, which jq prints but does not turn into its exit status. */
export function isBooleanFilter(filter: string): boolean {
  if (/\b(?:select|error|halt_error|map|if|empty|reduce)\b/.test(filter)) {
    return false;
  }
  return (
    /[=!<>]=|[^<>=|]\s[<>]\s/.test(filter) ||
    /(?:^|\|)\s*(?:any|all|has|contains|test|startswith|endswith|inside|IN)\b[^|]*$/.test(
      filter,
    )
  );
}
