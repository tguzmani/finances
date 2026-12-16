import { Module, Logger } from '@nestjs/common';
import { TelegrafModule } from 'nestjs-telegraf';
import { session } from 'telegraf';
import { TelegramUpdate } from './telegram.update';
import { TelegramService } from './telegram.service';
import { TelegramAuthGuard } from './guards/telegram-auth.guard';
import { TelegramBotInit } from './telegram-bot.init';
import { TelegramExchangesService } from './exchanges/telegram-exchanges.service';
import { TelegramExchangesPresenter } from './exchanges/telegram-exchanges.presenter';
import { TelegramTransactionsService } from './transactions/telegram-transactions.service';
import { TelegramTransactionsPresenter } from './transactions/telegram-transactions.presenter';
import { TelegramNotificationListener } from './listeners/telegram-notification.listener';
import { ExchangeAutoRegistrationListener } from './listeners/exchange-auto-registration.listener';
import { TelegramBaseHandler } from './telegram-base.handler';
import { TelegramTransactionsUpdate } from './transactions/telegram-transactions.update';
import { TelegramManualTransactionUpdate } from './transactions/telegram-manual-transaction.update';
import { TransactionExtractionService } from './transactions/transaction-extraction.service';
import { ManualTransactionPostListener } from './listeners/manual-transaction-post.listener';
import { BanescoBalanceListener } from './listeners/banesco-balance.listener';
import { TelegramExchangesUpdate } from './exchanges/telegram-exchanges.update';
import { TelegramConvertUpdate } from './exchanges/convert/telegram-convert.update';
import { TelegramConvertService } from './exchanges/convert/telegram-convert.service';
import { TelegramConvertPresenter } from './exchanges/convert/telegram-convert.presenter';
import { TelegramRatesUpdate } from './rates/telegram-rates.update';
import { TelegramDcaUpdate } from './dca/telegram-dca.update';
import { TelegramRatesService } from './rates/telegram-rates.service';
import { TelegramRatesPresenter } from './rates/telegram-rates.presenter';
import { TelegramRatesScheduler } from './rates/telegram-rates.scheduler';
import { TelegramScheduler } from './telegram.scheduler';
import { TelegramAccountsUpdate } from './accounts/telegram-accounts.update';
import { TelegramAccountsService } from './accounts/telegram-accounts.service';
import { TelegramAccountsPresenter } from './accounts/telegram-accounts.presenter';
import { TransactionsModule } from '../transactions/transactions.module';
import { ExchangesModule } from '../exchanges/exchanges.module';
import { AccountsModule } from '../accounts/accounts.module';
import { JournalEntryModule } from '../journal-entry/journal-entry.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { ExpensesModule } from '../expenses/expenses.module';
import { TelegramExpensesUpdate } from './expenses/telegram-expenses.update';
import { TelegramExpensesService } from './expenses/telegram-expenses.service';
import { TelegramExpensesPresenter } from './expenses/telegram-expenses.presenter';
import { CommonModule } from '../common/common.module';
import { GoogleSheetConfigModule } from '../google-sheet-config/google-sheet-config.module';
import { TelegramSettingsUpdate } from './settings/telegram-settings.update';
import { MonthEndCloseService } from './settings/month-end-close.service';
import { TelegramSettingsService } from './settings/telegram-settings.service';
import { TelegramTransferUpdate } from './transfers/telegram-transfer.update';
import { TelegramTransferService } from './transfers/telegram-transfer.service';
import { MercantilInsuranceService } from './accounts/mercantil-insurance.service';
import { MonthlyPaymentsService } from './accounts/monthly-payments.service';
import { TransferExtractionService } from './transfers/transfer-extraction.service';
import { TelegramReconcileUpdate } from './reconcile/telegram-reconcile.update';
import { TelegramReconcileService } from './reconcile/telegram-reconcile.service';
import { TelegramReconcilePresenter } from './reconcile/telegram-reconcile.presenter';
import { StatementParser } from './reconcile/statement.parser';
import { TelegramPagoMovilUpdate } from './pago-movil/telegram-pago-movil.update';
import { TelegramPagoMovilService } from './pago-movil/telegram-pago-movil.service';
import { TelegramPagoMovilPresenter } from './pago-movil/telegram-pago-movil.presenter';
import { EquityModule } from '../equity/equity.module';
import { DcaModule } from '../dca/dca.module';
import { TelegramEquityUpdate } from './equity/telegram-equity.update';
import { TelegramEquityService } from './equity/telegram-equity.service';
import { TelegramEquityPresenter } from './equity/telegram-equity.presenter';
import { TelegramEquityScheduler } from './equity/telegram-equity.scheduler';
import { BookkeepingModule } from '../bookkeeping/bookkeeping.module';
import { BugReportsModule } from '../bug-reports/bug-reports.module';
import { TelegramBugsUpdate } from './bugs/telegram-bugs.update';
import { TelegramBugsPresenter } from './bugs/telegram-bugs.presenter';
import { TelegramBugsNotifier } from './bugs/telegram-bugs.notifier';
import { TelegramBookkeepingUpdate } from './bookkeeping/telegram-bookkeeping.update';
import { TelegramBookkeepingService } from './bookkeeping/telegram-bookkeeping.service';
import { TelegramBookkeepingPresenter } from './bookkeeping/telegram-bookkeeping.presenter';
import { TelegramMarketUpdate } from './market/telegram-market.update';
import { TelegramMarketService } from './market/telegram-market.service';
import { TelegramMarketPresenter } from './market/telegram-market.presenter';
import * as https from 'https';

@Module({
  imports: [
    TelegrafModule.forRootAsync({
      useFactory: () => {
        const logger = new Logger('TelegramModule');
        const token = process.env.TELEGRAM_BOT_TOKEN;
        const enabled = process.env.TELEGRAM_BOT_ENABLED;

        if (enabled !== 'true') {
          logger.warn(
            '⚠️  Telegram bot is disabled via TELEGRAM_BOT_ENABLED env var',
          );
          throw new Error(
            'Telegram bot is disabled via TELEGRAM_BOT_ENABLED env var',
          );
        }

        if (!token) {
          logger.error('❌ TELEGRAM_BOT_TOKEN is required');
          throw new Error('TELEGRAM_BOT_TOKEN is required');
        }

        logger.log('🤖 Initializing Telegram bot...');

        // Custom HTTPS agent to handle SSL/TLS issues
        const agent = new https.Agent({
          keepAlive: true,
          keepAliveMsecs: 30000,
          timeout: 60000,
          family: 4, // Force IPv4 to avoid IPv6 issues
        });

        return {
          token,
          middlewares: [session()],
          launchOptions: {
            webhook: undefined, // Use long polling (simpler, no SSL needed)
          },
          options: {
            telegram: {
              agent,
            },
          },
        };
      },
    }),
    TransactionsModule, // Para usar TransactionsService
    ExchangesModule, // Para usar ExchangesService
    AccountsModule, // Para usar BinanceAccountService
    JournalEntryModule, // Para usar JournalEntryService
    SubscriptionsModule, // Para usar SubscriptionsService
    ExpensesModule, // Para usar ExpensesSheetsService, ExpensesChartService
    EquityModule, // Para usar EquityService, EquityChartService
    DcaModule, // Para usar DcaPricesService
    BookkeepingModule,
    BugReportsModule,
    CommonModule, // Para usar DateParserService
    GoogleSheetConfigModule, // Para usar GoogleSheetConfigService
  ],
  providers: [
    TelegramUpdate,
    TelegramMarketUpdate,
    TelegramMarketService,
    TelegramMarketPresenter,
    TelegramService,
    TelegramBookkeepingUpdate,
    TelegramBookkeepingService,
    TelegramBookkeepingPresenter,
    TelegramBugsUpdate,
    TelegramBugsPresenter,
    TelegramBugsNotifier,
    TelegramAuthGuard,
    TelegramBotInit,
    TelegramExchangesService,
    TelegramExchangesPresenter,
    TelegramTransactionsService,
    TelegramTransactionsPresenter,
    TelegramNotificationListener,
    ExchangeAutoRegistrationListener,
    TelegramBaseHandler,
    TelegramTransactionsUpdate,
    TelegramManualTransactionUpdate,
    TransactionExtractionService,
    ManualTransactionPostListener,
    BanescoBalanceListener,
    TelegramExchangesUpdate,
    TelegramRatesUpdate,
    TelegramDcaUpdate,
    TelegramRatesService,
    TelegramRatesPresenter,
    TelegramRatesScheduler,
    TelegramScheduler,
    TelegramAccountsUpdate,
    TelegramAccountsService,
    TelegramAccountsPresenter,
    TelegramExpensesUpdate,
    TelegramExpensesService,
    TelegramExpensesPresenter,
    TelegramConvertUpdate,
    TelegramConvertService,
    TelegramConvertPresenter,
    TelegramEquityUpdate,
    TelegramEquityService,
    TelegramEquityPresenter,
    TelegramEquityScheduler,
    TelegramSettingsUpdate,
    MonthEndCloseService,
    TelegramSettingsService,
    TelegramTransferUpdate,
    TelegramTransferService,
    MonthlyPaymentsService,
    MercantilInsuranceService,
    TransferExtractionService,
    TelegramReconcileUpdate,
    TelegramReconcileService,
    TelegramReconcilePresenter,
    StatementParser,
    TelegramPagoMovilUpdate,
    TelegramPagoMovilService,
    TelegramPagoMovilPresenter,
  ],
  exports: [TelegramService],
})
export class TelegramModule {}
