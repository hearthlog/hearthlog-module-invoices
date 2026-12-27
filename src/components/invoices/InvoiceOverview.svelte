<script lang="ts">
    import { queryDatabase } from "@hearthlog/sdk/data";
    import type { InvoiceOverview } from "../../data/invoice-list.js";
    import { Amount, Button, HeaderGlance, Metric } from "@hearthlog/sdk/ui";
    import { formatAmount, formatNumber } from "@hearthlog/sdk/format";

    let {
        today,
        revision,
        loading = false,
        onFilterOverdue,
        onFilterOutstanding,
    }: {
        today: string;
        revision: number;
        loading?: boolean;
        onFilterOverdue?: () => void;
        onFilterOutstanding?: () => void;
    } = $props();

    let overview = $state<InvoiceOverview | null>(null);
    let failed = $state(false);
    let open = $state(false);

    /** First day of the quarter that contains `today` (YYYY-MM-DD). */
    const quarterStart = $derived.by(() => {
        const [year, month] = today.split("-").map(Number);
        const first = Math.floor((month - 1) / 3) * 3 + 1;
        return `${year}-${String(first).padStart(2, "0")}-01`;
    });
    const quarterLabel = $derived(`Q${Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1}`);

    $effect(() => {
        const request = { today, periodStart: quarterStart };
        void revision;
        if (loading || !today) return;
        let cancelled = false;
        queryDatabase((repositories) => repositories.invoices.queryOverview(request))
            .then((rows) => {
                if (cancelled) return;
                overview = rows[0] ?? null;
                failed = false;
            })
            .catch(() => {
                if (!cancelled) failed = true;
            });
        return () => {
            cancelled = true;
        };
    });

    function runAndClose(action?: () => void): void {
        open = false;
        action?.();
    }
</script>

{#if overview && !failed}
    {@const unit = overview.currency === "CZK" ? "Kč" : overview.currency}
    {@const late = overview.overdueCount > 0}
    <HeaderGlance
        bind:open
        testId="issued-overview-glance"
        title="Issued overview"
        label={late ? "Overdue" : "Outstanding"}
        value={formatAmount(late ? overview.overdue : overview.outstanding)}
        {unit}
        tone={late ? "negative" : "default"}
        width="380px"
        more={late && onFilterOverdue ? { label: `Show ${overview.overdueCount} overdue`, run: onFilterOverdue } : undefined}
    >
        <div class="space-y-4">
            <div class="grid gap-3">
                <div class="rounded-xl bg-[var(--stor-surface-muted)] px-3.5 py-3">
                    <Metric
                        label="Outstanding"
                        detail={`${formatNumber(overview.outstandingCount)} ${overview.outstandingCount === 1 ? "invoice" : "invoices"}`}
                    >
                        <Amount value={overview.outstanding} {unit} />
                    </Metric>
                </div>
                <div class="rounded-xl px-3.5 py-3 {late ? 'bg-[var(--stor-negative-soft)]' : 'bg-[var(--stor-surface-muted)]'}">
                    <Metric
                        label="Overdue"
                        tone={late ? "negative" : "neutral"}
                        detail={late ? `${formatNumber(overview.overdueCount)} past due` : "Nothing late"}
                    >
                        <Amount value={overview.overdue} {unit} />
                    </Metric>
                </div>
                <div class="rounded-xl bg-[var(--stor-surface-muted)] px-3.5 py-3">
                    <Metric label={`Invoiced in ${quarterLabel}`} detail="Payable totals by issue date">
                        <Amount value={overview.invoiced} {unit} />
                    </Metric>
                </div>
            </div>

            {#if (late && onFilterOverdue) || (overview.outstandingCount > 0 && onFilterOutstanding)}
                <div class="flex flex-wrap gap-2 pt-1">
                    {#if late && onFilterOverdue}
                        <Button variant="secondary" size="sm" class="flex-1" onclick={() => runAndClose(onFilterOverdue)}>
                            Filter {overview.overdueCount} overdue
                        </Button>
                    {/if}
                    {#if overview.outstandingCount > 0 && onFilterOutstanding}
                        <Button variant="ghost" size="sm" class="flex-1" onclick={() => runAndClose(onFilterOutstanding)}>
                            Filter outstanding
                        </Button>
                    {/if}
                </div>
            {/if}
        </div>
    </HeaderGlance>
{/if}
