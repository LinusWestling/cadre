import { setTimeout as delay } from 'node:timers/promises';
import type { PreviewCommand, PreviewReply, PreviewResult, PreviewStep } from '@aieditor/shared';
import { notifyFrame, showTarget } from './previewFeedback.ts';
import { previewBounds, previewPage } from './previewPage.ts';

type Request = Extract<PreviewCommand, { type: 'preview' }>;
const changed = 'Preview changed or reloaded. Inspect again before retrying any actions.';
class PreviewError extends Error {}

/** Never forward a raw exception, URL, ticket or page-supplied object to the hub. */
export async function drivePreview(
  wc: Electron.WebContents,
  request: Request,
  signal: AbortSignal,
): Promise<PreviewResult> {
  const { origins, input, expires } = request;
  function check() {
    if (signal.aborted || wc.isDestroyed()) throw new PreviewError('Preview closed or request cancelled.');
    if (Date.now() >= expires) throw new PreviewError('Preview timed out. Inspect before retrying.');
  }
  async function bounds(wait = false): Promise<Exclude<ReturnType<typeof previewBounds>, string>> {
    const until = Math.min(expires - 200, Date.now() + 6500);
    for (;;) {
      check();
      const zoom = wc.getZoomFactor();
      const view = (await wc.mainFrame.executeJavaScript(
        `(${previewBounds.toString()})(${zoom})`,
      )) as ReturnType<typeof previewBounds>;
      check();
      if (typeof view === 'string') {
        if (
          wait &&
          // With multiple eligible servers the user must select one before a request.
          // Never queue an action for whichever server becomes visible next.
          origins.length === 1 &&
          Date.now() < until &&
          (view === 'Loading preview' ||
            view.startsWith('Open Preview') ||
            view.startsWith('Preview is hidden'))
        ) {
          await delay(80, undefined, { signal });
          continue;
        }
        throw new PreviewError(
          view === 'Loading preview' ? 'Preview is still loading. Wait for Ready.' : view,
        );
      }
      if (!origins.includes(view.origin))
        throw new PreviewError('Select a Preview server running in this checkout.');
      if (wc.getZoomFactor() !== zoom) throw new PreviewError(changed);
      return view;
    }
  }
  const start = await bounds(true);
  async function progress(action: string, index?: number) {
    check();
    const args = JSON.stringify([
      start.origin,
      'dev-preview-progress',
      { action, index, total: input.steps?.length },
    ]);
    await wc.mainFrame.executeJavaScript(`(${notifyFrame.toString()})(...${args})`);
  }
  await progress('inspect');
  const frames = wc.mainFrame.frames.filter((f) => f.origin === start.origin);
  const [target] = frames;
  if (!target) throw new PreviewError('Preview frame is not ready. Wait for the page to load.');
  if (frames.length !== 1) throw new PreviewError('Multiple frames match the Preview server.');
  const frame = target;
  function verify() {
    check();
    if (frame.detached || frame.origin !== start.origin || frame.parent !== wc.mainFrame)
      throw new PreviewError(changed);
  }
  async function run(step?: PreviewStep, measure = false) {
    if ((await bounds()).origin !== start.origin) throw new PreviewError(changed);
    verify();
    const action = measure && step?.action === 'type' ? { ...step, text: '' } : step;
    const args = JSON.stringify([start.origin, expires, action, measure]);
    const result = (await frame.executeJavaScript(`(${previewPage.toString()})(...${args})`)) as ReturnType<
      typeof previewPage
    >;
    verify();
    if (result?.error) throw new PreviewError(String(result.error).slice(0, 160));
    return result;
  }
  for (const [index, step] of (input.steps ?? []).entries()) {
    await progress(step.action, index + 1);
    const until = Date.now() + 3000;
    for (;;) {
      let result = await run(step, true);
      if (result?.mark) {
        const { left, top, width, height } = result.mark;
        if ([left, top, width, height].every((n) => Number.isFinite(n) && Math.abs(n) < 1e6)) {
          const args = JSON.stringify([start.origin, { left, top, width, height }, step.action === 'click']);
          await wc.mainFrame.executeJavaScript(`(${showTarget.toString()})(...${args})`);
        }
        // Recheck the live frame, selector and hit target after feedback. Never replay a completed step.
        result = await run(step);
      }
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
    await progress('capture');
    const before = await bounds();
    verify();
    if (before.origin !== start.origin) throw new PreviewError(changed);
    const image = await wc.capturePage(before.rect);
    const after = await bounds();
    verify();
    if (JSON.stringify(before) !== JSON.stringify(after) || image.isEmpty()) throw new PreviewError(changed);
    const { width, height } = image.getSize();
    // capturePage takes DIPs. Chromium can return an untagged bitmap in physical
    // pixels on a scaled display. Both dimensions must match the same scale.
    const matches = (factor: number) =>
      width === Math.ceil(before.rect.width * factor - 1e-4) &&
      height === Math.ceil(before.rect.height * factor - 1e-4);
    if (!matches(1) && !matches(before.displayScale))
      throw new PreviewError(
        'Preview capture size changed. Actions may have completed. Inspect again without steps or a screenshot before retrying any action.',
      );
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
      if (!window?.isVisible() || window.isMinimized())
        throw new PreviewError('Restore the desktop window to use Preview.');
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
