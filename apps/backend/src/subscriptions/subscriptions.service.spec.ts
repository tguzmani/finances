import { Transaction } from '@prisma/client';
import { SubscriptionMatchService } from './subscription-match.service';
import { SubscriptionRow, SubscriptionsSheetsService } from './subscriptions-sheets.service';
import { SubscriptionsService } from './subscriptions.service';

describe('SubscriptionsService', () => {
  const cardCharge = {
    platform: 'BANK_OF_AMERICA',
    method: 'CREDIT_CARD',
    type: 'EXPENSE',
    currency: 'USD',
    amount: 59.99,
    description: 'NINTENDO',
    date: new Date('2026-11-25T20:00:00Z'),
  } as unknown as Transaction;
  const existing = { name: 'Claude', active: true, charged: null, row: 5 } as SubscriptionRow;
  const sheets = {
    getCatalog: jest.fn(),
    recordCharge: jest.fn(),
    addSubscription: jest.fn(),
  };
  const matcher = { match: jest.fn() };
  const service = new SubscriptionsService(
    sheets as unknown as SubscriptionsSheetsService,
    matcher as unknown as SubscriptionMatchService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    sheets.getCatalog.mockResolvedValue([existing]);
    matcher.match.mockResolvedValue(null);
  });

  it('leaves a bare Nintendo charge for review even if Nintendo is in the catalog', async () => {
    sheets.getCatalog.mockResolvedValue([{ ...existing, name: 'Nintendo' }]);
    matcher.match.mockResolvedValue({ ...existing, name: 'Nintendo' });

    await expect(service.tryRecordCharge(cardCharge)).resolves.toBeNull();
    expect(sheets.recordCharge).not.toHaveBeenCalled();
    expect(sheets.addSubscription).not.toHaveBeenCalled();
  });

  it('leaves unmatched charges pending until explicitly confirmed', async () => {
    const charge = { ...cardCharge, description: 'New service' };
    sheets.addSubscription.mockResolvedValue(6);

    await expect(service.tryRecordCharge(charge)).resolves.toBeNull();
    expect(sheets.addSubscription).not.toHaveBeenCalled();

    await expect(service.storeConfirmedCharge(charge)).resolves.toEqual({
      name: 'New service',
      amount: 59.99,
    });
    expect(sheets.addSubscription).toHaveBeenCalledWith({
      name: 'New service',
      amount: 59.99,
      date: charge.date,
      method: 'TDC',
    });
  });

  it('records a recognized active subscription against its existing row', async () => {
    matcher.match.mockResolvedValue(existing);
    const charge = { ...cardCharge, description: 'ANTHROPIC' };

    await expect(service.tryRecordCharge(charge)).resolves.toEqual({
      name: 'Claude',
      amount: 59.99,
    });
    expect(sheets.recordCharge).toHaveBeenCalledWith(5, 59.99, charge.date);
    expect(sheets.addSubscription).not.toHaveBeenCalled();
  });
});
