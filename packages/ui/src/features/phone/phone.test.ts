// The phone styles' contract with the device (phone.css, chat/chat.css): what only shows on a real phone, so a
// refactor can drop it without any test failing. The rules are read, not rendered.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const phone = readFileSync(new URL('./phone.css', import.meta.url), 'utf8');
const chat = readFileSync(new URL('./chat/chat.css', import.meta.url), 'utf8');

/** The declarations of the first rule with exactly this selector. */
const declarations = (css: string, selector: string): string => {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = match[1] ?? '';
    if (sel.trim() === selector) return match[2] ?? '';
  }
  return '';
};

describe('the top inset', () => {
  it('belongs to the headers, with a minimum of its own', () => {
    // A status bar that is not reported (a browser tab, a WebView that is not edge to edge) must still leave
    // the title room: the header clears max(inset, 12px) instead of trusting the page's padding.
    expect(phone).toContain('--ph-top: max(var(--ph-inset-t), 12px)');
    expect(declarations(phone, '.phone.app :is(.phd, .phome-h)')).toContain('padding-top: var(--ph-top)');
  });

  it('is not padded a second time by the page or by the shell', () => {
    expect(declarations(phone, '.ppage')).not.toContain('safe-area-inset-top');
    expect(declarations(phone, '.phone.app > .pbody')).not.toContain('safe-area-inset-top');
  });

  it('puts the headers over the content, on glass', () => {
    const header = declarations(phone, '.phone.app :is(.phd, .phome-h)');
    expect(header).toContain('position: absolute');
    expect(header).toContain('background: var(--ph-header-glass)');
    expect(header).toContain('backdrop-filter: var(--ph-glass-blur)');
  });
});

describe('the composer', () => {
  it('floats over the transcript instead of ending it', () => {
    expect(declarations(chat, '.pfloat')).toContain('position: absolute');
    // Near opaque, still see-through: no opaque surface left on the field.
    const field = declarations(chat, '.pcmp-field');
    expect(field).toContain('background: var(--ph-glass)');
    expect(field).toContain('backdrop-filter: var(--ph-glass-blur)');
    expect(field).not.toContain('var(--ph-up2)');
  });

  it('keeps the last message clear of it, by its measured height', () => {
    expect(declarations(chat, '.ptranscript')).toContain('var(--ph-float-h, 0px)');
    expect(declarations(chat, '.phone.app button.pjump')).toContain('var(--ph-float-h, 0px)');
  });

  it('takes the chips away while the keyboard is up', () => {
    expect(declarations(chat, '.phone.app[data-keyboard] .pcmp .pchips')).toContain('display: none');
  });

  it('sits on the home indicator, not 12px above it, and keeps its chips on one row', () => {
    // On iPhone the bottom inset (34pt) plus 12px left a band of empty space under the chips.
    expect(declarations(chat, '.pfloat')).toContain('--ph-float-b: max(var(--s3), var(--ph-inset-b))');
    expect(declarations(chat, '.pfloat')).toContain('padding: 0 var(--s3) var(--ph-float-b)');
    expect(declarations(chat, '.phone.app .pcmp .pchips')).toContain('flex-wrap: nowrap');
  });
});

describe('the chats header', () => {
  it('is one row: the selector on the left, the icons on the right', () => {
    expect(declarations(phone, '.phone.app .phome-h .navrow')).toContain('display: flex');
    expect(declarations(phone, '.phone.app .navrow .scope')).toContain('margin: 0 auto 0 0');
  });

  it('has no heading rule of its own', () => {
    expect(phone).not.toContain('.phome-h h1');
  });
});

describe('settings', () => {
  it('switches between two panes under a header of its own height', () => {
    expect(declarations(phone, '.phone.app .pswitch')).toContain('grid-template-columns: repeat(2');
    expect(declarations(phone, '.phone.app .psettings-body')).toContain('var(--ph-top)');
  });
});

describe('phone questions', () => {
  it('keeps answer fields at the 16px phone size to avoid focus zoom', () => {
    expect(declarations(phone, '.phone.app')).toContain('--t-lg: 16px');
    expect(declarations(chat, '.phone.app .pask.q :is(input, textarea)')).toContain('font-size: var(--t-lg)');
  });
});
