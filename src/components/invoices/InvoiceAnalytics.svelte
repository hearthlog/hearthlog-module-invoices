<script lang="ts">
    import IconChartLine from '~icons/mdi/chart-line';
    import {
        DataPlaceholder,
        EmptyState,
        Notice,
        PageSheet,
        SegmentedControl,
        Select,
        Switch,
    } from '@hearthlog/sdk/ui';
    import InvoiceColumnChart, { type ColumnChartSeries } from './InvoiceColumnChart.svelte';
    import type { Invoice, ReceivedInvoice } from '../../data/invoices.js';
    import { formatInvoiceAmount, formatInvoiceDate } from '../../invoices/format.js';
    import { invoiceRouteState, navigateInvoices } from '../../invoices/url.js';
    import { emptyInvoiceFilters } from '../../invoices/list-contracts.js';
    import { invoiceToday } from '../../invoices/filters.js';
    import { taxConfig } from '@hearthlog/czech';
    import { appClock } from '@hearthlog/sdk/runtime';
    import { queryDatabase } from '@hearthlog/sdk/data';
    import { nextIncomeTaxDeadline, nextVatDeadline, vatConfig } from '../../invoices/vat-config.js';
    import {
        bucketKey,
        bucketRange,
        buildAnalyticsBuckets,
        buildAnalyticsDataset,
        buildVatReport,
        buildYearlyTax,
        summarizeBuckets,
        vatYearsWithData,
        yearsWithData,
        type AnalyticsBasis,
        type AnalyticsGranularity,
        type BucketRange,
        type YearlyTax,
    } from '../../invoices/analytics.js';

    let {
        revision = 0,
        loading = false,
    }: {
        revision?: number;
        loading?: boolean;
    } = $props();

    let invoices = $state<Invoice[]>([]);
    let receivedInvoices = $state<ReceivedInvoice[]>([]);
    let dataLoading = $state(true);
    let dataError = $state(false);

    $effect(() => {
        void revision;
        let cancelled = false;
        dataLoading = true;
        dataError = false;
        queryDatabase(async (repositories) => ({
            issued: await repositories.invoices.getInvoices(),
            received: await repositories.invoices.getReceivedInvoices(),
        }))
            .then((result) => {
                if (cancelled) return;
                invoices = result.issued;
                receivedInvoices = result.received;
            })
            .catch(() => {
                if (!cancelled) dataError = true;
            })
            .finally(() => {
                if (!cancelled) dataLoading = false;
            });
        return () => {
            cancelled = true;
        };
    });

    const routeState = $derived(invoiceRouteState());
    const basis = $derived(routeState.basis ?? 'issue');
    const granularity = $derived(routeState.grain ?? 'month');

    type AnalyticsSection = 'performance' | 'vat' | 'tax';
    const sectionOptions = [
        { value: 'performance' as const, label: 'Performance' },
        { value: 'vat' as const, label: 'VAT' },
        { value: 'tax' as const, label: 'Income tax' },
    ];
    const activeSection = $derived<AnalyticsSection>(routeState.report ?? 'performance');

    function updateView(updates: {
        basis?: AnalyticsBasis | null;
        year?: number | 'all' | null;
        grain?: AnalyticsGranularity | null;
        report?: AnalyticsSection | null;
    }): void {
        navigateInvoices(updates, 'replace');
    }

    const dataset = $derived(buildAnalyticsDataset(invoices, receivedInvoices, basis));
    const dataYears = $derived(yearsWithData(dataset));
    const now = $derived(appClock.now());
    const today = $derived(invoiceToday(now));
    const currentYear = $derived(now.getFullYear());
    const selectedYear = $derived.by(() => {
        if (routeState.year !== null) return routeState.year;
        if (dataYears.includes(currentYear)) return currentYear;
        return dataYears.length ? dataYears[dataYears.length - 1]! : 'all';
    });

    const buckets = $derived(buildAnalyticsBuckets(dataset, granularity, selectedYear));
    const totals = $derived(summarizeBuckets(buckets));
    const yearlyTax = $derived(buildYearlyTax(dataset));
    const vatDataYears = $derived(vatYearsWithData(invoices, receivedInvoices));
    const vatReport = $derived(buildVatReport(invoices, receivedInvoices, selectedYear));
    const hasAnalyticsData = $derived(dataset.issued.length > 0 || dataset.received.length > 0);

    const previousYear = $derived(selectedYear === 'all' ? null : selectedYear - 1);
    const previousBuckets = $derived(
        previousYear === null ? [] : buildAnalyticsBuckets(dataset, granularity, previousYear),
    );
    const currentBucketKey = $derived(
        selectedYear !== 'all' && selectedYear === currentYear
            ? bucketKey(today, granularity)
            : null,
    );
    const currentBucketIndex = $derived(
        currentBucketKey === null
            ? -1
            : buckets.findIndex((bucket) => bucket.key === currentBucketKey),
    );
    let comparePrevious = $state(false);
    const comparison = $derived.by(() => {
        if (!comparePrevious || previousYear === null || !previousBuckets.length) return null;
        const elapsed = currentBucketIndex >= 0 ? currentBucketIndex + 1 : buckets.length;
        if (elapsed === 0) return null;
        return {
            label: selectedYear === currentYear ? `vs ${previousYear} YTD` : `vs ${previousYear}`,
            totals: summarizeBuckets(previousBuckets.slice(0, elapsed)),
        };
    });

    const emptyYear = (year: number): YearlyTax => ({
        year,
        revenue: 0,
        costs: 0,
        issuedCount: 0,
        receivedCount: 0,
        tax: { totalEarnings: 0, incomeTax: 0, socialInsurance: 0, medicalInsurance: 0, totalTaxes: 0, afterTaxEarnings: 0, effectiveRate: 0 },
    });

    const taxRows = $derived.by(() => {
        const rows = [...yearlyTax];
        if (selectedYear !== 'all' && !rows.some((row) => row.year === selectedYear)) {
            rows.push(emptyYear(selectedYear));
        }
        return rows.sort((left, right) => right.year - left.year);
    });
    const taxChartRows = $derived([...taxRows].sort((left, right) => left.year - right.year));
    const highlightedTax: YearlyTax | null = $derived.by(() => {
        if (!taxChartRows.length) return null;
        if (selectedYear === 'all') return taxChartRows[taxChartRows.length - 1]!;
        return taxRows.find((row) => row.year === selectedYear) ?? null;
    });

    const yearOptions = $derived.by(() => {
        const years = new Set<number>(dataYears);
        for (const year of vatDataYears) years.add(year);
        if (selectedYear !== 'all') years.add(selectedYear);
        return [
            { value: 'all', label: 'All years' },
            ...[...years].sort((left, right) => right - left).map((year) => ({ value: String(year), label: String(year) })),
        ];
    });

    function selectYear(value: string): void {
        if (value === 'all') { updateView({ year: 'all' }); return; }
        const parsed = Number(value);
        updateView({ year: Number.isFinite(parsed) ? parsed : 'all' });
    }

    function openList(range: BucketRange | null, tab: 'issued' | 'received', target: 'issue' | 'due' | 'taxPoint'): void {
        if (!range) return;
        const filters = emptyInvoiceFilters();
        if (target === 'issue') filters.issued = range;
        else if (target === 'due') filters.due = range;
        else filters.taxPoint = range;
        navigateInvoices({ tab, filters });
    }

    function drillBucket(index: number): void {
        const bucket = buckets[index];
        if (!bucket) return;
        openList(bucketRange(bucket.key, granularity), 'issued', basis);
    }

    let inspectedKey = $state<string | null>(null);
    const inspectedBucket = $derived(
        buckets.find((bucket) => bucket.key === inspectedKey)
            ?? buckets[currentBucketIndex]
            ?? buckets.at(-1)
            ?? null,
    );

    function onRevenuePoint(point: { seriesIndex: number; index: number }): void {
        if (point.seriesIndex > 1) return;
        const bucket = buckets[point.index];
        if (bucket) inspectedKey = bucket.key;
    }

    function openInspected(direction: 'issued' | 'received'): void {
        if (inspectedBucket) openList(bucketRange(inspectedBucket.key, granularity), direction, basis);
    }

    function drillVatQuarter(index: number, direction: 'issued' | 'received'): void {
        const quarter = vatReport.quarters[index];
        if (!quarter) return;
        openList(bucketRange(quarter.key, 'quarter'), direction, 'taxPoint');
    }

    const money = formatInvoiceAmount;
    const chartMoney = (value: number): string =>
        new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 }).format(value);
    const percent = (value: number): string =>
        new Intl.NumberFormat('cs-CZ', { style: 'percent', maximumFractionDigits: 1 }).format(value);

    const granularityLabel = $derived(granularity === 'month' ? 'monthly' : granularity === 'quarter' ? 'quarterly' : 'yearly');
    const periodLabel = $derived(
        selectedYear === 'all' ? `${granularityLabel} · all years` : granularity === 'year' ? String(selectedYear) : `${granularityLabel} · ${selectedYear}`,
    );

    const vatScopeLabel = $derived.by(() => {
        const years = vatReport.years;
        if (!years.length) return selectedYear === 'all' ? 'all years' : String(selectedYear);
        return years.length === 1 ? String(years[0]) : `${years[0]}–${years[years.length - 1]}`;
    });
    const vatSeries = $derived<ColumnChartSeries[]>([
        { name: 'Output VAT', data: vatReport.quarters.map((row) => row.issuedVat), colorVar: '--stor-chart-issued' },
        { name: 'Input VAT', data: vatReport.quarters.map((row) => row.receivedVat), colorVar: '--stor-chart-received' },
    ]);
    const currentQuarterKey = $derived(`${currentYear}-Q${Math.ceil((now.getMonth() + 1) / 3)}`);
    const vatMarkerIndex = $derived(
        selectedYear === 'all' || selectedYear === currentYear
            ? vatReport.quarters.findIndex((row) => row.key === currentQuarterKey)
            : -1,
    );
    const vatExclusionNote = $derived.by(() => {
        const { issuedWithoutDuzp, receivedWithoutDuzp } = vatReport.exclusions;
        const total = issuedWithoutDuzp + receivedWithoutDuzp;
        if (!total) return '';
        const parts: string[] = [];
        if (issuedWithoutDuzp) parts.push(`${issuedWithoutDuzp} issued`);
        if (receivedWithoutDuzp) parts.push(`${receivedWithoutDuzp} received`);
        return `${parts.join(' and ')} ${total === 1 ? 'document' : 'documents'} without a valid tax point date (DUZP) ${total === 1 ? 'is' : 'are'} excluded.`;
    });

    const vatDeadline = $derived(nextVatDeadline(now, vatConfig));
    const showVatDeadline = $derived(selectedYear === 'all' || selectedYear === currentYear);
    const incomeTaxDeadline = $derived(highlightedTax ? nextIncomeTaxDeadline(highlightedTax.year, vatConfig) : null);
    const showIncomeTaxDeadline = $derived(incomeTaxDeadline !== null && incomeTaxDeadline >= today);

    function deltaOf(current: number, previous: number | null | undefined, tone?: 'positive' | 'negative' | 'neutral') {
        if (previous === null || previous === undefined || previous === 0) return null;
        const value = (current - previous) / Math.abs(previous);
        if (!Number.isFinite(value)) return null;
        return {
            text: percent(Math.abs(value)),
            trend: value >= 0 ? 'up' : 'down',
            tone: tone ?? (value >= 0 ? 'positive' : 'negative'),
        };
    }

    const kpis = $derived.by(() => {
        const margin = totals.issuedNet > 0 ? ` · margin ${percent(totals.profit / totals.issuedNet)}` : '';
        const previous = comparison?.totals ?? null;
        return [
            {
                label: 'Invoiced revenue',
                value: money(totals.issuedNet),
                detail: `${totals.issuedCount} issued · before VAT`,
                tone: 'text-[var(--stor-ink)]',
                delta: deltaOf(totals.issuedNet, previous?.issuedNet),
            },
            {
                label: 'Invoice costs',
                value: money(totals.receivedNet),
                detail: `${totals.receivedCount} received · before VAT`,
                tone: 'text-[var(--stor-ink)]',
                delta: deltaOf(totals.receivedNet, previous?.receivedNet, 'neutral'),
            },
            {
                label: 'Difference',
                value: money(totals.profit),
                detail: `Revenue − costs${margin}`,
                tone: totals.profit < 0 ? 'text-[var(--stor-negative)]' : totals.profit > 0 ? 'text-[var(--stor-positive)]' : 'text-[var(--stor-ink)]',
                delta: deltaOf(totals.profit, previous?.profit),
            },
        ];
    });

    const revenueSeries = $derived<ColumnChartSeries[]>([
        { name: 'Revenue (net)', data: buckets.map((bucket) => bucket.issuedNet), colorVar: '--stor-chart-issued' },
        { name: 'Costs (net)', data: buckets.map((bucket) => bucket.receivedNet), colorVar: '--stor-chart-received' },
        ...(comparison
            ? [
                { name: `${previousYear} revenue`, data: previousBuckets.map((bucket) => bucket.issuedNet), colorVar: '--stor-chart-issued', type: 'line' as const, dashStyle: 'Dash' as const, opacity: 0.48 },
                { name: `${previousYear} costs`, data: previousBuckets.map((bucket) => bucket.receivedNet), colorVar: '--stor-chart-received', type: 'line' as const, dashStyle: 'Dash' as const, opacity: 0.48 },
            ]
            : []),
    ]);

    const taxSeries = $derived<ColumnChartSeries[]>([
        { name: 'Income tax', data: taxChartRows.map((row) => row.tax.incomeTax), colorVar: '--stor-chart-income-tax' },
        { name: 'Social insurance', data: taxChartRows.map((row) => row.tax.socialInsurance), colorVar: '--stor-chart-social-insurance' },
        { name: 'Medical insurance', data: taxChartRows.map((row) => row.tax.medicalInsurance), colorVar: '--stor-chart-medical-insurance' },
    ]);

    const taxSplit = $derived.by(() => {
        if (!highlightedTax) return [];
        const earnings = highlightedTax.tax.totalEarnings;
        return [
            { label: 'Net after tax', value: highlightedTax.tax.afterTaxEarnings, colorVar: '--stor-positive' },
            { label: 'Income tax', value: highlightedTax.tax.incomeTax, colorVar: '--stor-chart-income-tax' },
            { label: 'Social', value: highlightedTax.tax.socialInsurance, colorVar: '--stor-chart-social-insurance' },
            { label: 'Medical', value: highlightedTax.tax.medicalInsurance, colorVar: '--stor-chart-medical-insurance' },
        ].map((part) => ({ ...part, share: earnings > 0 ? (part.value / earnings) * 100 : 0 }));
    });

    const exclusionNotes = $derived.by(() => {
        const exclusions = dataset.exclusions;
        const notes: string[] = [];
        const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
        if (exclusions.issuedDrafts) notes.push(`${plural(exclusions.issuedDrafts, 'draft')} excluded`);
        if (exclusions.receivedInReview) notes.push(`${plural(exclusions.receivedInReview, 'in-review received invoice')} excluded`);
        if (exclusions.receivedForeignCurrency) notes.push(`${plural(exclusions.receivedForeignCurrency, 'non-CZK invoice')} excluded`);
        const undated = exclusions.issuedWithoutDate + exclusions.receivedWithoutDate;
        if (undated) notes.push(`${plural(undated, 'undated document')} excluded`);
        return notes;
    });

    let showPeriodTable = $state(false);
</script>

<PageSheet label="Invoice analytics" fullHeight>
    {#if loading || dataLoading}
        <div class="p-5"><DataPlaceholder rows={6} label="Loading analytics" /></div>
    {:else if dataError}
        <div class="flex flex-1 items-center justify-center p-6">
            <EmptyState icon={IconChartLine} title="Analytics could not be loaded" description="Switch tabs and try again." surface={false} />
        </div>
    {:else if !hasAnalyticsData}
        <div class="flex flex-1 items-center justify-center p-6">
            <EmptyState icon={IconChartLine} title="Nothing to analyse yet" description="Create issued invoices or upload received CZK invoices to build the overview." surface={false} />
        </div>
    {:else}
        <!-- Integrated single-sheet scope toolbar -->
        <div class="stor-inv-bar shrink-0">
            <SegmentedControl
                label="Analytics reports"
                size="sm"
                options={sectionOptions}
                value={activeSection}
                onChange={(value) => updateView({ report: value })}
            />
            <div class="ml-auto flex flex-wrap items-center gap-2">
                <Select ariaLabel="Report year" class="w-28" value={String(selectedYear)} options={yearOptions} onValueChange={selectYear} />
                {#if activeSection === 'performance'}
                    <Select
                        ariaLabel="Date basis"
                        class="w-32"
                        value={basis}
                        options={[
                            { value: 'issue', label: 'Issue date' },
                            { value: 'taxPoint', label: 'Tax point' },
                            { value: 'due', label: 'Due date' },
                        ]}
                        onValueChange={(value) => updateView({ basis: value as AnalyticsBasis })}
                    />
                {/if}
            </div>
        </div>

        <div class="stor-inv-scroll px-4 py-5 pb-20 sm:px-6 sm:py-6 lg:pb-8">
            <div class="mx-auto max-w-5xl space-y-6">
                {#if activeSection === 'performance'}
                    <!-- KPI strip -->
                    <section class="grid gap-3 sm:grid-cols-3" aria-label={`Totals for ${periodLabel}`}>
                        {#each kpis as kpi (kpi.label)}
                            <div class="rounded-xl bg-[var(--stor-surface-muted)] px-4 py-3.5">
                                <p class="stor-overline">{kpi.label}</p>
                                <p class="stor-report-value mt-1.5 font-semibold tabular-nums {kpi.tone}">
                                    {kpi.value.replace(/\s*Kč$/, '')}<span class="ml-1 text-sm font-medium text-[var(--stor-muted-text)]">Kč</span>
                                </p>
                                <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-[var(--stor-muted-text)]">
                                    {#if kpi.delta}
                                        <span class="inline-flex h-5 items-center gap-1 rounded-full px-2 font-semibold tabular-nums {kpi.delta.tone === 'positive' ? 'bg-[var(--stor-positive-soft)] text-[var(--stor-positive)]' : kpi.delta.tone === 'negative' ? 'bg-[var(--stor-negative-soft)] text-[var(--stor-negative)]' : 'bg-[var(--stor-surface)] text-[var(--stor-muted-text)]'}">
                                            {kpi.delta.trend === 'up' ? '▲' : '▼'} {kpi.delta.text}
                                        </span>
                                    {/if}
                                    <span>{kpi.detail}</span>
                                </div>
                            </div>
                        {/each}
                    </section>

                    <!-- Chart header + native SVG chart -->
                    <section class="space-y-4" aria-label="Revenue and costs chart">
                        <div class="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <h2 class="text-base font-semibold text-[var(--stor-ink)]">Revenue and costs</h2>
                                <p class="text-xs text-[var(--stor-muted-text)]">
                                    {periodLabel} · before VAT · CZK{#if comparison} · dashed lines show {previousYear}{/if}
                                </p>
                            </div>
                            <div class="flex flex-wrap items-center gap-3">
                                <SegmentedControl
                                    label="Group by"
                                    size="sm"
                                    value={granularity}
                                    options={[
                                        { value: 'month', label: 'Months' },
                                        { value: 'quarter', label: 'Quarters' },
                                        { value: 'year', label: 'Years' },
                                    ]}
                                    onChange={(value) => updateView({ grain: value })}
                                />
                                {#if previousYear !== null && previousBuckets.length > 0}
                                    <label class="inline-flex items-center gap-2 text-xs font-medium text-[var(--stor-muted-text)]">
                                        <Switch checked={comparePrevious} label={`Compare ${previousYear}`} onCheckedChange={(v) => (comparePrevious = v)} />
                                        vs {previousYear}
                                    </label>
                                {/if}
                            </div>
                        </div>

                        <InvoiceColumnChart
                            categories={buckets.map((bucket) => bucket.label)}
                            series={revenueSeries}
                            formatValue={chartMoney}
                            ariaLabel={`Revenue and costs, ${periodLabel}`}
                            emptyMessage="No invoices in this period."
                            markerIndex={currentBucketIndex >= 0 ? currentBucketIndex : null}
                            onPointClick={onRevenuePoint}
                        />

                        {#if inspectedBucket}
                            <div class="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[var(--stor-surface-muted)] px-4 py-3.5">
                                <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                                    <strong class="font-semibold text-[var(--stor-ink)]">{inspectedBucket.label}</strong>
                                    <span class="tabular-nums text-[var(--stor-muted-text)]">Rev <strong class="text-[var(--stor-ink)]">{money(inspectedBucket.issuedNet)}</strong></span>
                                    <span class="tabular-nums text-[var(--stor-muted-text)]">Costs <strong class="text-[var(--stor-ink)]">{money(inspectedBucket.receivedNet)}</strong></span>
                                    <span class="tabular-nums text-[var(--stor-muted-text)]">Diff <strong class="{inspectedBucket.profit < 0 ? 'text-[var(--stor-negative)]' : 'text-[var(--stor-ink)]'}">{money(inspectedBucket.profit)}</strong></span>
                                </div>
                                <div class="flex flex-wrap gap-4 text-xs font-semibold text-[var(--stor-accent-text)]">
                                    <button type="button" class="hover:underline" onclick={() => openInspected('issued')}>Issued →</button>
                                    <button type="button" class="hover:underline" onclick={() => openInspected('received')}>Received →</button>
                                </div>
                            </div>
                        {/if}

                        {#if exclusionNotes.length > 0}
                            <p class="text-xs text-[var(--stor-muted-text)]">{exclusionNotes.join(' · ')}</p>
                        {/if}

                        <div class="pt-2">
                            <button
                                type="button"
                                class="text-xs font-semibold text-[var(--stor-accent-text)] hover:underline"
                                aria-expanded={showPeriodTable}
                                onclick={() => (showPeriodTable = !showPeriodTable)}
                            >
                                {showPeriodTable ? 'Hide period breakdown' : 'Show period breakdown'}
                            </button>
                            {#if showPeriodTable}
                                <div class="mt-3 divide-y divide-[color-mix(in_srgb,var(--stor-border)_65%,transparent)] text-sm">
                                    {#each buckets as bucket, index (bucket.key)}
                                        <div class="grid grid-cols-[minmax(0,1fr)_repeat(3,auto)] items-center gap-3 py-2">
                                            <button type="button" class="text-left font-medium text-[var(--stor-accent-text)] hover:underline" onclick={() => drillBucket(index)}>
                                                {bucket.label}
                                            </button>
                                            <span class="text-right tabular-nums text-[var(--stor-ink)]">{money(bucket.issuedNet)}</span>
                                            <span class="text-right tabular-nums text-[var(--stor-muted-text)]">{money(bucket.receivedNet)}</span>
                                            <span class="text-right font-semibold tabular-nums {bucket.profit < 0 ? 'text-[var(--stor-negative)]' : 'text-[var(--stor-ink)]'}">{money(bucket.profit)}</span>
                                        </div>
                                    {/each}
                                </div>
                            {/if}
                        </div>
                    </section>

                {:else if activeSection === 'vat'}
                    <!-- Single clean VAT section (eliminates the old 4x duplicated quarter views) -->
                    <section class="space-y-6" aria-label="VAT by quarter">
                        <div class="flex flex-wrap items-baseline justify-between gap-2">
                            <div>
                                <h2 class="text-base font-semibold text-[var(--stor-ink)]">VAT by quarter ({vatScopeLabel})</h2>
                                <p class="text-xs text-[var(--stor-muted-text)]">
                                    Statutory tax point (DUZP) · CZK · {vatReport.totals.issuedCount} issued / {vatReport.totals.receivedCount} received
                                </p>
                            </div>
                            {#if showVatDeadline}
                                <span class="text-xs text-[var(--stor-muted-text)]">
                                    Next filing <strong class="font-semibold tabular-nums text-[var(--stor-ink)]">{formatInvoiceDate(vatDeadline)}</strong>
                                </span>
                            {/if}
                        </div>

                        <div class="grid gap-3 sm:grid-cols-3">
                            <div class="rounded-xl bg-[var(--stor-surface-muted)] px-4 py-3.5">
                                <p class="stor-overline">{vatReport.totals.vatDue < 0 ? 'VAT credit' : 'VAT due'}</p>
                                <p class="stor-report-value mt-1.5 font-semibold tabular-nums {vatReport.totals.vatDue < 0 ? 'text-[var(--stor-positive)]' : 'text-[var(--stor-ink)]'}">
                                    {money(Math.abs(vatReport.totals.vatDue))}
                                </p>
                                <p class="mt-0.5 text-xs text-[var(--stor-muted-text)]">Output minus input VAT</p>
                            </div>
                            <div class="rounded-xl bg-[var(--stor-surface-muted)] px-4 py-3.5">
                                <p class="stor-overline">Output VAT</p>
                                <p class="mt-2 text-xl font-semibold tabular-nums text-[var(--stor-ink)]">{money(vatReport.totals.issuedVat)}</p>
                            </div>
                            <div class="rounded-xl bg-[var(--stor-surface-muted)] px-4 py-3.5">
                                <p class="stor-overline">Input VAT</p>
                                <p class="mt-2 text-xl font-semibold tabular-nums text-[var(--stor-ink)]">{money(vatReport.totals.receivedVat)}</p>
                            </div>
                        </div>

                        {#if vatReport.quarters.length > 0}
                            <div class="grid gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
                                <div class="min-w-0">
                                    <InvoiceColumnChart
                                        categories={vatReport.quarters.map((row) => row.label)}
                                        series={vatSeries}
                                        formatValue={chartMoney}
                                        ariaLabel={`Output and input VAT by quarter for ${vatScopeLabel}`}
                                        markerIndex={vatMarkerIndex >= 0 ? vatMarkerIndex : null}
                                        onPointClick={(point) => drillVatQuarter(point.index, point.seriesIndex === 0 ? 'issued' : 'received')}
                                    />
                                </div>

                                <div class="min-w-0">
                                    <div class="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] gap-3 px-2.5 pb-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--stor-muted-text)]">
                                        <span>Quarter</span>
                                        <span class="text-right">Output</span>
                                        <span class="text-right">Input</span>
                                        <span class="text-right">Due</span>
                                    </div>
                                    <div class="divide-y divide-[color-mix(in_srgb,var(--stor-border)_65%,transparent)] text-sm">
                                        {#each vatReport.quarters as row, index (row.key)}
                                            <div class="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-3 rounded-lg px-2.5 py-2.5 {vatMarkerIndex === index ? 'bg-[var(--stor-accent-soft)]' : ''}">
                                                <button type="button" class="text-left font-semibold tabular-nums text-[var(--stor-accent-text)] hover:underline" onclick={() => drillVatQuarter(index, 'issued')}>
                                                    {row.label}
                                                </button>
                                                <button type="button" class="text-right tabular-nums hover:text-[var(--stor-accent-text)]" onclick={() => drillVatQuarter(index, 'issued')}>
                                                    {money(row.issuedVat)}
                                                </button>
                                                <button type="button" class="text-right tabular-nums text-[var(--stor-muted-text)] hover:text-[var(--stor-accent-text)]" onclick={() => drillVatQuarter(index, 'received')}>
                                                    {money(row.receivedVat)}
                                                </button>
                                                <span class="text-right font-semibold tabular-nums {row.vatDue < 0 ? 'text-[var(--stor-positive)]' : 'text-[var(--stor-ink)]'}">
                                                    {money(row.vatDue)}
                                                </span>
                                            </div>
                                        {/each}
                                    </div>
                                </div>
                            </div>
                        {:else}
                            <p class="text-sm text-[var(--stor-muted-text)]">No documents with a tax point date in this period.</p>
                        {/if}

                        {#if vatExclusionNote}
                            <Notice tone="muted">{vatExclusionNote}</Notice>
                        {/if}
                    </section>

                {:else}
                    <!-- Flattened Income Tax estimate + responsive yearly breakdown (no 9-column scroll table) -->
                    <section class="space-y-6" aria-label="Income tax estimate">
                        <div class="flex flex-wrap items-baseline justify-between gap-2">
                            <div>
                                <h2 class="text-base font-semibold text-[var(--stor-ink)]">
                                    Income tax estimate {#if highlightedTax}· {highlightedTax.year}{/if}
                                </h2>
                                <p class="text-xs text-[var(--stor-muted-text)]">
                                    Flat-rate {percent(taxConfig.flatRate)} on issued revenue (before VAT) up to {money(taxConfig.maxTariff)}
                                </p>
                            </div>
                            {#if showIncomeTaxDeadline && incomeTaxDeadline && highlightedTax}
                                <span class="text-xs text-[var(--stor-muted-text)]">
                                    Return due <strong class="font-semibold tabular-nums text-[var(--stor-ink)]">{formatInvoiceDate(incomeTaxDeadline)}</strong>
                                </span>
                            {/if}
                        </div>

                        <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
                            {#if highlightedTax}
                                <div class="space-y-4">
                                    <div class="rounded-xl bg-[var(--stor-surface-muted)] px-4 py-3.5">
                                        <p class="stor-overline">Total taxes · {highlightedTax.year}</p>
                                        <p class="stor-report-value mt-1 font-semibold tabular-nums text-[var(--stor-ink)]">
                                            {money(highlightedTax.tax.totalTaxes)}
                                        </p>
                                        <p class="mt-1 text-xs text-[var(--stor-muted-text)]">
                                            Effective <strong class="font-semibold tabular-nums text-[var(--stor-ink)]">{percent(highlightedTax.tax.effectiveRate)}</strong>
                                            · Net <strong class="font-semibold tabular-nums text-[var(--stor-ink)]">{money(highlightedTax.tax.afterTaxEarnings)}</strong>
                                        </p>
                                    </div>

                                    <div class="flex h-3 gap-0.5 overflow-hidden rounded-full bg-[var(--stor-surface-muted)]" role="img" aria-label={`Annual split for ${highlightedTax.year}`}>
                                        {#each taxSplit as part (part.label)}
                                            {#if part.share > 0}
                                                <span style:width={`${part.share}%`} style:background={`var(${part.colorVar})`}></span>
                                            {/if}
                                        {/each}
                                    </div>

                                    <dl class="grid grid-cols-2 gap-2.5 text-sm">
                                        <div class="rounded-xl bg-[var(--stor-surface-muted)] px-3 py-2.5">
                                            <dt class="text-xs text-[var(--stor-muted-text)]">Taxable revenue</dt>
                                            <dd class="mt-0.5 font-semibold tabular-nums text-[var(--stor-ink)]">{money(highlightedTax.tax.totalEarnings)}</dd>
                                        </div>
                                        <div class="rounded-xl bg-[var(--stor-surface-muted)] px-3 py-2.5">
                                            <dt class="text-xs text-[var(--stor-muted-text)]">Income tax</dt>
                                            <dd class="mt-0.5 font-semibold tabular-nums text-[var(--stor-ink)]">{money(highlightedTax.tax.incomeTax)}</dd>
                                        </div>
                                        <div class="rounded-xl bg-[var(--stor-surface-muted)] px-3 py-2.5">
                                            <dt class="text-xs text-[var(--stor-muted-text)]">Social insurance</dt>
                                            <dd class="mt-0.5 font-semibold tabular-nums text-[var(--stor-ink)]">{money(highlightedTax.tax.socialInsurance)}</dd>
                                        </div>
                                        <div class="rounded-xl bg-[var(--stor-surface-muted)] px-3 py-2.5">
                                            <dt class="text-xs text-[var(--stor-muted-text)]">Medical insurance</dt>
                                            <dd class="mt-0.5 font-semibold tabular-nums text-[var(--stor-ink)]">{money(highlightedTax.tax.medicalInsurance)}</dd>
                                        </div>
                                    </dl>
                                </div>
                            {/if}

                            <div class="min-w-0">
                                <h3 class="mb-2 text-sm font-semibold text-[var(--stor-ink)]">Tax totals by year</h3>
                                <InvoiceColumnChart
                                    categories={taxChartRows.map((row) => String(row.year))}
                                    series={taxSeries}
                                    stacked
                                    height={250}
                                    formatValue={chartMoney}
                                    ariaLabel="Income tax, social insurance and medical insurance by year"
                                    emptyMessage="No years with invoices yet."
                                />
                            </div>
                        </div>

                        <!-- Responsive yearly breakdown (no forced horizontal scroll) -->
                        <div class="space-y-2 pt-2">
                            <h3 class="text-sm font-semibold text-[var(--stor-ink)]">Years on record</h3>
                            <div class="divide-y divide-[color-mix(in_srgb,var(--stor-border)_65%,transparent)]">
                                {#each taxRows as row (row.year)}
                                    <button
                                        type="button"
                                        aria-pressed={selectedYear === row.year}
                                        onclick={() => selectYear(String(row.year))}
                                        class="flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl px-3 py-3 text-left transition hover:bg-[var(--stor-surface-hover)] {selectedYear === row.year ? 'bg-[var(--stor-accent-soft)]' : ''}"
                                    >
                                        <div class="flex items-baseline gap-3">
                                            <span class="text-base font-semibold tabular-nums text-[var(--stor-accent-text)]">{row.year}</span>
                                            <span class="text-xs tabular-nums text-[var(--stor-muted-text)]">
                                                Rev {money(row.revenue)} · Costs {money(row.costs)}
                                            </span>
                                        </div>
                                        <div class="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-xs tabular-nums">
                                            <span class="text-[var(--stor-muted-text)]">Tax <strong class="text-[var(--stor-ink)]">{money(row.tax.totalTaxes)}</strong></span>
                                            <span class="text-[var(--stor-muted-text)]">Net <strong class="text-[var(--stor-ink)]">{money(row.tax.afterTaxEarnings)}</strong></span>
                                            <span class="font-semibold text-[var(--stor-muted-text)]">{percent(row.tax.effectiveRate)}</span>
                                        </div>
                                    </button>
                                {/each}
                            </div>
                        </div>
                    </section>
                {/if}
            </div>
        </div>
    {/if}
</PageSheet>
