import { randomUUID } from 'node:crypto';
import type { PreviewCommand, PreviewDriver, PreviewReply } from '@aieditor/shared';
import { fail, RpcFailure } from './core/errors.ts';

/** One desktop viewport. Never queue actions to run against a later selection. */
export function previewPort(port: {
  postMessage(message: PreviewCommand): void;
  on(event: 'message', receive: (event: { data: unknown }) => void): void;
}): PreviewDriver {
  let pending: { id: string; finish: (reply: PreviewReply) => void } | undefined;
  port.on('message', ({ data }) => {
    const reply = data as PreviewReply;
    if (reply?.type === 'preview.reply' && pending?.id === reply.id) pending?.finish(reply);
  });
  return (origins, input, signal) => {
    if (pending) return fail('conflict', 'Another agent is using the preview. Try again shortly.');
    if (signal.aborted) return fail('conflict', 'Preview request cancelled.');
    const id = randomUUID();
    const timeout = 15_000;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        pending?.finish({
          type: 'preview.reply',
          id,
          error: signal.aborted
            ? 'Preview changed or request cancelled.'
            : 'Preview timed out. Inspect before retrying.',
        });
        port.postMessage({ type: 'preview.cancel', id });
      };
      const timer = setTimeout(cancel, timeout);
      signal.addEventListener('abort', cancel, { once: true });
      pending = {
        id,
        finish(reply) {
          clearTimeout(timer);
          signal.removeEventListener('abort', cancel);
          pending = undefined;
          if ('error' in reply) reject(new RpcFailure('conflict', reply.error));
          else resolve(reply.result);
        },
      };
      port.postMessage({ type: 'preview', id, origins, input, expires: Date.now() + timeout });
    });
  };
}
