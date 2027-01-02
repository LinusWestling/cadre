import { APP_NAME, type UpdateEvent } from '@aieditor/shared';

export interface UpdateChipView {
  label: string;
  tone: 'ac' | 'bad';
  busy: boolean;
  title: string;
}

/** What the top-bar update chip shows; null until a check has something to report. */
export function updateChip(u: UpdateEvent, whenIdle = false): UpdateChipView | null {
  if (u.state === 'store')
    return {
      label: u.installing ? 'Updating…' : 'Update',
      tone: 'ac',
      busy: !!u.installing,
      title: u.installing ? 'Waiting for Microsoft Store' : 'Update with Microsoft Store',
    };
  if (u.state === 'error')
    return {
      label: 'Update issue',
      tone: 'bad',
      busy: false,
      title: u.error ?? 'Could not check for updates',
    };
  if (u.state === 'available')
    return {
      label: 'Downloading update…',
      tone: 'ac',
      busy: false,
      title: `${APP_NAME}${u.version ? ` ${u.version}` : ''} is downloading`,
    };
  if (u.state !== 'downloaded') return null;
  if (u.installing)
    return { label: 'Updating…', tone: 'ac', busy: true, title: 'Installing the update, then restarting' };
  if (whenIdle)
    return {
      label: 'Restarts when idle',
      tone: 'ac',
      busy: false,
      title: 'Installs the update once no session is running. Click to change',
    };
  if (u.installError) return { label: 'Retry update', tone: 'bad', busy: false, title: u.installError };
  return {
    label: 'Update',
    tone: 'ac',
    busy: false,
    title: `Install ${APP_NAME}${u.version ? ` ${u.version}` : ''} and restart`,
  };
}
