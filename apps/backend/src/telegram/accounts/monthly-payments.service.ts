import { Injectable } from '@nestjs/common';
import { SheetsRepository } from '../../common/sheets.repository';
import { GoogleSheetConfigService } from '../../google-sheet-config/google-sheet-config.service';
import { LedgerRowService } from '../../journal-entry/ledger-row.service';
import { TRANSFER_RULES } from '../transfers/transfer.rules';

const EVO25_PAYMENT = 680;

@Injectable()
export class MonthlyPaymentsService {
  private payingCard = false;

  constructor(
    private readonly sheets: SheetsRepository,
    private readonly config: GoogleSheetConfigService,
    private readonly ledgerRows: LedgerRowService,
  ) {}

  async recordEvo25AtMonthEnd(now: Date): Promise<string | undefined> {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Caracas',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(now);
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    const year = value('year');
    const month = value('month');
    const day = value('day');
    if (day !== new Date(Date.UTC(year, month, 0)).getUTCDate()) return;

    const config = await this.config.findByDate(new Date(Date.UTC(year, month - 1, day)));
    if (!config) throw new Error('No spreadsheet is configured for the closing month.');

    const { googleSheetId, name } = config;
    const range = await this.findPaymentAmount('EVO25', googleSheetId);
    const [[existing] = []] = await this.sheets.getSheetValues(range, 'FORMULA', googleSheetId) ?? [];

    if (existing === EVO25_PAYMENT) return `EVO25 is already recorded for ${name} (680.00 USD).`;
    if (existing !== undefined && existing !== '' && existing !== 0) {
      throw new Error('The EVO25 entry already contains a different amount or formula.');
    }

    await this.sheets.updateSheetValues(range, [[EVO25_PAYMENT]], googleSheetId);
    return `EVO25 recorded for ${name} (680.00 USD).`;
  }

  async recordCardPayment(): Promise<string> {
    if (this.payingCard) return 'A card payment is already being recorded.';

    this.payingCard = true;
    try {
      const { googleSheetId, startDate, name } = await this.getMonthlyBook();
      const range = await this.findPaymentAmount('Pago TDC', googleSheetId);
      const [cardRows, paymentRows] = await Promise.all([
        this.sheets.getSheetValues('Cuentas!N30:Q32', 'UNFORMATTED_VALUE', googleSheetId),
        this.sheets.getSheetValues(range, 'FORMULA', googleSheetId),
      ]);
      const [[mineLabel, mine, mineShare] = [], [normaLabel, norma, normaShare] = [],
        [totalLabel, total] = []] = cardRows ?? [];
      const [[paymentCell] = []] = paymentRows ?? [];
      const priorPayment = paymentCell === '' || paymentCell === undefined ? 0 : paymentCell;
      if (mineLabel !== 'TDC' || normaLabel !== 'Norma' || totalLabel !== 'Bofa TDC'
        || ![mine, norma, total, priorPayment].every(Number.isFinite)) {
        throw new Error('The credit-card table or payment amount is invalid.');
      }
      if ([total, mine, norma].every((balance) => Math.round(balance * 100) === 0)) {
        return `The card is already settled for ${name}.`;
      }
      if (mine < 0 || norma < 0 || total <= 0
        || Math.abs(total - mine - norma) >= 0.005
        || ![mineShare, normaShare].every((share) => Number.isFinite(share) && share >= 0 && share <= 1)) {
        throw new Error('The credit-card balances and percentages do not agree.');
      }

      const month = Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1);
      const monthSerial = (month - Date.UTC(1899, 11, 30)) / 86_400_000;
      // Capture the live split before the payment recalculates the balances.
      // The paired Libro credit and the bank total both derive from the amounts below.
      await this.sheets.updateSheetRanges(googleSheetId, [
        { range: 'Cuentas!Q29:Q31', values: [[monthSerial], [mineShare], [normaShare]] },
        { range: 'Cuentas!P30:P31', values: [
          ['=IF(ROUND(O32,2)=0,"--",O30/O32)'],
          ['=IF(ROUND(O32,2)=0,"--",O31/O32)'],
        ] },
        { range, values: [[priorPayment + mine]] },
        { range: 'Cuentas!O31', values: [[0]] },
      ]);

      return `Card payment recorded for ${name} (${mine.toFixed(2)} USD). The monthly split was saved.`;
    } finally {
      this.payingCard = false;
    }
  }

  private async getMonthlyBook() {
    const config = await this.config.findLatest();
    if (!config) throw new Error('No monthly spreadsheet is configured.');
    return config;
  }

  private async findPaymentAmount(name: string, spreadsheetId: string): Promise<string> {
    const rule = TRANSFER_RULES.find((entry) => entry.name === name);
    if (!rule) throw new Error(`Missing transfer rule for ${name}.`);
    const row = await this.ledgerRows.findRowByDescription(rule.sheet, rule.description, spreadsheetId);
    if (!row) throw new Error(`No ledger entry titled "${rule.description}".`);

    const [debit, credit] = await this.sheets.getSheetValues(
      `${rule.sheet}!D${row}:G${row + 1}`, 'FORMULA', spreadsheetId,
    ) ?? [];
    if (debit?.[0] !== rule.debitAccount || credit?.[1] !== rule.creditAccount
      || credit?.[3] !== `=${rule.column}${row}`) {
      throw new Error(`The ledger entry for ${name} is missing its linked credit row.`);
    }
    return `${rule.sheet}!${rule.column}${row}`;
  }
}
