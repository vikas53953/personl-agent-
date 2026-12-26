import { createServer, type Server } from 'node:http';

/**
 * A stand-in for Anthropic's server on this PC (docs/feel/M13-plan-limit.md), for "@limit:" lines of a chat. While a limit is
 * set it refuses each request with the headers a used-up plan gets; after "@limit:off" it answers "ok, back". No AI.
 * The real Claude Code runs against it with a made-up sign-in, so the owner's own is not sent here.
 */
export class LimitServer {
  private server: Server | undefined;
  private limit: { claim: string; ends: number } | undefined;
  /** How many requests were refused. */
  refused = 0;

  /** "@limit:five_hour:90" refuses from now on and says that it ends in 90 minutes, "@limit:off" ends it. Undefined: no such line. */
  take(line: string): string | undefined {
    if (line === '@limit:off') {
      this.limit = undefined;
      return `@limit: the plan's limit has ended now. ${this.refused} request(s) were refused before that.`;
    }
    const on = /^@limit:([a-z_]+):(\d+)$/.exec(line);
    if (!on) return undefined;
    this.limit = { claim: on[1]!, ends: Math.floor(Date.now() / 1000) + Number(on[2]) * 60 };
    return `@limit: from now on every model call is refused, limit ${on[1]}, which ends ${new Date(this.limit.ends * 1000).toISOString()}.`;
  }

  /** Starts it. Resolves to the settings the trial bot needs to use it. */
  async start(): Promise<Record<string, string>> {
    const server = (this.server = createServer((q, r) => {
      q.resume().on('end', () => {
        if (!q.url?.startsWith('/v1/messages') || q.url.includes('count_tokens')) return void r.writeHead(404, { 'content-type': 'application/json' }).end('{}');
        const { limit } = this;
        if (limit) {
          this.refused++;
          const head = 'anthropic-ratelimit-unified-';
          return void r
            .writeHead(429, { 'content-type': 'application/json', [`${head}status`]: 'rejected', [`${head}reset`]: String(limit.ends), [`${head}representative-claim`]: limit.claim, [`${head}overage-status`]: 'rejected', [`${head}overage-disabled-reason`]: 'org_level_disabled' })
            .end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: "This request would exceed your account's rate limit. Please try again later." } }));
        }
        const say = (type: string, more: object): void => void r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`);
        r.writeHead(200, { 'content-type': 'text/event-stream' });
        say('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
        say('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        say('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok, back' } });
        say('content_block_stop', { index: 0 });
        say('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
        say('message_stop', {});
        r.end();
      });
    }));
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
    const at = server.address();
    // An empty key and a made-up sign-in: Claude Code then uses neither the owner's own nor a key of the PC.
    return { ANTHROPIC_BASE_URL: `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`, CLAUDE_CODE_OAUTH_TOKEN: 'made-up', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', NO_PROXY: '127.0.0.1' };
  }

  stop(): void {
    this.server?.closeAllConnections();
    this.server?.close();
  }
}
