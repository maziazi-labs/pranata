/** Rovo relays whatever the function returns to the agent, so the action returns a JSON string. */
export const actionPing = async (): Promise<string> =>
  JSON.stringify({ ok: true, pong: true, at: new Date().toISOString() });
