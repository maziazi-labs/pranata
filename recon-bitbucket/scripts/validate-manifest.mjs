#!/usr/bin/env node
/* global URL, console, process */
/**
 * Validates a Forge manifest offline against the manifest processor bundled
 * with the installed Forge CLI.
 *
 * `forge lint` and `forge deploy` both start with this same processor
 * (`@forge/manifest`'s full validation: YAML parse, JSON schema, and the
 * module validators for llm, storage, permissions and so on), but they refuse
 * to run until the CLI is logged in. This script reaches the processor
 * directly, so manifest syntax can be checked before anyone logs in.
 *
 * It proves manifest syntax and nothing more: it does not bundle code, does
 * not run the source-level rules of `forge lint`, and does not talk to Atlassian.
 *
 * Usage:
 *   node recon-bitbucket/scripts/validate-manifest.mjs
 *
 * Set FORGE_CLI_ROOT when the `forge` binary on PATH is not the install to use.
 *
 * This is the Bitbucket half's copy. The site half's (../recon/scripts) breaks
 * an `llm` and an `sql` module, which this manifest does not declare, so the
 * controls here fault the modules this one does.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MANIFEST_PATH = fileURLToPath(new URL('../manifest.yml', import.meta.url));

/** The `forge` bin is `<cli root>/out/bin/cli.js`. */
function findCliRoot() {
  if (process.env.FORGE_CLI_ROOT) return path.resolve(process.env.FORGE_CLI_ROOT);
  const bin = realpathSync(execFileSync('which', ['forge'], { encoding: 'utf8' }).trim());
  return path.resolve(path.dirname(bin), '..', '..');
}

const firstError = (outcome) => outcome.errors?.[0]?.message ?? null;

/**
 * Each control is the real manifest with one deliberate fault. Every one must
 * be rejected, and rejected for its own reason, which proves the processor is
 * actually reading the file rather than failing on something incidental.
 *
 * Each `expect` names the module and the rule, because the processor has an
 * incidental reason to reject any copy: a control is written to a scratch
 * directory that has no `src/`, so it also reports every handler file as
 * missing, and those messages mention "function".
 */
const NEGATIVE_CONTROLS = [
  {
    name: 'merge check trigger outside the schema',
    fix: (yaml) => yaml.replace('        - on-code-pushed\n', '        - on-typo-pushed\n'),
    expect: /mergeCheck triggers property .* allowed values/i,
  },
  {
    name: 'pull request panel bound to a function that is not declared',
    fix: (yaml) => yaml.replace('        function: recon-resolver\n', '        function: recon-not-declared\n'),
    expect: /repoPullRequestOverviewPanel references undefined function module/i,
  },
  {
    name: 'merge check without its required function reference',
    fix: (yaml) => yaml.replace('      function: recon-merge-check-fn\n      name:', '      name:'),
    expect: /mergeCheck required properties/i,
  },
];

async function main() {
  const manifestPath = MANIFEST_PATH;
  const cliRoot = findCliRoot();
  const cliRequire = createRequire(path.join(cliRoot, 'package.json'));
  const manifestPackageRoot = path.dirname(path.dirname(cliRequire.resolve('@forge/manifest')));
  const manifestPackage = cliRequire('@forge/manifest');
  const yaml = readFileSync(manifestPath, 'utf8');

  // The processor takes a file path, not YAML text.
  const result = await manifestPackage.validate(false, manifestPath);
  const typed = result.manifestObject?.typedContent ?? {};
  const moduleKeys = Object.keys(typed.modules ?? {}).sort();
  const declaredScopes = typed.permissions?.scopes ?? [];
  const graphScopes = manifestPackage.getTeamworkGraphScopes();
  const knownScopes = new Set([
    ...JSON.parse(readFileSync(path.join(manifestPackageRoot, 'out/scopes/shipyard-scopes.json'), 'utf8')),
    ...graphScopes,
  ]);

  // Controls are only meaningful once the real manifest passes.
  let controls = [];
  if (result.success === true) {
    const scratch = mkdtempSync(path.join(tmpdir(), 'pranata-recon-'));
    try {
      for (const control of NEGATIVE_CONTROLS) {
        const faulty = control.fix(yaml);
        const controlPath = path.join(scratch, 'manifest.yml');
        writeFileSync(controlPath, faulty);
        const outcome = await manifestPackage.validate(false, controlPath);
        const message = firstError(outcome);
        controls.push({
          control: control.name,
          changed: faulty !== yaml,
          rejected: outcome.success !== true,
          rejectedForItsOwnReason: message !== null && control.expect.test(message),
          message,
        });
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  const report = {
    manifest: path.relative(process.cwd(), manifestPath),
    node: process.version,
    cli: { version: cliRequire('./package.json').version, root: cliRoot },
    manifestPackageVersion: cliRequire(path.join(manifestPackageRoot, 'package.json')).version,
    valid: result.success === true,
    errors: result.errors ?? [],
    moduleKeys,
    scopes: {
      declared: declaredScopes,
      unknown: declaredScopes.filter((scope) => !knownScopes.has(scope)),
      teamworkGraph: declaredScopes.filter((scope) => graphScopes.has(scope)),
    },
    negativeControls: controls,
    allControlsRejected: controls.length === NEGATIVE_CONTROLS.length && controls.every((c) => c.changed && c.rejected && c.rejectedForItsOwnReason),
  };
  console.log(JSON.stringify(report, null, 2));
  process.exitCode =
    report.valid && report.allControlsRejected && report.scopes.unknown.length === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
