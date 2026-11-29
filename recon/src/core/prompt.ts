import { isRecord } from './guards';
import type { LlmModelInfo } from './types';

/** Settings for the single `chat()` call the LLM probe makes. */
export const DEFAULT_PROMPT_CHARS = 7_000;
export const MIN_PROMPT_CHARS = 500;
export const MAX_PROMPT_CHARS = 20_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 200;
export const MAX_OUTPUT_TOKENS = 1_000;

/** The Haiku model the Forge LLMs models page lists; used only when `list()` cannot be read. */
export const FALLBACK_MODEL = 'claude-haiku-4-5-20251001';

export const SYSTEM_PROMPT = [
  'You are reviewing a pull request against its ticket.',
  'Answer with one JSON object and nothing else, with exactly these keys:',
  '{"coversTicket": boolean, "mixedIntent": boolean, "note": string}.',
].join(' ');

/** Keeps a requested size inside the range the probe is willing to pay for. */
export function clampPromptChars(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_PROMPT_CHARS;
  return Math.min(Math.max(Math.trunc(parsed), MIN_PROMPT_CHARS), MAX_PROMPT_CHARS);
}

export function clampMaxOutputTokens(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_OUTPUT_TOKENS;
  return Math.min(Math.max(Math.trunc(parsed), 1), MAX_OUTPUT_TOKENS);
}

const FILE_PATHS = [
  'src/billing/invoice.ts',
  'src/billing/currency.ts',
  'src/export/report.ts',
  'src/export/timezone.ts',
  'src/api/handlers.ts',
  'src/core/filter.ts',
] as const;

const LINES_PER_FILE = 12;

const LINE_TEMPLATES = [
  (n: number) => `+  const result${n} = applyRate(amount${n}, rate${n % 7});`,
  (n: number) => `-  const result${n} = applyRate(amount${n}, rate${n % 5});`,
  (n: number) => `+  if (amount${n} < threshold) { return convert(amount${n}, currency${n % 3}); }`,
  (n: number) => `-  return convert(amount${n}, currency${(n + 1) % 3});`,
  (n: number) => `+  export const handler${n} = (event${n}: Event${n}) => dispatch(event${n});`,
  (n: number) => `-  log.debug('processing', { id: ${n} });`,
] as const;

function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) {
    throw new Error('unreachable: the list is not empty');
  }
  return item;
}

/**
 * A fake ticket plus a fake unified diff of about `targetChars` characters
 * (at least that many, and never more than one line past it). It contains no
 * real repository content, is identical for a given size on every run, and
 * stops on a line boundary so the request is well formed. The size is a
 * starting point only: the probe reports the token count the platform
 * measured, and the runbook says how to adjust from there.
 */
export function buildAuditPrompt(targetChars: number): { system: string; user: string } {
  const lines: string[] = [
    'Ticket PROJ-1: Export the invoice in the customer currency.',
    'Acceptance criteria:',
    '- The export respects the user timezone.',
    '- Currency conversion stays in the service layer.',
    '',
    'Diff:',
  ];
  let length = lines.reduce((sum, line) => sum + line.length + 1, 0);
  let lineCount = 0;
  while (length < targetChars) {
    const newLine =
      lineCount % LINES_PER_FILE === 0
        ? `--- a/${pick(FILE_PATHS, Math.floor(lineCount / LINES_PER_FILE))}`
        : pick(LINE_TEMPLATES, lineCount)(lineCount + 1);
    lines.push(newLine);
    length += newLine.length + 1;
    lineCount += 1;
  }
  return { system: SYSTEM_PROMPT, user: lines.join('\n') };
}

/** Picks the model to call: the requested one when it is active, otherwise the first active Haiku. */
export function selectModel(
  models: readonly LlmModelInfo[],
  requested: unknown,
): string | undefined {
  const requestedId = typeof requested === 'string' ? requested.trim() : '';
  if (requestedId !== '') {
    return models.find((entry) => entry.model === requestedId && entry.status === 'active')?.model;
  }
  return models.find((entry) => entry.status === 'active' && entry.class === 'haiku')?.model;
}

/** Reads `list()` output into declared types; a malformed entry is dropped rather than guessed at. */
export function parseModelList(value: unknown): LlmModelInfo[] {
  const entries = isRecord(value) && Array.isArray(value.models) ? value.models : [];
  const models: LlmModelInfo[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const { model, status, class: modelClass, pricing } = entry;
    if (typeof model !== 'string' || typeof status !== 'string' || typeof modelClass !== 'string') {
      continue;
    }
    if (!isRecord(pricing)) continue;
    const { inputCreditsPerMillionTokens, outputCreditsPerMillionTokens } = pricing;
    if (
      typeof inputCreditsPerMillionTokens !== 'number' ||
      typeof outputCreditsPerMillionTokens !== 'number'
    ) {
      continue;
    }
    models.push({
      model,
      status,
      class: modelClass,
      pricing: { inputCreditsPerMillionTokens, outputCreditsPerMillionTokens },
    });
  }
  return models;
}
