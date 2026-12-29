import type { LanguageSupport, StringStream } from '@codemirror/language';
import { tags as t, tagHighlighter } from '@lezer/highlight';
import { useEffect, useState } from 'react';
import { fallback } from './fallback.ts';
import { methodLanguage } from './methodLanguages.ts';
import './syntax.css';

type Load = () => Promise<LanguageSupport>;
const languages = new Map<string, { name: string; load: Load }>();
function register(keys: string, name: string, load: Load) {
  let pending: ReturnType<Load> | undefined;
  const entry = {
    name,
    load: () =>
      (pending ??= load().catch((error) => {
        pending = undefined;
        throw error;
      })),
  };
  for (const key of keys.split(' ')) languages.set(key, entry);
}

const js = (typescript: boolean, jsx: boolean) => async () =>
  (await import('@codemirror/lang-javascript')).javascript({ typescript, jsx });
register('ts mts cts typescript', 'TypeScript', js(true, false));
register('tsx', 'TypeScript React', js(true, true));
register('js mjs cjs javascript', 'JavaScript', js(false, false));
register('jsx', 'JavaScript React', js(false, true));
register('json', 'JSON', async () => (await import('@codemirror/lang-json')).json());
register('css', 'CSS', async () => (await import('@codemirror/lang-css')).css());
register('htm html', 'HTML', async () => (await import('@codemirror/lang-html')).html());
register('md markdown', 'Markdown', async () => (await import('@codemirror/lang-markdown')).markdown());
register('py pyw pyi python', 'Python', async () => (await import('@codemirror/lang-python')).python());
register('yml yaml', 'YAML', async () => (await import('@codemirror/lang-yaml')).yaml());

const methodFiles = new Set<string>();
function registerMethods(keys: string, name: string, load: Load) {
  register(keys, name, load);
  for (const key of keys.split(' ')) methodFiles.add(key);
}
const family =
  (key: 'c' | 'cpp' | 'csharp' | 'java' | 'kotlin' | 'scala' | 'objectiveC' | 'objectiveCpp' | 'dart') =>
  async () =>
    methodLanguage((await import('@codemirror/legacy-modes/mode/clike'))[key]);
registerMethods('cs csx csharp c#', 'C#', family('csharp'));
registerMethods('java', 'Java', family('java'));
registerMethods('kt kts kotlin', 'Kotlin', family('kotlin'));
registerMethods('scala sc', 'Scala', family('scala'));
registerMethods('dart', 'Dart', family('dart'));
registerMethods('c h', 'C', family('c'));
registerMethods('cc cpp cxx hpp hh hxx c++', 'C++', family('cpp'));
registerMethods('m', 'Objective-C', family('objectiveC'));
registerMethods('mm', 'Objective-C++', family('objectiveCpp'));
registerMethods('go', 'Go', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/go')).go),
);
registerMethods('swift', 'Swift', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/swift')).swift),
);
registerMethods('rs rust', 'Rust', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/rust')).rust),
);
registerMethods('rb ruby', 'Ruby', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/ruby')).ruby),
);
registerMethods('lua', 'Lua', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/lua')).lua),
);
registerMethods('r', 'R', async () => methodLanguage((await import('@codemirror/legacy-modes/mode/r')).r));
type PhpState = { tokenize: ((stream: StringStream, state: PhpState) => string) | null };
registerMethods('php phtml', 'PHP', async () => {
  const { clike } = await import('@codemirror/legacy-modes/mode/clike');
  return methodLanguage(
    clike({
      name: 'php',
      hooks: {
        '#': (stream: StringStream) => {
          if (stream.peek() === '[') return false;
          stream.skipToEnd();
          return 'comment';
        },
        '<': (stream: StringStream, state: PhpState) => {
          const start = stream.match(/^<<[ \t]*(['"]?)([a-zA-Z_]\w*)\1\s*$/);
          if (!start || typeof start === 'boolean') return false;
          const end = new RegExp(`^\\s*${start[2]}(?!\\w)`);
          state.tokenize = (line, next) => {
            if (!line.string.slice(0, line.pos).trim() && line.match(end)) next.tokenize = null;
            else line.skipToEnd();
            return 'string';
          };
          return 'string';
        },
      },
      keywords: Object.fromEntries(
        'class namespace use interface public private protected static function return if else throw new foreach while echo try catch finally match abstract extends implements readonly yield'
          .split(' ')
          .map((key) => [key, true]),
      ),
    }),
  );
});

registerMethods('sql', 'SQL', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/sql')).msSQL),
);
registerMethods('sh bash zsh', 'Shell', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/shell')).shell),
);
registerMethods('ps1 psm1 powershell', 'PowerShell', async () =>
  methodLanguage((await import('@codemirror/legacy-modes/mode/powershell')).powerShell),
);

register('fs fsx vue svelte scss less', 'Code', async () => fallback);

export function supportsDefinitions(path: string) {
  return (
    /\.(?:[cm]?[jt]sx?|py[wi]?)$/i.test(path) ||
    methodFiles.has(path.slice(path.lastIndexOf('.') + 1).toLowerCase())
  );
}

export function languageFor(path: string) {
  return languages.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase());
}

/** Static views can show the original text while the grammar loads. */
export function useLanguage(path: string) {
  const entry = languageFor(path);
  const [ready, setReady] = useState<{ entry: typeof entry; support?: LanguageSupport }>();
  useEffect(() => {
    if (!entry) return;
    let live = true;
    void entry.load().then(
      (support) => {
        if (live) setReady({ entry, support });
      },
      () => {
        if (live) setReady({ entry });
      },
    );
    return () => {
      live = false;
    };
  }, [entry]);
  const current = ready?.entry === entry;
  return { support: current ? ready?.support : undefined, loading: !!entry && !current };
}

export const colours = tagHighlighter([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.operatorKeyword], class: 'syn-keyword' },
  { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], class: 'syn-string' },
  { tag: [t.number, t.bool, t.null, t.atom, t.color], class: 'syn-number' },
  { tag: t.comment, class: 'syn-comment' },
  {
    tag: [
      t.function(t.variableName),
      t.function(t.propertyName),
      t.definition(t.function(t.variableName)),
      t.definition(t.propertyName),
      t.propertyName,
      t.attributeName,
    ],
    class: 'syn-function',
  },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], class: 'syn-type' },
  { tag: t.heading, class: 'syn-heading' },
  { tag: [t.link, t.url], class: 'syn-function' },
]);
