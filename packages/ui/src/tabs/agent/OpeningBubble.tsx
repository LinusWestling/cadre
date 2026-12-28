import { useLayoutEffect, useRef } from 'react';
import { UserMessageText } from '../../domains/sessions/components/UserMessageText.tsx';
import { animateOpening, type OpeningSend } from './sendLift.ts';

/** Local preview only. The session transcript remains the authority on delivery. */
export function OpeningBubble({ opening }: { opening: OpeningSend }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) return animateOpening(ref.current, opening);
  }, [opening]);
  return (
    <div className="ag-user" data-testid="opening-message">
      <div className="ag-bubble me" ref={ref}>
        {opening.images > 0 && (
          <div className="xs">
            {opening.images} {opening.images === 1 ? 'image' : 'images'}
          </div>
        )}
        <UserMessageText text={opening.text} />
      </div>
    </div>
  );
}
