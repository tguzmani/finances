import { z } from 'zod';

export const compoundJournalSchema = z.object({
  rate: z.number().positive(),
  lines: z.array(z.object({
    account: z.string(),
    side: z.enum(['Debit', 'Credit']),
    vesCents: z.number().int().positive(),
    usdCents: z.number().int().nonnegative(),
    detail: z.string().optional(),
  })).min(2),
});

export type CompoundJournal = z.infer<typeof compoundJournalSchema>;
