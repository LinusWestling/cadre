/**
 * What the app and the account service agree on, as examples. Made-up values. `account-contract.test.ts` compares them
 * to the service's own examples where those are at hand.
 */
export const state = 'c3RhdGUtb2YtYS1tYWRlLXVwLXBlcnNvbi1pbi10ZXN';
export const otherState = 'x'.repeat(43);
export const code = 'Y29k'.repeat(20);
export const port = 51234;

const form = 'application/x-www-form-urlencoded';
const body = `code=${code}&state=${state}`;
const good = { method: 'POST', path: '/signed-in', host: `127.0.0.1:${port}`, type: form, body };
const ignore = (says: string, change: Partial<typeof good>) => ({
  says,
  request: { ...good, ...change },
  does: 'ignore' as 'ignore' | 'take',
});

/** Calls to the port of an app that waits for `state`. */
export const calls = [
  { ...ignore('the form', {}), does: 'take' as const },
  { ...ignore('the form with a charset', { type: `${form};charset=UTF-8` }), does: 'take' as const },
  ignore('a link', { method: 'GET', path: `/signed-in?${body}`, body: '' }),
  ignore('the root', { path: '/' }),
  ignore('a trailing slash', { path: '/signed-in/' }),
  ignore('a query', { path: '/signed-in?x=1' }),
  ignore('localhost as Host', { host: `localhost:${port}` }),
  ignore('a name as Host', { host: `example.test:${port}` }),
  ignore('the next port as Host', { host: `127.0.0.1:${port + 1}` }),
  ignore('a Host without a port', { host: '127.0.0.1' }),
  ignore('JSON', { type: 'application/json', body: JSON.stringify({ code, state }) }),
  ignore('another state', { body: body.replace(state, otherState) }),
  ignore('only a code', { body: `code=${code}` }),
  ignore('state twice', { body: `${body}&state=${state}` }),
  ignore('code twice', { body: `${body}&code=${code}` }),
  ignore('one field more', { body: `${body}&x=1` }),
  ignore('a longer code', { body: body.replace(code, `${code}=`) }),
  ignore('a body over 4 KiB', { body: `${body}&x=${'y'.repeat(4096)}` }),
];

const json = 'application/json';
const view = { user: 'AAECAwQFBgcICQoLDA0ODw', email: 's•••@example.test', way: 'google' };
const answer = (status: number, type: string | null, content: unknown, does: 'show' | 'out' | 'keep') => ({
  status,
  type,
  body: content,
  does,
});

/** Answers about a session: show the account, sign out here, or keep everything as it was. */
export const answers = [
  answer(200, json, view, 'show'),
  answer(200, 'Application/JSON; charset=utf-8', view, 'show'),
  answer(200, json, { ...view, way: 'password', more: 1 }, 'show'),
  answer(401, json, { error: 'session' }, 'out'),
  answer(401, 'text/html', null, 'keep'),
  answer(401, 'text/html', { error: 'session' }, 'keep'),
  answer(401, json, { error: 'unauthorized' }, 'keep'),
  answer(403, json, { error: 'session' }, 'keep'),
  answer(200, json, {}, 'keep'),
  answer(200, json, null, 'keep'),
  answer(200, json, { user: null, email: null, way: null }, 'keep'),
  answer(200, json, { ...view, user: 'u' }, 'keep'),
  answer(200, json, { ...view, email: '' }, 'keep'),
  answer(200, json, { ...view, way: 'mailbox' }, 'keep'),
  answer(200, 'application/jsonx', view, 'keep'),
  answer(200, null, view, 'keep'),
  answer(200, 'text/html', null, 'keep'),
  answer(204, json, view, 'keep'),
  answer(429, 'text/html', null, 'keep'),
  answer(503, json, { error: 'unavailable' }, 'keep'),
  answer(0, null, null, 'keep'),
];
