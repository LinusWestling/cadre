/** Only the last streaming agent item on this authenticated, ordered connection can supply a prefix.
 * Send other replacements and the first item on a new channel in full. No cache across reconnects. */
export class ConnectText {
  private last?: { key: string; text: string };

  convert(json: string, encode: boolean): string {
    if (!json.includes('"session.item"')) return json;
    const frame = JSON.parse(json);
    if (frame.type !== 'event' || frame.topic !== 'session.item') return json;
    const item = frame.data?.item;
    if (item?.kind !== 'agent' || typeof item.text !== 'string') return json;
    const key = JSON.stringify([frame.data.sessionId, item.id]);
    const previous = this.last?.key === key ? this.last.text : undefined;
    let changed = false;
    if (encode) {
      this.last = item.text.length <= 512 * 1024 ? { key, text: item.text } : undefined;
      if (
        frame.data.op === 'replace' &&
        previous &&
        previous.length > 64 &&
        this.last &&
        item.text.startsWith(previous)
      ) {
        frame.prefix = previous.length;
        item.text = item.text.slice(previous.length);
        changed = true;
      }
    } else {
      if (frame.prefix !== undefined) {
        if (!previous || frame.prefix !== previous.length || frame.data.op !== 'replace')
          throw new Error('Invalid text delta');
        item.text = previous + item.text;
        if (item.text.length > 1024 * 1024) throw new Error('Oversize text delta');
        delete frame.prefix;
        changed = true;
      }
      this.last = item.text.length <= 512 * 1024 ? { key, text: item.text } : undefined;
    }
    return changed ? JSON.stringify(frame) : json;
  }
}
