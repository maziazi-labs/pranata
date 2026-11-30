import { handler } from '../backend/resolver';

// The pull request panel's resolver. handlers/imports.test.ts reads the
// manifest and fails if the code bundled behind it ever imports the LLM SDK.
export { handler };
