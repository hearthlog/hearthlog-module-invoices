<script lang="ts">
    import { formatInvoiceAmount } from "../../invoices/format.js";

    interface LineItem {
        description: string;
        quantity: number;
        /** Optional unit label (e.g. HOD) shown after the quantity. */
        unit?: string;
        unitPrice: number;
        vatRate: number;
        /** Extended net amount, computed the way each direction stores it. */
        net: number;
    }

    /**
     * Line items with subtotal and VAT breakdown, shared by both invoice
     * drawers. Each direction supplies its own `net` per line, so received
     * invoices keep their stored rounding.
     */
    let {
        items = [],
        currency = "CZK",
        subtotal,
        total,
        vatByRate = [],
        emptyText = "No line items recorded.",
    }: {
        currency?: string;
        items?: readonly LineItem[];
        subtotal: number;
        total: number;
        vatByRate?: readonly [number, number][];
        emptyText?: string;
    } = $props();
    const money = (value: number) => formatInvoiceAmount(value, currency);
</script>

<section aria-label="Line items">
    <h3 class="flex items-baseline justify-between text-[17px] font-medium tracking-tight text-[var(--stor-ink)]">Line items<small class="text-xs font-normal text-[var(--stor-faint-text)]">{items.length} item{items.length === 1 ? '' : 's'}</small></h3>
    {#if items.length > 0}
        <div
            class="mt-2 overflow-x-auto"
        >
            <table class="w-full text-left text-sm">
                <thead>
                    <tr class="stor-overline">
                        <th class="px-1.5 py-2 font-medium">Item</th>
                        <th class="px-1.5 py-2 text-right font-medium">VAT</th>
                        <th class="px-1.5 py-2 text-right font-medium">
                            Amount
                        </th>
                    </tr>
                </thead>
                <tbody>
                    {#each items as item, index}
                        <tr>
                            <td class="px-1.5 py-2 text-[var(--stor-ink)] [overflow-wrap:anywhere]">
                                {item.description || `Item ${index + 1}`}
                                <span
                                    class="mt-0.5 block text-xs text-[var(--stor-muted-text)]"
                                >
                                    {item.quantity}{item.unit ? ` ${item.unit}` : ""} × {money(
                                        item.unitPrice,
                                    )}
                                </span>
                            </td>
                            <td
                                class="px-1.5 py-2 text-right tabular-nums text-[var(--stor-muted-text)]"
                            >
                                {Number(item.vatRate) || 0}%
                            </td>
                            <td
                                class="px-1.5 py-2 text-right font-medium tabular-nums text-[var(--stor-ink)]"
                            >
                                {money(item.net)}
                            </td>
                        </tr>
                    {/each}
                </tbody>
            </table>
        </div>

        <dl class="ml-auto mt-3 w-full max-w-[18rem] space-y-1 text-sm">
            <div class="flex justify-between gap-3">
                <dt class="text-[var(--stor-muted-text)]">
                    Subtotal (excl. VAT)
                </dt>
                <dd class="tabular-nums text-[var(--stor-ink)]">
                    {money(subtotal)}
                </dd>
            </div>
            {#each vatByRate as [rate, amount] (rate)}
                <div class="flex justify-between gap-3">
                    <dt class="text-[var(--stor-muted-text)]">VAT {rate}%</dt>
                    <dd class="tabular-nums text-[var(--stor-ink)]">
                        {money(amount)}
                    </dd>
                </div>
            {/each}
            <div
                class="mt-1 flex justify-between gap-3 pt-2.5 text-[15px] font-semibold text-[var(--stor-ink)]"
            >
                <dt>Payable</dt>
                <dd class="tabular-nums">{money(total)}</dd>
            </div>
        </dl>
    {:else}
        <p class="mt-2 text-sm text-[var(--stor-muted-text)]">{emptyText}</p>
    {/if}
</section>
