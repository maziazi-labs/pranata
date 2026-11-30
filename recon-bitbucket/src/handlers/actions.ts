import { actionPing } from '../backend/actions';

// The Rovo ping action's entry file. It is its own entry file, so that the code
// bundled behind it reaches no @forge/* package at all.
// handlers/imports.test.ts reads the manifest and asserts that.
export { actionPing };
