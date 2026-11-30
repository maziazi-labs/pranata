import { isRecord, parsePositiveInt, parseRepoSegment } from './guards';

/** What a pull request panel's context supplies for its own fields. An absent one stays undefined and is typed by hand. */
export interface PanelTarget {
  workspace: string | undefined;
  repoSlug: string | undefined;
  pullRequestId: number | undefined;
}

/**
 * Reads the workspace, repository slug and pull request id out of a pull
 * request panel's context, to prefill the page's fields.
 *
 * The documented context of `bitbucket:repoPullRequestOverviewPanel` carries
 * `pullRequest.id` and `repository.uuid`, which is a UUID and not the slug a
 * REST route needs; the documented `FullContext` carries a `workspaceId`. The
 * slug of a workspace or repository is therefore taken from the documented
 * `location` field, the full URL of the host page, and only when that URL has
 * the shape of a pull request page. Which of these the live context really
 * carries is one of the things this probe records: the page prints the whole
 * object on demand. Nothing here assumes a field is present, nothing throws,
 * and a field that is present but does not validate reads as absent rather
 * than as a guess.
 */
export function readPanelTarget(context: unknown): PanelTarget {
  const root = isRecord(context) ? context : {};
  const pullRequest = isRecord(root.pullRequest) ? root.pullRequest : {};
  const fromLocation = readPullRequestUrl(root.location);
  return {
    workspace: parseRepoSegment(root.workspaceId) ?? fromLocation?.workspace,
    repoSlug: fromLocation?.repoSlug,
    pullRequestId: parsePositiveInt(pullRequest.id) ?? fromLocation?.pullRequestId,
  };
}

/**
 * `https://bitbucket.org/<workspace>/<repo-slug>/pull-requests/<id>`, with
 * whatever follows the id ignored. A URL of another shape reads as absent.
 */
function readPullRequestUrl(
  location: unknown,
): { workspace: string; repoSlug: string; pullRequestId: number } | undefined {
  if (typeof location !== 'string') return undefined;
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    return undefined;
  }
  const [workspace, repoSlug, marker, id] = url.pathname.split('/').filter((segment) => segment !== '');
  if (marker !== 'pull-requests') return undefined;
  const validWorkspace = parseRepoSegment(workspace);
  const validRepoSlug = parseRepoSegment(repoSlug);
  const pullRequestId = parsePositiveInt(id);
  if (validWorkspace === undefined || validRepoSlug === undefined || pullRequestId === undefined) return undefined;
  return { workspace: validWorkspace, repoSlug: validRepoSlug, pullRequestId };
}
