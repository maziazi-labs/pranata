import { describe, expect, it } from 'vitest';

import { clearanceTaskBody, isPranataTask, MAX_TASKS, TASK_PREFIX } from './tasks';

/**
 * The tasks of Bitbucket that carry what holds a pull request. What is
 * tested here is the text of a task and the way a task of this app is
 * recognised among the tasks a person keeps.
 */

describe('the task of a blocker', () => {
  it('carries the prefix of this app, so it is recognised among other tasks', () => {
    const body = clearanceTaskBody('The change of src/export/report.ts has no test beside it.');

    expect(body.startsWith(`${TASK_PREFIX} `)).toBe(true);
    expect(body).toContain('The change of src/export/report.ts has no test beside it.');
  });

  it('is a task of this app, and a task of a person is not', () => {
    expect(isPranataTask(clearanceTaskBody('A blocker.'))).toBe(true);
    expect(isPranataTask('Review the migration by Friday.')).toBe(false);
    expect(isPranataTask('pranata is a tool that reads pull requests.')).toBe(false);
  });

  it('keeps five tasks at most, because five is a list a person reads', () => {
    expect(MAX_TASKS).toBe(5);
  });
});
