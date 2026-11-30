import { mergeCheck } from '../backend/mergeCheck';

// The bitbucket:mergeCheck handler. Its own entry file, so that the code
// bundled behind it imports nothing but the key-value store.
// handlers/imports.test.ts reads the manifest and asserts that.
// No selfGenerated guard here, on purpose: a merge check is not a pull
// request event — its result creates no Bitbucket events, so no event loop
// is possible, and the payload shape it receives is part of what this probe
// records. The AGENTS.md first-line guard applies to trigger handlers.
export { mergeCheck };
