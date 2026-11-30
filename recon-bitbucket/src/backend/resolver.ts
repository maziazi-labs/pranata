import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { parseCapturedPrEvent, parseMergeCheckConfig, parsePositiveInt, parseRepoSegment } from '../core';
import type { CapturedPrEvent, MergeCheckConfig, RestProbeResult, TwgProbeOutcome } from '../core';
import { readPullRequest, readPullRequestDiff, readPullRequestDiffstat } from './bitbucket';
import { LAST_PR_EVENT_KEY, MERGE_CHECK_CONFIG_KEY } from './keys';
import type { ProbeInput } from './probeInput';
import { queryWorkItem } from './twg';

/**
 * The resolver of the pull request panel. Every definition here costs nothing
 * and calls nothing but Bitbucket, the Teamwork Graph and the key-value store.
 * The LLM and SQL SDKs are not dependencies of this app at all, so no surface
 * of it can spend credits: the one probe that does is the site half's, in
 * ../recon, and is defined on that app's admin page resolver only.
 *
 * handlers/imports.test.ts reads the manifest and asserts what the code
 * bundled behind each function can reach.
 */
const resolver = new Resolver();

/** What the page is told when the three inputs a pull request read needs are not usable. */
const INVALID_TARGET =
  'A workspace and a repository slug made only of letters, digits, dots, underscores or hyphens, and a pull request id made of digits, are required. Nothing was called.';

resolver.define<undefined, MergeCheckConfig>('getMergeCheckConfig', async () =>
  parseMergeCheckConfig(await kvs.get(MERGE_CHECK_CONFIG_KEY)),
);

resolver.define<ProbeInput, MergeCheckConfig>('setMergeCheckConfig', async ({ payload }) => {
  const config = parseMergeCheckConfig({ delayMs: payload?.delayMs, block: payload?.block });
  await kvs.set(MERGE_CHECK_CONFIG_KEY, config);
  return config;
});

resolver.define<undefined, CapturedPrEvent | null>('getCapturedPrEvent', async () =>
  parseCapturedPrEvent(await kvs.get(LAST_PR_EVENT_KEY)),
);

/**
 * Reads one pull request as the app. Each input is validated before the call:
 * digits for the id, and one plain path segment for the workspace and the
 * repository slug, because `route` inserts a path parameter without encoding
 * it. Anything else is refused, and reported, without a call.
 */
resolver.define<ProbeInput, RestProbeResult>('readPullRequest', async ({ payload }) => {
  const target = parsePullRequestTarget(payload);
  if (target === undefined) return refused(INVALID_TARGET);
  return readPullRequest(target.workspace, target.repoSlug, target.prId);
});

/**
 * Reads the diff of one pull request as the app. The endpoint is documented to
 * redirect to a repository-level endpoint whose answer is a raw diff, so what
 * comes back is recorded as the shape it turned out to be, not as a shape
 * this code expected.
 */
resolver.define<ProbeInput, RestProbeResult>('readPullRequestDiff', async ({ payload }) => {
  const target = parsePullRequestTarget(payload);
  if (target === undefined) return refused(INVALID_TARGET);
  return readPullRequestDiff(target.workspace, target.repoSlug, target.prId);
});

/**
 * Reads the diffstat of one pull request as the app. The endpoint is
 * documented to redirect to a repository-level endpoint whose answer is a
 * paginated object, so the shape recorded is the one that arrives.
 */
resolver.define<ProbeInput, RestProbeResult>('readPullRequestDiffstat', async ({ payload }) => {
  const target = parsePullRequestTarget(payload);
  if (target === undefined) return refused(INVALID_TARGET);
  return readPullRequestDiffstat(target.workspace, target.repoSlug, target.prId);
});

/** The three values a pull request read needs. */
interface PullRequestTarget {
  workspace: string;
  repoSlug: string;
  prId: number;
}

/**
 * Validates the three inputs every pull request read shares. `route` inserts a
 * path parameter without encoding it, so the workspace and the repository slug
 * must each be one plain segment, and the id must be digits.
 */
function parsePullRequestTarget(payload: ProbeInput | undefined): PullRequestTarget | undefined {
  const workspace = parseRepoSegment(payload?.workspace);
  const repoSlug = parseRepoSegment(payload?.repoSlug);
  const prId = parsePositiveInt(payload?.prId);
  if (workspace === undefined || repoSlug === undefined || prId === undefined) return undefined;
  return { workspace, repoSlug, prId };
}

/**
 * The graph probe, as the current user. The panel context carries a workspace
 * id and not a site id, so the page may supply one; the result says which
 * source was used.
 */
resolver.define<ProbeInput, TwgProbeOutcome>('twgProbe', async ({ payload, context }) =>
  queryWorkItem(payload?.issueId, context, payload?.cloudId),
);

export const handler = resolver.getDefinitions();

/** An input that was refused before any call: no status, no body, and the reason as text. */
function refused(message: string): RestProbeResult {
  return {
    ok: false,
    status: null,
    elapsedMs: 0,
    chars: null,
    kind: null,
    keys: [],
    sample: '',
    error: { name: 'InvalidInput', message },
  };
}
