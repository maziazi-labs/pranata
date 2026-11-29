import { mergeCheck } from '../backend/mergeCheck';

// The bitbucket:mergeCheck handler. Its own entry file, so that its bundle
// holds neither the LLM SDK nor the API client. handlers/imports.test.ts
// asserts that.
export { mergeCheck };
