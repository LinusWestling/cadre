import xterm from '@xterm/headless';
import { analyzeScreen, type ScreenRow, type ScreenState } from './gate.ts';

/**
 * A headless terminal emulator fed with everything Claude's PTY prints, so the input gate can
 * read the visible screen (dialogs, input box, placeholder vs draft). Rule 1 of §4.3 needs this
 * because hooks don't announce every dialog. Reliability against the real TUI is UNVERIFIED.
 */
export class HeadlessScreen {
  readonly #term: InstanceType<typeof xterm.Terminal>;
  #pending = Promise.resolve();

  constructor(cols: number, rows: number) {
    this.#term = new xterm.Terminal({ cols, rows, allowProposedApi: true, scrollback: 200 });
  }

  write(data: string): void {
    this.#pending = new Promise((resolve) => this.#term.write(data, resolve));
  }

  resize(cols: number, rows: number): void {
    this.#term.resize(cols, rows);
  }

  /** Waits until every write so far is parsed. */
  async flushed(): Promise<void> {
    let pending: Promise<void>;
    do {
      pending = this.#pending;
      await pending;
    } while (pending !== this.#pending);
  }

  rows(): ScreenRow[] {
    const buf = this.#term.buffer.active;
    const out: ScreenRow[] = [];
    const cell = buf.getNullCell();
    for (let y = 0; y < this.#term.rows; y += 1) {
      const line = buf.getLine(buf.viewportY + y);
      if (!line) continue;
      let text = '';
      const dim: boolean[] = [];
      const bg: boolean[] = [];
      const inverse: boolean[] = [];
      for (let x = 0; x < line.length; x += 1) {
        const c = line.getCell(x, cell);
        if (!c || c.getWidth() === 0) continue;
        const ch = c.getChars() || ' ';
        const d = c.isDim() !== 0;
        const b = !c.isBgDefault();
        const inv = c.isInverse() !== 0;
        for (let k = 0; k < ch.length; k += 1) {
          dim.push(d);
          bg.push(b);
          inverse.push(inv);
        }
        text += ch;
      }
      const trimmed = text.replace(/\s+$/, '');
      const n = trimmed.length;
      out.push({
        text: trimmed,
        dim: dim.slice(0, n),
        bg: bg.slice(0, n),
        inverse: inverse.slice(0, n),
      });
    }
    return out;
  }

  async state(): Promise<ScreenState> {
    await this.flushed();
    return analyzeScreen(this.rows());
  }

  /** Plain text of the screen, for tests and logs. */
  text(): string {
    return this.rows()
      .map((r) => r.text)
      .join('\n');
  }

  dispose(): void {
    this.#term.dispose();
  }
}
