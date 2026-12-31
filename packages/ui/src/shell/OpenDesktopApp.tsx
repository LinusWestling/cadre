import { APP_NAME } from '@aieditor/shared';
import { Empty } from '../design/layout.tsx';

/** A window without a desktop token: there is nothing to connect to from here. */
export function OpenDesktopApp() {
  return (
    <Empty icon="monitor" title={`Open the ${APP_NAME} desktop app`} testId="open-desktop-app">
      This page only works inside {APP_NAME} on your computer.
    </Empty>
  );
}
