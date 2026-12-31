import type { SessionSummary } from '@aieditor/shared';

type Offer = NonNullable<SessionSummary['taskOffer']>;

/** A suggestion as the user has edited it. In memory, so switching chats does not lose the edits. */
export interface OfferCard extends Offer {
  /** False once dismissed: the daemon has forgotten it, but Undo can bring the card back. */
  live: boolean;
  shown: boolean;
  saving?: boolean;
  failed?: boolean;
  /** The task it became. */
  added?: string;
}

const cards = new Map<string, OfferCard>();
const listeners = new Set<() => void>();

export const offerCards = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  get: (sessionId: string) => cards.get(sessionId),
  set(sessionId: string, card: OfferCard | undefined) {
    if (card) cards.set(sessionId, card);
    else cards.delete(sessionId);
    for (const listener of listeners) listener();
  },
  /** Change a card, unless a newer suggestion took its place meanwhile. */
  patch(sessionId: string, id: string, patch: Partial<OfferCard>) {
    const card = cards.get(sessionId);
    if (card?.id === id) offerCards.set(sessionId, { ...card, ...patch });
  },
};

/** What the chat shows: the daemon's suggestion with the user's edits, or what became of the last one. */
export function offerCard(offer: Offer | undefined, card: OfferCard | undefined): OfferCard | undefined {
  if (offer && card?.id !== offer.id) return { ...offer, live: true, shown: true };
  // Added or dismissed on another device.
  if (!offer && card?.live && !card.saving) return;
  return card?.shown ? card : undefined;
}
