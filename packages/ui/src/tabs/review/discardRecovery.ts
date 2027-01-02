import { ApiError } from '../../api/client.ts';
import type { LiveApi } from '../../api/live.ts';
import { copyText } from '../../domains/CopyButton.tsx';
import { pushToast } from './gitToast.tsx';

export async function discardSnapshot(api: Pick<LiveApi, 'call'>, repoId: string, path: string) {
  try {
    const file = await api.call('fs.read', { repoId, path });
    return file.binary || file.encoding !== 'utf8' ? null : file.content;
  } catch (error) {
    // Git operates on the entry itself. Directories, deleted paths and external symlinks have no readable snapshot.
    if (error instanceof ApiError && ['not_found', 'bad_request', 'forbidden'].includes(error.code))
      return null;
    throw error;
  }
}

/** Clicking a toast action dismisses it. Keep offering the original snapshot until the clipboard takes it. */
export function offerDiscardedText(snapshot: string, reason: string, notify = pushToast, copy = copyText) {
  const offer = (title: string, output: string) =>
    notify({
      ok: false,
      title,
      output,
      actions: [
        {
          label: 'Copy discarded version',
          run: async () => {
            try {
              if (await copy(snapshot)) notify({ ok: true, title: 'Copied discarded version' });
              else offer('Copy interrupted', 'Another copy took priority. Try again.');
            } catch (error) {
              offer('Could not copy', (error as Error).message);
            }
          },
        },
      ],
    });
  offer('Could not undo the discard', reason);
}
