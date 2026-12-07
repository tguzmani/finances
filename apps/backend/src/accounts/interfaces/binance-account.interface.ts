export interface AssetBalance {
  asset: string;
  totalBalance: number;
  breakdown: {
    spot: number | null;
    funding: number;
    earn: number;
  };
}

export interface StablecoinOverview {
  assets: AssetBalance[];
  totalBalance: number;
}

export interface BinanceStablecoinStatus {
  sheetsBalance: number;
  estimatedBalance: number;
  pendingExchangeCount: number;
  overview: StablecoinOverview;
}
