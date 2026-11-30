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

/**
 * What a response body turned out to be: a list of entries, an object, text
 * that is not JSON, a bare JSON scalar, or nothing at all. Null when no body
 * was read.
 *
 * The kind is measured, never assumed: the pull request diff and diffstat
 * endpoints are documented to redirect to repository-level endpoints whose
 * answers are a paginated object and a raw diff respectively.
 */
export type PayloadKind = 'array' | 'object' | 'text' | 'scalar' | 'empty';

/** Where the entries of a body came from: the body itself, or the list it carries. */
export type PayloadEntriesFrom = 'body' | 'values';

/** What one response body looks like, recorded without keeping its content. */
export interface PayloadSummary {
  /** What the body was. */
  kind: PayloadKind;
  /**
   * The keys of the body: for a plain object, the top-level keys; for a
   * list, the union of the keys of the entries that were inspected — the
   * first five, not every one.
   */
  keys: string[];
  /** A short sample of the body's structure. */
  sample: string;
  /**
   * The top-level keys of the object that carried the list, when the body was
   * a paginated object. They tell a client that the list is one page of a
   * larger one.
   */
  envelopeKeys?: string[];
  /**
   * The numbers the envelope of a paginated body carries. They are kept
   * because the key names alone do not say how large the whole list is: the
   * body may carry one page of a larger list, and only the number that holds
   * the total says so.
   */
  envelopeNumbers?: Record<string, number>;
  /** Whether the envelope carries a link to the next page. */
  envelopeHasNext?: boolean;
  /**
   * How many entries the list holds; absent when the body held no list. For
   * a paginated body this is the number of entries the body carries, which
   * may be one page of a larger list.
   */
  entries?: number;
  /** Which list the entry count came from. */
  entriesFrom?: PayloadEntriesFrom;
  /**
   * The key set of each entry that was inspected, one list per entry. A union
   * of keys cannot show that one entry — a binary file, say — carries fewer
   * fields than the others; this can.
   */
  entryKeys?: string[][];
}

export interface RestProbeResult {
  ok: boolean;
  /** Null when no HTTP response was received. */
  status: number | null;
  elapsedMs: number;
  /** Length of the response body in characters; null when no body arrived. */
  chars: number | null;
  /** The content type the response carried, when it carried one. */
  contentType?: string;
  /** What the body was; null when no body was read. */
  kind: PayloadKind | null;
  /**
   * The keys of the body: for a plain object, the top-level keys; for a
   * list, the union of the keys of the entries that were inspected.
   */
  keys: string[];
  sample: string;
  /**
   * The top-level keys of the object that carried the list, when the body was
   * a paginated object. They tell a client that the list is one page of a
   * larger one.
   */
  envelopeKeys?: string[];
  /** The numbers the envelope of a paginated body carries, including the total when it has one. */
  envelopeNumbers?: Record<string, number>;
  /** Whether the envelope carries a link to the next page. */
  envelopeHasNext?: boolean;
  /**
   * How many entries the list held; absent when the body held no list. For a
   * paginated body this is the number of entries the body carries, which may
   * be one page of a larger list.
   */
  entries?: number;
  /** Which list the entry count came from. */
  entriesFrom?: PayloadEntriesFrom;
  /** The key set of each inspected entry. */
  entryKeys?: string[][];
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
