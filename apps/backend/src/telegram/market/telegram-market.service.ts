import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { OpenRouterService } from '../../common/open-router.service';
import { parseWrittenAmount } from '../../common/written-amount';
import { ExchangeRateService } from '../../exchanges/exchange-rate.service';
import { CompoundJournal } from '../../journal-entry/compound-journal';
import { TransactionsService } from '../../transactions/transactions.service';
import { venezuelaNowIso } from '../transactions/transaction-draft';

const extractionSchema = z.object({
  date: z.string().nullable(),
  amounts: z.array(z.object({
    index: z.number().int().positive(),
    role: z.enum(['bill', 'transfer', 'esther_card', 'personal', 'my_card', 'date', 'unclear']),
  })),
});

export class MarketInputError extends Error {}

export interface MarketDraft extends CompoundJournal {
  date: Date;
  sourceNote: string;
}

@Injectable()
export class TelegramMarketService {
  constructor(
    private readonly openRouter: OpenRouterService,
    private readonly exchangeRates: ExchangeRateService,
    private readonly transactions: TransactionsService,
  ) {}

  async draft(text: string): Promise<MarketDraft> {
    const tokens = Array.from(text.matchAll(/\d+(?:[.,]\d+)*/g), (match) => match[0]);
    if (tokens.length === 0 || tokens.length > 40 || /(?:^|\s)-\s*\d/.test(text)) {
      throw new MarketInputError('Enter the bill and payments as positive amounts in VES.');
    }

    // Gemini labels amounts from the message. The original tokens supply every figure.
    const { amounts, date: dateText } = await this.openRouter.chatStructured([
      {
        role: 'system',
        content: `Classify each numbered numeric token in the market message exactly once.
Use bill for the full merchant invoice, transfer for money Esther sent to the user
("Esther me pasó" / "me transfirió"), esther_card for Esther's direct payment to the
merchant ("Esther pasó ... con su tarjeta"), my_card for the user's explicit direct
payment, and personal for each item inside the bill that belongs only to the user.
A plus-separated list of personal items is individually classified as personal.
Mark date/time numbers as date and return the explicitly stated date as an ISO timestamp
with Caracas offset (-04:00), using noon for dates without a time. Resolve relative dates
against the provided reference. Return null when the message has no date or time.
Use unclear for ambiguous amounts, amounts in other currencies, non-money numbers,
or anything outside those roles. Use the exact token indices provided. Do not derive
an amount or assign a second role to the same token.`,
      },
      { role: 'user', content: JSON.stringify({ text, now: venezuelaNowIso(), tokens: tokens.map((amount, i) => ({ index: i + 1, amount })) }) },
    ], extractionSchema, { schemaName: 'market_amount_roles', temperature: 0 });

    if (
      amounts.length !== tokens.length ||
      new Set(amounts.map(({ index }) => index)).size !== tokens.length ||
      amounts.some(({ index, role }) => index > tokens.length || role === 'unclear') ||
      amounts.filter(({ role }) => role === 'bill').length !== 1
    ) {
      throw new MarketInputError('Please identify the full bill, what Esther paid or transferred, and any personal items.');
    }

    const values = (role: (typeof amounts)[number]['role']) => amounts
      .filter((amount) => amount.role === role)
      .sort((a, b) => a.index - b.index)
      .map(({ index }) => {
        const parsed = parseWrittenAmount(tokens[index - 1]);
        const cents = Math.round((parsed ?? NaN) * 100);
        if (!Number.isSafeInteger(cents) || cents < 0 || cents > 9_999_999_999) {
          throw new MarketInputError('One of the amounts is outside the supported range.');
        }
        return cents;
      });
    const sum = (items: number[]) => items.reduce((total, item) => total + item, 0);

    const [bill] = values('bill');
    const personal = values('personal');
    const shared = bill - sum(personal);
    const estherCard = sum(values('esther_card'));
    const transfer = sum(values('transfer'));
    const cardPayment = bill - estherCard;
    if (Math.abs(cardPayment - transfer) > 9_999_999_999) {
      throw new MarketInputError('The net Banesco movement is outside the supported range.');
    }
    const myCard = values('my_card');
    if (bill <= 0 || shared < 0 || cardPayment < 0 || (myCard.length && sum(myCard) !== cardPayment)) {
      throw new MarketInputError('The personal items and merchant payments must reconcile with the full bill.');
    }

    const date = dateText ? new Date(dateText) : new Date();
    if ((dateText && !z.iso.datetime({ offset: true }).safeParse(dateText).success) ||
        (!dateText && amounts.some(({ role }) => role === 'date'))) {
      throw new MarketInputError('Enter the purchase date again, for example 30 November 2026.');
    }
    const rate = await this.getParallelRate();
    const estherShare = Math.ceil(shared / 2);
    const myShare = bill - estherShare;
    const balance = estherShare - estherCard - transfer;

    const vesLines = [
      { account: 'Gastos mercado', side: 'Debit', vesCents: myShare },
      { account: 'Banesco', side: 'Debit', vesCents: transfer, detail: 'Esther’s transfer' },
      { account: 'Por cobrar Esther', side: 'Debit', vesCents: Math.max(balance, 0) },
      { account: 'Banesco', side: 'Credit', vesCents: cardPayment, detail: 'Debit card' },
      { account: 'Por pagar Esther', side: 'Credit', vesCents: Math.max(-balance, 0) },
    ] as const;

    // Round cumulative amounts per side. Both sides reach the same rounded USD total.
    const totals = { Debit: 0, Credit: 0 };
    const lines = vesLines.filter((line) => line.vesCents > 0).map((line) => {
      const before = totals[line.side];
      totals[line.side] += line.vesCents;
      const usdCents = Math.round(totals[line.side] / rate) - Math.round(before / rate);
      return { ...line, usdCents };
    });

    if (Math.round(totals.Debit / rate) === 0 || !Number.isSafeInteger(Math.round(totals.Debit / rate))) {
      throw new MarketInputError('The journal total is outside the supported USD range.');
    }

    return { date, rate, lines, sourceNote: text };
  }

  async save({ date, rate, lines, sourceNote }: MarketDraft) {
    const netBanescoCents = lines
      .filter(({ account }) => account === 'Banesco')
      .reduce((total, line) => total + (line.side === 'Credit' ? line.vesCents : -line.vesCents), 0);
    return this.transactions.createManualTransaction({
      type: netBanescoCents < 0 ? 'INCOME' : 'EXPENSE',
      platform: 'BANESCO',
      method: 'DEBIT_CARD',
      currency: 'VES',
      amount: Math.abs(netBanescoCents) / 100,
      description: 'Shared groceries with Esther',
      date,
      sourceNote,
      compoundJournal: { rate, lines },
    });
  }

  private async getParallelRate(): Promise<number> {
    const latest = await this.exchangeRates.findLatest();
    const rate = Number(latest?.value);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error('The bot has no parallel VES/USD rate.');
    }
    return rate;
  }
}
