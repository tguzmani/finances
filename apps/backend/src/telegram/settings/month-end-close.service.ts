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
const CARACAS_OFFSET_HOURS = 4;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function movementMonth(date: unknown, nextMonth: number): number | undefined {
  if (typeof date === 'number') {
    const day = new Date(Date.UTC(1899, 11, 30 + Math.floor(date)));
    return day.getUTCFullYear() * 12 + day.getUTCMonth();
  }
  if (typeof date !== 'string') return undefined;
  const match = /^(\d{1,2})[- ]([a-z]{3})(?:[- ](\d{4}))?$/i.exec(date.trim());
  if (!match) return undefined;
  const month = MONTHS.indexOf(match[2].toLowerCase());
  if (month < 0) return undefined;
  const monthInClosingYear = Math.floor((nextMonth - 1) / 12) * 12 + month;
  if (match[3]) return Number(match[3]) * 12 + month;
  return nextMonth % 12 === 0 && month === 0 ? nextMonth : monthInClosingYear;
}

function nextMonthStart(rows: unknown[][], month: number): number {
  let first = rows.length;
  for (const [index, row] of rows.entries()) {
    if (row[0] == null || row[0] === '') continue;
    const entryMonth = movementMonth(row[0], month);
    if (entryMonth === undefined || !Number.isFinite(entryMonth)) {
      throw new BadRequestException(`Check the date in Libro row ${FIRST_MOVEMENT_ROW + index}.`);
    }
    if (entryMonth === month) first = Math.min(first, index);
    if (entryMonth > month || (entryMonth !== month && index > first)) {
      throw new BadRequestException('Next-month journal entries must be together at the end of Libro.');
    }
  }
  return first;
}

function movementUpdate(from: number, to: number, values: unknown[][]): sheets_v4.Schema$ValueRange {
  return {
    range: `Libro!B${FIRST_MOVEMENT_ROW + from}:K${FIRST_MOVEMENT_ROW + to - 1}`,
    values,
  };
}

function emptyRows(count: number): string[][] {
  return Array.from({ length: count }, () => Array<string>(10).fill(''));
}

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

    // The source start date identifies the month even when its closing instant
    // falls on the first day of the next month in UTC.
    const year = source.startDate.getUTCFullYear();
    const month = source.startDate.getUTCMonth() + 1;
    const monthStart = Date.UTC(year, month, 1, CARACAS_OFFSET_HOURS);
    const startDate = new Date(Math.max(monthStart, source.endDate.getTime() + 1));
    const endDate = new Date(Date.UTC(year, month + 1, 1, CARACAS_OFFSET_HOURS) - 1);
    const name = startDate.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'America/Caracas' });

    const [oldAccounts, newAccounts, recurring, sourceRows = [], destinationRows = []] = await Promise.all([
      this.sheets.getSheetValues(ACCOUNT_RANGE, 'UNFORMATTED_VALUE', source.googleSheetId),
      this.sheets.getSheetValues(ACCOUNT_RANGE, 'UNFORMATTED_VALUE', destinationId),
      this.sheets.getSheetValues(`Libro!B${FIRST_RECURRING_ROW}:G${LAST_RECURRING_ROW}`, 'FORMULA', destinationId),
      this.sheets.getSheetValues(MOVEMENT_RANGE, 'FORMULA', source.googleSheetId),
      this.sheets.getSheetValues(MOVEMENT_RANGE, 'FORMULA', destinationId),
    ]);
    const destinationAccounts = readAccounts(newAccounts ?? []);
    openingBalances(readAccounts(oldAccounts ?? []), destinationAccounts);

    const nextMonth = year * 12 + month;
    const sourceStart = nextMonthStart(sourceRows, nextMonth);
    const destinationStart = nextMonthStart(destinationRows, nextMonth);
    const sourceTail = sourceRows.slice(sourceStart);
    const destinationTail = destinationRows.slice(destinationStart);
    if (sourceTail.length && destinationTail.length &&
        (sourceStart !== destinationStart || JSON.stringify(sourceTail) !== JSON.stringify(destinationTail))) {
      throw new BadRequestException('The copy has different next-month journal entries. Use a fresh copy.');
    }

    // Keep the original row numbers so debit and credit formulas remain valid.
    // Stage the entries first so a retry after clearing the source can find them.
    const retainedStart = sourceTail.length ? sourceStart : destinationStart;
    const updates = [...resetRecurring(recurring ?? []), this.subscriptions.monthlyChargeReset()];
    const clearUntil = Math.min(destinationRows.length, retainedStart);
    if (clearUntil > 0) updates.push(movementUpdate(0, clearUntil, emptyRows(clearUntil)));
    if (sourceTail.length) {
      updates.push(movementUpdate(sourceStart, sourceRows.length, sourceTail));
    }
    await this.sheets.updateSheetRanges(destinationId, updates);

    const currentRows = await this.sheets.getSheetValues(MOVEMENT_RANGE, 'FORMULA', source.googleSheetId);
    if (JSON.stringify(currentRows ?? []) !== JSON.stringify(sourceRows)) {
      throw new BadRequestException('The closing journal changed. Review the copy and retry the close.');
    }
    if (sourceTail.length) {
      const range = `Libro!B${FIRST_MOVEMENT_ROW + sourceStart}:K${LAST_RECURRING_ROW + sourceRows.length}`;
      const staged = await this.sheets.getSheetValues(range, 'FORMULA', destinationId);
      if (JSON.stringify(staged) !== JSON.stringify(sourceTail)) {
        throw new BadRequestException('The copied journal entries could not be verified.');
      }
      await this.sheets.updateSheetRanges(source.googleSheetId, [
        movementUpdate(sourceStart, sourceRows.length, emptyRows(sourceTail.length)),
      ]);
    }

    const closingAccounts = await this.sheets.getSheetValues(ACCOUNT_RANGE, 'UNFORMATTED_VALUE', source.googleSheetId);
    await this.sheets.updateSheetRanges(destinationId, openingBalances(readAccounts(closingAccounts ?? []), destinationAccounts));
    await this.config.createConfig(destinationId, startDate, endDate, name);

    return `<b>${name}</b> is now active. Opening balances were carried over, next-month journal entries were moved, and subscription charges were reset.`;
  }
}
