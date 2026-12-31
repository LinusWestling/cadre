import { expect, it } from 'vitest';
import { offerCard, offerCards } from './taskOffers.ts';

const offer = { id: 'o', title: 'Charts', items: ['a', 'b'] };
const fresh = { ...offer, live: true, shown: true };

it('shows the suggestion with the user’s edits until it is settled', () => {
  expect(offerCard(offer, undefined)).toEqual(fresh);
  const edited = { ...fresh, title: 'Mine', items: ['b'] };
  expect(offerCard(offer, edited)).toBe(edited);
  // Added or dismissed on another device.
  expect(offerCard(undefined, edited)).toBeUndefined();
  // Being added here: the daemon clears it before the answer arrives.
  expect(offerCard(undefined, { ...edited, saving: true })).toBeTruthy();
  expect(offerCard(undefined, { ...edited, live: false, added: 't' })).toMatchObject({ added: 't' });
  expect(offerCard(offer, { ...edited, shown: false })).toBeUndefined();
  expect(offerCard({ ...offer, id: 'next' }, edited)).toEqual({ ...fresh, id: 'next' });
});

it('does not let a late answer change a newer suggestion', () => {
  offerCards.set('s', { ...fresh, id: 'next' });
  offerCards.patch('s', 'o', { failed: true });
  expect(offerCards.get('s')?.failed).toBeUndefined();
  offerCards.patch('s', 'next', { failed: true });
  expect(offerCards.get('s')?.failed).toBe(true);
  offerCards.set('s', undefined);
});
