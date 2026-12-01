import type { MarketDraft } from './market/telegram-market.service';
import type { EstherBalances } from './accounts/telegram-accounts.service';
import { Context } from 'telegraf';
import { PaymentMethod } from '../transactions/transaction.types';
import { PagoMovilData } from '../transactions/ocr/parsers/pago-movil-llm-parser.service';

export interface StatusResponse {
  newBanescoTransactions: number;
  totalExchanges: number;
}

export interface BotCommand {
  command: string;
  description: string;
}

export interface ReviewSession {
  marketWaiting?: boolean;
  marketToken?: string;
  marketDraft?: MarketDraft;
  reviewType?: 'transactions' | 'exchanges';
  currentTransactionId?: number;
  currentExchangeId?: number;
  waitingForDescription?: boolean;
  registerExchangeIds?: number[];
  registerWavg?: number;
  registerSumFormula?: string;
  // Transaction registration flow
  registerTransactionIds?: number[];
  registerTransactionIndex?: number;
  registerTransactionExchangeRate?: number;
  // Review by ID flow
  reviewOneMode?: 'selecting' | 'waiting_for_tx_id' | 'waiting_for_ex_id' | 'waiting_for_tx_search';
  reviewOneType?: 'transaction' | 'exchange';
  reviewSingleItem?: boolean; // True when reviewing a single item via /review_one
  /** Set by /find, which reports on every status instead of only what is pending. */
  findAnyStatus?: boolean;
  /** Set by /reconcile, so pasted text is read as a bank statement until the user exits. */
  reconcileWaiting?: boolean;
  // Go Back functionality
  transactionReviewHistory?: number[];
  exchangeReviewHistory?: number[];
  // Progress tracking
  reviewTotalCount?: number;
  reviewCurrentIndex?: number;
  // Undo functionality
  lastRegisteredTransactionIds?: number[];
  lastRegisteredExchangeIds?: number[];
  lastRegisteredWavg?: number;
  // Manual transaction entry flow
  manualTransactionState?: 'waiting_type' | 'waiting_account' | 'waiting_method' | 'waiting_amount' | 'waiting_description' | 'waiting_date_choice' | 'waiting_custom_date' | 'waiting_confirmation';
  manualTransactionType?: 'INCOME' | 'EXPENSE';
  manualTransactionPlatform?: string;
  manualTransactionCurrency?: string;
  manualTransactionMethod?: string;
  manualTransactionAmount?: number;
  manualTransactionDescription?: string;
  manualTransactionDate?: Date;
  // Iterative registration flow
  registerItems?: Array<{ id: number; data: any }>;
  registerCurrentIndex?: number;
  registerTotalCount?: number;
  registerMessageId?: number; // For editing messages instead of sending new ones
  registerBillMessageId?: number; // Message ID of the bill photo to delete on commit
  // Photo processing
  pendingPhotoFileId?: string;
  pendingBillData?: {
    datetime: Date | null;
    amount: number | null;
    transactionId: string | null;
    currency: string;
    ocrText: string;
    paymentMethod: PaymentMethod | null;
    caption?: string;
  };
  // Date/amount change flow (review)
  waitingForDateChange?: boolean;
  waitingForAmountChange?: boolean;
  // Notification edit flow
  notificationTransactionId?: number;
  // Banesco balance update flow
  waitingForBanescoAmount?: boolean;
  estherReconciliation?: { token: string; balances: EstherBalances };
  // Settings flow
  settingsWaitingForSheetId?: boolean;
  settingsCloseReplyId?: number;
  // Convert flow
  convertWaitingForInput?: boolean;
  convertVesAmount?: number;
  convertRatesSnapshot?: any;
  // Pago Móvil data parsing flow
  pagoMovilWaiting?: boolean;
  pagoMovilMessageId?: number;
  pagoMovilData?: PagoMovilData;
  // Transfer flow
  transferState?:
    | 'waiting_input'
    | 'waiting_amount'
    | 'waiting_debit'
    | 'waiting_credit'
    | 'waiting_description'
    | 'waiting_confirmation';
  transferAmount?: number;
  transferDebitAccount?: string;
  transferCreditAccount?: string;
  transferDescription?: string;
  /** Set when the transfer started from a detected transaction, to close it after. */
  transferTransactionId?: number;
  /** The /bug question. Reports carry figures, so only its reply is filed. */
  bugReportReply?: { promptMessageId: number };
  // Bookkeeping: the note a /done question is waiting for. Only a
  // reply to that exact question counts, so an expense typed meanwhile stays
  // a freeform entry.
  bookkeepingReply?: {
    id: number;
    promptMessageId: number;
    /** The message carrying the Skip button, stripped once the note arrives. */
    skipMessageId?: number;
  };
}

export interface SessionContext extends Context {
  session: ReviewSession;
}

export const BOT_COMMANDS: BotCommand[] = [
  { command: 'market', description: 'Split groceries with Esther' },
  { command: 'start', description: 'Start the bot' },
  { command: 'status', description: 'View finance summary' },
  { command: 'accounts', description: 'View account balances' },
  { command: 'expenses', description: 'View budget and expenses' },
  { command: 'equity', description: 'View equity and chart' },
  { command: 'rates', description: 'View exchange rates' },
  { command: 'convert', description: 'Convert between currencies' },
  { command: 'transactions', description: 'View recent expenses' },
  { command: 'exchanges', description: 'View recent exchanges' },
  { command: 'review', description: 'Review pending items' },
  { command: 'review_one', description: 'Review specific item by ID' },
  { command: 'find', description: 'Check whether a transaction is on record' },
  { command: 'reconcile', description: 'Check a bank statement against the bot' },
  { command: 'register', description: 'Register reviewed items' },
  { command: 'add_transaction', description: 'Add a transaction with the wizard' },
  { command: 'transfer', description: 'Register a transfer between accounts' },
  { command: 'pago_movil', description: 'Parse Pago Móvil payment data' },
  { command: 'done', description: 'Close the day: the ledger is up to date' },
  { command: 'bug', description: 'Report a bug so it is not forgotten' },
  { command: 'bugs', description: 'List the bugs still open' },
  { command: 'settings', description: 'Update settings' },
  { command: 'sync', description: 'Sync data from sources' },
  { command: 'help', description: 'Show help' },
];
