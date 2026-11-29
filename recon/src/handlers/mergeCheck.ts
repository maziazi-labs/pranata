import { mergeCheck } from '../backend/mergeCheck';

// The bitbucket:mergeCheck handler. Its own entry file, so that the code
// bundled behind it imports nothing but the key-value store.
// handlers/imports.test.ts reads the manifest and asserts that.
export { mergeCheck };
