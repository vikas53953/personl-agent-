import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WaMissing, type WaBackend, type WaClose, type WaEvents, type WaRawMessage, type WaSocket } from './socket.js';

/**
 * The real WhatsApp socket, on Baileys (npm package `baileys`, the exact version pinned in
 * package.json as an optional dependency). This is the ONLY file that loads it, and only
 * when WHATSAPP_ENABLED=1, through a dynamic import: without the package the agent runs
 * on Telegram alone and every test passes.
 *
 * Written against the type files and source of baileys 7.2.0, read in a scratch folder
 * outside the repo on 10 Dec 2026. Marks:
 *   [read] = seen in that version's .d.ts or lib/*.js
 *   [unverified] = not checked against a live WhatsApp; the owner's first /link is the test.
 *
 * Never connected to WhatsApp from here during the build: no number was linked.
 */

/** In a variable, so TypeScript does not look for the package when it is not installed. */
const PACKAGE = 'baileys';

/** The parts of the library used here. Kept loose on purpose: the package may be absent at build time. */
interface Lib {
  makeWASocket: (config: Record<string, unknown>) => Sock;
  useMultiFileAuthState: (folder: string) => Promise<{ state: unknown; saveCreds: () => Promise<void> }>;
  DisconnectReason: Record<string, number>;
  normalizeMessageContent: (m: unknown) => Msg | undefined;
}

interface Sock {
  ev: { on(event: string, fn: (arg: any) => void): void };
  requestPairingCode(phoneNumber: string): Promise<string>;
  sendMessage(jid: string, content: { text: string }): Promise<{ key?: { id?: string | null } } | undefined>;
  logout(msg?: string): Promise<void>;
  end(error: Error | undefined): Promise<void>;
}

/** WhatsApp's own mark on a forwarded message (ContextInfo in the message proto). Not yet checked against a live link. */
interface Ctx {
  isForwarded?: boolean | null;
  forwardingScore?: number | null;
}

interface Msg {
  conversation?: string | null;
  extendedTextMessage?: { text?: string | null; contextInfo?: Ctx | null } | null;
  imageMessage?: { caption?: string | null; contextInfo?: Ctx | null } | null;
  documentMessage?: { caption?: string | null; contextInfo?: Ctx | null } | null;
  documentWithCaptionMessage?: unknown;
  videoMessage?: unknown;
  audioMessage?: unknown;
  stickerMessage?: unknown;
  ptvMessage?: unknown;
}

interface Upsert {
  type?: string;
  messages?: {
    key?: { remoteJid?: string | null; remoteJidAlt?: string; fromMe?: boolean | null };
    message?: unknown;
    messageTimestamp?: number | { toNumber(): number } | null;
  }[];
}

/** The agent's own folder: this file is dist/src/channels/whatsapp/baileys-socket.js in it. */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/**
 * The library's entry file, by its absolute path in `{root}/node_modules/baileys`. A plain
 * import would also look in every parent folder (/opt/node_modules, /node_modules ...), where
 * anyone could have put a package of that name. Undefined when it is not right there, or when
 * it is a link to somewhere outside the agent's own node_modules.
 */
export function baileysEntry(root: string = ROOT): string | undefined {
  try {
    const modules = realpathSync(join(root, 'node_modules'));
    const own = join(modules, PACKAGE);
    const pkg = JSON.parse(readFileSync(join(own, 'package.json'), 'utf8')) as { name?: unknown; main?: unknown };
    if (pkg.name !== PACKAGE) return undefined;
    const entry = realpathSync(resolve(own, typeof pkg.main === 'string' ? pkg.main : 'index.js'));
    const rel = relative(own, entry);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? entry : undefined;
  } catch {
    return undefined;
  }
}

let lib: Promise<Lib> | undefined;

async function load(): Promise<Lib> {
  const entry = baileysEntry();
  if (!entry) throw new WaMissing();
  lib ??= (import(pathToFileURL(entry).href) as Promise<Record<string, unknown>>).then(
    (m) => {
      // [read] lib/index.d.ts: default export and named `makeWASocket`; the other three are named exports.
      const makeWASocket = (m.makeWASocket ?? m.default) as Lib['makeWASocket'] | undefined;
      if (typeof makeWASocket !== 'function' || typeof m.useMultiFileAuthState !== 'function') throw new WaMissing();
      return {
        makeWASocket,
        useMultiFileAuthState: m.useMultiFileAuthState as Lib['useMultiFileAuthState'],
        DisconnectReason: m.DisconnectReason as Lib['DisconnectReason'],
        normalizeMessageContent: m.normalizeMessageContent as Lib['normalizeMessageContent'],
      };
    },
    () => {
      lib = undefined; // try again after an npm install, without a restart of the import cache
      throw new WaMissing();
    },
  );
  return lib;
}

/** The library logs JIDs and message details at info level. Nothing of it may reach a log (law: no number, JID or text in logs). */
const silent = {
  level: 'silent',
  child: () => silent,
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

function closeReason(update: { lastDisconnect?: { error?: unknown } }, codes: Record<string, number>): WaClose {
  // [read] lib/Types/index.d.ts: the status code sits on the Boom error as output.statusCode.
  const err = update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined;
  const code = err?.output?.statusCode;
  if (code === codes.loggedOut) return 'loggedOut';
  if (code === codes.restartRequired) return 'restart';
  if (code === codes.connectionReplaced) return 'replaced';
  return 'other';
}

function rawMessage(m: NonNullable<Upsert['messages']>[number], normalize: Lib['normalizeMessageContent']): WaRawMessage | undefined {
  const chat = m.key?.remoteJid;
  if (!chat) return undefined;
  // [read] normalizeMessageContent unwraps disappearing, view-once and similar wrappers.
  const c = normalize(m.message);
  let text: string | undefined;
  let media: WaRawMessage['media'];
  if (c) {
    text = c.conversation ?? c.extendedTextMessage?.text ?? undefined;
    if (c.imageMessage) {
      media = 'image';
      text = c.imageMessage.caption ?? undefined;
    } else if (c.documentMessage || c.documentWithCaptionMessage) {
      media = 'document';
      text = c.documentMessage?.caption ?? undefined;
    } else if (c.videoMessage || c.audioMessage || c.stickerMessage || c.ptvMessage) {
      media = 'other';
    }
  }
  const ts = m.messageTimestamp;
  const secs = typeof ts === 'number' ? ts : ts && typeof ts.toNumber === 'function' ? ts.toNumber() : undefined;
  return {
    chat,
    // [read] lib/Types/Message.d.ts: WAMessageKey has remoteJidAlt (the LID or phone id of the same person).
    ...(m.key?.remoteJidAlt ? { chatAlt: m.key.remoteJidAlt } : {}),
    fromMe: m.key?.fromMe === true,
    ...(text ? { text } : {}),
    ...(media ? { media } : {}),
    ...(c && [c.extendedTextMessage, c.imageMessage, c.documentMessage].some((x) => x?.contextInfo?.isForwarded === true || (x?.contextInfo?.forwardingScore ?? 0) > 0) ? { forwarded: true } : {}),
    at: secs ? new Date(secs * 1000) : new Date(),
  };
}

export const baileysBackend: WaBackend = {
  linked(dir: string): boolean {
    // [read] lib/Utils/use-multi-file-auth-state.js keeps the credentials in creds.json;
    // lib/Socket/messages-recv.js sets creds.registered = true once the phone accepts the pairing code.
    try {
      const creds = JSON.parse(readFileSync(join(dir, 'creds.json'), 'utf8')) as { registered?: unknown };
      return creds.registered === true;
    } catch {
      return false;
    }
  },

  async connect(dir: string, events: WaEvents): Promise<WaSocket> {
    const b = await load();
    // [read] useMultiFileAuthState(folder) -> { state, saveCreds }. It is marked deprecated in 7.2.0
    // in favour of useSqliteAuthState, which needs the native better-sqlite3; the spec picks this one.
    const { state, saveCreds } = await b.useMultiFileAuthState(dir);
    const sock = b.makeWASocket({
      auth: state,
      logger: silent,
      // [read] SocketConfig: no "online" presence on connect, so his phone keeps its notifications.
      markOnlineOnConnect: false,
      // [read] SocketConfig.syncFullHistory: do not ask the phone for its whole history.
      // shouldSyncHistoryMessage is left at its default: 7.2.0 warns that turning all sync off breaks LID mappings.
      syncFullHistory: false,
      // [read] SocketConfig.getMessage: used for retries of messages we sent. We keep none, so none is resent.
      getMessage: async () => undefined,
    });
    // [read] Types/Events.d.ts: 'creds.update', 'connection.update', 'messages.upsert', 'call'.
    sock.ev.on('creds.update', () => {
      void saveCreds().catch(() => undefined);
    });
    sock.ev.on('connection.update', (u: { connection?: string; qr?: string; lastDisconnect?: { error?: unknown } }) => {
      // [read] lib/Socket/socket.js emits { qr } only once the server asked this device to pair,
      // with the socket open: the moment requestPairingCode can be sent. [unverified] against a live phone.
      if (u.qr) events.readyToLink();
      if (u.connection === 'open') events.open();
      if (u.connection === 'close') events.close(closeReason(u, b.DisconnectReason));
    });
    sock.ev.on('messages.upsert', (u: Upsert) => {
      // 'notify' is a new message; 'append' is history or our own sends. Only new ones are read.
      if (u.type !== 'notify') return;
      for (const m of u.messages ?? []) {
        const raw = rawMessage(m, b.normalizeMessageContent);
        if (raw) events.message(raw);
      }
    });
    sock.ev.on('call', (calls: { status?: string }[]) => {
      // [read] WACallEvent[] with status 'offer', 'ringing', ... Each new call is logged as a drop;
      // nothing is sent back, not even a reject (law 11).
      for (const c of calls ?? []) if (c.status === 'offer') events.call();
    });
    return {
      // [read] requestPairingCode(phoneNumber: string, customPairingCode?: string): Promise<string>. [unverified] live.
      requestPairingCode: (digits) => sock.requestPairingCode(digits),
      async sendText(jid, text) {
        // [read] sendMessage(jid, { text }) -> WAMessage | undefined. Sending to a phone id when WhatsApp
        // now uses LIDs: [unverified]; v7 is said to map it.
        const sent = await sock.sendMessage(jid, { text });
        return sent?.key?.id ?? undefined;
      },
      // [read] logout(msg?) sends remove-companion-device and closes with loggedOut.
      logout: () => sock.logout(),
      end: () => {
        void sock.end(undefined).catch(() => undefined);
      },
    };
  },
};
