/** Connectors: MCP servers the app adds to every agent session, whatever the harness. */
import { z } from 'zod';
import {
  CONNECTOR_NAME_RE,
  CONNECTOR_TRANSPORTS,
  type Connector,
  type ConnectorCheck,
} from '../domain/connectors.ts';
import { type InstalledPlugin, pluginSetup } from '../domain/plugins.ts';
import type { ConnectorProposal } from '../hubTools.ts';
import { def } from './def.ts';
import { empty } from './schemas.ts';

const name = z.string().regex(CONNECTOR_NAME_RE, 'use letters, digits, - and _ (max 64)');
/** A value, or `null` to keep the value already stored under that name (the client never holds stored values). */
const secrets = z.record(z.string().min(1).max(256), z.string().max(8192).nullable());

const connector = z
  .object({
    name,
    enabled: z.boolean(),
    transport: z.enum(CONNECTOR_TRANSPORTS),
    command: z.string().min(1).max(4096).optional(),
    args: z.array(z.string().max(4096)).max(64).optional(),
    url: z.string().min(1).max(4096).optional(),
    env: secrets.optional(),
    headers: secrets.optional(),
  })
  .strict();

export const connectorMethods = {
  'plugins.list': def<InstalledPlugin[]>()(empty, 'desktop'),
  'plugins.save': def<null>()(pluginSetup, 'desktop'),
  'plugins.test': def<ConnectorCheck>()(pluginSetup, 'desktop'),
  'plugins.remove': def<null>()(z.object({ id: name, revision: z.string().uuid() }).strict(), 'desktop'),
  'connectors.proposals': def<ConnectorProposal[]>()(empty, 'desktop'),
  'connectors.respond': def<null>()(
    z.object({ id: z.string().uuid(), connector: connector.optional() }).strict(),
    'desktop',
  ),
  'connectors.list': def<Connector[]>()(empty, 'device'),
  /** Add a connector, or replace the one called `replaces` (which may also rename it). */
  'connectors.save': def<Connector[]>()(
    z
      .object({
        replaces: name.optional(),
        connector,
        reviewedEndpoints: z.array(name).max(32).optional(),
      })
      .strict(),
    'desktop',
  ),
  /**
   * Connect to a server as an agent would and report what happened: the stored connector `name`, or a
   * `connector` from the form before it is saved (`replaces`: the stored one its `null` values come from).
   * Starts the connector's command on this computer, so only the desktop may ask.
   */
  'connectors.test': def<ConnectorCheck>()(
    z
      .object({
        name: name.optional(),
        connector: connector.optional(),
        replaces: name.optional(),
        reviewedEndpoints: z.array(name).max(32).optional(),
      })
      .strict()
      .refine((p) => (p.name === undefined) !== (p.connector === undefined), 'give a name or a connector'),
    'desktop',
  ),
  'connectors.setEnabled': def<Connector[]>()(z.object({ name, enabled: z.boolean() }).strict(), 'desktop'),
  'connectors.remove': def<Connector[]>()(z.object({ name }).strict(), 'desktop'),
} as const;
