import type { Token, Tokens } from 'marked';
import { memo, type ReactNode, useState } from 'react';
import { Icon } from '../../../design/Icon.tsx';
import { useAppOptional } from '../../../state/app.tsx';
import { canOpenPreview, PREVIEW_SCHEME, previewPath, requestPreview } from '../../../state/previewLink.ts';
import { CodeSnippet } from '../../git/staticSyntax.tsx';
import { chatFilePath, chatMarkdownTokens, decodeChatText as decode } from '../chatFiles.ts';
import { chatFileParts } from '../logic.ts';
import { ChatFileLink } from './ChatFileLink.tsx';

/**
 * Agent text as GitHub-flavoured Markdown, built from marked's token tree straight into React elements.
 * Nothing goes through innerHTML: raw HTML in the text shows as literal text, links are limited to
 * http(s)/mailto and open outside the app, desktop `preview:<path>` links open a repo file in the Preview tab,
 * local file links resolve through the session API into desktop Preview or the paired device viewer, and images show as links (no remote loads from agent text).
 */
export const Markdown = memo(function Markdown({
  text,
  sessionId,
  rel = (s) => s,
}: {
  text: string;
  sessionId?: string | undefined;
  /** Rewrites absolute paths for display (repo-relative, ~). */
  rel?: (s: string) => string;
}) {
  return <div className="ag-md">{blocks(chatMarkdownTokens(text), { rel, sessionId })}</div>;
});

interface RenderOptions {
  rel: (s: string) => string;
  sessionId?: string | undefined;
}

const SAFE_URL = /^(https?:|mailto:)/i;
export const safeHref = (href: string | undefined | null): string | null => {
  const h = (href ?? '').trim();
  return SAFE_URL.test(h) ? h : null;
};

function renderText(text: string, { rel, sessionId }: RenderOptions): ReactNode {
  if (!sessionId) return rel(text);
  return chatFileParts(text).map((part, i) =>
    part.path ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: parts come from the fixed message text
      <ChatFileLink key={i} path={part.path} sessionId={sessionId}>
        {rel(part.text)}
      </ChatFileLink>
    ) : (
      rel(part.text)
    ),
  );
}

function blocks(tokens: Token[], opts: RenderOptions): ReactNode[] {
  return tokens.map((t, i) => block(t, i, opts));
}

function block(t: Token, key: number, opts: RenderOptions): ReactNode {
  switch (t.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const h = t as Tokens.Heading;
      const Tag = `h${Math.min(6, Math.max(1, h.depth))}` as 'h1';
      return <Tag key={key}>{inline(h.tokens, opts)}</Tag>;
    }
    case 'paragraph':
      return <p key={key}>{inline((t as Tokens.Paragraph).tokens, opts)}</p>;
    case 'text': {
      const x = t as Tokens.Text;
      return <p key={key}>{x.tokens ? inline(x.tokens, opts) : renderText(decode(x.text), opts)}</p>;
    }
    case 'code': {
      const c = t as Tokens.Code;
      return <CodeBlock key={key} code={c.text} lang={c.lang} />;
    }
    case 'blockquote':
      return <blockquote key={key}>{blocks((t as Tokens.Blockquote).tokens, opts)}</blockquote>;
    case 'hr':
      return <hr key={key} />;
    case 'list': {
      const l = t as Tokens.List;
      const items = l.items.map((it, j) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items have no ids
        <li key={j} className={it.task ? 'task' : undefined}>
          {it.task && <span className={`ag-md-chk${it.checked ? ' on' : ''}`} aria-hidden />}
          {listItem(it, opts)}
        </li>
      ));
      return l.ordered ? (
        <ol key={key} start={typeof l.start === 'number' && l.start !== 1 ? l.start : undefined}>
          {items}
        </ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case 'table': {
      const tb = t as Tokens.Table;
      const align = (a: string | null) => (a ? { textAlign: a as 'left' } : undefined);
      return (
        <div key={key} className="ag-md-table">
          <table>
            <thead>
              <tr>
                {tb.header.map((c, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: table cells have no ids
                  <th key={j} style={align(c.align)}>
                    {inline(c.tokens, opts)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tb.rows.map((r, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: table rows have no ids
                <tr key={j}>
                  {r.map((c, k) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: table cells have no ids
                    <td key={k} style={align(c.align)}>
                      {inline(c.tokens, opts)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case 'html':
      // Raw HTML is never interpreted: show it as the text the agent wrote.
      return (
        <p key={key} className="ag-md-raw">
          {(t as Tokens.HTML).text}
        </p>
      );
    default:
      return 'tokens' in t && Array.isArray(t.tokens) ? (
        <p key={key}>{inline(t.tokens as Token[], opts)}</p>
      ) : (
        <p key={key}>{opts.rel(decode(String((t as { text?: string }).text ?? t.raw)))}</p>
      );
  }
}

function listItem(it: Tokens.ListItem, opts: RenderOptions): ReactNode {
  const toks = it.tokens.filter((x) => x.type !== 'checkbox');
  // Tight items hold a bare text token: render it inline, not as a paragraph.
  if (!it.loose && toks.every((x) => x.type === 'text')) {
    return toks.map((x, j) => {
      const tx = x as Tokens.Text;
      // biome-ignore lint/suspicious/noArrayIndexKey: inline runs have no ids
      return <span key={j}>{tx.tokens ? inline(tx.tokens, opts) : renderText(decode(tx.text), opts)}</span>;
    });
  }
  return blocks(toks, opts);
}

function inline(tokens: Token[] | undefined, opts: RenderOptions): ReactNode[] {
  return (tokens ?? []).map((t, i) => inl(t, i, opts));
}

function inl(t: Token, key: number, opts: RenderOptions): ReactNode {
  switch (t.type) {
    case 'text': {
      const x = t as Tokens.Text;
      return x.tokens ? <span key={key}>{inline(x.tokens, opts)}</span> : renderText(decode(x.text), opts);
    }
    case 'escape':
      return (t as Tokens.Escape).text;
    case 'strong':
      return <strong key={key}>{inline((t as Tokens.Strong).tokens, opts)}</strong>;
    case 'em':
      return <em key={key}>{inline((t as Tokens.Em).tokens, opts)}</em>;
    case 'del':
      return <del key={key}>{inline((t as Tokens.Del).tokens, opts)}</del>;
    case 'codespan': {
      const text = decode((t as Tokens.Codespan).text);
      const path = opts.sessionId && chatFilePath(text);
      const code = <code key={key}>{opts.rel(text)}</code>;
      return path && opts.sessionId ? (
        <ChatFileLink key={key} path={path} sessionId={opts.sessionId}>
          {code}
        </ChatFileLink>
      ) : (
        code
      );
    }
    case 'br':
      return <br key={key} />;
    case 'link': {
      const l = t as Tokens.Link;
      const body = inline(l.tokens, { rel: opts.rel });
      if (PREVIEW_SCHEME.test(l.href.trim()))
        return (
          <PreviewLink key={key} href={l.href.trim()} sessionId={opts.sessionId}>
            {body}
          </PreviewLink>
        );
      const path = opts.sessionId && chatFilePath(l.href, true);
      if (path && opts.sessionId)
        return (
          <ChatFileLink key={key} path={path} sessionId={opts.sessionId}>
            {body}
          </ChatFileLink>
        );
      const href = safeHref(l.href);
      return href ? (
        <a key={key} href={href} target="_blank" rel="noopener noreferrer" title={l.title ?? href}>
          {body}
        </a>
      ) : (
        <span key={key}>{body}</span>
      );
    }
    case 'image': {
      const im = t as Tokens.Image;
      const path = opts.sessionId && chatFilePath(im.href, true);
      if (path && opts.sessionId)
        return (
          <ChatFileLink key={key} path={path} sessionId={opts.sessionId}>
            [image: {im.text || path}]
          </ChatFileLink>
        );
      const href = safeHref(im.href);
      return href ? (
        <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          [image: {im.text || href}]
        </a>
      ) : (
        <span key={key}>[image: {im.text}]</span>
      );
    }
    case 'html':
      return <span key={key}>{(t as Tokens.HTML).text}</span>;
    default:
      return 'tokens' in t && Array.isArray(t.tokens) ? (
        <span key={key}>{inline(t.tokens as Token[], opts)}</span>
      ) : (
        String((t as { text?: string }).text ?? t.raw)
      );
  }
}

/** A desktop `preview:<path>` link opens in the Preview tab; the phone shows only its label. */
function PreviewLink({
  href,
  children,
  sessionId,
}: {
  href: string;
  children: ReactNode;
  sessionId: string | undefined;
}) {
  const app = useAppOptional();
  if (!canOpenPreview(app?.api.role)) return <span>{children}</span>;
  if (app?.api.role === 'desktop' && sessionId)
    return (
      <ChatFileLink path={previewPath(href)} sessionId={sessionId} previewHref={href}>
        <Icon name="eye" size="s" /> {children}
      </ChatFileLink>
    );
  return (
    <button
      type="button"
      className="bare chat-file-link"
      title={`Open ${href.replace(PREVIEW_SCHEME, '')} in Preview`}
      onClick={(e) => {
        requestPreview(href, e.detail ? e.currentTarget.getBoundingClientRect() : null);
        app?.setTab('preview');
      }}
    >
      <Icon name="eye" size="s" /> {children}
    </button>
  );
}

/** A fenced code block with its language and a Copy button. */
export function CodeBlock({ code, lang }: { code: string; lang?: string | undefined }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="ag-md-code">
      <div className="ag-md-code-h">
        <span className="mono xs t3">{lang?.split(/\s/)[0] || 'text'}</span>
        <span className="sp" />
        <button
          type="button"
          className="btn sm ghost"
          aria-label="Copy code"
          onClick={() => {
            navigator.clipboard?.writeText(code).then(
              () => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              },
              () => {},
            );
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} size="s" />
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <CodeSnippet code={code} lang={lang} />
      </pre>
    </div>
  );
}
