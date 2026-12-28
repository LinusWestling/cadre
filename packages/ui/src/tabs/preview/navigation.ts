import type { Origin } from '../../design/motion.ts';
import type { PreviewSelection } from '../../state/previewLink.ts';

export type Source = 'outputs' | 'files' | 'dev';
export type View =
  | { t: 'outputs' }
  | { t: 'dev' }
  | { t: 'file'; item: PreviewSelection; origin?: Origin | null | undefined; output?: boolean };

export function navigate(view: View, source: Source): View {
  // Browsing the tree keeps the page (including a live dev frame) until a file is chosen.
  if (source === 'files') return view;
  return view.t === source ? view : { t: source };
}

export function returnTransform(viewer: Origin, card: Origin) {
  if (!card.width || !card.height || !viewer.width || !viewer.height) return;
  const x = viewer.left - card.left;
  const y = viewer.top - card.top;
  return `translate(${x}px,${y}px) scale(${viewer.width / card.width},${viewer.height / card.height})`;
}
