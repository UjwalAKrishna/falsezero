// Runs the built CLI on examples/ and writes website/demo-data.json.
// All terminal output in the demo comes from these runs and from files in examples/.
// Needs bash, for the scene that runs the leaky workflow step itself.
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runCommand, writeDemoData } from './capture-helpers.mjs';

const fromRepo = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

async function run(cmd, example, args, expectedCode) {
  const result = await runCommand(cmd, args, { cwd: fromRepo(`examples/${example}`) });
  if (result.code !== expectedCode) {
    throw new Error(`Expected exit code ${expectedCode} on ${example}, got ${result.code}\n${result.output}`);
  }
  return result;
}
const falsezero = (example, args, code) =>
  run(process.execPath, example, [fromRepo('dist/cli.js'), ...args], code);

// The step as GitHub runs it: bash -e, without pipefail.
const step = await run('bash', 'leaky', ['-e', '-c', 'npm test --silent | tee test.log'], 0);
await rm(fromRepo('examples/leaky/test.log'));
const leaky = await falsezero('leaky', ['.github', '--disable', 'or-true'], 1);
const script = await falsezero('leaky', ['scripts'], 1);
const strict = await falsezero('tight', ['--strict'], 0);
const workflow = await readFile(fromRepo('examples/tight/.github/workflows/exit-codes.yml'), 'utf8');

const command = (text) => ({ type: 'command', text });
const output = (text) => ({ type: 'output', text });
const pause = (ms) => ({ type: 'pause', ms });

await writeDemoData(fromRepo('website/demo-data.json'), {
  product: 'falsezero',
  tagline: 'Find the CI steps that fail and still turn green.',
  install: 'npx falsezero',
  url: 'https://falsezero.pages.dev',
  accent: '#fb923c',
  og: {
    command: 'npx falsezero',
    // The first two findings of the run on examples/leaky.
    text: `${leaky.output.split('\n\n').slice(0, 2).join('\n\n')}\n`,
  },
  scenes: [
    {
      title: 'A green check that lies',
      caption: 'One test fails, tee succeeds, and the step exits 0.',
      hold: 4500,
      steps: [
        command('npm test --silent | tee test.log'),
        output(step.output),
        pause(700),
        command('echo "exit code $?"'),
        output(`exit code ${step.code}\n`),
      ],
    },
    {
      title: 'Find the lost exit codes',
      caption: 'falsezero reads the workflow and says which status is lost, and how to keep it.',
      hold: 9000,
      steps: [command('npx falsezero .github --disable or-true'), output(leaky.output)],
    },
    {
      title: 'Shell scripts too',
      caption: 'jq prints the word null for a missing key, so the test for an empty value never fires.',
      hold: 6500,
      steps: [command('npx falsezero scripts'), output(script.output)],
    },
    {
      title: 'The same project, fixed',
      caption: 'One accepted failure stays, with a comment that says so.',
      hold: 4000,
      steps: [
        command('npx falsezero --strict'),
        output(strict.output),
        pause(700),
        command('echo "exit code $?"'),
        output(`exit code ${strict.code}\n`),
      ],
    },
    {
      title: 'Run it on every pull request',
      caption: 'Add the GitHub Action and the check stays honest.',
      hold: 5000,
      steps: [command('cat .github/workflows/exit-codes.yml'), output(workflow)],
    },
  ],
});
