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
const DUE_HOUR = 9;
const FIRST_LEDGER_ROW = 4;
const PENDING_NOTIFICATION = 'Telegram notification pending';

@Injectable()
export class MercantilInsuranceService {
  constructor(
    private readonly config: GoogleSheetConfigService,
    private readonly sheets: SheetsRepository,
    private readonly writer: LedgerWriterService,
    private readonly prisma: PrismaService,
  ) {}

  async postDueInstallment(now: Date, notify: (message: string) => Promise<unknown>): Promise<void> {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(now);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    const year = value('year');
    const month = value('month') - 1;
    const installment = year * 12 + month - FIRST_MONTH + 1;
    const day = value('day');
    if (installment < 1 || installment > INSTALLMENTS || day < DUE_DAY
      || (day === DUE_DAY && value('hour') < DUE_HOUR)) return;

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
      const remainingCents = TOTAL_CENTS - (installment - 1) * INSTALLMENT_CENTS;
      const cents = installment === INSTALLMENTS ? remainingCents : INSTALLMENT_CENTS;
      const amount = cents / 100;
      const readEntry = async () => {
        const rows = await this.sheets.getSheetValues(
          `Libro!C${FIRST_LEDGER_ROW}:K`, 'UNFORMATTED_VALUE', googleSheetId,
        ) ?? [];
        const index = rows.findIndex(([name]) => name === description);
        return index === -1 ? undefined : { row: index + FIRST_LEDGER_ROW, observation: rows[index][8] };
      };

      let entry = await readEntry();
      if (!entry) {
        const accounts = await this.sheets.getSheetValues('Cuentas!B3:J', 'UNFORMATTED_VALUE', googleSheetId);
        const account = accounts?.find(([name]) => name === ACCOUNT);
        const expenseAccount = accounts?.find(([name]) => name === EXPENSE_ACCOUNT);
        if (expenseAccount?.[2] !== 'Gasto') throw new Error(`Missing expense account: ${EXPENSE_ACCOUNT}.`);
        if (account?.[2] !== 'Activo' || !Number.isFinite(account[8])
          || Math.round(account[8] * 100) !== remainingCents) {
          throw new Error(`${ACCOUNT} must have a balance of ${(remainingCents / 100).toFixed(2)} USD before posting.`);
        }

        await this.writer.appendDatedEntry(googleSheetId, dueDate, [
          [description, EXPENSE_ACCOUNT, '', amount, '', 'Salud', 'Seguro', '', PENDING_NOTIFICATION],
          ['', '', ACCOUNT, '', amount],
        ]);
        entry = await readEntry();
        if (!entry) throw new Error(`Could not verify the journal entry: ${description}.`);
      }

      if (entry.observation === PENDING_NOTIFICATION) {
        await notify(`${description} recorded: $${amount.toFixed(2)} USD. Prepaid balance: $${((remainingCents - cents) / 100).toFixed(2)} USD.`);
        await this.sheets.updateSheetValues(`Libro!K${entry.row}`, [['']], googleSheetId);
      }
    }, { timeout: 60_000 });
  }
}
