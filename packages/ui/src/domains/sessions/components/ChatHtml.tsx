import { HTTP } from '@aieditor/shared';
import { createContext, type ReactNode, useState } from 'react';
import { Sheet } from '../../../design/Sheet.tsx';
import { showChatHtml } from '../deviceHtml.ts';

interface HtmlFile {
  name: string;
  html: string;
}

type Selection = HtmlFile & { id: number };

export function htmlSelections(show: (file: Selection | null) => void) {
  let latest = 0;
  return {
    begin() {
      const id = ++latest;
      return (file: HtmlFile) => {
        if (id === latest) show({ ...file, id });
      };
    },
    close() {
      latest++;
      show(null);
    },
  };
}

export const ShowChatHtml = createContext<ReturnType<typeof htmlSelections> | null>(null);

/** Host the sheet outside the scrolling transcript and keep it open when a streaming item moves. */
export function ChatHtml({ children }: { children: ReactNode }) {
  const [file, setFile] = useState<Selection | null>(null);
  const [failed, setFailed] = useState(false);
  const [viewer] = useState(() =>
    htmlSelections((next) => {
      setFailed(false);
      setFile(next);
    }),
  );
  return (
    <ShowChatHtml.Provider value={viewer}>
      {children}
      {file && (
        <Sheet tall title={<div className="ell">{file.name}</div>} onClose={viewer.close}>
          {failed ? (
            <div role="alert">Could not open the isolated viewer. Reload the app and try again.</div>
          ) : (
            <iframe
              key={file.id}
              className="chat-html-frame"
              title="HTML file"
              referrerPolicy="no-referrer"
              src={HTTP.chatHtmlFrame}
              onLoad={(e) => {
                if (!showChatHtml(e.currentTarget, file.html)) setFailed(true);
              }}
            />
          )}
        </Sheet>
      )}
    </ShowChatHtml.Provider>
  );
}
