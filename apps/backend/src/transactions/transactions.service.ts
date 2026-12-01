import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { BANESCO_MOVEMENT_EVENT, BanescoMovementEvent } from '../accounts/events/banesco-movement.event';
import { isBanescoPlatform } from '../journal-entry/journal-entry.constants';
import { EmailServiceRegistry } from './email/email-service.registry';
import { TransactionsBinanceService } from './transactions-binance.service';
import { ConvertResult, TransactionsBinanceConvertService } from './transactions-binance-convert.service';
import { JournalEntryCacheService } from '../journal-entry/journal-entry-cache.service';
import { CompoundJournal } from '../journal-entry/compound-journal';
import { JournalEntryService } from '../journal-entry/journal-entry.service';
import { SheetUpdateService } from '../journal-entry/sheet-update.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { QueryTransactionsDto } from './dto/query-transactions.dto';
import { UpdateTransactionDto } from './dto/update-status.dto';
import { TransactionStatus, TransactionType } from './transaction.types';
import { TransactionSearchCriteria } from './transaction-search.service';
import { Prisma, TransactionPlatform, PaymentMethod, Transaction, TransactionType as PrismaTransactionType } from '@prisma/client';

export interface UpdateTransactionOptions {
  /**
   * Skip the Banesco balance message for this write. The /register flow steps
   * through transactions one at a time and the sheet is edited by hand as it
   * goes, so a balance after every step would be both noisy and stale. Flows
   * that write a transaction several times in a row (create, describe,
   * auto-register) stay silent and call `announceIfBanesco` once at the end.
   */
  silent?: boolean;
}

/** How many hits a search reports. */
const SEARCH_RESULT_LIMIT = 10;

/** How many hits an amount window is read before ranking them by closeness. */
const AMOUNT_SEARCH_WINDOW_LIMIT = 100;

@Injectable()
export class TransactionsService {
  private readonly logger = new Logger(TransactionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailRegistry: EmailServiceRegistry,
    private readonly binanceTransactions: TransactionsBinanceService,
    private readonly journalEntryCache: JournalEntryCacheService,
    private readonly journalEntryService: JournalEntryService,
    private readonly sheetUpdateService: SheetUpdateService,
    private readonly binanceConvert: TransactionsBinanceConvertService,
    private readonly eventEmitter: EventEmitter2,
    private readonly subscriptionsService: SubscriptionsService,
  ) { }

  /**
   * A Banesco transaction counts against the balance the moment it reaches
   * REVIEWED — at that point the money is already gone from the bank, whether or
   * not the ledger has caught up. Every status below moves the balance, so each
   * one announces it: REVIEWED moves the estimate, REGISTERED moves the ledger,
   * and REJECTED gives back what a discarded movement was holding.
   */
  private static readonly BALANCE_MOVING_STATUSES: string[] = [
    TransactionStatus.REVIEWED,
    TransactionStatus.REGISTERED,
    TransactionStatus.REJECTED,
  ];

  announceIfBanesco(transaction: Transaction): void {
    if (!isBanescoPlatform(transaction.platform)) return;
    if (!TransactionsService.BALANCE_MOVING_STATUSES.includes(transaction.status)) return;

    this.eventEmitter.emit(
      BANESCO_MOVEMENT_EVENT,
      new BanescoMovementEvent(transaction.description || 'Banesco transaction'),
    );
  }

  async storeSubscription(transactionId: number) {
    return this.prisma.$transaction(async (db) => {
      const claimed = await db.transaction.updateMany({
        where: { id: transactionId, status: TransactionStatus.NEW },
        data: { status: TransactionStatus.REGISTERED },
      });
      if (claimed.count === 0) return null;

      const transaction = await db.transaction.findUniqueOrThrow({
        where: { id: transactionId },
      });
      return this.subscriptionsService.storeConfirmedCharge(transaction);
    }, { timeout: 30_000 });
  }

  async findAll(query: QueryTransactionsDto) {
    const { fromDate, toDate, limit, minAmount, maxAmount } = query;

    const where: Prisma.TransactionWhereInput = {};

    if (fromDate || toDate) {
      where.date = {};
      if (fromDate) where.date.gte = new Date(fromDate);
      if (toDate) where.date.lte = new Date(toDate);
    }

    if (minAmount !== undefined || maxAmount !== undefined) {
      where.amount = {};
      if (minAmount !== undefined) where.amount.gte = minAmount;
      if (maxAmount !== undefined) where.amount.lte = maxAmount;
    }

    return this.prisma.transaction.findMany({
      where,
      take: limit,
      orderBy: { date: 'desc' },
    });
  }

  async findOne(id: number) {
    return this.prisma.transaction.findUnique({
      where: { id },
    });
  }

  async findByTransactionId(transactionId: string) {
    return this.prisma.transaction.findUnique({
      where: { transactionId },
    });
  }

  async searchTransactions(criteria: TransactionSearchCriteria): Promise<Transaction[]> {
    const where: Prisma.TransactionWhereInput = {};

    if (criteria.description) {
      where.description = { contains: criteria.description, mode: 'insensitive' };
    }

    if (criteria.dateFrom || criteria.dateTo) {
      where.date = {};
      if (criteria.dateFrom) where.date.gte = new Date(criteria.dateFrom + 'T00:00:00Z');
      if (criteria.dateTo) where.date.lte = new Date(criteria.dateTo + 'T23:59:59Z');
    }

    if (criteria.amountMin != null || criteria.amountMax != null) {
      where.amount = {};
      if (criteria.amountMin != null) where.amount.gte = criteria.amountMin;
      if (criteria.amountMax != null) where.amount.lte = criteria.amountMax;
    }

    if (criteria.platform) {
      where.platform = criteria.platform as TransactionPlatform;
    }

    if (criteria.statusIn) {
      where.status = { in: criteria.statusIn as TransactionStatus[] };
    } else if (criteria.status) {
      where.status = criteria.status as TransactionStatus;
    }

    if (criteria.method) {
      where.method = criteria.method as PaymentMethod;
    }

    // With a single amount asked for, the nearest hits are the answer, and
    // they can be of any age: the ten most recent inside the window would
    // happily drop the one that matches to the cent. The window is read wide
    // and then ranked by how close each hit is.
    if (criteria.askedAmount != null) {
      const inWindow = await this.prisma.transaction.findMany({
        where,
        orderBy: { date: 'desc' },
        take: AMOUNT_SEARCH_WINDOW_LIMIT,
      });

      const asked = criteria.askedAmount;
      return inWindow
        .sort(
          (a, b) =>
            Math.abs(Number(a.amount) - asked) - Math.abs(Number(b.amount) - asked),
        )
        .slice(0, SEARCH_RESULT_LIMIT);
    }

    return this.prisma.transaction.findMany({
      where,
      orderBy: { date: 'desc' },
      take: SEARCH_RESULT_LIMIT,
    });
  }

  async update(
    id: number,
    dto: UpdateTransactionDto,
    options: UpdateTransactionOptions = {},
  ) {
    const data: Prisma.TransactionUpdateInput = {};

    if (dto.status !== undefined) {
      data.status = dto.status;
    }

    if (dto.description !== undefined) {
      data.description = dto.description;
    }

    if (dto.date !== undefined) {
      data.date = dto.date;
    }

    if (dto.amount !== undefined) {
      const transaction = await this.findOne(id);
      if (transaction?.compoundJournal && Number(transaction.amount) !== Number(dto.amount)) {
        throw new BadRequestException('Changing this amount requires a new market draft.');
      }
      data.amount = dto.amount;
    }

    const updated = await this.prisma.transaction.update({
      where: { id },
      data,
    });

    if (dto.status !== undefined && !options.silent) {
      this.announceIfBanesco(updated);
    }

    // Fire-and-forget: classify on description change
    if (dto.description) {
      void this.journalEntryCache.classifyAndCache(updated).catch((err) =>
        this.logger.error(`Failed to cache journal entry for transaction ${id}: ${err.message}`),
      );
    }

    // Cleanup cached entries on terminal status
    if (dto.status === TransactionStatus.REGISTERED || dto.status === TransactionStatus.REJECTED) {
      void this.journalEntryCache.deleteCachedEntries(id).catch((err) =>
        this.logger.error(`Failed to delete cached journal entries for transaction ${id}: ${err.message}`),
      );
    }

    return updated;
  }

  async syncFromEmail(limitPerBank = 30) {
    this.logger.log(`Starting email sync with limit ${limitPerBank} per bank`);

    const services = this.emailRegistry.getAllServices();
    let totalCreated = 0;
    let totalSkipped = 0;
    let totalEmails = 0;
    const autoRegistered: Transaction[] = [];

    for (const service of services) {
      const platform = service.getBankPlatform();
      this.logger.log(`Syncing ${platform}...`);

      try {
        const emails = await service.fetchEmails(limitPerBank);
        const transactions = await service.parseEmails(emails);

        totalEmails += emails.length;

        for (const tx of transactions) {
          try {
            // Check for amount-based duplicates (senders without a stable reference)
            if (tx.dedupeByAmount) {
              const existingByAmount = await this.prisma.transaction.findFirst({
                where: {
                  platform: tx.platform,
                  amount: tx.amount,
                },
              });

              if (existingByAmount) {
                this.logger.warn(
                  `Duplicate ${tx.platform} transaction detected by amount: ${tx.amount} ${tx.currency}. ` +
                  `Existing transaction ID: ${existingByAmount.id} (${existingByAmount.transactionId}), ` +
                  `New email transaction ID: ${tx.transactionId}. Skipping.`
                );
                totalSkipped++;
                continue;
              }
            }

            const created = await this.prisma.transaction.create({
              data: {
                date: tx.date,
                amount: tx.amount,
                currency: tx.currency,
                transactionId: tx.transactionId,
                platform: tx.platform,
                method: tx.method,
                type: tx.type,
                status: TransactionStatus.NEW,
                description: tx.description,
              },
            });
            totalCreated++;

            // Try auto sheet update and mark as registered if matched
            if (created.description) {
              // Subscriptions come first: they carry their own detail on the
              // Suscripciones sheet, which the Libro's subscription line sums.
              try {
                const subscription = await this.subscriptionsService.tryRecordCharge(created);
                if (subscription) {
                  const registered = await this.prisma.transaction.update({
                    where: { id: created.id },
                    data: { status: TransactionStatus.REGISTERED },
                  });
                  autoRegistered.push(registered);
                  this.logger.log(
                    `Auto-registered transaction ${created.id} as subscription "${subscription.name}"`,
                  );
                  continue;
                }
              } catch (err) {
                this.logger.error(`Subscription matching failed for transaction ${created.id}: ${err.message}`);
              }

              try {
                const sheetResult = await this.sheetUpdateService.trySheetUpdate(created);
                if (sheetResult) {
                  const registered = await this.prisma.transaction.update({
                    where: { id: created.id },
                    data: { status: TransactionStatus.REGISTERED },
                  });
                  autoRegistered.push(registered);
                  this.logger.log(`Auto-registered transaction ${created.id} via sheet update rule "${sheetResult.rule.name}"`);
                  continue;
                }
              } catch (err) {
                this.logger.error(`Sheet update failed for transaction ${created.id}: ${err.message}`);
              }

              // If no sheet rule matched, auto-register the journal entry when the
              // sender opts in — accounts and category are resolved by the LLM
              if (tx.autoRegister) {
                try {
                  await this.journalEntryService.createJournalEntry(created);
                  const registered = await this.prisma.transaction.update({
                    where: { id: created.id },
                    data: { status: TransactionStatus.REGISTERED },
                  });
                  autoRegistered.push(registered);
                  this.logger.log(`Auto-registered transaction ${created.id} via journal entry`);
                  continue;
                } catch (err) {
                  this.logger.error(`Journal entry auto-registration failed for transaction ${created.id}: ${err.message}`);
                }
              }

              // Otherwise pre-compute the journal entry classification for manual review
              void this.journalEntryCache.classifyAndCache(created).catch((err) =>
                this.logger.error(`Failed to cache journal entry for synced transaction ${created.id}: ${err.message}`),
              );
            }
          } catch (err) {
            if (err.code === 'P2002') {
              totalSkipped++;
            } else {
              this.logger.error(`Failed to create transaction: ${err.message}`);
            }
          }
        }
      } catch (err) {
        this.logger.error(`Failed to sync ${platform}: ${err.message}`);
      }
    }

    this.logger.log(
      `Sync complete: ${totalCreated} created, ${totalSkipped} skipped from ${totalEmails} emails`
    );

    return {
      emailsProcessed: totalEmails,
      transactionsCreated: totalCreated,
      transactionsSkipped: totalSkipped,
      autoRegistered,
    };
  }

  async createFromPagoMovil(parsed: {
    date: Date;
    amount: number;
    currency: string;
    transactionId: string;
  }) {
    try {
      const transaction = await this.prisma.transaction.create({
        data: {
          date: parsed.date,
          amount: parsed.amount,
          currency: parsed.currency,
          transactionId: parsed.transactionId,
          platform: 'BANESCO',
          method: 'PAGO_MOVIL',
          type: TransactionType.EXPENSE,
          status: TransactionStatus.NEW,
        },
      });

      this.logger.log(`Created Pago Móvil transaction: ${parsed.transactionId}`);
      return transaction;
    } catch (error) {
      if (error.code === 'P2002') {
        this.logger.warn(`Duplicate transaction: ${parsed.transactionId}`);
        throw new Error('Transaction already exists');
      }
      throw error;
    }
  }

  async syncFromBinance(limitPerType = 30): Promise<{
    transactionsCreated: number;
    transactionsSkipped: number;
    totalFetched: number;
    autoRegistered: Transaction[];
    converted: ConvertResult | null;
    convertError: string | null;
  }> {
    this.logger.log(`Starting Binance sync with limit ${limitPerType} per type`);

    let totalCreated = 0;
    let totalSkipped = 0;
    let newUsdcDeposit = false;
    const autoRegistered: Transaction[] = [];

    // Fetch all types in parallel
    const [deposits, withdrawals, pays] = await Promise.all([
      this.binanceTransactions.getDeposits(limitPerType),
      this.binanceTransactions.getWithdrawals(limitPerType),
      this.binanceTransactions.getBinancePay(limitPerType),
    ]);

    const allTransactions = [...deposits, ...withdrawals, ...pays];

    for (const tx of allTransactions) {
      try {
        const created = await this.prisma.transaction.create({
          data: {
            date: tx.date,
            amount: tx.amount,
            currency: tx.currency,
            transactionId: tx.transactionId,
            platform: tx.platform,
            method: tx.method,
            type: tx.type,
            status: TransactionStatus.NEW,
            description: tx.description || null,
          },
        });
        totalCreated++;

        // Duplicates never reach here, so this only trips on a genuinely new one
        if (tx.currency === 'USDC' && tx.method === PaymentMethod.DEPOSIT) {
          newUsdcDeposit = true;
        }

        if (created.description) {
          try {
            const sheetResult = await this.sheetUpdateService.trySheetUpdate(created);
            if (sheetResult) {
              const registered = await this.prisma.transaction.update({
                where: { id: created.id },
                data: { status: TransactionStatus.REGISTERED },
              });
              autoRegistered.push(registered);
              this.logger.log(`Auto-registered Binance transaction ${created.id} via sheet update rule "${sheetResult.rule.name}"`);
              continue;
            }
          } catch (err) {
            this.logger.error(`Sheet update failed for Binance transaction ${created.id}: ${err.message}`);
          }

          void this.journalEntryCache.classifyAndCache(created).catch((err) =>
            this.logger.error(`Failed to cache journal entry for Binance transaction ${created.id}: ${err.message}`),
          );
        }
      } catch (err) {
        if (err.code === 'P2002') {
          totalSkipped++; // Duplicate transactionId
        } else {
          this.logger.error(`Failed to create transaction: ${err.message}`);
        }
      }
    }

    this.logger.log(
      `Binance sync complete: ${totalCreated} created, ${totalSkipped} skipped from ${allTransactions.length} transactions`
    );

    // A fresh USDC deposit is the Codebay payment landing; every other flow
    // treats Binance money as USDT, so sweep it over as soon as it shows up
    const { converted, convertError } = newUsdcDeposit
      ? await this.convertNewUsdc()
      : { converted: null, convertError: null };

    return {
      transactionsCreated: totalCreated,
      transactionsSkipped: totalSkipped,
      totalFetched: allTransactions.length,
      autoRegistered,
      converted,
      convertError,
    };
  }

  /**
   * Never lets a conversion failure take the sync down with it. The reason is
   * carried out so it can be reported instead of dying in the logs — this only
   * runs once a month, so a silent failure would go unnoticed for weeks.
   */
  private async convertNewUsdc(): Promise<{
    converted: ConvertResult | null;
    convertError: string | null;
  }> {
    try {
      return { converted: await this.binanceConvert.convertUsdcToUsdt(), convertError: null };
    } catch (err) {
      this.logger.error(`USDC to USDT conversion failed: ${err.message}`);
      return { converted: null, convertError: err.message };
    }
  }

  /**
   * Get currency for a given platform
   * Banesco = VES, Binance = USDT, Others = USD
   */
  getCurrencyForPlatform(platform: TransactionPlatform): string {
    switch (platform) {
      case TransactionPlatform.BANESCO:
        return 'VES';
      case TransactionPlatform.BINANCE:
        return 'USDT';
      case TransactionPlatform.BANK_OF_AMERICA:
      case TransactionPlatform.WALLET:
      case TransactionPlatform.CASH_BOX:
        return 'USD';
      default:
        return 'USD';
    }
  }

  /**
   * Get available payment methods for a platform
   */
  getAvailablePaymentMethods(platform: TransactionPlatform): PaymentMethod[] {
    switch (platform) {
      case TransactionPlatform.BANESCO:
        return [PaymentMethod.DEBIT_CARD, PaymentMethod.PAGO_MOVIL, PaymentMethod.ELECTRONIC_TRANSFER];
      case TransactionPlatform.BANK_OF_AMERICA:
        return [PaymentMethod.DEBIT_CARD, PaymentMethod.CREDIT_CARD, PaymentMethod.ZELLE];
      case TransactionPlatform.BINANCE:
        return [PaymentMethod.BINANCE_PAY, PaymentMethod.DEPOSIT, PaymentMethod.WITHDRAWAL];
      case TransactionPlatform.WALLET:
      case TransactionPlatform.CASH_BOX:
        return []; // No specific methods, can be left null
      default:
        return [];
    }
  }

  /**
   * What a platform's method is when the user never said. Cash accounts have no
   * method to choose from, and every other account is used with its card far
   * more often than anything else — the other methods arrive through their own
   * flows (Pago Móvil photos, transfers), which always state the method.
   */
  getDefaultPaymentMethod(platform: TransactionPlatform): PaymentMethod | undefined {
    if (platform === TransactionPlatform.CASH_BOX || platform === TransactionPlatform.WALLET) {
      return PaymentMethod.CASH;
    }

    const available = this.getAvailablePaymentMethods(platform);
    return available.includes(PaymentMethod.DEBIT_CARD) ? PaymentMethod.DEBIT_CARD : undefined;
  }

  async getUnregisteredExpenditure(): Promise<{ currency: string; net: number }[]> {
    const transactions = await this.prisma.transaction.findMany({
      where: {
        status: { in: [TransactionStatus.NEW, TransactionStatus.REVIEWED] },
      },
      select: { amount: true, currency: true, type: true },
    });

    const byCurrency = new Map<string, number>();
    for (const tx of transactions) {
      const amount = Number(tx.amount);
      const current = byCurrency.get(tx.currency) || 0;
      if (tx.type === TransactionType.EXPENSE) {
        byCurrency.set(tx.currency, current + amount);
      } else {
        byCurrency.set(tx.currency, current - amount);
      }
    }

    return Array.from(byCurrency.entries()).map(([currency, net]) => ({ currency, net }));
  }

  /**
   * Create manual transaction
   */
  async createManualTransaction(data: {
    type: PrismaTransactionType;
    platform: TransactionPlatform;
    currency: string;
    amount: number;
    description: string;
    method?: PaymentMethod;
    date?: Date;
    /** The amount came from memory, not from a receipt. */
    isEstimate?: boolean;
    /** The sentence it was recalled from, kept so the figure can be traced back. */
    sourceNote?: string;
    compoundJournal?: CompoundJournal;
  }, options: UpdateTransactionOptions = {}): Promise<Transaction> {
    // Generate unique transaction ID for manual entries
    const timestamp = Date.now();
    const random = Math.floor(Math.random() * 1000);
    const transactionId = `MANUAL_${data.platform}_${timestamp}_${random}`;

    // Use provided date or current UTC time
    // Dates are always stored in UTC; display conversion to America/Caracas happens at presentation layer
    const transactionDate = data.date ?? new Date();

    const paymentMethod = data.method ?? this.getDefaultPaymentMethod(data.platform);

    const transaction = await this.prisma.transaction.create({
      data: {
        date: transactionDate,
        amount: data.amount,
        currency: data.currency,
        transactionId,
        platform: data.platform,
        method: paymentMethod || null,
        type: data.type,
        description: data.description,
        isEstimate: data.isEstimate ?? false,
        sourceNote: data.sourceNote ?? null,
        compoundJournal: data.compoundJournal,
        status: TransactionStatus.REVIEWED, // Manual entries go to REVIEWED status
      },
    });

    if (!options.silent) {
      this.announceIfBanesco(transaction);
    }

    // Fire-and-forget: pre-compute journal entry classification
    void this.journalEntryCache.classifyAndCache(transaction).catch((err) =>
      this.logger.error(`Failed to cache journal entry for manual transaction ${transaction.id}: ${err.message}`),
    );

    return transaction;
  }

  async updateImageUrl(id: number, imageUrl: string): Promise<void> {
    await this.prisma.transaction.update({
      where: { id },
      data: { imageUrl },
    });
  }

  private async findTestTransactions() {
    const testPattern = /^(test|prueba|testing)(\s|$|\d|_|-|ing)/i;
    const exactMatch = /^(test|prueba|testing)$/i;

    const allTransactions = await this.prisma.transaction.findMany({
      where: { description: { not: null } },
      select: { id: true, description: true },
    });

    return allTransactions.filter(t => {
      const desc = t.description?.trim();
      if (!desc) return false;
      return exactMatch.test(desc) || testPattern.test(desc);
    });
  }

  async countTestTransactions(): Promise<number> {
    const testTransactions = await this.findTestTransactions();
    return testTransactions.length;
  }

  async deleteTestTransactions(): Promise<{ deleted: number; descriptions: string[] }> {
    const testTransactions = await this.findTestTransactions();

    if (testTransactions.length === 0) {
      return { deleted: 0, descriptions: [] };
    }

    const ids = testTransactions.map(t => t.id);

    // Delete related journal entries first, then transactions
    await this.prisma.journalEntry.deleteMany({ where: { transactionId: { in: ids } } });
    await this.prisma.transaction.deleteMany({ where: { id: { in: ids } } });

    return {
      deleted: testTransactions.length,
      descriptions: testTransactions.map(t => t.description),
    };
  }
}
