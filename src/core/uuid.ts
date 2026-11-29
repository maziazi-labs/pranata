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
