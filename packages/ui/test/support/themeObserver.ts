import { vi } from 'vitest';

/** Deliver only mutations watched on the real subscription's target and attribute filter. */
export function themeObserver() {
  const root = { dataset: { theme: 'dark' } };
  vi.stubGlobal('document', { documentElement: root });
  let notify = (_attribute: string) => {};
  vi.stubGlobal(
    'MutationObserver',
    class {
      private callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe(node: unknown, options: MutationObserverInit) {
        notify = (attribute) => {
          if (node === root && options.attributes && options.attributeFilter?.includes(attribute))
            this.callback();
        };
      }
      disconnect() {
        notify = () => {};
      }
    },
  );
  return (attribute: string) => notify(attribute);
}
