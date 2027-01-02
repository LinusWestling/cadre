import { readFileSync } from 'node:fs';
import path from 'node:path';
import { envVar } from '@aieditor/shared';
import { describe, expect, it } from 'vitest';
import { readAccount, readGrant } from '../src/modules/account/api.ts';
import { deviceOf, markOf, roomOf, standIn } from '../src/modules/account/device.ts';
import { readDevices, readProof, readSubscription } from '../src/modules/account/subscriptionApi.ts';
import { answers, calls, code, otherState, port, state } from './support/accountExamples.ts';

describe('answers about a session', () => {
  it.each(answers)('$status $type $body → $does', ({ does, ...answer }) => {
    const meaning = readAccount(answer);
    expect(typeof meaning === 'object' ? 'show' : meaning).toBe(does);
    // Nothing else of an answer is taken.
    if (typeof meaning === 'object') expect(Object.keys(meaning).sort()).toEqual(['email', 'user', 'way']);
  });
});

/**
 * The service's own examples are not part of this repository. Whoever has them sets this to their folder, and the
 * copies here are compared to them. Nothing of them is printed but what differs.
 */
const folder = process.env[envVar('ACCOUNT_CONTRACT')];

describe.skipIf(!folder)('the service’s own examples', () => {
  const read = (file: string) => JSON.parse(readFileSync(path.join(folder!, file), 'utf8'));
  /** Two files may use other made-up values and words for the same example. */
  const same = (value: unknown, names: [string, string][]) =>
    names.reduce((text, [from, to]) => text.replaceAll(from, to), JSON.stringify(value));

  it('has the same calls to the app, with the same outcome', () => {
    const theirs = read('callback.json');
    const other = new URLSearchParams(
      theirs.desktop.find(
        (c: { request: { body: string } }) =>
          /state=/.test(c.request.body) && !c.request.body.includes(theirs.waiting.state),
      ).request.body,
    ).get('state')!;
    const list = (all: { request: object; does: string }[], names: [string, string][]) =>
      all.map(({ request, does }) => same([request, does], names)).sort();
    expect(
      list(calls, [
        [code, 'CODE'],
        [state, 'STATE'],
        [otherState, 'OTHER'],
        [`${port}`, 'PORT'],
        [`${port + 1}`, 'NEXT'],
      ]),
    ).toEqual(
      list(theirs.desktop, [
        [theirs.code, 'CODE'],
        [theirs.waiting.state, 'STATE'],
        [other, 'OTHER'],
        [`${theirs.waiting.port}`, 'PORT'],
        [`${theirs.waiting.port + 1}`, 'NEXT'],
      ]),
    );
    expect(theirs.waiting.seconds).toBe(3600);
  });

  it('has the same answers about a session, with the same meaning', () => {
    const list = (all: typeof answers) =>
      all
        .map(({ status, type, body, does }) => {
          const { user, email } = (body ?? {}) as { user?: string; email?: string };
          return same(
            [status, type, body, does],
            [
              ...(user && user.length > 1 ? ([[user, 'USER']] as [string, string][]) : []),
              ...(email ? ([[email, 'EMAIL']] as [string, string][]) : []),
            ],
          );
        })
        .sort();
    expect(list(answers)).toEqual(list(read('callback.json').account));
  });

  it('reads every example of a grant and a session as the service means it', () => {
    type Line = {
      case: string;
      path: string;
      method: string;
      headers: Record<string, string>;
      body: object;
      status: number;
      answer: unknown;
    };
    const lines = (read('http.json') as Line[]).filter((l) => l.method === 'POST' && !l.headers.origin);
    const answer = (l: Line) => ({ status: l.status, type: 'application/json', body: l.answer });
    const tokens = lines.filter((l) => l.path === '/token');
    expect(tokens.length).toBeGreaterThan(4);
    for (const line of tokens)
      expect(Boolean(readGrant(answer(line)).session && readGrant(answer(line)).person), line.case).toBe(
        line.status === 200,
      );
    const good = tokens.find((l) => l.status === 200)!;
    expect(Object.keys(good.body).sort()).toEqual(['client', 'code', 'redirect', 'verifier']);
    const accounts = lines.filter((l) => l.path === '/account');
    expect(accounts.length).toBeGreaterThan(4);
    for (const line of accounts) {
      const meaning = readAccount(answer(line));
      const want = { 200: 'show', 401: 'out' }[line.status] ?? 'keep';
      expect(typeof meaning === 'object' ? 'show' : meaning, line.case).toBe(want);
    }
  });

  it('are all understood where they are about a subscription', () => {
    const readers: Record<string, (said: { status: number; type: string; body: unknown }) => unknown> = {
      '/subscription': readSubscription,
      '/proof': readProof,
      '/devices/remove': readDevices,
    };
    const own = ['session', 'route', 'unpaid', 'places'];
    const seen = new Set<string>();
    for (const line of read('selling.json')) {
      const reader = readers[line.path];
      if (!reader) continue;
      const said = reader({ status: line.status, type: 'application/json', body: line.answer });
      const word = line.answer?.error;
      seen.add(`${line.path} ${word ?? 'ok'}`);
      if (line.status === 200) expect(typeof said, line.case).toBe('object');
      else expect(said, line.case).toBe(own.includes(word) ? word : 'later');
    }
    for (const one of [
      '/subscription ok',
      '/proof ok',
      '/proof unpaid',
      '/proof places',
      '/devices/remove ok',
    ])
      expect(seen).toContain(one);
  });

  it('call a device, a room and an account the same', () => {
    const { room, devices, paired } = read('proof.json');
    expect(roomOf(room.id)).toBe(room.digest);
    for (const { user, mark, value, ref } of devices) {
      expect(markOf(user)).toBe(mark);
      expect(deviceOf(user, value)).toBe(ref);
    }
    expect(deviceOf(devices[0].user, standIn(paired.peer))).toBe(paired.ref);
  });
});
