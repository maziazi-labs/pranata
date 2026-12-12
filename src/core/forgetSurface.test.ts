import { describe, expect, it } from 'vitest';

import {
  FORGET_SCOPE_REQUIREMENTS,
  forgetNeedOf,
  forgetRefusalFor,
  forgetScopesFor,
  isForgetScopeAuthorised,
  REASON_FORGET_ADMIN_UNVERIFIED,
  REASON_FORGET_NEEDS_ADMIN,
} from './forgetSurface';

/**
 * The rule that decides what the surface may offer.
 *
 * It is the one place the offered scopes are written down, so it is tested
 * on its own: the page renders its buttons from what it returns, and the
 * resolver refuses with the same rule.
 */
describe('the scopes the forget surface offers', () => {
  it('offers the pull request to everybody, and the wider scopes to an administrator', () => {
    expect(forgetScopesFor({ administrator: 'no' })).toEqual(['pull-request']);
    expect(forgetScopesFor({ administrator: 'yes' })).toEqual([
      'pull-request',
      'repository',
      'installation',
    ]);
  });

  it('offers the wider scopes to nobody when the right could not be read', () => {
    // A right that could not be read is not a right that is held.
    expect(forgetScopesFor({ administrator: 'unknown' })).toEqual(['pull-request']);
  });

  it('authorises a scope the caller holds the right for, and no other', () => {
    const administrator = { administrator: 'yes' } as const;
    expect(isForgetScopeAuthorised('pull-request', administrator)).toBe(true);
    expect(isForgetScopeAuthorised('repository', administrator)).toBe(true);
    expect(isForgetScopeAuthorised('installation', administrator)).toBe(true);

    const reader = { administrator: 'no' } as const;
    expect(isForgetScopeAuthorised('pull-request', reader)).toBe(true);
    expect(isForgetScopeAuthorised('repository', reader)).toBe(false);
    expect(isForgetScopeAuthorised('installation', reader)).toBe(false);
  });

  it('names the permission that was missing, and says so when it could not be read', () => {
    expect(forgetRefusalFor('repository', { administrator: 'no' })).toBe(REASON_FORGET_NEEDS_ADMIN);
    expect(forgetRefusalFor('installation', { administrator: 'no' })).toBe(
      REASON_FORGET_NEEDS_ADMIN,
    );
    expect(forgetRefusalFor('installation', { administrator: 'unknown' })).toBe(
      REASON_FORGET_ADMIN_UNVERIFIED,
    );
  });

  it('says what each scope needs, and it says it out of the table', () => {
    // The need of a scope is written down once, in the table of the
    // requirements. A caller that read the need from anywhere else would
    // decide the permission of a scope a second time, and the two decisions
    // could disagree.
    expect(forgetNeedOf('pull-request')).toBe('read-pull-request');
    expect(forgetNeedOf('repository')).toBe('administrator');
    expect(forgetNeedOf('installation')).toBe('administrator');

    for (const requirement of FORGET_SCOPE_REQUIREMENTS) {
      expect(forgetNeedOf(requirement.kind)).toBe(requirement.needs);
    }
  });

  it('says that it knows no need for a scope it does not know', () => {
    expect(forgetNeedOf('the moon' as never)).toBeNull();
  });
});
