import { Injectable } from '@nestjs/common';
import { SheetsRepository } from '../../common/sheets.repository';
import { GoogleSheetConfigService } from '../../google-sheet-config/google-sheet-config.service';
import { LedgerWriterService } from '../../journal-entry/ledger-writer.service';
import { PrismaService } from '../../prisma/prisma.service';

const ACCOUNT = 'Seguro Mercantil';
const EXPENSE_ACCOUNT = 'Gastos Seguro Mercantil';
const TOTAL_CENTS = 130_858;
const INSTALLMENT_CENTS = 10_905;
const INSTALLMENTS = 12;
const FIRST_MONTH = 2026 * 12 + 11;
const DUE_DAY = 16;

@Injectable()
export class MercantilInsuranceService {
  constructor(
    private readonly config: GoogleSheetConfigService,
    private readonly sheets: SheetsRepository,
    private readonly writer: LedgerWriterService,
    private readonly prisma: PrismaService,
  ) {}

  async postDueInstallment(now: Date): Promise<string | undefined> {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(now);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    const year = value('year');
    const month = value('month') - 1;
    const installment = year * 12 + month - FIRST_MONTH + 1;
    if (value('day') < DUE_DAY || installment < 1 || installment > INSTALLMENTS) return;

    const dueDate = new Date(Date.UTC(year, month, DUE_DAY));
    const description = `${ACCOUNT} (${installment}/${INSTALLMENTS})`;
    const book = await this.config.findByDate(dueDate);
    if (!book) throw new Error('No spreadsheet is configured for the insurance installment month.');

    return this.prisma.$transaction(async (transaction) => {
      // A Render rollout can run two instances briefly. Keep the lookup and append together.
      const [{ locked }] = await transaction.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${description})) AS locked
      `;
      if (!locked) return;

      const { googleSheetId } = book;
      const descriptions = await this.sheets.getSheetValues('Libro!C4:C', 'UNFORMATTED_VALUE', googleSheetId);
      if (descriptions?.some(([entry]) => entry === description)) return;

      const accounts = await this.sheets.getSheetValues('Cuentas!B3:J', 'UNFORMATTED_VALUE', googleSheetId);
      const account = accounts?.find(([name]) => name === ACCOUNT);
      const expenseAccount = accounts?.find(([name]) => name === EXPENSE_ACCOUNT);
      if (expenseAccount?.[2] !== 'Gasto') throw new Error(`Missing expense account: ${EXPENSE_ACCOUNT}.`);
      const remainingCents = TOTAL_CENTS - (installment - 1) * INSTALLMENT_CENTS;
      if (account?.[2] !== 'Activo' || !Number.isFinite(account[8])
        || Math.round(account[8] * 100) !== remainingCents) {
        throw new Error(`${ACCOUNT} must have a balance of ${(remainingCents / 100).toFixed(2)} USD before posting.`);
      }

      const cents = installment === INSTALLMENTS ? remainingCents : INSTALLMENT_CENTS;
      const amount = cents / 100;
      await this.writer.appendDatedEntry(googleSheetId, dueDate, [
        [description, EXPENSE_ACCOUNT, '', amount, '', 'Salud', 'Seguro'],
        ['', '', ACCOUNT, '', amount],
      ]);
      return `${description} recorded: $${amount.toFixed(2)} USD. Prepaid balance: $${((remainingCents - cents) / 100).toFixed(2)} USD.`;
    }, { timeout: 60_000 });
  }
}
