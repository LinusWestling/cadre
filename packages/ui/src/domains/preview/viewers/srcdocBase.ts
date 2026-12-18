/**
 * A srcdoc frame resolves relative URLs against its parent's address, so a page's own `#section` link would load
 * the app itself into the sandboxed (script-less) frame: a white screen. `<base href="about:srcdoc">` makes such
 * links jump within the page. A page that sets its own <base> keeps it.
 *
 * Tags are only looked for in markup: comments, scripts, styles and quoted attribute values are skipped, so
 * `<!-- <head> -->` or `<head data-x=">">` cannot pick the insertion point.
 */
const NOT_MARKUP = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
const TAG = (name: string) => new RegExp(`<${name}(?=[\\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>`, 'i');

export function withSrcdocBase(html: string): string {
  // Same length as the page, with non-markup blanked out, so an index found here is an index into `html`.
  const markup = html.replace(NOT_MARKUP, (m) => {
    const open = /^<(script|style|textarea|title)\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(m)?.[0] ?? '';
    return open + ' '.repeat(m.length - open.length);
  });
  if (TAG('base').test(markup)) return html;
  const base = '<base href="about:srcdoc">';
  const head = TAG('head').exec(markup);
  if (!head) return base + html;
  const at = head.index + head[0].length;
  return html.slice(0, at) + base + html.slice(at);
}
