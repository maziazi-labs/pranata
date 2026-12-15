/**
 * The native tasks of Bitbucket that carry what holds a pull request.
 *
 * A task is what a person works from: it is on the pull request itself, it
 * can be ticked off, and it is the list the reviewers of Bitbucket already
 * look at. The scorecard says everything; a task says **one** thing that has
 * to be done — the one thing that holds the pull request.
 *
 * Only the **deterministic** findings become tasks. A finding of the model is
 * advisory, and an advisory finding in the list of tasks would be read as
 * work that has to be done before the pull request may land.
 *
 * Every task of this app carries the same prefix, so a task that is not this
 * app's is never touched: a person may keep tasks of their own on the pull
 * request, and they are none of this app's business.
 */

/**
 * The prefix every task of this app carries.
 *
 * It is what makes a task recognisable: a task of this app is found by what
 * it says, and a task that does not carry the prefix is not touched.
 */
export const TASK_PREFIX = '[Pranata]';

/**
 * How many tasks are kept on a pull request at most.
 *
 * A pull request that holds more than five things to fix is a pull request
 * that is not ready to be reviewed, and a list of five is a list a person
 * reads. The findings beyond the fifth are still in the scorecard, which is
 * where the whole list is.
 */
export const MAX_TASKS = 5;

/**
 * Writes the text of the task of one blocker.
 *
 * The text is the sentence of the finding and the prefix of this app: a
 * person reads the sentence, and the prefix says who wrote the task.
 *
 * @param message the sentence of the finding
 * @returns the text of the task
 */
export function clearanceTaskBody(message: string): string {
  return `${TASK_PREFIX} ${message}`;
}

/**
 * Whether a task is one of this app's.
 *
 * @param body the text of the task
 * @returns whether the task was written by this app
 */
export function isPranataTask(body: string): boolean {
  return body.startsWith(TASK_PREFIX);
}
