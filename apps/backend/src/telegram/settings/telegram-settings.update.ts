import { Update, Ctx, Action } from 'nestjs-telegraf';
import { Markup } from 'telegraf';
import { BadRequestException, UseGuards, Logger } from '@nestjs/common';
import { TelegramAuthGuard } from '../guards/telegram-auth.guard';
import { SessionContext } from '../telegram.types';
import { TelegramSettingsService } from './telegram-settings.service';
import { TelegramBaseHandler } from '../telegram-base.handler';
import { MonthEndCloseService } from './month-end-close.service';

@Update()
export class TelegramSettingsUpdate {
  private readonly logger = new Logger(TelegramSettingsUpdate.name);

  constructor(
    private readonly settingsService: TelegramSettingsService,
    private readonly monthEndClose: MonthEndCloseService,
    private readonly baseHandler: TelegramBaseHandler,
  ) {}

  async handleSettings(@Ctx() ctx: SessionContext) {
    try {
      const buttons = [
        [Markup.button.callback('Update Sheets ID', 'settings_update_sheet_id')],
        [Markup.button.callback('Close Month', 'settings_close_month')],
      ];

      const testCount = await this.settingsService.countTestTransactions();
      if (testCount > 0) {
        buttons.push([
          Markup.button.callback(`Delete Test Tx (${testCount})`, 'settings_delete_test_tx'),
        ]);
      }

      const keyboard = Markup.inlineKeyboard(buttons);

      await ctx.reply('<b>Settings</b>\n\nSelect an option:', {
        parse_mode: 'HTML',
        ...keyboard,
      });
    } catch (error) {
      this.logger.error(`Error in /settings command: ${error.message}`);
      await ctx.reply('Error loading settings menu. Please try again.');
    }
  }

  @Action('settings_update_sheet_id')
  @UseGuards(TelegramAuthGuard)
  async handleUpdateSheetId(@Ctx() ctx: SessionContext) {
    try {
      await ctx.answerCbQuery();
      await this.baseHandler.removeButtons(ctx);
      delete ctx.session.settingsCloseReplyId;
      ctx.session.settingsWaitingForSheetId = true;
      await this.baseHandler.askForReply(ctx, 'Enter the new Google Sheets ID:');
    } catch (error) {
      this.logger.error(`Error starting Sheet ID update: ${error.message}`);
      await ctx.reply('Error starting update. Please try again.');
    }
  }

  @Action('settings_close_month')
  @UseGuards(TelegramAuthGuard)
  async handleCloseMonth(@Ctx() ctx: SessionContext) {
    try {
      await ctx.answerCbQuery();
      await this.baseHandler.removeButtons(ctx);
      const prompt = await this.baseHandler.askForReply(
        ctx,
        'Enter the ID of the new copy to close the month. This will move next-month journal entries from the current sheet to the copy, reset subscription charges, carry over opening balances, and activate the copy.',
      );
      ctx.session.settingsWaitingForSheetId = false;
      ctx.session.settingsCloseReplyId = prompt.message_id;
    } catch (error) {
      this.logger.error(`Error starting month-end close: ${error.message}`);
      await ctx.reply('Could not start the month-end close. Open Settings to try again.');
    }
  }

  isCloseReply(ctx: SessionContext): boolean {
    const promptId = ctx.session.settingsCloseReplyId;
    if (promptId === undefined || !ctx.message || !('reply_to_message' in ctx.message)) return false;
    return ctx.message.reply_to_message?.message_id === promptId;
  }

  @Action('settings_delete_test_tx')
  @UseGuards(TelegramAuthGuard)
  async handleDeleteTestTx(@Ctx() ctx: SessionContext) {
    try {
      await ctx.answerCbQuery();
      const result = await this.settingsService.deleteTestTransactions();
      await ctx.reply(result, { parse_mode: 'HTML' });
    } catch (error) {
      this.logger.error(`Error deleting test transactions: ${error.message}`);
      await ctx.reply('Error deleting test transactions. Please try again.');
    }
  }

  async handleSheetIdInput(@Ctx() ctx: SessionContext) {
    try {
      if (!ctx.message || !('text' in ctx.message)) return;

      const googleSheetId = ctx.message.text.trim();
      if (this.isCloseReply(ctx)) {
        delete ctx.session.settingsCloseReplyId;
        const result = await this.baseHandler.withTyping(ctx, () => this.monthEndClose.close(googleSheetId));
        await ctx.reply(result, { parse_mode: 'HTML' });
        return;
      }

      if (!googleSheetId) {
        await ctx.reply('Invalid Sheet ID. Please enter a valid ID.');
        return;
      }

      ctx.session.settingsWaitingForSheetId = false;
      const result = await this.baseHandler.withTyping(ctx, () =>
        this.settingsService.saveSheetId(googleSheetId),
      );
      await ctx.reply(result, { parse_mode: 'HTML' });
    } catch (error) {
      ctx.session.settingsWaitingForSheetId = false;
      this.logger.error(`Error saving Sheet ID: ${error.message}`);
      await ctx.reply(error instanceof BadRequestException
        ? error.message
        : 'Could not complete the sheet update. Open Settings to try again.');
    }
  }
}
