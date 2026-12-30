import { expect, it, vi } from 'vitest';
import { integrationDraftRequests as drafts, onboardingDraftNeeded } from './integrationDraft.ts';

it('signals new requests and delivers the latest one once after the Agent tab returns', () => {
  const notified = vi.fn();
  const off = drafts.subscribe(notified);
  const generic = { service: undefined, prompt: 'Choose a service' };
  const specific = { service: 'Linear', prompt: 'Connect Linear' };
  drafts.request(generic);
  expect(notified).toHaveBeenCalledTimes(1);
  off();
  drafts.request(specific);
  expect(notified).toHaveBeenCalledTimes(1);
  expect(drafts.snapshot()).toBe(specific);
  expect(drafts.take(generic)).toBe(false);
  expect(drafts.take(specific)).toBe(true);
  expect(drafts.snapshot()).toBeUndefined();
  expect(drafts.take(specific)).toBe(false);
});

it('preserves a connector setup queued from first-run Settings across onboarding completion', () => {
  const request = { service: 'Linear', prompt: 'Connect Linear' };
  drafts.request(request);
  // Settings can open before the Agent tab mounts. Onboarding completion must leave that request intact.
  expect(onboardingDraftNeeded(true, false, !!drafts.snapshot())).toBe(false);
  expect(drafts.take(request)).toBe(true);
  // The onboarding signal can also arrive a render after Agent has opened the setup.
  expect(onboardingDraftNeeded(true, true, !!drafts.snapshot())).toBe(false);
  expect(onboardingDraftNeeded(true, false, false)).toBe(true);
});
