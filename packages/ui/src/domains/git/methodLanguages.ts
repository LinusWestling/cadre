import { LanguageSupport, StreamLanguage, type StreamParser } from '@codemirror/language';
import { tags } from '@lezer/highlight';

// Each lexer owns string/comment state across lines. Mark method names even in a
// standalone hunk without the surrounding type, or when the library isn't local.
const control =
  /^(?:if|else|when|while|do|for|foreach|switch|catch|using|lock|return|throw|new|sizeof|typeof|nameof|default|checked|unchecked|assert|match|function|func|fn|super|base|this|self|await|yield|defer|synchronized)$/;
const identifier = /^[\p{L}_$][\p{L}\p{N}_$]*[!?]?$/u;
export function methodLanguage<S>(parser: StreamParser<S>) {
  return new LanguageSupport(
    StreamLanguage.define({
      ...parser,
      tokenTable: { ...parser.tokenTable, method: tags.function(tags.variableName) },
      token(stream, state) {
        const kind = parser.token(stream, state);
        // The SQL lexer styles @variables as special strings.
        if (parser.name === 'sql' && /^@\w+$/.test(stream.current()) && !kind?.includes('comment'))
          return 'variableName';
        if (kind && /comment|string|regexp/.test(kind)) return kind;
        const word = stream.current();
        // Swift emits the dot and the member as one token. Leave the name
        // for the next scan so its offsets match the declaration and jump.
        if (parser.name === 'swift' && /^\.\w+$/.test(word) && stream.match(/^\s*\(/, false)) {
          stream.backUp(word.length - 1);
          return 'punctuation';
        }
        if (parser.name === 'shell' || parser.name === 'powershell') {
          if (parser.name === 'shell' && /^\w+$/.test(word) && stream.peek() === '=') return 'variableName';
          if (
            /^[\w-]+$/.test(word) &&
            kind !== 'keyword' &&
            kind !== 'atom' &&
            kind !== 'number' &&
            /(?:^|[;{}|&]|\bfunction)\s*$/i.test(stream.string.slice(0, stream.start))
          )
            return 'method';
          return kind;
        }
        if (
          identifier.test(word) &&
          !control.test(word) &&
          (stream.match(/^\s*(?:<[^;{}()]{1,200}>)?\s*\(/, false) ||
            stream.match(/^\s*<-\s*function\s*\(/, false))
        )
          return 'method';
        return kind;
      },
    }),
  );
}
