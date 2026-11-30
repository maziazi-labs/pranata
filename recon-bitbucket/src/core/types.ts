/**
 * Types shared by the recon probes. This directory imports nothing from @forge/*,
 * so everything here runs under vitest without a tunnel or a dev workspace.
 *
 * This is the Bitbucket half of the recon. Its site half (Jira, Confluence and
 * the LLM probe) is the separate Forge app in `../recon`, which has its own
 * copy of the types it needs.
 */

/** An error reduced to plain data, so it survives the trip back to the page. */
export interface ProbeError {
  name: string;
  message: string;
  /** Raw response body, when the platform attached one to the error. */
  responseText?: string;
}

export interface RestProbeResult {
  ok: boolean;
  /** Null when no HTTP response was received. */
  status: number | null;
  elapsedMs: number;
  /** Length of the response body in characters; null when no body arrived. */
  chars: number | null;
  keys: string[];
  sample: string;
  /** How many entries an array-shaped body held; absent when the body was not an array. */
  entries?: number;
  error?: ProbeError;
}

export interface TwgResult {
  ok: boolean;
  /** How far the probe got before reporting. */
  stage: 'input' | 'resolveIssue' | 'query';
  operationName: string;
  /** Where the site id came from, since different surfaces supply it differently. */
  siteIdSource: 'invocationContext' | 'pageContext' | 'missing';
  /** HTTP status of the last call made; null when no response arrived. */
  status: number | null;
  elapsedMs: number;
  /** The GraphQL `errors` value from the body, when present. */
  graphErrors: unknown;
  data: unknown;
  sample: string;
  error?: ProbeError;
}

/** The outcome of one invocation of the graph probe, which runs both query shapes. */
export interface TwgProbeOutcome {
  /** True when either query returned its object. */
  ok: boolean;
  /** The documented direct object fetch, keyed by the work item's ARI. */
  direct: TwgResult;
  /** The relationship query the live schema exposes in its place. */
  assignedWorkItems: TwgResult;
}

export interface MergeCheckConfig {
  /** How long the probe sleeps before answering, to find where the check times out. */
  delayMs: number;
  /** When true the probe answers `success: false`, to prove that a failing check is shown and blocks. */
  block: boolean;
}
