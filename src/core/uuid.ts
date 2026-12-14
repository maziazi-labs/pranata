/**
 * Strip curly braces from Bitbucket UUID strings before storing in Forge KVS/SQL.
 */
export function unwrapUuid(uuid: string): string {
  return uuid.replace(/^\{|\}$/g, '');
}

/**
 * Wrap a bare UUID in curly braces when calling Bitbucket Cloud REST endpoints.
 */
export function wrapUuid(uuid: string): string {
  const bare = unwrapUuid(uuid);
  return `{${bare}}`;
}

/**
 * Whether a text is a UUID — the shape the platform spells its ids with.
 *
 * The shape is the only thing that tells a uuid that lost its braces from a
 * slug: both are legal segments of a path, and the platform answers a path
 * under the **slug** of a workspace and under the **uuid** of one under two
 * different paths. A uuid that is read as a slug is a read of a repository
 * that is not there.
 */
export function isUuidShape(text: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text);
}
