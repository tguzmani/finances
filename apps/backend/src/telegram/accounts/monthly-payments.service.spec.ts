import { SheetsRepository } from '../../common/sheets.repository';
import { GoogleSheetConfigService } from '../../google-sheet-config/google-sheet-config.service';
import { LedgerRowService } from '../../journal-entry/ledger-row.service';
import { MonthlyPaymentsService } from './monthly-payments.service';

describe('MonthlyPaymentsService', () => {
  const sheets = {
    getSheetValues: jest.fn(),
    updateSheetValues: jest.fn(),
    updateSheetRanges: jest.fn(),
  };
  const novemberBook = {
    googleSheetId: 'november',
    name: 'November 2026',
    startDate: new Date('2026-11-01T00:00:00Z'),
  };
  const config = {
    findLatest: jest.fn().mockResolvedValue(novemberBook),
    findByDate: jest.fn().mockResolvedValue(novemberBook),
  };
  const ledgerRows = { findRowByDescription: jest.fn() };
  const service = new MonthlyPaymentsService(
    sheets as unknown as SheetsRepository,
    config as unknown as GoogleSheetConfigService,
    ledgerRows as unknown as LedgerRowService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('records EVO25 once on the row found by description', async () => {
    ledgerRows.findRowByDescription.mockResolvedValue(44);
    const pair = [['EVO25'], ['', 'Bofa TDC', '', '=F44']];
    sheets.getSheetValues
      .mockResolvedValueOnce(pair).mockResolvedValueOnce([[0]])
      .mockResolvedValueOnce(pair).mockResolvedValueOnce([[680]]);

    const closingTime = new Date('2026-12-01T03:00:00Z');
    await service.recordEvo25AtMonthEnd(closingTime);
    await service.recordEvo25AtMonthEnd(closingTime);

    expect(config.findByDate).toHaveBeenCalledWith(new Date('2026-11-30T00:00:00Z'));
    expect(ledgerRows.findRowByDescription).toHaveBeenCalledWith('Libro', 'EVO25', 'november');
    expect(sheets.updateSheetValues).toHaveBeenCalledTimes(1);
    expect(sheets.updateSheetValues).toHaveBeenCalledWith('Libro!F44', [[680]], 'november');
  });

  it.each([
    ['2027-02-28T03:00:00Z', '2027-03-01T03:00:00Z', '2027-02-28'],
    ['2028-02-29T03:00:00Z', '2028-03-01T03:00:00Z', '2028-02-29'],
    ['2026-12-31T03:00:00Z', '2027-01-01T03:00:00Z', '2026-12-31'],
  ])('runs only on the last Caracas day of the month (%s)', async (before, close, day) => {
    ledgerRows.findRowByDescription.mockResolvedValue(44);
    sheets.getSheetValues
      .mockResolvedValueOnce([['EVO25'], ['', 'Bofa TDC', '', '=F44']])
      .mockResolvedValueOnce([[680]]);

    await service.recordEvo25AtMonthEnd(new Date(before));
    expect(config.findByDate).not.toHaveBeenCalled();

    await service.recordEvo25AtMonthEnd(new Date(close));
    expect(config.findByDate).toHaveBeenCalledWith(new Date(`${day}T00:00:00Z`));
  });

  it('freezes the original split and records only the personal balance in the ledger', async () => {
    ledgerRows.findRowByDescription.mockResolvedValue(23);
    sheets.getSheetValues
      .mockResolvedValueOnce([['Bofa TDC'], ['', 'Bofa', '', '=F23']])
      .mockResolvedValueOnce([
        ['TDC', 1127.8172, 0.793373],
        ['Norma', 293.73, 0.206627],
        ['Bofa TDC', 1421.5472],
      ])
      .mockResolvedValueOnce([[100]]);

    await service.recordCardPayment();

    expect(sheets.updateSheetRanges).toHaveBeenCalledTimes(1);
    expect(sheets.updateSheetRanges).toHaveBeenCalledWith('november', [
      { range: 'Cuentas!Q29:Q31', values: [[46327], [0.793373], [0.206627]] },
      { range: 'Cuentas!P30:P31', values: [
        ['=IF(ROUND(O32,2)=0,"--",O30/O32)'],
        ['=IF(ROUND(O32,2)=0,"--",O31/O32)'],
      ] },
      { range: 'Libro!F23', values: [[1227.8172]] },
      { range: 'Cuentas!O31', values: [[0]] },
    ]);
  });

  it('leaves the snapshot intact when the payment is repeated', async () => {
    ledgerRows.findRowByDescription.mockResolvedValue(18);
    sheets.getSheetValues
      .mockResolvedValueOnce([['Bofa TDC'], ['', 'Bofa', '', '=F18']])
      .mockResolvedValueOnce([
        ['TDC', -0.0028, '--'],
        ['Norma', 0, '--'],
        ['Bofa TDC', -0.0028],
      ])
      .mockResolvedValueOnce([[1127.82]]);

    expect(await service.recordCardPayment()).toContain('already settled');
    expect(sheets.updateSheetRanges).not.toHaveBeenCalled();
  });
});
