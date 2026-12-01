import { Injectable, Logger } from '@nestjs/common';
import { BinanceAccountService } from '../../accounts/accounts-binance.service';
import { BanescoAccountService } from '../../accounts/accounts-banesco.service';
import { CashAccountService } from '../../accounts/accounts-cash.service';
import { ExchangeRateService } from '../../exchanges/exchange-rate.service';
import { ExchangesBcvService } from '../../exchanges/exchanges-bcv.service';
import { AccountsSheetsService } from '../../accounts/accounts-sheets.service';
import { JournalEntryService } from '../../journal-entry/journal-entry.service';
import { TelegramAccountsPresenter } from './telegram-accounts.presenter';

export interface EstherBalances {
  receivable: number;
  payable: number;
}

@Injectable()
export class TelegramAccountsService {
  private readonly logger = new Logger(TelegramAccountsService.name);

  private reconcilingEsther = false;

  constructor(
    private readonly binanceAccountService: BinanceAccountService,
    private readonly banescoAccountService: BanescoAccountService,
    private readonly cashAccountService: CashAccountService,
    private readonly exchangeRateService: ExchangeRateService,
    private readonly bcvService: ExchangesBcvService,
    private readonly accountsSheetsService: AccountsSheetsService,
    private readonly journalEntryService: JournalEntryService,
    private readonly presenter: TelegramAccountsPresenter,
  ) {}

  async getAllBalancesMessage(): Promise<string> {
    try {
      const [banesco, binanceStatus, wallet, cashBox, bofaCreditCard, latestRate, bcvUsd, bcvEur] = await Promise.all([
        this.banescoAccountService.getBanescoStatus(),
        this.binanceAccountService.getBinanceStablecoinStatus(),
        this.cashAccountService.getWalletStatus(),
        this.cashAccountService.getCashBoxStatus(),
        this.cashAccountService.getBofaCreditCardStatus(),
        this.exchangeRateService.findLatest(),
        this.bcvService.getUsdExchangeRate(),
        this.bcvService.getEurExchangeRate(),
      ]);

      const exchangeRate = latestRate ? Number(latestRate.value) : null;

      return this.presenter.formatAllBalances(
        banesco,
        binanceStatus,
        wallet,
        cashBox,
        bofaCreditCard,
        exchangeRate,
        { bcvUsd, bcvEur },
      );
    } catch (error) {
      this.logger.error(`Failed to get all balances: ${error.message}`);
      throw error;
    }
  }

  async previewEstherReconciliation() {
    const balances = await this.accountsSheetsService.getEstherBalances();
    return {
      balances,
      canConfirm: Math.min(balances.receivable, balances.payable) > 0,
      message: this.presenter.formatEstherReconciliation(balances),
    };
  }

  async reconcileEsther(expected: EstherBalances): Promise<string> {
    if (this.reconcilingEsther) {
      return 'An Esther reconciliation is in progress. Open /accounts to check the balances again.';
    }

    this.reconcilingEsther = true;
    try {
      const balances = await this.accountsSheetsService.getEstherBalances();
      if (balances.receivable !== expected.receivable || balances.payable !== expected.payable) {
        return 'Esther’s balances changed. Open /accounts for a new preview.';
      }

      const amount = Math.min(balances.receivable, balances.payable);
      if (amount === 0) return this.presenter.formatEstherReconciliation(balances);

      await this.journalEntryService.createEstherReconciliationEntry(amount);
      return this.presenter.formatEstherReconciliationRecorded();
    } finally {
      this.reconcilingEsther = false;
    }
  }

  async adjustBanescoBalance(newBalance: number): Promise<{ success: boolean; message: string }> {
    try {
      const result = await this.banescoAccountService.adjustBanescoBalance(newBalance);
      const message = this.presenter.formatBalanceAdjustment(result);
      return { success: true, message };
    } catch (error) {
      this.logger.error(`Failed to adjust Banesco balance: ${error.message}`);
      throw error;
    }
  }
}
