import type { Button, Channel, ChannelAdapter, InboundMessage, OutboundMessage } from '../types.js';

/**
 * Several chat apps behind the one adapter the app and the scheduler hold. Each message
 * goes out on the channel it names. The first adapter (Telegram) is the main one: its
 * message ids and tap ids pass through unchanged; the others' carry their channel name
 * in front, so an edit or a tap answer finds its way back.
 */
export class ChannelRouter implements ChannelAdapter {
  readonly channel: Channel;
  private all: ChannelAdapter[];

  constructor(
    private main: ChannelAdapter,
    others: ChannelAdapter[] = [],
    private log: (line: string) => void = () => {},
  ) {
    this.channel = main.channel;
    this.all = [main, ...others];
  }

  /** The main channel must start. Another one failing (WhatsApp down) never stops it. */
  async start(onMessage: (m: InboundMessage) => Promise<void>): Promise<void> {
    await this.main.start(onMessage);
    for (const a of this.all) {
      if (a === this.main) continue;
      const tagged = (m: InboundMessage) =>
        onMessage(m.tap?.ackId ? { ...m, tap: { ...m.tap, ackId: `${a.channel}:${m.tap.ackId}` } } : m);
      a.start(tagged).catch((e) => this.log(`${a.channel} did not start (${e instanceof Error ? e.name : 'error'}); ${this.main.channel} carries on`));
    }
  }

  stop(): void {
    for (const a of this.all) a.stop();
  }

  /** A message with files, made again by the adapter it came through. */
  revive(raw: string, channel: Channel = this.main.channel): InboundMessage | undefined {
    return this.all.find((x) => x.channel === channel)?.revive?.(raw);
  }

  private pick(channel: Channel): ChannelAdapter {
    const a = this.all.find((x) => x.channel === channel);
    if (!a) throw new Error(`no ${channel} adapter`);
    return a;
  }

  /** The adapter and the bare id, from an id this router handed out. */
  private split(id: string): [ChannelAdapter, string] {
    for (const a of this.all) {
      if (a !== this.main && id.startsWith(`${a.channel}:`)) return [a, id.slice(a.channel.length + 1)];
    }
    return [this.main, id];
  }

  async send(m: OutboundMessage): Promise<string | undefined> {
    const a = this.pick(m.channel);
    const id = await a.send(m);
    // Another channel's message always gets an id, so its card outcome can still be told (WhatsApp edits by sending).
    return a === this.main ? id : `${a.channel}:${id ?? ''}`;
  }

  /** S3-T1: a voice note, on a channel that can send one. Others are skipped quietly: the text answer stands. */
  async sendVoice(to: string, ogg: Uint8Array, channel: Channel = this.main.channel): Promise<void> {
    await this.pick(channel).sendVoice?.(to, ogg);
  }

  /** Hands: a picture or a file, on a channel that can send one. Fails loudly on one that cannot, so the model is told. */
  async sendPhoto(to: string, image: Uint8Array, caption?: string, channel: Channel = this.main.channel, replyTo?: string): Promise<string | undefined> {
    const a = this.pick(channel);
    if (!a.sendPhoto) throw new Error('this chat app cannot take a picture from here');
    return a.sendPhoto(to, image, caption, channel, replyTo);
  }

  async sendFile(to: string, name: string, bytes: Uint8Array, caption?: string, channel: Channel = this.main.channel, replyTo?: string): Promise<string | undefined> {
    const a = this.pick(channel);
    if (!a.sendFile) throw new Error('this chat app cannot take a file from here');
    return a.sendFile(to, name, bytes, caption, channel, replyTo);
  }

  /** A reaction or a typing sign, on a channel that has one. Others are skipped quietly. */
  async react(to: string, messageId: string, emoji: string, channel: Channel = this.main.channel): Promise<void> {
    await this.pick(channel).react?.(to, messageId, emoji);
  }

  /** Takes the reaction off again, on a channel that can. Without this the "seen" eyes put on arrival could never come off. */
  async unreact(to: string, messageId: string, channel: Channel = this.main.channel): Promise<void> {
    await this.pick(channel).unreact?.(to, messageId);
  }

  /** An answer shown while it is written, on a channel that can show one. Others are skipped quietly. */
  async draft(to: string, draftId: number, text: string, channel: Channel = this.main.channel): Promise<void | false> {
    const on = this.pick(channel);
    return on.draft ? on.draft(to, draftId, text) : false;
  }

  async typing(to: string, channel: Channel = this.main.channel): Promise<void> {
    await this.pick(channel).typing?.(to);
  }

  async edit(to: string, messageId: string, text: string, buttonRows?: Button[][]): Promise<void> {
    const [a, id] = this.split(messageId);
    await a.edit?.(to, id, text, buttonRows);
  }

  /** Only where the chat app can take a message away; elsewhere it fails, and the caller changes the text instead. */
  async remove(to: string, messageId: string): Promise<void> {
    const [a, id] = this.split(messageId);
    if (!a.remove) throw new Error('this chat app cannot take a message away');
    await a.remove(to, id);
  }

  async ack(ackId: string, text?: string): Promise<void> {
    const [a, id] = this.split(ackId);
    await a.ack?.(id, text);
  }
}
