import Resolver from '@forge/resolver';
import { defineLlmProbe } from './llmProbe';
import { defineSharedProbes } from './resolver';

/**
 * The resolver of the Jira admin page, which Jira shows to administrators
 * only. It is the one function that defines `llmProbe`.
 */
const adminResolver = new Resolver();
defineSharedProbes(adminResolver);
defineLlmProbe(adminResolver);

export const adminHandler = adminResolver.getDefinitions();
