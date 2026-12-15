import { describe, expect, it } from 'vitest';
import { createOpenAtLogin, type LoginItems } from './loginItem.ts';

function fakeApp(openAtLogin = false) {
  const sets: boolean[] = [];
  const app: LoginItems = {
    getLoginItemSettings: () => ({ openAtLogin }),
    setLoginItemSettings: (s) => {
      openAtLogin = s.openAtLogin;
      sets.push(s.openAtLogin);
    },
  };
  return { app, sets };
}

describe('open at login (D78)', () => {
  it('registers the installed app when asked, and removes it again', () => {
    const { app, sets } = fakeApp();
    const item = createOpenAtLogin(app, { packaged: true, platform: 'darwin' });
    item.set(true);
    item.set(true);
    item.set(false);
    expect(sets).toEqual([true, false]);
  });

  it('does not register again what is already registered', () => {
    const { app, sets } = fakeApp(true);
    createOpenAtLogin(app, { packaged: true, platform: 'win32' }).set(true);
    expect(sets).toEqual([]);
  });

  it('never registers a checkout, or on a system without login items', () => {
    const dev = fakeApp();
    createOpenAtLogin(dev.app, { packaged: false, platform: 'darwin' }).set(true);
    const linux = fakeApp();
    createOpenAtLogin(linux.app, { packaged: true, platform: 'linux' }).set(true);
    expect([...dev.sets, ...linux.sets]).toEqual([]);
  });

  it('a system that refuses does not take the app down', () => {
    const app: LoginItems = {
      getLoginItemSettings: () => {
        throw new Error('refused');
      },
      setLoginItemSettings: () => {},
    };
    expect(() => createOpenAtLogin(app, { packaged: true, platform: 'darwin' }).set(true)).not.toThrow();
  });
});
