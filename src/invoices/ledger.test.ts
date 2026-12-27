import { describe, expect, it } from 'vitest';
import { ledgerDate, ledgerSummary } from './ledger.js';

const sent = { afterVat: 20.2, currency: 'CZK', status: 'sent', documentState: 'issued' } as const;
const paid = { ...sent, afterVat: 10.1, status: 'paid' };
const draft = { ...sent, documentState: 'draft', status: 'draft' } as const;

describe('invoice ledger', () => {
    it('measures payments by billed value, including issued documents and excluding overdue drafts', () => {
        expect(ledgerSummary([paid, { ...sent, status: 'draft' }, { ...draft, status: 'overdue' }], true))
            .toEqual({ currency: 'CZK', total: 30.3, paid: 10.1, share: 1 / 3, excludesDrafts: true });
        expect(ledgerSummary([draft], true)).toBeNull();
    });

    it('omits incomplete, unknown or mixed totals and avoids misleading ratios', () => {
        expect(ledgerSummary([paid], false)).toBeNull();
        expect(ledgerSummary([paid, { ...sent, currency: 'EUR' }], true)).toBeNull();
        expect(ledgerSummary([{ ...paid, afterVat: null }], true)).toBeNull();
        for (const row of [{ ...sent, afterVat: -1 }, { ...sent, afterVat: 0 }, { ...sent, status: 'review' }]) {
            expect(ledgerSummary([row], true)?.share).toBeNull();
        }
    });

    it('keeps dates unambiguous in grouped and flat lists', () => {
        expect(ledgerDate('2026-12-05', '2026-12')).toBe('5 Dec');
        expect(ledgerDate('2027-01-03', '2026-12')).toBe('3 Jan 2027');
        expect(ledgerDate('2026-12-05', 'all')).toBe('5 Dec 2026');
        expect(ledgerDate('', 'all')).toBe('—');
    });
});
