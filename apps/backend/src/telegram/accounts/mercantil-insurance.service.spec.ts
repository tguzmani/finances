import type { SheetsRepository } from '../../common/sheets.repository';
import type { GoogleSheetConfigService } from '../../google-sheet-config/google-sheet-config.service';
import type { LedgerWriterService } from '../../journal-entry/ledger-writer.service';
import type { PrismaService } from '../../prisma/prisma.service';
import { MercantilInsuranceService } from './mercantil-insurance.service';

describe('MercantilInsuranceService', () => {
  const config = { findByDate: jest.fn().mockResolvedValue({ googleSheetId: 'monthly-book' }) };
  const sheets = { getSheetValues: jest.fn() };
  const writer = { appendDatedEntry: jest.fn() };
  const databaseTransaction = { $queryRaw: jest.fn() };
  const prisma = { $transaction: jest.fn((run) => run(databaseTransaction)) };
  const service = new MercantilInsuranceService(
    config as unknown as GoogleSheetConfigService,
    sheets as unknown as SheetsRepository,
    writer as unknown as LedgerWriterService,
    prisma as unknown as PrismaService,
  );

  const accounts = (balance: number) => [
    ['Seguro Mercantil', 0, 'Activo', 'Real', 'Fiat', 'No Disponible', 0, 0, balance],
    ['Gastos Seguro Mercantil', 0, 'Gasto', 'Nominal', 'Fiat', 'Disponible'],
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    sheets.getSheetValues.mockReset();
    databaseTransaction.$queryRaw.mockResolvedValue([{ locked: true }]);
  });

  it.each(['2026-11-16T14:00:00Z', '2026-12-16T03:59:59Z', '2027-12-16T14:00:00Z'])(
    'leaves the ledger untouched outside the policy schedule (%s)',
    async (now) => {
      expect(await service.postDueInstallment(new Date(now))).toBeUndefined();
      expect(config.findByDate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['2026-12-16', 1, 1308.58, 109.05],
    ['2027-01-16', 2, 1199.53, 109.05],
    ['2027-11-16', 12, 109.03, 109.03],
  ])('posts the correct amount for %s to its own monthly workbook', async (day, number, balance, amount) => {
    sheets.getSheetValues.mockResolvedValueOnce([]).mockResolvedValueOnce(accounts(balance));
    const date = new Date(`${day}T00:00:00Z`);
    const description = `Seguro Mercantil (${number}/12)`;

    expect(await service.postDueInstallment(new Date(`${day}T13:00:00Z`))).toContain(description);
    expect(config.findByDate).toHaveBeenCalledWith(date);
    expect(writer.appendDatedEntry).toHaveBeenCalledWith('monthly-book', date, [
      [description, 'Gastos Seguro Mercantil', '', amount, '', 'Salud', 'Seguro'],
      ['', '', 'Seguro Mercantil', '', amount],
    ]);
  });

  it('skips an installment already in the ledger', async () => {
    sheets.getSheetValues.mockResolvedValueOnce([['Seguro Mercantil (2/12)']]);
    expect(await service.postDueInstallment(new Date('2027-01-17T13:00:00Z'))).toBeUndefined();
    expect(writer.appendDatedEntry).not.toHaveBeenCalled();
  });

  it('skips an installment another instance is posting', async () => {
    databaseTransaction.$queryRaw.mockResolvedValueOnce([{ locked: false }]);
    expect(await service.postDueInstallment(new Date('2027-01-16T13:00:00Z'))).toBeUndefined();
    expect(sheets.getSheetValues).not.toHaveBeenCalled();
  });

  it('refuses a withdrawal when the prepaid balance did not carry forward', async () => {
    sheets.getSheetValues.mockResolvedValueOnce([]).mockResolvedValueOnce(accounts(0));
    await expect(service.postDueInstallment(new Date('2027-01-16T13:00:00Z'))).rejects.toThrow('1199.53 USD');
    expect(writer.appendDatedEntry).not.toHaveBeenCalled();
  });
});
