/**
 * A srcdoc frame resolves relative URLs against its parent's address, so a page's own `#section` link would load
 * the app itself into the sandboxed (script-less) frame: a white screen. `<base href="about:srcdoc">` makes such
 * links jump within the page. A page that sets its own <base> keeps it.
 */
export function withSrcdocBase(html: string): string {
  if (/<base\b/i.test(html)) return html;
  const base = '<base href="about:srcdoc">';
  const head = /<head\b[^>]*>/i.exec(html);
  if (head)
    return html.slice(0, head.index + head[0].length) + base + html.slice(head.index + head[0].length);
  return base + html;
}
