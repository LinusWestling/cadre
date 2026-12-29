import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { previewPort } from '../src/previewPort.ts';

it('cancels desktop work and ignores a late reply after another call starts', async () => {
  const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
  const drive = previewPort(port);
  const controller = new AbortController();
  const first = drive(['http://127.0.0.1:1234'], {}, controller.signal);
  const request = port.postMessage.mock.calls[0]?.[0];
  controller.abort();
  await expect(first).rejects.toThrow('cancelled');
  expect(port.postMessage).toHaveBeenLastCalledWith({ type: 'preview.cancel', id: request.id });
  const next = drive(['http://127.0.0.1:1234'], {}, new AbortController().signal);
  for (const [id, text] of [
    [request.id, 'late'],
    [port.postMessage.mock.calls[2]?.[0].id, 'current'],
  ]) {
    port.emit('message', { data: { type: 'preview.reply', id, result: { text, controls: [] } } });
  }
  await expect(next).resolves.toMatchObject({ text: 'current' });
});
