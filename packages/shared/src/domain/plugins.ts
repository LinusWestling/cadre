import { z } from 'zod';
import { HUB_MCP_NAME } from '../app.ts';
import { CONNECTOR_NAME_RE } from './connectors.ts';

const id = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, digits and hyphens.');
const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => !/[\p{Cc}\p{Cf}]/u.test(value.replaceAll('\n', '').replaceAll('\t', '')),
      'Remove hidden control characters.',
    );

// Only a literal endpoint. No interpolation by a CLI, userinfo, traversal, query tokens or fragments.
const endpoint = z
  .string()
  .max(1024)
  .refine((s) => {
    if (!/^https:\/\/[a-zA-Z0-9.-]+(:\d+)?(\/[a-zA-Z0-9._~/-]*)?$/.test(s)) return false;
    try {
      const url = new URL(s);
      return url.href === s || url.href === `${s}/`;
    } catch {
      return false;
    }
  }, 'Use a canonical HTTPS address without credentials, query or fragment.');

const server = z
  .object({
    name: z
      .string()
      .regex(CONNECTOR_NAME_RE)
      .refine((n) => n.toLowerCase() !== HUB_MCP_NAME.toLowerCase(), 'Reserved server name.'),
    transport: z.literal('http'),
    url: endpoint,
    credential: z.enum(['Authorization', 'X-API-Key']).optional(),
  })
  .strict();

const skill = z.object({ name: id, description: text(300), instructions: text(4000) }).strict();

/** Portable cadre-plugin.json v1. All fields are public. No paths, executable setup or inline secrets. */
export const pluginManifest = z
  .object({
    schemaVersion: z.literal(1),
    id,
    name: text(80),
    version: z
      .string()
      .regex(
        /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/,
        'Use a release version such as 1.0.0.',
      ),
    author: text(120),
    description: text(500),
    requires: z.array(text(200)).max(8),
    instructions: text(4000).or(z.literal('')),
    skills: z
      .array(skill)
      .max(8)
      .refine((items) => new Set(items.map((s) => s.name)).size === items.length, 'Use unique skill names.'),
    mcpServers: z.array(server).max(1),
  })
  .strict()
  .refine(
    (m) => !!(m.instructions || m.skills.length || m.mcpServers.length),
    'Include a server, instructions or a skill.',
  );

export type PluginManifest = z.infer<typeof pluginManifest>;

export interface InstalledPlugin {
  manifest: PluginManifest;
  /** Changes even on credential rotation and reinstallation of the same version. */
  revision: string;
}

export const pluginSetup = z
  .object({
    manifest: pluginManifest,
    credential: z
      .string()
      .min(1)
      .max(8192)
      .regex(/^[ -~]+$/)
      .refine((s) => !!s.trim() && !s.includes('${'), 'Enter a literal header value.')
      .optional(),
    revision: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (p) => Boolean(p.manifest.mcpServers[0]?.credential) === (p.credential !== undefined),
    'Supply exactly the credential requested by this version.',
  );

export function newerPluginVersion(next: string, installed: string) {
  const prior = installed.split('.').map(Number);
  for (const [i, n] of next.split('.').map(Number).entries()) {
    if (n !== prior[i]) return n > (prior[i] ?? 0);
  }
  return false;
}
