import Anthropic from '@anthropic-ai/sdk';
import type { Brain, BrainOptions, BrainReply, ChatTurn } from '../types.js';
import { SYSTEM_PROMPT } from './prompt.js';
import { MEDIA_TEXT } from '../media.js';

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export class ClaudeBrain implements Brain {
  private client: Anthropic;

  constructor(
    private model: string = 'claude-opus-5-5',
    private effort: Effort = 'low',
  ) {
    // Credentials come from the environment (ANTHROPIC_API_KEY or `ant auth login`).
    this.client = new Anthropic({ timeout: 60_000, maxRetries: 1 });
  }

  async reply(history: ChatTurn[], opts: BrainOptions = {}): Promise<BrainReply> {
    // Sprint 2 media go through Claude Code only. Here they are refused in plain words, with no API call.
    if (opts.attachments?.length) return { text: MEDIA_TEXT.apiBrain, model: 'none', inputTokens: 0, outputTokens: 0 };
    const response = await this.client.beta.messages.create(
      {
      model: this.model,
      max_tokens: 16000,
      system: opts.note ? `${SYSTEM_PROMPT}\n\n${opts.note}` : SYSTEM_PROMPT,
      output_config: { effort: this.effort },
      // If a safety classifier declines, the API re-runs the request on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: history.map((t) => ({ role: t.role, content: t.text })),
      },
      { signal: opts.signal },
    );

    if (response.stop_reason === 'refusal') {
      return this.result(response, "I can't help with that one.");
    }
    const text = response.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('')
      .trim();
    if (!text) throw new Error(`empty reply (stop_reason=${response.stop_reason})`);
    return this.result(response, text);
  }

  private result(response: Anthropic.Beta.BetaMessage, text: string): BrainReply {
    return {
      text,
      model: response.model,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    };
  }
}
