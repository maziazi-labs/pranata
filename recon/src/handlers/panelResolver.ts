import { handler } from '../backend/resolver';

// The pull request panel's resolver. See handlers/imports.test.ts, which fails
// if anything that spends credits becomes reachable from this entry.
export { handler };
