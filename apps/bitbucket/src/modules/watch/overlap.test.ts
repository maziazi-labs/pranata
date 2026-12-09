import { beforeEach, describe, expect, it, vi } from 'vitest';

import { findOverlaps } from './overlap';
import { readOpenPrIndex, readPrFiles } from '../../../../../src/data/kvsStore';
import type { PrFilesRead } from '../../../../../src/data/kvsStore';

vi.mock('../../../../../src/data/kvsStore', () => ({
  readOpenPrIndex: vi.fn(),
  readPrFiles: vi.fn(),
}));

/** The pull request that landed. */
const merged = {
  repoUuid: 'repo-uuid-1',
  prId: 7,
  files: ['src/gate.ts', 'src/api/jira.ts'],
};

/**
 * The file list of one open pull request.
 *
 * @param files the files it changed
 * @returns the answer of the store
 */
function found(files: string[]): PrFilesRead {
  return { kind: 'found', files };
}

beforeEach(() => {
  vi.mocked(readOpenPrIndex).mockReset();
  vi.mocked(readPrFiles).mockReset();
  vi.mocked(readOpenPrIndex).mockResolvedValue({ entries: [], complete: true });
  vi.mocked(readPrFiles).mockResolvedValue(found([]));
});

describe('the overlap radar', () => {
  it('finds the open pull request that changed the same file', async () => {
    vi.mocked(readOpenPrIndex).mockResolvedValue({
      entries: [{ repoUuid: 'repo-uuid-1', prId: 9, updatedAt: '2026-12-01T10:00:00.000Z' }],
      complete: true,
    });
    vi.mocked(readPrFiles).mockResolvedValue(found(['src/gate.ts', 'src/core/types.ts']));

    const result = await findOverlaps(merged);

    expect(result.collisions).toEqual([
      { prKey: 'repo-uuid-1:9', prId: 9, files: ['src/gate.ts'] },
    ]);
    expect(result.state).toBe('compared');
    expect(result.reason).toBeNull();
  });

  it('says that there is no collision when the open pull request changed other files', async () => {
    vi.mocked(readOpenPrIndex).mockResolvedValue({
      entries: [{ repoUuid: 'repo-uuid-1', prId: 9, updatedAt: '2026-12-01T10:00:00.000Z' }],
      complete: true,
    });
    vi.mocked(readPrFiles).mockResolvedValue(found(['src/core/types.ts']));

    const result = await findOverlaps(merged);

    expect(result.collisions).toEqual([]);
    expect(result.state).toBe('compared');
  });

  it('leaves out the pull request that landed', async () => {
    vi.mocked(readOpenPrIndex).mockResolvedValue({
      entries: [{ repoUuid: 'repo-uuid-1', prId: 7, updatedAt: '2026-12-01T10:00:00.000Z' }],
      complete: true,
    });

    const result = await findOverlaps(merged);

    expect(result.collisions).toEqual([]);
    expect(readPrFiles).not.toHaveBeenCalled();
  });

  it('leaves out the pull requests of another repository', async () => {
    vi.mocked(readOpenPrIndex).mockResolvedValue({
      entries: [{ repoUuid: 'repo-uuid-2', prId: 9, updatedAt: '2026-12-01T10:00:00.000Z' }],
      complete: true,
    });

    const result = await findOverlaps(merged);

    expect(result.collisions).toEqual([]);
    expect(readPrFiles).not.toHaveBeenCalled();
  });

  it('says that the check was not whole when the index could not be read', async () => {
    vi.mocked(readOpenPrIndex).mockResolvedValue({ entries: [], complete: false });

    const result = await findOverlaps(merged);

    expect(result.state).toBe('not-compared');
    expect(result.reason).toContain('open pull requests could not be read whole');
  });

  it('says that the check was not whole when a file list is not there', async () => {
    // A pull request that was never checked has no cached file list, and
    // "no list" is not "no overlap".
    vi.mocked(readOpenPrIndex).mockResolvedValue({
      entries: [{ repoUuid: 'repo-uuid-1', prId: 9, updatedAt: '2026-12-01T10:00:00.000Z' }],
      complete: true,
    });
    vi.mocked(readPrFiles).mockResolvedValue({ kind: 'missing' });

    const result = await findOverlaps(merged);

    expect(result.collisions).toEqual([]);
    expect(result.state).toBe('not-compared');
    expect(result.reason).toContain('file list');
  });

  it('looks at every open pull request of the repository', async () => {
    vi.mocked(readOpenPrIndex).mockResolvedValue({
      entries: [
        { repoUuid: 'repo-uuid-1', prId: 9, updatedAt: '2026-12-02T10:00:00.000Z' },
        { repoUuid: 'repo-uuid-1', prId: 10, updatedAt: '2026-12-01T10:00:00.000Z' },
      ],
      complete: true,
    });

    await findOverlaps(merged);

    expect(readPrFiles).toHaveBeenCalledTimes(2);
    expect(readPrFiles).toHaveBeenCalledWith('repo-uuid-1', 9);
    expect(readPrFiles).toHaveBeenCalledWith('repo-uuid-1', 10);
  });
});
