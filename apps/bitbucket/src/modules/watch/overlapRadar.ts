/**
 * The overlap rebase radar of the Watch module.
 *
 * When a pull request lands, every open pull request that changes one of the
 * **same files** may have to be rebased. The detection of those collisions is
 * deterministic and lives in `overlap.ts`; this file is what the Watch module
 * does with a collision:
 *
 * - it moves the state of the colliding pull request to "behind `main`", so
 *   that the panel and the merge gate say so;
 * - it tells the author of that pull request, in a comment on it; and
 * - it asks the cheap model for one sentence of advice about the overlap.
 *
 * Three rules shape the run:
 *
 * - **The model is asked once.** One call covers every collision: a call
 *   costs a credit, and a pull request that lands over ten open pull
 *   requests must not cost ten calls.
 * - **The model is not believed.** Its answer is data: every file it names
 *   must be a file the two pull requests really share, and every pull
 *   request it names must be one that really collided. An answer that names
 *   anything else is refused whole — a half-grounded answer is worse than no
 *   answer, because half of it is still read.
 * - **Nothing here throws.** A state that could not be moved, a comment that
 *   could not be posted and a model that could not be reached are reported,
 *   and the rest of the run goes on.
 */

import { upsertPullRequestComment } from '../../api/bitbucket';
import { repositoryRefOf } from '../../api/repositoryRef';
import { normalizePath } from '../../../../../src/core/pathOrder';
import {
  markOutdatedWithMain,
  readOverlapClaim,
  readOverlapComment,
  releaseOverlapClaim,
  takeOverlapClaim,
  writeOverlapComment,
} from '../../../../../src/data/kvsStore';
import type {
  OverlapClaimOutcome,
  OverlapCommentRead,
  WriteScope,
} from '../../../../../src/data/kvsStore';
import { runTool } from '../../../../../src/llm/client';
import type { BuiltPrompt } from '../../../../../src/llm/prompts';
import { OVERLAP_SUMMARY_TOOL } from '../../../../../src/llm/schemas';
import type { ParseResult } from '../../../../../src/llm/schemas';
import type { WatchState } from '../../../../../src/core/types';
import { findOverlaps } from './overlap';
import type { MergedPullRequest, OverlapCollision } from './overlap';

export type { OverlapCollision };

/**
 * The advice the model gave for one colliding pull request.
 */
export interface OverlapAdvice {
  /** The open pull request the advice is about. */
  prId: number;
  /** The files the two pull requests share. */
  files: string[];
  /** What to do about it, in one sentence. */
  advice: string;
}

/**
 * What the radar did, and what it could not do.
 */
export interface OverlapRadarResult {
  /** The open pull requests that overlap with the one that landed. */
  collisions: OverlapCollision[];
  /**
   * Whether the radar could compare every open pull request.
   *
   * `not-compared` means the radar may have missed a collision — the index
   * of the open pull requests could not be read whole, or the file list of
   * one of them is not there. The state is named, and not left to a flag: a
   * caller that reads an empty list of collisions has to be able to tell
   * "nothing overlapped" from "nothing could be compared".
   */
  state: WatchState;
  /**
   * What could not be done, in one sentence per gap.
   *
   * The gaps are: the collisions that could not be looked at whole, the
   * states that could not be moved, the comments that could not be posted
   * and the answer that could not be used. `null` when nothing was missing.
   */
  reason: string | null;
  /** How many pull requests were moved to "behind `main`". */
  transitioned: number;
  /** How many authors were told. */
  notified: number;
  /** One sentence on the overlap, when the model gave one. */
  summary: string | null;
  /** Whether the summary is known. */
  summaryKnown: boolean;
  /** The advice, one entry per pull request the model spoke about. */
  advice: OverlapAdvice[];
}

/**
 * The class of model that writes the advice.
 *
 * The advice is a short judgement about a short list of files, so the cheap
 * class answers it — the same class the audit and the bug ranking use.
 */
const OVERLAP_TIER = 'haiku' as const;

/**
 * The advice the model submitted, as it was read out of the tool call.
 */
interface OverlapSummary {
  /** One entry per colliding pull request the model spoke about. */
  overlaps: { otherPrId: number; sharedFiles: string[]; advice: string }[];
  /** One sentence on the overlap. */
  summary: string;
}

/**
 * The comment the radar leaves on a colliding pull request.
 *
 * The comment follows the shape the Lead's comments follow: a bold first
 * line, and then the sentence. It says what happened, which files it is
 * about, and what the reader should do — and it never says that anything is
 * broken or that the author did something wrong: an overlap is a fact about
 * two pull requests, not a fault.
 *
 * @param merged the pull request that landed
 * @param collision the open pull request that overlaps with it
 * @param advice the sentence the model gave, when it gave one
 * @returns the text of the comment
 */
export function overlapCommentBody(
  merged: MergedPullRequest,
  collision: { prId: number; files: string[] },
  advice: string | null,
): string {
  const files = collision.files.map((file) => `\`${file}\``).join(', ');
  const lines = [
    '**`main` moved under this pull request.**',
    `Pull request #${merged.prId} changed the same files: ${files}.`,
    'This pull request is behind `main` — rebase before you continue. Not blocking.',
  ];
  if (advice !== null && advice.length > 0) {
    lines.push(advice);
  }
  return lines.join('\n');
}

/**
 * Reads the answer the model submitted.
 *
 * The model's answer is untrusted text (R11): every field is checked, and a
 * field of the wrong shape refuses the whole answer rather than being
 * repaired into something plausible. The grounding is checked here rather
 * than afterwards, because a partly grounded answer is not an answer that
 * can be thinned out — a sentence that names a file the two pull requests do
 * not share is about something else, and the sentence next to it may be too.
 *
 * An empty text is refused in the same way: the prompt asks for a sentence
 * that says something, and a blank one is a field the model left empty to
 * look certain (R12).
 *
 * @param value the arguments of the tool call
 * @param collisions the collisions the answer may speak about
 * @returns the advice, or the reason the answer could not be read
 */
function parseOverlapSummary(
  value: unknown,
  collisions: readonly OverlapCollision[],
): ParseResult<OverlapSummary> {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: 'not_an_overlap_summary',
      detail: 'the model did not submit an overlap summary at all',
    };
  }

  const summary = readText(value['summary']);
  if (summary === null) {
    return {
      ok: false,
      code: 'summary_missing',
      detail: 'the model did not summarise the overlap',
    };
  }

  const raw = value['overlaps'];
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      code: 'overlaps_missing',
      detail: 'the model did not submit any overlap',
    };
  }

  const overlaps: OverlapSummary['overlaps'] = [];
  const seen = new Set<number>();
  for (const entry of raw) {
    if (!isRecord(entry)) {
      return {
        ok: false,
        code: 'overlap_unreadable',
        detail: 'the model submitted something this version cannot read in the overlap',
      };
    }
    const otherPrId = entry['otherPrId'];
    if (typeof otherPrId !== 'number' || !Number.isSafeInteger(otherPrId)) {
      return {
        ok: false,
        code: 'overlap_unreadable',
        detail: 'the model submitted an overlap without a pull request',
      };
    }
    const collision = collisions.find((candidate) => candidate.prId === otherPrId);
    if (collision === undefined) {
      return {
        ok: false,
        code: 'overlap_not_colliding',
        detail: 'the model spoke about a pull request that did not collide',
      };
    }
    if (seen.has(otherPrId)) {
      return {
        ok: false,
        code: 'overlap_repeated',
        detail: 'the model spoke about the same pull request twice',
      };
    }
    seen.add(otherPrId);

    const sharedFiles = readSharedFiles(entry['sharedFiles'], collision);
    if (sharedFiles === null) {
      return {
        ok: false,
        code: 'overlap_file_not_shared',
        detail: 'the model named a file the two pull requests do not share',
      };
    }
    const advice = readText(entry['advice']);
    if (advice === null) {
      return {
        ok: false,
        code: 'overlap_advice_missing',
        detail: 'the model submitted an overlap without a sentence of advice',
      };
    }

    overlaps.push({ otherPrId, sharedFiles, advice });
  }

  return { ok: true, value: { overlaps, summary } };
}

/**
 * Reads the files an overlap names, when they are all shared files.
 *
 * The files are compared in the spelling the rest of the codebase compares
 * by, so that `./src/a.ts` and `src/a.ts` are one file. A list with no file
 * in it is refused: an overlap with no file behind it is not something the
 * author can act on (R12).
 *
 * @param value the list the model submitted
 * @param collision the collision the list is about
 * @returns the files, or `null` when the list cannot be read
 */
function readSharedFiles(value: unknown, collision: OverlapCollision): string[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const shared = new Set(collision.files.map((file) => normalizePath(file)));
  const files: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') return null;
    if (!shared.has(normalizePath(entry))) return null;
    files.push(entry);
  }
  return files;
}

/**
 * Builds the prompt of the overlap advice.
 *
 * The prompt carries the pull request that landed, every pull request that
 * collides with it and the files they share — and nothing else. The files
 * are the **grounding set** of the answer, so they travel with it: the
 * answer is checked against the files the prompt carried, and a file that
 * was never in the prompt cannot be spoken about.
 *
 * @param merged the pull request that landed
 * @param collisions the pull requests that collide with it
 * @returns the prompt, as the client sends it
 */
export function buildOverlapPrompt(
  merged: MergedPullRequest,
  collisions: readonly OverlapCollision[],
): BuiltPrompt {
  const system = [
    'You are the overlap radar of a code review.',
    'You are given a pull request that landed and the open pull requests that change the same files as it.',
    'Give each of those open pull requests one sentence of advice about what to do about the overlap.',
    'Only speak about the files you are given; never name a file that is not in the list.',
    'Answer with the submit_overlap_summary tool, and with nothing else.',
  ].join('\n');

  const lines = [`The pull request that landed: #${merged.prId}.`];
  lines.push('The open pull requests that change the same files as it:');
  for (const collision of collisions) {
    lines.push(`- #${collision.prId} shares ${collision.files.join(', ')} with it.`);
  }

  return {
    system,
    user: lines.join('\n'),
    // There is no ticket and no page in this question, so the shared files
    // are the only thing the answer may be about — and they are the only
    // thing the prompt held.
    allowed: { criteria: [], documents: sharedFilesOf(collisions) },
  };
}

/**
 * The files every collision shares, each of them once.
 *
 * @param collisions the collisions
 * @returns the shared files
 */
function sharedFilesOf(collisions: readonly OverlapCollision[]): string[] {
  const files: string[] = [];
  for (const collision of collisions) {
    for (const file of collision.files) {
      if (!files.includes(file)) files.push(file);
    }
  }
  return files;
}

/**
 * Runs the overlap rebase radar.
 *
 * The run never throws: a run that falls over is a run that could not tell
 * anybody anything, and the caller is told so instead.
 *
 * @param merged the pull request that landed
 * @param scope the scope the write is made under
 * @param now the moment the pull requests are found to be behind `main`
 * @returns what the radar did, and what it could not do
 */
export async function runOverlapRadar(
  merged: MergedPullRequest,
  scope: WriteScope,
  now: number = Date.now(),
): Promise<OverlapRadarResult> {
  const gaps: string[] = [];

  let found: Awaited<ReturnType<typeof findOverlaps>>;
  try {
    found = await findOverlaps(merged);
  } catch (error) {
    return {
      collisions: [],
      state: 'not-compared',
      reason: `the open pull requests could not be looked at (${messageOf(error)})`,
      transitioned: 0,
      notified: 0,
      summary: null,
      summaryKnown: false,
      advice: [],
    };
  }
  if (found.reason !== null) {
    gaps.push(found.reason);
  }

  if (found.collisions.length === 0) {
    // Nothing collided, so nothing is written, nobody is told and no credit
    // is spent.
    return {
      collisions: found.collisions,
      state: found.state,
      reason: gaps.length === 0 ? null : gaps.join('; '),
      transitioned: 0,
      notified: 0,
      summary: null,
      summaryKnown: false,
      advice: [],
    };
  }

  // The model is asked once, for every collision at once. The answer comes
  // before the comments, because the comment carries its sentence.
  const answer = await askTheModel(merged, found.collisions);
  if (answer.kind === 'unknown') {
    gaps.push(answer.reason);
  }
  // An answer that was refused leaves no advice and no summary: the run says
  // so rather than pretending that nothing was wrong.
  const summary = answer.kind === 'answered' ? answer.value : null;

  const outcomes = await Promise.all(
    found.collisions.map(async (collision) => {
      const repoUuid = repoUuidOf(collision.prKey);
      if (repoUuid === null) {
        return {
          collision,
          moved: { kind: 'unreadable' as const, reason: 'the pull request could not be read' },
          posted: { ok: false as const, reason: 'the pull request could not be read' },
        };
      }
      // The state move and the comment of one collision do not depend on
      // each other, so they go out together.
      const [moved, posted] = await Promise.all([
        moveState(scope, repoUuid, collision.prId, now),
        writeComment(
          scope,
          repoUuid,
          collision.prId,
          merged,
          collision,
          adviceOf(summary, collision.prId),
        ),
      ]);
      return { collision, moved, posted };
    }),
  );

  let transitioned = 0;
  let notified = 0;
  for (const outcome of outcomes) {
    if (outcome.moved.kind === 'written') {
      transitioned += 1;
    } else if (outcome.moved.kind === 'missing') {
      gaps.push(`the state of pull request #${outcome.collision.prId} could not be moved — nothing is stored for it`);
    } else if (outcome.moved.kind === 'unreadable') {
      gaps.push(`the state of pull request #${outcome.collision.prId} could not be moved (${outcome.moved.reason})`);
    }
    if (outcome.posted.ok) {
      // A run that found the same words already on the pull request wrote
      // nothing, and does not count as telling anybody. A run that left the
      // comment to the run that holds the claim on it told nobody either. The
      // alternative — a counter that moves on every push — is the number the
      // rubric is asking about, and it has to be the number of notifications.
      if (outcome.posted.wrote === 'posted' || outcome.posted.wrote === 'updated') {
        notified += 1;
      }
      // The comment was written and something about remembering it was not:
      // the run says so, because every one of those costs the next run either
      // a second comment or a repeated update.
      if (outcome.posted.note !== null) {
        gaps.push(outcome.posted.note);
      }
    } else {
      gaps.push(`the comment on pull request #${outcome.collision.prId} could not be posted (${outcome.posted.reason})`);
    }
  }

  const advice: OverlapAdvice[] = [];
  for (const collision of found.collisions) {
    const sentence = adviceOf(summary, collision.prId);
    if (sentence === null) continue;
    advice.push({ prId: collision.prId, files: collision.files, advice: sentence });
  }

  return {
    collisions: found.collisions,
    state: found.state,
    reason: gaps.length === 0 ? null : gaps.join('; '),
    transitioned,
    notified,
    summary: summary === null ? null : summary.summary,
    summaryKnown: summary !== null,
    advice,
  };
}

/**
 * What the model answered about the overlap.
 *
 * The two states are kept apart: an answer that was refused is not an answer
 * that was never asked for, and the caller says which one it was.
 */
type OverlapAnswer =
  | { kind: 'answered'; value: OverlapSummary }
  | { kind: 'unknown'; reason: string };

/**
 * Asks the model for one sentence of advice about every collision.
 *
 * The call is made once, for all the collisions at once, and it never
 * throws: a model that cannot be reached leaves the answer `unknown`, and the
 * comments go out without an advice sentence rather than not at all.
 *
 * @param merged the pull request that landed
 * @param collisions the pull requests that collide with it
 * @returns the answer, or the reason there is none
 */
async function askTheModel(
  merged: MergedPullRequest,
  collisions: readonly OverlapCollision[],
): Promise<OverlapAnswer> {
  try {
    const outcome = await runTool<OverlapSummary>({
      tool: OVERLAP_SUMMARY_TOOL,
      prompt: buildOverlapPrompt(merged, collisions),
      tier: OVERLAP_TIER,
      parse: (value) => parseOverlapSummary(value, collisions),
    });
    if (outcome.kind === 'answered') {
      return { kind: 'answered', value: outcome.value };
    }
    return { kind: 'unknown', reason: unknownReason(outcome.code, outcome.detail?.refusalCode) };
  } catch {
    // The model could not be reached, or the answer could not be read. The
    // comments go out without an advice sentence rather than not at all.
    return {
      kind: 'unknown',
      reason: 'the model could not be reached, so no advice was given',
    };
  }
}

/**
 * The reason an answer is not there.
 *
 * An answer that was refused and an answer that was never reached are two
 * different things, and the caller is told which one it was: an answer that
 * named something that is not shared is the model's own fault, and an answer
 * that never arrived is not.
 *
 * @param code the failure the reasoning layer ended in
 * @param refusalCode the code the parser refused the answer with, when it refused it
 * @returns the sentence
 */
function unknownReason(code: string, refusalCode: string | undefined): string {
  if (refusalCode === 'overlap_file_not_shared' || refusalCode === 'overlap_not_colliding') {
    return 'the model named something that is not shared, so no advice was given';
  }
  return `the model could not be reached (${code}), so no advice was given`;
}

/**
 * The sentence the model gave for one pull request.
 *
 * @param summary the answer, when there is one
 * @param prId the pull request
 * @returns the sentence, or `null` when the model said nothing about it
 */
function adviceOf(summary: OverlapSummary | null, prId: number): string | null {
  if (summary === null) return null;
  const entry = summary.overlaps.find((overlap) => overlap.otherPrId === prId);
  return entry === undefined ? null : entry.advice;
}

/**
 * Moves the state of a pull request to "behind `main`".
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param now the moment the pull request was found to be behind `main`
 * @returns what the write did
 */
async function moveState(
  scope: WriteScope,
  repoUuid: string,
  prId: number,
  now: number,
): Promise<
  | { kind: 'written' }
  | { kind: 'unchanged' }
  | { kind: 'missing' }
  | { kind: 'unreadable'; reason: string }
> {
  try {
    return await markOutdatedWithMain(scope, repoUuid, prId, now);
  } catch (error) {
    return { kind: 'unreadable', reason: messageOf(error) };
  }
}

/**
 * What writing the comment of one collision came to.
 *
 * `note` is the part the caller has to say out loud: the comment was written
 * and something about remembering it was not, or the comment was left to the
 * run that holds the claim on it. It is never silent, because every one of
 * those cases costs the next run a write it should not have to make — a second
 * comment when this one was posted, a repeated update when it was updated.
 */
type CommentWrite =
  | { ok: true; wrote: 'posted' | 'updated' | 'unchanged' | 'held'; note: string | null }
  | { ok: false; reason: string };

/**
 * Tells the author of a pull request that `main` moved under it — once.
 *
 * A pull request holds **one** comment from this module. The run reads the
 * comment it posted before, from the pull request's own prefix in the store:
 *
 * - the text is the same as last time — nothing is written at all, so a push
 *   that changed nothing does not touch the pull request;
 * - the text changed, or there is a comment to update — the same comment is
 *   updated in place, so the pull request never accumulates a second one;
 * - nothing is remembered — a comment is posted, and nothing is said.
 * - the record cannot be read, or a store cannot be reached — a comment is
 *   posted, and the run **says** which of the two it was: a run that cannot
 *   tell whether it is about to post a second comment is not a run that may
 *   stay quiet about it.
 *
 * The read and the post are two steps, and two runs for the same pull request
 * can walk between them. The comment is therefore **claimed** before it is
 * written: the run that takes the claim writes, and the run that does not
 * leaves the comment to the run that holds the claim and says so.
 *
 * One limit is worth knowing, because it is not a defect this module can fix
 * on its own:
 *
 * - **The comparison is against what was stored, not against what is on the
 *   pull request.** A person who edits the comment on Bitbucket leaves the
 *   stored body unchanged, so the next run still sees "the same text" and
 *   writes nothing — the edit survives rather than being reverted. Reading
 *   the comment back would cost a request on every run and would undo
 *   deliberate edits, so this module does not.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param merged the pull request that landed
 * @param collision the collision the comment is about
 * @param advice the sentence the model gave, when it gave one
 * @returns what was written, the part that has to be said out loud, and the reason nothing was
 */
async function writeComment(
  scope: WriteScope,
  repoUuid: string,
  prId: number,
  merged: MergedPullRequest,
  collision: { prId: number; files: string[] },
  advice: string | null,
): Promise<CommentWrite> {
  try {
    const body = overlapCommentBody(merged, collision, advice);
    const remembered = await readOverlapComment(repoUuid, prId);

    if (remembered.kind === 'found' && remembered.record.body === body) {
      // The same words as the comment already on the pull request: nothing is
      // written, and the run says so rather than counting a notification.
      return { ok: true, wrote: 'unchanged', note: null };
    }

    // The claim on the comment. The read above and the post below are two
    // steps, and two runs for the same pull request can walk between them:
    // the platform delivers a merge event twice, say. The claim is what makes
    // the comment of a pull request a single comment — the run that takes it
    // writes, and the run that does not leaves the comment to it and says so.
    //
    // The claim is taken against the **wall clock**, not against the moment
    // of the merge event: a run that fell over must not keep the pull request
    // from ever being told again, and an event that is redelivered hours
    // later finds the claim of the dead run as cold as it is.
    const claim = await takeOverlapClaim(scope, repoUuid, prId);
    if (claim.kind === 'held') {
      return {
        ok: true,
        wrote: 'held',
        note:
          claim.by === 'takeover'
            ? `the comment on pull request #${prId} was left to the run that is taking the claim over`
            : `the comment on pull request #${prId} was left to the run that holds the claim on it`,
      };
    }
    try {
      return await writeCommentUnderClaim(repoUuid, prId, body, remembered, claim, merged);
    } finally {
      if (claim.kind === 'taken') {
        // The claim is given back, so the next run of this pull request can
        // take it. A claim that cannot be given back goes cold on its own.
        await releaseQuietly(scope, repoUuid, prId, claim.id);
      }
    }
  } catch (error) {
    return { ok: false, reason: messageOf(error) };
  }
}

/**
 * Write the comment of one collision while holding the claim on it.
 *
 * The claim is held for the whole of this function: the record is read again
 * under it, the claim is checked again under it, and only then does the
 * comment go out. A run that lost its claim to a takeover writes nothing.
 *
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param body the text of the comment
 * @param remembered the record of the comment, as it was read before the claim
 * @param claim what taking the claim came to
 * @param merged the pull request that landed, with the address of its repository
 * @returns what was written, and the part that has to be said out loud
 */
async function writeCommentUnderClaim(
  repoUuid: string,
  prId: number,
  body: string,
  remembered: OverlapCommentRead,
  claim: OverlapClaimOutcome,
  merged: MergedPullRequest,
): Promise<CommentWrite> {
  // Under the claim, the record is read again: the run that holds the claim
  // may have written the very same words in the meantime, and a comment that
  // is already there is not written twice.
  const current = claim.kind === 'taken' ? await readOverlapComment(repoUuid, prId) : remembered;
  if (current.kind === 'found' && current.record.body === body) {
    return { ok: true, wrote: 'unchanged', note: null };
  }
  if (claim.kind === 'taken') {
    // The claim is read once more before the comment goes out: a run whose
    // claim was taken over must not write a second comment.
    const held = await readOverlapClaim(repoUuid, prId);
    if (held.kind !== 'found' || held.record.id !== claim.id) {
      return {
        ok: true,
        wrote: 'held',
        note: `the comment on pull request #${prId} was left to the run that holds the claim on it`,
      };
    }
  }

  // The record that could not be read is the reason a second comment may
  // appear, and it is said — with the record's own reason, not a generic
  // one, so the log names what actually failed.
  const unread = current.kind === 'unreadable' || current.kind === 'unavailable';
  const existingId = current.kind === 'found' ? current.record.commentId : null;
  const written = await upsertPullRequestComment(
    repositoryRefOf(repoUuid, merged),
    prId,
    body,
    existingId,
  );
  if (!written.ok) {
    return { ok: false, reason: written.failure.code };
  }

  const wrote = existingId === null ? 'posted' : 'updated';
  // A claim that could not be taken is said as well: the comment may go out
  // twice, and the run that wrote it is the one that has to say so.
  const unclaimed =
    claim.kind === 'unavailable'
      ? ', and the claim on it could not be taken, so another run may write to the pull request as well'
      : '';
  // The id to remember is the one the platform answered with. When it
  // answered with none, an **update** still has the id it just updated: the
  // comment is there, it is the one this module owns, and saying a second
  // one may appear would name a cost the code cannot incur.
  const keepId = written.value ?? existingId;
  if (keepId === null) {
    // A comment that was posted and whose id could not be read is a comment
    // the next run cannot update: it says so, because that is a second one.
    return {
      ok: true,
      wrote,
      note: `the comment on pull request #${prId} was ${wrote} and its id could not be read, so the next run may post a second one${unclaimed}`,
    };
  }

  // Why this run posted instead of updating, when it was forced into that:
  // a record that could not be read is the reason a second comment may now
  // exist, and the record's own reason is what the run names.
  const why = unread ? ` rather than updated (${current.reason})` : '';
  try {
    await writeOverlapComment(repoUuid, prId, { commentId: keepId, body });
  } catch {
    // A record that could not be written costs the next run the ability to
    // recognise this comment: for a post that is a second comment, for an
    // update a repeated one.
    const cost =
      wrote === 'posted'
        ? 'so the next run may post a second one'
        : 'so the next run will repeat this update';
    return {
      ok: true,
      wrote,
      note: `the comment on pull request #${prId} was ${wrote}${why}, and the record of it could not be written, ${cost}${unclaimed}`,
    };
  }

  return {
    ok: true,
    wrote,
    note:
      unread || claim.kind === 'unavailable'
        ? `the comment on pull request #${prId} was ${wrote}${why}${unclaimed}`
        : null,
  };
}

/**
 * Give the claim on the comment of a pull request back, without falling over.
 *
 * A claim that cannot be given back is not worth the run: it goes cold on its
 * own, and the next run takes it over. The run that is finishing must not
 * turn a comment that was written into a comment that could not be posted.
 *
 * @param scope the scope the write is made under
 * @param repoUuid the repository the pull request lives in
 * @param prId the pull request's number
 * @param claimId the id of the claim this run holds
 */
async function releaseQuietly(
  scope: WriteScope,
  repoUuid: string,
  prId: number,
  claimId: string,
): Promise<void> {
  try {
    await releaseOverlapClaim(scope, repoUuid, prId, claimId);
  } catch {
    // The claim stays where it is, and it goes cold on its own.
  }
}

/**
 * The repository a collision lives in.
 *
 * The key of a pull request is `{repoUuid}:{prId}`, and the uuid of a
 * repository holds no colon of its own, so the repository is everything
 * before the last colon.
 *
 * @param prKey the key of the pull request
 * @returns the repository, or `null` when the key does not hold one
 */
function repoUuidOf(prKey: string): string | null {
  const at = prKey.lastIndexOf(':');
  if (at <= 0) return null;
  return prKey.slice(0, at);
}

/**
 * Whether a value is an object that can be read field by field.
 *
 * @param value the value to read
 * @returns whether it is an object
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads a text that has to be there.
 *
 * @param value the value to read
 * @returns the text, or `null` when there is none to read
 */
function readText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * The message of a failure, for a result that carries a reason.
 *
 * @param error what was thrown
 * @returns the message
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
