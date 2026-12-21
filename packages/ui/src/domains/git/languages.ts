import type { LanguageSupport } from '@codemirror/language';
import { tags as t, tagHighlighter } from '@lezer/highlight';
import { useEffect, useState } from 'react';
import { fallback } from './fallback.ts';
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

register(
  'c h m mm cc cpp cxx hpp cs fs fsx dart go java kt kts lua php rb rs scala sh bash zsh sql swift vue svelte scss less',
  'Code',
  async () => fallback,
);

export function languageFor(path: string) {
  return languages.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase());
}

/** Static views can show the original text while the grammar loads. */
export function useLanguage(path: string) {
  const entry = languageFor(path);
  const [ready, setReady] = useState<{ entry: typeof entry; support: LanguageSupport }>();
  useEffect(() => {
    if (!entry) return;
    let live = true;
    void entry.load().then(
      (support) => {
        if (live) setReady({ entry, support });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [entry]);
  return ready && ready.entry === entry ? ready.support : undefined;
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
