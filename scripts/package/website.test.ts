import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { APP_NAME as name } from '../../packages/shared/src/app.ts';

it('links only published installers and keeps the release fallback for missing assets', async () => {
  const source = readFileSync(new URL('../../website/public/site.js', import.meta.url), 'utf8');
  const links = ['mac', 'linux', 'win'].map((os) => ({ dataset: { os }, href: 'fallback' }));
  const assets = [{ name: `${name}-1.2.3-mac-arm64.dmg` }, { name: `${name}-Setup-1.2.3.exe` }];
  await runInNewContext(source, {
    document: {
      querySelectorAll: (selector: string) => (selector === '[data-os]' ? links : []),
      querySelector: () => null,
      getElementById: () => ({}),
    },
    ResizeObserver: class {
      observe() {}
    },
    fetch: async () => ({ json: () => ({ tag_name: 'v1.2.3', assets }) }),
  });
  expect(links[0].href).toContain(`/download/v1.2.3/${assets[0].name}`);
  expect(links[1].href).toBe('fallback');
  expect(links[2].href).toContain(`/download/v1.2.3/${assets[1].name}`);
});

it('switches the tour and enlarges the selected checkout view', async () => {
  const source = readFileSync(new URL('../../website/public/site.js', import.meta.url), 'utf8');
  const zoom = { src: '', alt: '' };
  const scroll = { scrollLeft: 40 };
  const viewer = {
    querySelector: (k: string) => (k === 'img' ? zoom : scroll),
    showModal: () => {},
    addEventListener: () => {},
  };
  const views = ['agent', 'review', 'preview'].map((id) => ({
    id,
    hidden: false,
    active: '',
    click: () => {},
    addEventListener(_key: string, fn: () => void) {
      this.click = fn;
    },
    getAttribute: () => id,
    setAttribute(_key: string, v: string) {
      this.active = v;
    },
  }));
  const triggers = views.map(({ id }) => ({
    click: () => {},
    addEventListener(_key: string, fn: () => void) {
      this.click = fn;
    },
    querySelector: () => ({ src: id, alt: id }),
  }));
  await runInNewContext(source, {
    document: {
      querySelectorAll: (selector: string) => (selector === '.zoom' ? triggers : views),
      querySelector: () => viewer,
      getElementById: (id: string) => views.find((v) => v.id === id),
    },
    fetch: async () => ({ json: () => ({}) }),
  });
  for (const [i, view] of views.entries()) {
    view.click();
    expect(views.filter((v) => !v.hidden)).toEqual([view]);
    expect(views.filter((v) => v.active === 'true')).toEqual([view]);
    triggers[i].click();
    expect(zoom.src).toBe(view.id);
    expect(scroll.scrollLeft).toBe(0);
  }
});
