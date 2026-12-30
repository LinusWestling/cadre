/** Reads the Codex-style MCP tables used in config.toml and setup snippets. */
export interface TomlMcpServer {
  command?: string;
  cwd?: string;
  // Null means the arguments were present but could not be read.
  args?: string[] | null;
  url?: string;
  enabled?: boolean;
  env?: Record<string, string>;
  http_headers?: Record<string, string>;
  env_http_headers?: Record<string, string>;
  env_vars?: string[];
  bearer_token_env_var?: string;
}

const quoted = /"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'/;
const key = new RegExp(`(?:${quoted.source}|[\\w-]+)`);
const table = new RegExp(
  `^\\[\\s*mcp_servers\\s*\\.\\s*(${key.source})(?:\\s*\\.\\s*(env|http_headers|env_http_headers))?\\s*\\]$`,
);
const assignment = new RegExp(`^(${key.source})\\s*=\\s*(.*)$`);
const stringValue = (value: string): string | undefined => {
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  if (!value.startsWith('"')) return undefined;
  try {
    const parsed: unknown = JSON.parse(
      value.replace(/\\U([\da-fA-F]{8})/g, (_, cp: string) => String.fromCodePoint(Number.parseInt(cp, 16))),
    );
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
};

function strings(value: string): string[] | undefined {
  const tokens = value.slice(1, -1).match(new RegExp(`${quoted.source}|,|[^\\s,]+`, 'g')) ?? [];
  const out: string[] = [];
  for (const [i, token] of tokens.entries()) {
    if (i % 2 === 1) {
      if (token !== ',') return undefined;
      continue;
    }
    const str = stringValue(token);
    if (str === undefined) return undefined;
    out.push(str);
  }
  return out;
}

function entries(value: string): Record<string, string> {
  const out: Array<[string, string]> = [];
  const entry = new RegExp(`(?:^|,)\\s*(${key.source})\\s*=\\s*(${quoted.source})(?=\\s*(?:,|$))`, 'g');
  for (const [, k, v] of value.slice(1, -1).matchAll(entry)) {
    if (!k || !v) continue;
    const str = stringValue(v);
    if (str !== undefined) out.push([stringValue(k) ?? k, str]);
  }
  return Object.fromEntries(out);
}

export function readMcpToml(text: string): Map<string, TomlMcpServer> {
  const out = new Map<string, TomlMcpServer>();
  // Remove comments outside strings. Keep line breaks so unrelated TOML tables stay separate.
  const lines = text
    .replace(new RegExp(`${quoted.source}|#[^\\r\\n]*`, 'g'), (s) => (s.startsWith('#') ? '' : s))
    .split(/\r?\n/);
  let current: TomlMcpServer | undefined;
  let section: 'env' | 'http_headers' | 'env_http_headers' | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]?.trim() ?? '';
    if (line.startsWith('[')) {
      const match = table.exec(line);
      const key = match?.[1];
      section = match?.[2] as typeof section;
      current = undefined;
      if (key) {
        const name = stringValue(key) ?? key;
        current = out.get(name) ?? {};
        out.set(name, current);
      }
      continue;
    }
    if (!current) continue;
    const match = assignment.exec(line);
    if (!match?.[1]) continue;
    const field = stringValue(match[1]) ?? match[1];
    let value = match[2]?.trim() ?? '';
    const str = stringValue(value);
    if (section) {
      if (str !== undefined) current[section] = { ...current[section], [field]: str };
      continue;
    }
    if (field === 'args' || field === 'env_vars') {
      if (value.startsWith('[')) {
        while (!value.endsWith(']') && i + 1 < lines.length && !lines[i + 1]?.trimStart().startsWith('['))
          value += `\n${lines[++i]?.trim() ?? ''}`;
      }
      const list = value.startsWith('[') && value.endsWith(']') ? strings(value) : undefined;
      if (field === 'args') current.args = list ?? null;
      else current.env_vars = list;
    } else if (field === 'enabled' && (value === 'true' || value === 'false'))
      current.enabled = value === 'true';
    else if (
      (field === 'command' || field === 'cwd' || field === 'url' || field === 'bearer_token_env_var') &&
      str !== undefined
    )
      current[field] = str;
    else if (
      (field === 'env' || field === 'http_headers' || field === 'env_http_headers') &&
      value.startsWith('{') &&
      value.endsWith('}')
    )
      current[field] = entries(value);
  }
  return out;
}
