<script lang="ts">
    import { queryDatabase } from "@hearthlog/sdk/data";
    import type { ReceivedInvoiceOverview } from "../../data/invoice-list.js";
    import { Amount, Button, CommandOnly, HeaderGlance, Metric } from "@hearthlog/sdk/ui";
    import { formatAmount, formatNumber } from "@hearthlog/sdk/format";

    let {
        today,
        revision,
        loading = false,
        onFilterStatus,
        onTypeUntyped,
    }: {
        today: string;
        revision: number;
        loading?: boolean;
        onFilterStatus?: (status: string) => void;
        onTypeUntyped?: () => void;
    } = $props();

    let overview = $state<ReceivedInvoiceOverview | null>(null);
    let open = $state(false);

    $effect(() => {
        void revision;
        if (loading || !today) return;
        let cancelled = false;
        queryDatabase((repositories) => repositories.invoices.queryReceivedOverview({ today }))
            .then((result) => {
                if (!cancelled) overview = result;
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    });

    function runAndClose(action?: () => void): void {
        open = false;
        action?.();
    }
</script>

{#if overview && overview.totalCount > 0}
    {@const unit = overview.currency === "CZK" ? "Kč" : overview.currency}
    {@const needsReview = overview.reviewCount > 0}
    {@const late = overview.overdueCount > 0}
    {@const triggerLabel = needsReview ? "To review" : late ? "Overdue" : "Unpaid"}
    {@const triggerValue = needsReview
        ? formatNumber(overview.reviewCount)
        : late
          ? formatAmount(overview.overdue)
          : formatAmount(overview.unpaid)}
    {@const triggerUnit = needsReview ? (overview.reviewCount === 1 ? "invoice" : "invoices") : unit}
    {@const triggerTone = needsReview ? "warning" : late ? "negative" : "default"}

    <HeaderGlance
        bind:open
        testId="received-overview-glance"
        title="Received overview"
        label={triggerLabel}
        value={triggerValue}
        unit={triggerUnit}
        tone={triggerTone}
        width="380px"
        more={needsReview && onFilterStatus
            ? { label: `Review ${overview.reviewCount}`, run: () => onFilterStatus('review') }
            : late && onFilterStatus
              ? { label: `Show ${overview.overdueCount} overdue`, run: () => onFilterStatus('overdue') }
              : undefined}
    >
        <div class="space-y-4">
            <div class="grid gap-3">
                <div class="rounded-xl px-3.5 py-3 {needsReview ? 'bg-[var(--stor-warning-soft)]' : 'bg-[var(--stor-surface-muted)]'}">
                    <Metric
                        label="To review"
                        detail={needsReview ? "Missing fields or confirmation" : "All caught up"}
                    >
                        <span class="tabular-nums {needsReview ? 'text-[var(--stor-warning)]' : ''}">{formatNumber(overview.reviewCount)}</span>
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
                    <Metric
                        label="Unpaid"
                        detail={`${formatNumber(overview.unpaidCount)} ${overview.unpaidCount === 1 ? "invoice" : "invoices"}`}
                    >
                        <Amount value={overview.unpaid} {unit} />
                    </Metric>
                </div>
            </div>

            <div class="flex flex-wrap gap-2 pt-1">
                {#if needsReview && onFilterStatus}
                    <Button variant="secondary" size="sm" class="flex-1" onclick={() => runAndClose(() => onFilterStatus('review'))}>
                        Review {overview.reviewCount}
                    </Button>
                {/if}
                {#if late && onFilterStatus}
                    <Button variant="secondary" size="sm" class="flex-1" onclick={() => runAndClose(() => onFilterStatus('overdue'))}>
                        Filter overdue
                    </Button>
                {/if}
                {#if overview.untypedCount > 0 && onTypeUntyped}
                    <CommandOnly>
                        <Button variant="ghost" size="sm" class="w-full" onclick={() => runAndClose(onTypeUntyped)}>
                            Type {overview.untypedCount} untyped {overview.untypedCount === 1 ? "invoice" : "invoices"}
                        </Button>
                    </CommandOnly>
                {/if}
            </div>
        </div>
    </HeaderGlance>
{/if}
