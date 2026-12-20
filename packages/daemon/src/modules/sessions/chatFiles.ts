import { marked, type Token, type Tokens } from 'marked';

const ROOTED = /^(?:\/(?!\/)|~\/|[a-z]:[\\/])/i;
const FILE_URL = /^file:\/\/(?:localhost)?(\/[^?#]*)(?:[?#].*)?$/i;

/** Parse a local path without resolving it on the client (the session cwd lives on the daemon). */
export function chatFilePath(value: string, destination = false): string | null {
  const file = FILE_URL.exec(value);
  let name = file?.[1] ?? value;
  if (file || destination) {
    try {
      // Split URL fragments before decoding so %23 remains part of a filename.
      name = decodeURIComponent(file ? name : (name.split(/[?#]/, 1)[0] ?? ''));
    } catch {
      return null;
    }
  }
  if (file && /^\/[a-z]:[\\/]/i.test(name)) name = name.slice(1);
  if (!name || name === '/' || name === '~/' || /\p{Cc}/u.test(name)) return null;
  if (ROOTED.test(name)) return name;
  // Recognise explicit ./file.ext mentions in prose and inline code, never a parent traversal.
  if (name.startsWith('./') && !name.split('/').includes('..') && /^\.\/[^:?#\\]+\.[\w-]+$/.test(name))
    return name;
  return destination && !/^[/\\]|:/.test(name) && !name.startsWith('~') ? name : null;
}

export const chatMarkdownTokens = (text: string): Token[] => marked.lexer(text, { gfm: true, breaks: true });

const ENT: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'",
  nbsp: ' ',
};
export const decodeChatText = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (entity, name: string) => ENT[name] ?? entity);

export interface ChatFileReference {
  path: string;
  start: number;
  end: number;
}

export function bareChatFiles(text: string): ChatFileReference[] {
  const refs: ChatFileReference[] = [];
  const pattern =
    /(?<![\p{L}\p{N}_.:/~\\-])(?:(["'])((?:file:\/\/|\.\/|~\/|\/(?!\/)|[a-z]:[\\/])[^"'\r\n]+)\1|((?:file:\/\/|\.\/|~\/|\/(?!\/)|[a-z]:[\\/])[^\s<>"'`()[\]{},;]+))/giu;
  for (const match of text.matchAll(pattern)) {
    const quoted = match[2];
    const raw = quoted ?? match[3]?.replace(/[.!?:]+$/g, '') ?? '';
    const path = chatFilePath(raw);
    const start = match.index + (quoted ? 1 : 0);
    if (path) refs.push({ path, start, end: start + raw.length });
  }
  return refs;
}

/** All explicit file references in renderable message content, excluding code blocks and HTML. */
export function mentionedChatFiles(text: string, desktop = false): string[] {
  const files: string[] = [];
  const visit = (tokens: Token[]) => {
    for (const token of tokens) {
      switch (token.type) {
        case 'link':
        case 'image': {
          const href = (token as Tokens.Link | Tokens.Image).href;
          const path = chatFilePath(desktop ? href.replace(/^preview:(?:\/\/(?=\/))?/i, '') : href, true);
          if (path) files.push(path);
          break;
        }
        case 'codespan': {
          const path = chatFilePath(decodeChatText((token as Tokens.Codespan).text));
          if (path) files.push(path);
          break;
        }
        case 'list':
          for (const item of (token as Tokens.List).items) visit(item.tokens);
          break;
        case 'table': {
          const table = token as Tokens.Table;
          for (const row of [table.header, ...table.rows]) {
            for (const cell of row) visit(cell.tokens);
          }
          break;
        }
        case 'code':
        case 'html':
        case 'def':
          break;
        default:
          if ('tokens' in token && Array.isArray(token.tokens)) visit(token.tokens as Token[]);
          else if (token.type === 'text') {
            files.push(...bareChatFiles(decodeChatText((token as Tokens.Text).text)).map((ref) => ref.path));
          }
      }
    }
  };
  visit(chatMarkdownTokens(text));
  return files;
}
