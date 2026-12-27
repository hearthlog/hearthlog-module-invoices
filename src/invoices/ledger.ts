import type { InvoiceListRow } from './list-contracts.js';

type LedgerValue = Pick<InvoiceListRow, 'afterVat' | 'currency' | 'status' | 'documentState'>;

/** A page subtotal must never stand in for a month. Only compare known, like-currency amounts. */
export function ledgerSummary(rows: readonly LedgerValue[], complete: boolean) {
    if (!complete) return null;
    const billed = rows.filter((row) => row.documentState !== 'draft' &&
        !(row.status === 'draft' && row.documentState !== 'issued'));
    const currency = billed[0]?.currency;
    if (!currency) return null;
    let total = 0;
    let paid = 0;
    let progress = true;
    for (const row of billed) {
        if (row.currency !== currency || row.afterVat === null || !Number.isFinite(row.afterVat)) return null;
        const cents = Math.round(row.afterVat * 100);
        total += cents;
        if (row.status === 'paid') paid += cents;
        if (cents < 0 || row.status === 'review') progress = false;
    }
    return {
        currency, total: total / 100, paid: paid / 100,
        share: progress && total > 0 ? paid / total : null,
        excludesDrafts: rows.length !== billed.length,
    };
}

export function ledgerTone(name: string): string {
    const tones = ['accent-text', 'info', 'positive', 'health-body', 'health-move'];
    let hash = 0;
    for (const letter of name) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
    return 'var(--stor-' + tones[hash % tones.length] + ')';
}

/** Keep the year on cross-year deadlines and when sorting without month headings. */
export function ledgerDate(day: string, month: string): string {
    const date = new Date(day.slice(0, 10) + 'T12:00:00Z');
    if (!day || !Number.isFinite(date.getTime())) return '—';
    return date.toLocaleDateString('en-GB', {
        day: 'numeric', month: 'short', timeZone: 'UTC',
        year: day.slice(0, 4) === month.slice(0, 4) ? undefined : 'numeric',
    });
}
