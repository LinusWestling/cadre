import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Runs before the app. A page opened through remote access gets nothing: the phone signs in by pairing. */
const tokenScript = (token) => `if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
  const meta = document.createElement('meta');
  meta.name = 'dev-token';
  meta.content = ${JSON.stringify(token)};
  document.head.append(meta);
}
`;

/**
 * The built UI for a QA run, in `uiDir`: the files of `dist` (linked) and an index page that signs itself in on
 * this computer, as under `npm run dev`. So the URL also works without `#token=…`, and the app's own Preview
 * tab can show the run. Mock agents and a throwaway data dir only.
 */
export function stageUi(dist, uiDir, token) {
  rmSync(uiDir, { recursive: true, force: true });
  mkdirSync(uiDir, { recursive: true });
  for (const name of readdirSync(dist))
    if (name !== 'index.html') symlinkSync(path.join(dist, name), path.join(uiDir, name));
  writeFileSync(path.join(uiDir, 'qa-token.js'), tokenScript(token));
  writeFileSync(
    path.join(uiDir, 'index.html'),
    readFileSync(path.join(dist, 'index.html'), 'utf8').replace(
      '<head>',
      '<head><script src="/qa-token.js"></script>',
    ),
  );
}

/** Electron hands its window the token itself, so a desktop run keeps the plain UI. */
export const qaUiEnv = (prefix, uiDir, desktop) => (desktop ? {} : { [`${prefix}_UI_DIR`]: uiDir });
