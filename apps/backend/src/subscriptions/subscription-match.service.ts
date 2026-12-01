import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { OpenRouterService } from '../common/open-router.service';
import { SubscriptionRow } from './subscriptions-sheets.service';

const MatchSchema = z.object({
  /** Catalog name, copied verbatim. Null when the charge is not a subscription. */
  name: z.string().nullable(),
});

type MatchDraft = z.infer<typeof MatchSchema>;

const SYSTEM_PROMPT = `You match a card charge to a subscription the user already pays for.

The charge text comes from a bank or Google Play email, so it names the billing channel as often as the service: "Google Play - Premium Individual (Spotify: Music and Podcasts)" is Spotify, "GOOGLE YouTube" is YouTube, "ANTHROPIC" is Claude. The same service is worded differently from one month to the next.

Return the exact catalog name if the charge pays for that recurring product. Return null if the text identifies a purchase instead of the recurring product.

A merchant that also sells individual items is ambiguous. "NINTENDO" alone does not identify Nintendo Switch Online, and a game title indicates a purchase. "Google Play" alone does not identify a subscription. A matching date or amount cannot resolve an ambiguous merchant.

Return name null rather than guessing.`;

@Injectable()
export class SubscriptionMatchService {
  private readonly logger = new Logger(SubscriptionMatchService.name);

  constructor(private readonly openRouter: OpenRouterService) {}

  async match(
    description: string,
    amount: number,
    date: Date,
    catalog: SubscriptionRow[],
  ): Promise<SubscriptionRow | null> {
    const list = catalog
      .map((s) => `- ${s.name} (expected $${s.cost ?? '?'} around day ${s.day ?? '?'}${s.active ? '' : ', currently off'})`)
      .join('\n');

    const userMessage =
      `Charge:\n- Description: "${description}"\n- Amount: ${amount} USD\n- Day of month: ${date.getDate()}\n\n` +
      `Catalog:\n${list || '(empty)'}`;

    const draft = await this.openRouter.chatStructured<MatchDraft>(
      [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userMessage },
      ],
      MatchSchema,
      { schemaName: 'subscription_match', temperature: 0, maxTokens: 100 },
    );

    const row = draft.name
      ? catalog.find((s) => s.name.toLowerCase() === draft.name.toLowerCase()) ?? null
      : null;

    if (draft.name && !row) {
      this.logger.warn(`LLM returned "${draft.name}", which is not in the catalog`);
    }

    this.logger.log(
      `Matched "${description}" -> ${row?.name ?? 'no subscription'}`,
    );

    return row;
  }
}
