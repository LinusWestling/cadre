import { LanguageSupport, StreamLanguage } from '@codemirror/language';

const KEYWORDS =
  'export|function|const|let|var|return|if|else|for|while|import|from|type|interface|class|new|await|async|null|true|false|undefined|def|self|None|fn|pub|use|struct|impl|enum|switch|case|break|throw|try|catch|extends|static|func|fun|void|public|private|internal|protected|final|override|mut|val|guard|defer|protocol|throws|package|do|int|double|bool|String|using|namespace|go|range|map|chan';
export const TOKEN = new RegExp(
  `(\\/\\/.*$)|("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`(?:[^\`\\\\]|\\\\.)*\`)|\\b(${KEYWORDS})\\b|(\\b\\d+(?:\\.\\d+)?\\b)`,
  'g',
);

// Share the diff's lightweight colouring where there isn't a full grammar.
// Consume the gaps as well as tokens so a long line isn't searched once per character.
export const fallback = new LanguageSupport(
  StreamLanguage.define({
    token(stream) {
      if (stream.string.length > 4096) {
        stream.skipToEnd();
        return null;
      }
      TOKEN.lastIndex = stream.pos;
      const match = TOKEN.exec(stream.string);
      if (!match) {
        stream.skipToEnd();
        return null;
      }
      if (match.index > stream.pos) {
        stream.pos = match.index;
        return null;
      }
      stream.pos = TOKEN.lastIndex;
      return match[1] ? 'comment' : match[2] ? 'string' : match[3] ? 'keyword' : 'number';
    },
  }),
);
