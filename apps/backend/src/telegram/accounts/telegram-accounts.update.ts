import { randomUUID } from 'node:crypto';
import { TelegramBaseHandler } from '../telegram-base.handler';
import { Update, Ctx, Command, Action } from 'nestjs-telegraf';
import { Markup } from 'telegraf';
import { UseGuards, Logger } from '@nestjs/common';
import { TelegramAuthGuard } from '../guards/telegram-auth.guard';
import { SessionContext } from '../telegram.types';
import { TelegramAccountsService } from './telegram-accounts.service';
import { MonthlyPaymentsService } from './monthly-payments.service';

@Update()
export class TelegramAccountsUpdate {
  private readonly logger = new Logger(TelegramAccountsUpdate.name);

  constructor(
    private readonly accountsService: TelegramAccountsService,
    private readonly baseHandler: TelegramBaseHandler,
    private readonly monthlyPayments: MonthlyPaymentsService,
  ) {}

  @Command('accounts')
  @UseGuards(TelegramAuthGuard)
  async handleAccounts(@Ctx() ctx: SessionContext) {
    try {
      this.logger.log('Handling /accounts command');

      const keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('💰 Balances', 'accounts_balances')],
        [Markup.button.callback('Update Banesco', 'accounts_update_banesco')],
        [Markup.button.callback('Reconcile Esther', 'accounts_reconcile_esther')],
        [Markup.button.callback('Record BofA card payment', 'accounts_record_card')],
      ]);

      await ctx.reply('<b>Accounts</b>\n\nSelect an option:', {
        parse_mode: 'HTML',
        ...keyboard,
      });
    } catch (error) {
      this.logger.error(`Error in /accounts command: ${error.message}`);
      await ctx.reply('Error loading accounts menu. Please try again.');
    }
  }

  @Action('accounts_record_card')
  @UseGuards(TelegramAuthGuard)
  async handleCardPayment(@Ctx() ctx: SessionContext) {
    await ctx.answerCbQuery();
    await this.baseHandler.removeButtons(ctx);

    try {
      const message = await this.baseHandler.withTyping(ctx, () =>
        this.monthlyPayments.recordCardPayment(),
      );
      await ctx.reply(message);
    } catch (error) {
      this.logger.error(`Could not record monthly payment: ${error.message}`);
      await ctx.reply('Could not confirm the ledger write. Check the monthly sheet before trying again.');
    }
  }

  @Action('accounts_balances')
  @UseGuards(TelegramAuthGuard)
  async handleBalances(@Ctx() ctx: SessionContext) {
    try {
      await ctx.answerCbQuery();
      const loadingMsg = await ctx.reply('Fetching balances...');

      const message = await this.accountsService.getAllBalancesMessage();
      const sentMsg = await ctx.reply(message, { parse_mode: 'HTML' });

      // Delete loading message
      try {
        await ctx.telegram.deleteMessage(loadingMsg.chat.id, loadingMsg.message_id);
      } catch (e) { /* loading message may already be deleted */ }

      // Auto-delete balance message after 60 seconds (sensitive info)
      setTimeout(async () => {
        try {
          await ctx.telegram.deleteMessage(sentMsg.chat.id, sentMsg.message_id);
        } catch (e) { /* message may already be deleted */ }
      }, 60_000);
    } catch (error) {
      this.logger.error(`Error fetching balances: ${error.message}`);
      await ctx.reply('Error fetching balances. Please try again.');
    }
  }

  @Action('accounts_reconcile_esther')
  @UseGuards(TelegramAuthGuard)
  async handleEstherPreview(@Ctx() ctx: SessionContext) {
    await ctx.answerCbQuery();
    delete ctx.session.estherReconciliation;

    try {
      const preview = await this.baseHandler.withTyping(ctx, () =>
        this.accountsService.previewEstherReconciliation(),
      );
      if (!preview.canConfirm) {
        await ctx.reply(preview.message, { parse_mode: 'HTML' });
        return;
      }

      const token = randomUUID();
      await ctx.reply(preview.message, {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          Markup.button.callback('Confirm', `esther_confirm_${token}`),
          Markup.button.callback('Cancel', `esther_cancel_${token}`),
        ]),
      });
      ctx.session.estherReconciliation = { token, balances: preview.balances };
    } catch (error) {
      this.logger.error(`Error previewing Esther reconciliation: ${error.message}`);
      await ctx.reply('Error loading Esther’s balances. Please try again.');
    }
  }

  @Action(/^esther_(confirm|cancel)_([a-f0-9-]+)$/)
  @UseGuards(TelegramAuthGuard)
  async handleEstherDecision(@Ctx() ctx: SessionContext & { match: RegExpExecArray }) {
    const [, decision, token] = ctx.match ?? [];
    const preview = ctx.session.estherReconciliation;
    if (!preview || preview.token !== token) {
      await ctx.answerCbQuery('This preview has expired. Open /accounts for a new one.');
      return;
    }

    delete ctx.session.estherReconciliation;
    await ctx.answerCbQuery();
    await this.baseHandler.removeButtons(ctx);

    if (decision === 'cancel') {
      await ctx.reply('Esther reconciliation canceled.');
      return;
    }

    try {
      const message = await this.baseHandler.withTyping(ctx, () =>
        this.accountsService.reconcileEsther(preview.balances),
      );
      await ctx.reply(message, { parse_mode: 'HTML' });
    } catch (error) {
      this.logger.error(`Error recording Esther reconciliation: ${error.message}`);
      await ctx.reply('Could not confirm the ledger write. Open /accounts to check Esther’s balances.');
    }
  }

  @Action('accounts_update_banesco')
  @UseGuards(TelegramAuthGuard)
  async handleUpdateBanesco(@Ctx() ctx: SessionContext) {
    try {
      await ctx.answerCbQuery();
      ctx.session.waitingForBanescoAmount = true;
      await ctx.reply('Enter new Banesco balance amount (in Bs):');
    } catch (error) {
      this.logger.error(`Error starting Banesco update: ${error.message}`);
      await ctx.reply('Error starting update. Please try again.');
    }
  }

  // Public method to be called by the central text handler
  async handleBanescoAmountInput(@Ctx() ctx: SessionContext) {
    try {
      // Type guard to ensure we have a text message
      if (!ctx.message || !('text' in ctx.message)) {
        return;
      }

      const text = ctx.message.text;
      if (!text) return;

      const amount = parseFloat(text.replace(/,/g, ''));

      if (isNaN(amount) || amount < 0) {
        await ctx.reply('Invalid amount. Please enter a valid positive number.');
        return;
      }

      ctx.session.waitingForBanescoAmount = false;

      await ctx.reply('Updating Banesco balance...');

      const result = await this.accountsService.adjustBanescoBalance(amount);
      await ctx.reply(result.message);
    } catch (error) {
      ctx.session.waitingForBanescoAmount = false;
      this.logger.error(`Error updating Banesco balance: ${error.message}`);
      await ctx.reply('Error updating balance. Please try again.');
    }
  }
}
