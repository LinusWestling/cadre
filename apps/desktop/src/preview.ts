import { setTimeout as delay } from 'node:timers/promises';
import type { PreviewCommand, PreviewReply, PreviewResult, PreviewStep } from '@aieditor/shared';
import { previewBounds, previewPage } from './previewPage.ts';

type Request = Extract<PreviewCommand, { type: 'preview' }>;
const changed = 'Open an unobstructed Preview → Dev server in this checkout. The preview may have changed.';
class PreviewError extends Error {}

/** Never forward a raw exception, URL, ticket or page-supplied object to the hub. */
export async function drivePreview(
  wc: Electron.WebContents,
  request: Request,
  signal: AbortSignal,
): Promise<PreviewResult> {
  const { origins, input, expires } = request;
  function check() {
    if (signal.aborted || Date.now() >= expires || wc.isDestroyed()) throw new PreviewError(changed);
  }
  async function bounds() {
    check();
    const zoom = wc.getZoomFactor();
    const view = (await wc.mainFrame.executeJavaScript(
      `(${previewBounds.toString()})(${zoom})`,
    )) as ReturnType<typeof previewBounds>;
    check();
    if (!view || !origins.includes(view.origin) || wc.getZoomFactor() !== zoom)
      throw new PreviewError(changed);
    return view;
  }
  const start = await bounds();
  const frames = wc.mainFrame.frames.filter((f) => f.origin === start.origin);
  const [target] = frames;
  if (!target || frames.length !== 1) throw new PreviewError(changed);
  const frame = target;
  function verify() {
    check();
    if (frame.detached || frame.origin !== start.origin || frame.parent !== wc.mainFrame)
      throw new PreviewError(changed);
  }
  async function run(step?: PreviewStep) {
    if ((await bounds()).origin !== start.origin) throw new PreviewError(changed);
    verify();
    const args = JSON.stringify([start.origin, expires, step]);
    const result = (await frame.executeJavaScript(`(${previewPage.toString()})(...${args})`)) as ReturnType<
      typeof previewPage
    >;
    verify();
    if (result?.error) throw new PreviewError(String(result.error).slice(0, 160));
    return result;
  }
  for (const [index, step] of (input.steps ?? []).entries()) {
    const until = Date.now() + 3000;
    for (;;) {
      const result = await run(step);
      if (result?.done) break;
      if (!result?.missing || Date.now() >= until)
        throw new PreviewError(`Step ${index + 1}: no visible match. Inspect before retrying.`);
      await delay(100, undefined, { signal });
    }
  }
  const page = await run();
  if (typeof page?.text !== 'string' || !Array.isArray(page.controls)) throw new PreviewError(changed);
  const result: PreviewResult = {
    text: page.text.slice(0, 4000),
    controls: page.controls.slice(0, 50).map(({ selector, label }) => ({
      selector: String(selector).slice(0, 512),
      label: String(label).slice(0, 100),
    })),
  };
  if (input.screenshot) {
    const before = await bounds();
    verify();
    if (before.origin !== start.origin) throw new PreviewError(changed);
    const image = await wc.capturePage(before.rect);
    const after = await bounds();
    verify();
    if (JSON.stringify(before) !== JSON.stringify(after) || image.isEmpty()) throw new PreviewError(changed);
    const { width, height } = image.getSize();
    if (width !== before.rect.width || height !== before.rect.height) throw new PreviewError(changed);
    const scale = Math.min(1, 1440 / width, 1440 / height);
    result.jpeg = (scale < 1 ? image.resize({ width: Math.round(width * scale) }) : image)
      .toJPEG(82)
      .toString('base64');
  }
  return result;
}

export function attachPreview(child: Electron.UtilityProcess, current: () => Electron.BrowserWindow | null) {
  let active: { id: string; controller: AbortController } | undefined;
  child.once('exit', () => active?.controller.abort());
  child.on('message', async (message: PreviewCommand) => {
    if (message?.type === 'preview.cancel' && active?.id === message.id) active?.controller.abort();
    if (message?.type !== 'preview') return;
    const { id } = message;
    const controller = new AbortController();
    active?.controller.abort();
    active = { id, controller };
    let reply: PreviewReply;
    try {
      const window = current();
      if (!window?.isVisible() || window.isMinimized()) throw new PreviewError(changed);
      const hidden = new AbortController();
      const cancel = () => hidden.abort();
      window.once('hide', cancel);
      window.once('minimize', cancel);
      try {
        const result = await drivePreview(
          window.webContents,
          message,
          AbortSignal.any([controller.signal, hidden.signal]),
        );
        reply = { type: 'preview.reply', id, result };
      } finally {
        window.off('hide', cancel);
        window.off('minimize', cancel);
      }
    } catch (e) {
      reply = { type: 'preview.reply', id, error: e instanceof PreviewError ? e.message : changed };
    } finally {
      if (active?.id === id) active = undefined;
    }
    if (!controller.signal.aborted && child.pid) child.postMessage(reply);
  });
}
