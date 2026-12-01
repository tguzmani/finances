import { BadRequestException, Injectable } from '@nestjs/common';
import type { sheets_v4 } from 'googleapis';
import { SheetsRepository } from '../../common/sheets.repository';
import { GoogleSheetConfigService } from '../../google-sheet-config/google-sheet-config.service';
import { SubscriptionsSheetsService } from '../../subscriptions/subscriptions-sheets.service';

const FIRST_RECURRING_ROW = 4;
const LAST_RECURRING_ROW = 45;
const FIRST_MOVEMENT_ROW = LAST_RECURRING_ROW + 1;
const FIRST_ACCOUNT_ROW = 3;
const ACCOUNT_RANGE = 'Cuentas!B2:K';
const MOVEMENT_RANGE = `Libro!B${FIRST_MOVEMENT_ROW}:K`;

interface AccountRow {
  name: string;
  row: number;
  kind: 'Real' | 'Nominal';
  accountClass: string;
  debitBalance: unknown;
  creditBalance: unknown;
}

function readAccounts(rows: unknown[][]): AccountRow[] {
  const [header, ...data] = rows;
  if (header?.[0] !== 'Cuenta' || header[1] !== 'Balance Inicial' || header[3] !== 'Tipo') {
    throw new BadRequestException('The Cuentas sheet does not have the expected headers.');
  }

  const accounts: AccountRow[] = [];
  const names = new Set<string>();
  for (const [index, cells] of data.entries()) {
    const [name, , accountClass, kind, , , , , debitBalance, creditBalance] = cells;
    if (name === 'Total') break;
    if (typeof name !== 'string' || !name.trim()) continue;
    const key = name.trim().toLowerCase();
    if (names.has(key) || typeof accountClass !== 'string' || (kind !== 'Real' && kind !== 'Nominal')) {
      throw new BadRequestException(`Check the account definition in Cuentas row ${FIRST_ACCOUNT_ROW + index}.`);
    }
    names.add(key);
    accounts.push({ name: key, row: FIRST_ACCOUNT_ROW + index, kind, accountClass, debitBalance, creditBalance });
  }
  if (!accounts.some(({ kind }) => kind === 'Real')) {
    throw new BadRequestException('No real accounts were found in Cuentas.');
  }
  return accounts;
}

function openingBalances(source: AccountRow[], destination: AccountRow[]): sheets_v4.Schema$ValueRange[] {
  const oldAccounts = new Map(source.map((account) => [account.name, account]));
  const destinationNames = new Set(destination.map(({ name }) => name));
  if (source.some(({ name, kind }) => kind === 'Real' && !destinationNames.has(name))) {
    throw new BadRequestException('The new sheet is missing a real account from the closing sheet.');
  }

  return destination.map(({ name, row, kind, accountClass }) => {
    const prior = oldAccounts.get(name);
    if (prior && (prior.kind !== kind || prior.accountClass !== accountClass)) {
      throw new BadRequestException(`The account type or class changed in new Cuentas row ${row}.`);
    }
    let balance = 0;
    if (kind === 'Real' && prior) {
      const closing = accountClass === 'Activo' ? prior.debitBalance : prior.creditBalance;
      if (typeof closing !== 'number' || !Number.isFinite(closing)) {
        throw new BadRequestException(`Invalid closing balance in old Cuentas row ${prior.row}.`);
      }
      balance = closing;
    }
    return { range: `Cuentas!C${row}`, values: [[balance]] };
  });
}

function resetRecurring(rows: unknown[][]): sheets_v4.Schema$ValueRange[] {
  if (!rows.some((row) => Boolean(row[1]))) {
    throw new BadRequestException('No recurring entries were found in Libro rows 4–45.');
  }

  const updates: sheets_v4.Schema$ValueRange[] = [{
    range: `Libro!B${FIRST_RECURRING_ROW}:B${LAST_RECURRING_ROW}`,
    values: Array.from({ length: LAST_RECURRING_ROW - FIRST_RECURRING_ROW + 1 }, () => ['']),
  }];
  for (const [index, cells] of rows.entries()) {
    for (const [column, amount] of [['F', cells[4]], ['G', cells[5]]] as const) {
      if (amount == null || amount === '') continue;
      // Keep formulas linked to other cells or the subscription table.
      if (typeof amount === 'string' && amount.startsWith('=') &&
          (/\b\$?[A-Z]{1,3}\$?\d+\b/i.test(amount) || amount.includes('SubscriptionsTable['))) continue;

      updates.push({ range: `Libro!${column}${FIRST_RECURRING_ROW + index}`, values: [[0]] });
    }
  }
  return updates;
}

@Injectable()
export class MonthEndCloseService {
  private closing = false;

  constructor(
    private readonly config: GoogleSheetConfigService,
    private readonly sheets: SheetsRepository,
    private readonly subscriptions: SubscriptionsSheetsService,
  ) {}

  async close(destinationId: string): Promise<string> {
    if (this.closing) throw new BadRequestException('A month-end close is already running.');
    this.closing = true;
    try {
      return await this.prepareAndActivate(destinationId);
    } finally {
      this.closing = false;
    }
  }

  private async prepareAndActivate(destinationId: string): Promise<string> {
    if (!/^[\w-]+$/.test(destinationId)) throw new BadRequestException('Enter a valid Google Sheets ID.');
    const [source, existingDestination] = await Promise.all([
      this.config.findLatest(),
      this.config.findBySheetId(destinationId),
    ]);
    if (!source) throw new BadRequestException('No closing spreadsheet is configured.');
    if (source.googleSheetId === destinationId || existingDestination) {
      throw new BadRequestException('Use the ID of a new copy. This spreadsheet is already registered.');
    }

    const [oldAccounts, newAccounts, recurring, movements] = await Promise.all([
      this.sheets.getSheetValues(ACCOUNT_RANGE, 'UNFORMATTED_VALUE', source.googleSheetId),
      this.sheets.getSheetValues(ACCOUNT_RANGE, 'UNFORMATTED_VALUE', destinationId),
      this.sheets.getSheetValues(`Libro!B${FIRST_RECURRING_ROW}:G${LAST_RECURRING_ROW}`, 'FORMULA', destinationId),
      this.sheets.getSheetValues(MOVEMENT_RANGE, 'FORMULA', destinationId),
    ]);
    const updates = [
      ...openingBalances(readAccounts(oldAccounts ?? []), readAccounts(newAccounts ?? [])),
      ...resetRecurring(recurring ?? []),
      this.subscriptions.monthlyChargeReset(),
    ];
    if (movements?.length) {
      updates.push({
        range: `${MOVEMENT_RANGE}${LAST_RECURRING_ROW + movements.length}`,
        values: movements.map(() => Array<string>(10).fill('')),
      });
    }

    const startDate = new Date(Date.UTC(source.endDate.getUTCFullYear(), source.endDate.getUTCMonth() + 1, 1));
    const endDate = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, 1) - 1_000);
    const name = startDate.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

    await this.sheets.updateSheetRanges(destinationId, updates);
    await this.config.createConfig(destinationId, startDate, endDate, name);

    return `<b>${name}</b> is now active. Opening balances were carried over, and the journal and subscription charges were reset.`;
  }
}
