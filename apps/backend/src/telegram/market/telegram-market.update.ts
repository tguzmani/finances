import { Logger, UseGuards } from '@nestjs/common';
import { Action, Ctx, Update } from 'nestjs-telegraf';
import { randomUUID } from 'node:crypto';
import { TelegramAuthGuard } from '../guards/telegram-auth.guard';
import { TelegramBaseHandler } from '../telegram-base.handler';
import { SessionContext } from '../telegram.types';
import { TelegramMarketPresenter } from './telegram-market.presenter';
import { MarketInputError, TelegramMarketService } from './telegram-market.service';

const INPUT_PROMPT =
  'Send the full bill in VES, any payments Esther made or transfers she sent you, and any items that were only yours. You can use + between personal items and include the purchase date if it was not today.';

@Update()
export class TelegramMarketUpdate {
  private readonly logger = new Logger(TelegramMarketUpdate.name);

  constructor(
    private readonly market: TelegramMarketService,
    private readonly presenter: TelegramMarketPresenter,
    private readonly base: TelegramBaseHandler,
  ) {}

  async handleMarket(ctx: SessionContext) {
    this.base.clearSession(ctx);
    const text = this.base.getCommandArgs(ctx);
    if (text) {
      await this.showDraft(ctx, text);
    } else {
      await this.askForDetails(ctx);
    }
  }

  async handleTextInput(ctx: SessionContext, text: string) {
    if (ctx.session.marketWaiting) await this.showDraft(ctx, text);
  }

  private async askForDetails(ctx: SessionContext, question = INPUT_PROMPT) {
    ctx.session.marketWaiting = true;
    await this.base.askForReply(ctx, question);
  }

  private async showDraft(ctx: SessionContext, text: string) {
    const session = ctx.session;
    session.marketWaiting = false;
    const token = randomUUID();
    session.marketToken = token;

    try {
      const draft = await this.base.withTyping(ctx, () => this.market.draft(text));
      if (ctx.session !== session || session.marketToken !== token) return;
      session.marketDraft = draft;
      const reply_markup = { inline_keyboard: [[
        { text: '✅ Save pending', callback_data: `market:confirm:${token}` },
        { text: '✏️ Edit', callback_data: `market:edit:${token}` },
        { text: '❌ Cancel', callback_data: `market:cancel:${token}` },
      ]] };

      let image: Buffer | undefined;
      try {
        image = this.presenter.image(draft);
      } catch (error) {
        this.logger.warn(`Could not render the market journal image: ${error.message}`);
      }

      if (image) {
        await ctx.replyWithPhoto({ source: image, filename: 'market-journal.png' }, {
          caption: '🧾 <b>Market journal entry</b>',
          parse_mode: 'HTML',
          reply_markup,
        });
      } else {
        await ctx.reply(this.presenter.fallback(draft), { parse_mode: 'HTML', reply_markup });
      }
    } catch (error) {
      if (ctx.session !== session || session.marketToken !== token) return;
      delete session.marketDraft;
      if (error instanceof MarketInputError) {
        await this.askForDetails(ctx, error.message);
      } else {
        this.logger.error('Could not prepare the market draft', error);
        await ctx.reply('Could not prepare the market draft. Try again with /market.');
      }
    }
  }

  @Action(/^market:(confirm|edit|cancel):([\w-]+)$/)
  @UseGuards(TelegramAuthGuard)
  async handleDecision(@Ctx() ctx: SessionContext & { match: RegExpExecArray }) {
    const [, action, token] = ctx.match;
    const { marketDraft: draft, marketToken } = ctx.session;
    if (!draft || token !== marketToken) {
      await ctx.answerCbQuery('This market draft has expired.');
      return;
    }

    this.base.clearSession(ctx);
    await ctx.answerCbQuery().catch(() => undefined);
    await this.base.removeButtons(ctx);
    if (action === 'edit') {
      await this.askForDetails(ctx);
      return;
    }
    if (action === 'cancel') {
      await ctx.reply('Market entry cancelled.');
      return;
    }

    let savedId: number;
    try {
      const saved = await this.base.withTyping(ctx, () => this.market.save(draft));
      savedId = saved.id;
    } catch (error) {
      this.logger.error('Could not confirm the market transaction save', error);
      await ctx.reply('Could not confirm the save. Check /register before submitting it again.');
      return;
    }
    await ctx.reply(`✅ Market transaction #${savedId} saved. It is pending in /register.`);
  }
}
