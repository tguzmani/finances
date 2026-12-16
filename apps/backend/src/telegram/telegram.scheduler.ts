import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectBot } from 'nestjs-telegraf';
import { Telegraf } from 'telegraf';
import { OpenRouterService } from '../common/open-router.service';
import { MercantilInsuranceService } from './accounts/mercantil-insurance.service';
import { MonthlyPaymentsService } from './accounts/monthly-payments.service';

@Injectable()
export class TelegramScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(TelegramScheduler.name);
  private readonly chatId: string;

  constructor(
    @InjectBot() private readonly bot: Telegraf,
    private readonly openRouterService: OpenRouterService,
    private readonly monthlyPayments: MonthlyPaymentsService,
    private readonly mercantilInsurance: MercantilInsuranceService,
  ) {
    this.chatId = process.env.TELEGRAM_ALLOWED_USERS?.split(',')[0] || '';

    if (!this.chatId) {
      this.logger.warn('No TELEGRAM_ALLOWED_USERS configured - scheduled messages will not be sent');
    }
  }

  @Cron('0 23 * * *', { timeZone: 'America/Caracas', waitForCompletion: true })
  async recordMonthlyEvo25() {
    try {
      const result = await this.monthlyPayments.recordEvo25AtMonthEnd(new Date());
      if (result) this.logger.log(result);
    } catch (error) {
      this.logger.error(`Could not record monthly EVO25 payment: ${error.message}`);
    }
  }

  async onApplicationBootstrap() {
    await this.recordMercantilInsurance();
  }

  @Cron('0 9 16-31 * *', { timeZone: 'America/Caracas', waitForCompletion: true })
  async recordMercantilInsurance() {
    try {
      if (process.env.RENDER !== 'true' || process.env.IS_PULL_REQUEST === 'true' || !this.chatId) return;
      await this.mercantilInsurance.postDueInstallment(new Date(), async (message) => {
        await this.bot.telegram.sendMessage(this.chatId, message);
        this.logger.log(message);
      });
    } catch (error) {
      this.logger.error(`Could not record or announce the Mercantil insurance installment: ${error.message}`);
    }
  }

  /**
   * Check OpenRouter balance daily at 9 AM Venezuela time (13:00 UTC)
   */
  @Cron('0 13 * * *', {
    timeZone: 'UTC',
  })
  async checkOpenRouterBalance() {
    try {
      if (!this.chatId) {
        return;
      }

      const { balance, isLow } = await this.openRouterService.checkBalance();

      if (isLow) {
        this.logger.warn(`OpenRouter balance is low: $${balance.toFixed(2)}`);

        await this.bot.telegram.sendMessage(
          this.chatId,
          `⚠️ <b>Low OpenRouter Balance</b>\n\n` +
          `Current balance: <b>$${balance.toFixed(2)}</b>\n\n` +
          `Please add credits to avoid service interruption.`,
          { parse_mode: 'HTML' }
        );
      } else {
        this.logger.log(`OpenRouter balance OK: $${balance.toFixed(2)}`);
      }
    } catch (error) {
      this.logger.error(`Failed to check OpenRouter balance: ${error.message}`);
    }
  }
}
