/**
 * Types shared by the recon probes. This directory imports nothing from @forge/*,
 * so everything here runs under vitest without a tunnel or a dev site.
 */

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelPricing {
  inputCreditsPerMillionTokens: number;
  outputCreditsPerMillionTokens: number;
}

export interface CreditTotals {
  inputCredits: number;
  outputCredits: number;
  totalCredits: number;
}

/** An error reduced to plain data, so it survives the trip back to the page. */
export interface ProbeError {
  name: string;
  message: string;
  /** Raw response body, when the platform attached one to the error. */
  responseText?: string;
}

export interface LlmModelInfo {
  model: string;
  status: string;
  class: string;
  pricing: ModelPricing;
}

export interface ProbeRequest {
  promptChars: number;
  maxOutputTokens: number;
}

export type ModelListOutcome = { ok: true; models: LlmModelInfo[] } | { ok: false; error: ProbeError };

/** A null field means the platform did not report it. It is never filled with an estimate. */
export type ChatOutcome =
  | {
      ok: true;
      model: string;
      usage: TokenUsage | null;
      pricing: ModelPricing | null;
      credits: CreditTotals | null;
      derivedUsd: number | null;
      finishReason: string | null;
      elapsedMs: number;
      outputText: string;
    }
  | {
      ok: false;
      model: string;
      elapsedMs: number;
      error: ProbeError;
    };

export interface LlmProbeResult {
  /** True only when chat() returned. */
  ok: boolean;
  list: ModelListOutcome;
  /** Absent when chat() was not attempted. */
  chat?: ChatOutcome;
  requested: ProbeRequest;
  /** Why chat() was not attempted, when no model could be chosen. */
  error?: ProbeError;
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
  error?: ProbeError;
}

export interface CrossProductResult {
  jira: RestProbeResult;
  confluence: RestProbeResult;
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
