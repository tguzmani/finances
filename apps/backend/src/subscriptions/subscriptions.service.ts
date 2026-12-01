import { Injectable, Logger } from '@nestjs/common';
import { Transaction } from '@prisma/client';
import { SubscriptionsSheetsService } from './subscriptions-sheets.service';
import { SubscriptionMatchService } from './subscription-match.service';

export interface SubscriptionRecord {
  name: string;
  amount: number;
}

export function canStoreSubscription(transaction: Transaction): boolean {
  return transaction.platform === 'BANK_OF_AMERICA'
    && transaction.method === 'CREDIT_CARD'
    && transaction.type === 'EXPENSE'
    && transaction.currency === 'USD'
    && Number(transaction.amount) > 0
    && Boolean(transaction.description?.trim());
}

@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly sheets: SubscriptionsSheetsService,
    private readonly matcher: SubscriptionMatchService,
  ) {}

  /**
   * Records a charge against the subscription it pays for.
   *
   * The catalog is the detail the Libro used to hide: a single accumulated
   * figure on one line, with no way to tell which services it was made of or
   * which ones had not charged yet. Writing the amount onto its own row keeps
   * the Libro total exact and says where every dollar came from.
   *
   * Returns null when the charge is not a subscription, leaving it to the
   * ordinary expense flow.
   */
  async tryRecordCharge(transaction: Transaction): Promise<SubscriptionRecord | null> {
    if (!canStoreSubscription(transaction)) return null;

    // An eShop receipt can identify the store without naming the product.
    // Ignore that descriptor even if an old catalog row uses the store name.
    if (/^nintendo(?:\s+(?:eshop|of america))?$/i.test(transaction.description.trim())) return null;

    const amount = Number(transaction.amount);
    const catalog = (await this.sheets.getCatalog()).filter((row) => row.active);
    if (catalog.length === 0) return null;

    const row = await this.matcher.match(
      transaction.description,
      amount,
      transaction.date,
      catalog,
    );
    if (!row) return null;

    if (row.charged !== null) {
      this.logger.warn(
        `"${row.name}" already shows ${row.charged} charged this month, skipping ${amount}`,
      );
      return null;
    }

    await this.sheets.recordCharge(row.row, amount, transaction.date);
    return { name: row.name, amount };
  }

  async storeConfirmedCharge(transaction: Transaction): Promise<SubscriptionRecord> {
    if (!canStoreSubscription(transaction)) {
      throw new Error('This transaction is not an eligible card charge.');
    }

    const name = transaction.description.trim();
    const amount = Number(transaction.amount);
    const catalog = await this.sheets.getCatalog();
    const existing = catalog.find((row) => row.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (existing.charged !== null) {
        throw new Error('This subscription already has a charge this month.');
      }
      await this.sheets.recordCharge(existing.row, amount, transaction.date);
      return { name: existing.name, amount };
    }

    const added = await this.sheets.addSubscription({
      name,
      amount,
      date: transaction.date,
      method: 'TDC',
    });
    if (added === null) throw new Error('The subscription catalog is full.');
    return { name, amount };
  }

  /** Clears last month's charges when a new month's sheet is registered. */
  async startNewMonth(): Promise<void> {
    await this.sheets.clearMonthlyCharges();
  }
}
