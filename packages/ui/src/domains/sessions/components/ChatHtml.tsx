import { HTTP } from '@aieditor/shared';
import { createContext, type ReactNode, useState } from 'react';
import { Sheet } from '../../../design/Sheet.tsx';
import { showChatHtml } from '../deviceHtml.ts';

interface HtmlFile {
  name: string;
  html: string;
}

export const ShowChatHtml = createContext<((file: HtmlFile) => void) | null>(null);

/** Host the sheet outside the scrolling transcript and keep it open when a streaming item moves. */
export function ChatHtml({ children }: { children: ReactNode }) {
  const [file, setFile] = useState<HtmlFile | null>(null);
  const [failed, setFailed] = useState(false);
  return (
    <ShowChatHtml.Provider value={setFile}>
      {children}
      {file && (
        <Sheet
          tall
          title={<div className="ell">{file.name}</div>}
          onClose={() => {
            setFile(null);
            setFailed(false);
          }}
        >
          {failed ? (
            <div role="alert">Could not open the isolated viewer. Reload the app and try again.</div>
          ) : (
            <iframe
              key={file.name}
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
