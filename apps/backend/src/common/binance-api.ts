import { Injectable, Logger } from '@nestjs/common';
import { MainClient } from 'binance';

@Injectable()
export class BinanceApiClient {
  private readonly logger = new Logger(BinanceApiClient.name);
  private readonly client: MainClient;

  constructor() {
    this.client = new MainClient({
      api_key: process.env.BINANCE_API_KEY || '',
      api_secret: process.env.BINANCE_SECRET_KEY || '',
    });
  }

  getClient(): MainClient {
    return this.client;
  }

  // P2P Trades (existing functionality)
  async getC2CTradeHistory(params: any) {
    try {
      return await this.client.getC2CTradeHistory(params);
    } catch (err) {
      this.logger.error(`getC2CTradeHistory failed: ${(err as Error).message}`);
      throw err;
    }
  }

  // Deposits (NEW)
  async getDepositHistory(params?: any) {
    try {
      return await this.client.getDepositHistory(params);
    } catch (err) {
      this.logger.error(`getDepositHistory failed: ${(err as Error).message}`);
      throw err;
    }
  }

  // Withdrawals (NEW)
  async getWithdrawHistory(params?: any) {
    try {
      return await this.client.getWithdrawHistory(params);
    } catch (err) {
      this.logger.error(`getWithdrawHistory failed: ${(err as Error).message}`);
      throw err;
    }
  }

  // Binance Pay
  async getPayTransactions(params?: any) {
    try {
      return await this.client.getPayTransactions(params);
    } catch (err) {
      this.logger.error(`getPayTransactions failed: ${(err as Error).message}`);
      throw err;
    }
  }

  async getSpotBalances() {
    const account = await this.client.getAccountInformation({
      omitZeroBalances: true,
    });
    return account.balances;
  }

  // Funding Wallet Balance
  async getFundingWallet(params?: { asset?: string }) {
    try {
      return await this.client.getFundingAsset(params);
    } catch (err) {
      this.logger.error(`getFundingWallet failed: ${(err as Error).message}`);
      throw err;
    }
  }

  // Simple Earn Flexible Position
  async getSimpleEarnFlexiblePosition(params?: { asset?: string }) {
    try {
      return await this.client.getFlexibleProductPosition(params);
    } catch (err) {
      this.logger.error(
        `getSimpleEarnFlexiblePosition failed: ${(err as Error).message}`,
      );
      throw err;
    }
  }

  /** Spot price for one or more symbols. Public endpoint, no API key involved. */
  async getSymbolPriceTicker(params?: { symbol?: string; symbols?: string[] }) {
    try {
      return await this.client.getSymbolPriceTicker(params);
    } catch (err) {
      this.logger.error(`getSymbolPriceTicker failed: ${(err as Error).message}`);
      throw err;
    }
  }

  /** Candlesticks, used to read the price a symbol had on a past date. */
  async getKlines(params: {
    symbol: string;
    interval: '1h' | '1d';
    startTime?: number;
    endTime?: number;
    limit?: number;
  }) {
    try {
      return await this.client.getKlines(params);
    } catch (err) {
      this.logger.error(`getKlines failed for ${params.symbol}: ${(err as Error).message}`);
      throw err;
    }
  }

  /** Convert: ask for a quote. It expires within seconds of being issued. */
  async getConvertQuote(params: {
    fromAsset: string;
    toAsset: string;
    fromAmount?: number;
    toAmount?: number;
    walletType?: string;
    validTime?: string;
  }) {
    try {
      return await this.client.convertQuoteRequest(params);
    } catch (err) {
      this.logger.error(`getConvertQuote failed: ${(err as Error).message}`);
      throw err;
    }
  }

  /** Convert: execute a quote. This moves real balance. */
  async acceptConvertQuote(params: { quoteId: string }) {
    try {
      return await this.client.acceptQuoteRequest(params);
    } catch (err) {
      this.logger.error(`acceptConvertQuote failed: ${(err as Error).message}`);
      throw err;
    }
  }

  async getConvertOrderStatus(params: { orderId?: string; quoteId?: string }) {
    try {
      return await this.client.getOrderStatus(params);
    } catch (err) {
      this.logger.error(`getConvertOrderStatus failed: ${(err as Error).message}`);
      throw err;
    }
  }

  // Simple Earn Locked Position
  async getSimpleEarnLockedPosition(params?: { asset?: string }) {
    try {
      return await this.client.getLockedProductPosition(params);
    } catch (err) {
      this.logger.error(
        `getSimpleEarnLockedPosition failed: ${(err as Error).message}`,
      );
      throw err;
    }
  }
}
