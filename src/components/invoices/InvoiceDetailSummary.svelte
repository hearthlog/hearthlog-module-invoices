<script lang="ts">
    import { appClock } from "@hearthlog/sdk/runtime";
    import { differenceInCalendarDays, parseISO } from "date-fns";
    import { formatInvoiceAmount, formatInvoiceDate } from "../../invoices/format.js";

    let {
        total,
        currency = "CZK",
        vatTotal,
        issueDate,
        dueDate,
        taxPointDate,
        status,
    }: {
        total: number;
        currency?: string;
        vatTotal: number;
        issueDate: string;
        dueDate: string;
        taxPointDate?: string | null;
        status: string;
    } = $props();

    const day = (value: string | null | undefined) => (value ? parseISO(value.slice(0, 10)) : null);
    const daysFromNow = (value: string | null | undefined): number | null => {
        const date = day(value);
        return date && !Number.isNaN(date.getTime()) ? differenceInCalendarDays(date, appClock.now()) : null;
    };

    const days = $derived(daysFromNow(dueDate));
    const relative = $derived(days === null || status === 'paid' || status === 'review' ? '' :
        days === 0 ? 'today' : days < 0 ? `${-days} day${days === -1 ? '' : 's'} late` : `in ${days} day${days === 1 ? '' : 's'}`);
</script>

<section aria-label="Invoice summary" class="space-y-4">
    <div class="rounded-2xl bg-[var(--stor-surface-muted)] p-4 tabular-nums">
        <p class="text-[32px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]">{formatInvoiceAmount(total, currency)}</p>
        <p class="mt-1 text-xs text-[var(--stor-muted-text)]">{formatInvoiceAmount(total - vatTotal, currency)} before VAT · {formatInvoiceAmount(vatTotal, currency)} VAT</p>
        {#if dueDate}
            <p class="mt-2 text-sm {status === 'overdue' ? 'text-[var(--stor-negative)]' : 'text-[var(--stor-muted-text)]'}">
                Due {formatInvoiceDate(dueDate)}{relative ? ' · ' + relative : ''}
            </p>
        {/if}
    </div>
    <dl class="space-y-2 text-sm tabular-nums">
        <div class="flex justify-between"><dt class="text-[var(--stor-muted-text)]">Issued</dt><dd>{formatInvoiceDate(issueDate)}</dd></div>
        {#if taxPointDate}
            <div class="flex justify-between"><dt class="text-[var(--stor-muted-text)]">Tax point</dt><dd>{formatInvoiceDate(taxPointDate)}</dd></div>
        {/if}
    </dl>
</section>
