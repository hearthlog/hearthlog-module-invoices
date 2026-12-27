<script lang="ts">
    import { MediaQuery } from 'svelte/reactivity';
    import { longPress, phoneHeader } from '@hearthlog/sdk/runtime';
    import {
        Button,
        ChoiceChips,
        CommandOnly,
        Drawer,
        EmptyState,
        FoldLine,
        SearchField,
        SegmentedControl,
        Select,
    } from '@hearthlog/sdk/ui';
    import { untrack, type Snippet } from 'svelte';
    import IconArrowDown from '~icons/mdi/arrow-down';
    import IconArrowUp from '~icons/mdi/arrow-up';
    import IconClose from '~icons/mdi/close';
    import IconFilter from '~icons/mdi/filter-variant';
    import { queryDatabase } from '@hearthlog/sdk/data';
    import type {
        InvoiceListRequest,
        InvoiceListResult,
        InvoiceSelectionRequest,
        InvoiceSelectionScope,
        InvoiceSelectionSummary,
    } from '../../data/invoice-list.js';
    import { browser } from '$app/env';
    import InvoiceAmountRange from './InvoiceAmountRange.svelte';
    import InvoiceDateRange from './InvoiceDateRange.svelte';
    import InvoiceSelectionDock from './InvoiceSelectionDock.svelte';
    import { EXPENSE_TYPES, expenseTypeLabel } from '../../invoices/expense-types.js';
    import {
        DEFAULT_INVOICE_SORT,
        emptyInvoiceFilters,
        EXPENSE_TYPE_UNSET,
        hasInvoiceListFilters as hasActiveFilters,
        type DateRange,
        type InvoiceListFilters,
        type InvoiceListRow,
        type InvoiceSelection,
        type InvoiceSort,
        type NumberRange,
    } from '../../invoices/list-contracts.js';
    import { invoiceRouteFromUrl, invoiceRouteState, syncInvoiceListRoute } from '../../invoices/url.js';
    import { dueRelative, formatInvoiceDate, partyInitials } from '../../invoices/format.js';

    let {
        direction,
        today,
        revision = 0,
        tableLabel,
        activeId = null,
        partyLabel,
        statusOptions,
        loading = false,
        emptyTitle,
        emptyDescription,
        statusBadge,
        actions,
        storageLabel,
        onSelect,
        onMarkPaid,
        onDelete,
        onCreate,
        onImport,
        overdueCount = 0,
        createLabel = 'Create invoice',
        deleteLabel = 'Delete',
        showExpenseType = false,
        toolbar,
    }: {
        direction: 'issued' | 'received';
        today: string;
        revision?: number;
        tableLabel: string;
        activeId?: string | null;
        partyLabel: string;
        statusOptions: Array<{ value: string; label: string }>;
        loading?: boolean;
        emptyTitle: string;
        emptyDescription: string;
        statusBadge: Snippet<[InvoiceListRow]>;
        actions: Snippet<[InvoiceListRow]>;
        storageLabel?: (status: string) => string;
        onSelect: (row: InvoiceListRow) => void;
        onMarkPaid: (selection: InvoiceSelection) => Promise<boolean>;
        onDelete: (selection: InvoiceSelection) => void;
        onCreate?: () => void;
        onImport?: () => void;
        overdueCount?: number;
        createLabel?: string;
        deleteLabel?: string;
        showExpenseType?: boolean;
        toolbar?: Snippet;
    } = $props();

    const PAGE_SIZE = 50;

    const seeded = invoiceRouteState();
    const seedControls = seeded.tab === untrack(() => direction);
    const seededFilters = seedControls ? seeded.filters : emptyInvoiceFilters();
    let searchFilter = $state(seededFilters.search);
    let invoiceFilter = $state(seededFilters.invoiceNumber);
    let partyFilter = $state(seededFilters.party);
    let statusFilter = $state(seededFilters.status || 'all');
    let typeFilter = $state(seededFilters.expenseType);
    let issuedRange = $state<DateRange>({ ...seededFilters.issued });
    let dueRange = $state<DateRange>({ ...seededFilters.due });
    let taxPointRange = $state<DateRange>({ ...seededFilters.taxPoint });
    let beforeRange = $state<NumberRange>({ ...seededFilters.beforeVat });
    let afterRange = $state<NumberRange>({ ...seededFilters.afterVat });
    let sortState = $state<InvoiceSort>({ ...(seedControls ? seeded.sort : DEFAULT_INVOICE_SORT) });
    let page = $state(seedControls ? seeded.page : 1);

    export function applyStatus(value: string): void {
        statusFilter = value;
        page = 1;
    }

    const currentFilters = $derived<InvoiceListFilters>({
        search: searchFilter,
        invoiceNumber: invoiceFilter,
        party: partyFilter,
        status: statusFilter,
        expenseType: typeFilter,
        issued: issuedRange,
        due: dueRange,
        taxPoint: taxPointRange,
        beforeVat: beforeRange,
        afterVat: afterRange,
    });
    const currentSort = $derived<InvoiceSort>(sortState);
    const hasFilters = $derived(hasActiveFilters(currentFilters));
    const isActive = $derived(invoiceRouteState().tab === direction);

    // Selection: explicit ids, or every row matching the filters.
    let selectedIds = $state<string[]>([]);
    let allMatching = $state(false);
    let excludedIds = $state<string[]>([]);

    let queryResult = $state<InvoiceListResult | null>(null);
    let queryLoading = $state(true);
    let queryError = $state('');
    let queryNonce = $state(0);
    let summary = $state<InvoiceSelectionSummary>({ count: 0, blocked: 0, unpaid: 0, totals: [] });
    let markingPaid = $state(false);
    let filtersOpen = $state(false);

    function reseedFromUrl(): void {
        const next = invoiceRouteFromUrl();
        searchFilter = next.filters.search;
        invoiceFilter = next.filters.invoiceNumber;
        partyFilter = next.filters.party;
        statusFilter = next.filters.status || 'all';
        typeFilter = next.filters.expenseType;
        issuedRange = { ...next.filters.issued };
        dueRange = { ...next.filters.due };
        taxPointRange = { ...next.filters.taxPoint };
        beforeRange = { ...next.filters.beforeVat };
        afterRange = { ...next.filters.afterVat };
        sortState = { ...next.sort };
        page = next.page;
    }

    $effect(() => {
        if (!browser || !isActive) return;
        reseedFromUrl();
    });

    $effect(() => {
        if (!isActive) filtersOpen = false;
    });

    $effect(() => {
        if (!browser || !isActive) return;
        syncInvoiceListRoute({ filters: currentFilters, sort: currentSort, page });
    });

    $effect(() => {
        if (!browser) return;
        const reseed = (): void => {
            if (!isActive) return;
            reseedFromUrl();
        };
        window.addEventListener('popstate', reseed);
        return () => window.removeEventListener('popstate', reseed);
    });

    $effect(() => {
        void currentFilters;
        allMatching = false;
        excludedIds = [];
    });

    $effect(() => {
        const request: InvoiceListRequest = {
            direction,
            today,
            filters: currentFilters,
            sort: currentSort,
            page,
            pageSize: PAGE_SIZE,
        };
        void revision;
        void queryNonce;
        if (loading) return;
        let cancelled = false;
        queryLoading = true;
        queryError = '';
        queryDatabase((repositories) => repositories.invoices.queryList(request))
            .then((result) => {
                if (cancelled) return;
                queryResult = result;
                if (result.page !== page) page = result.page;
            })
            .catch((error) => {
                if (!cancelled) queryError = error instanceof Error ? error.message : 'Could not load invoices.';
            })
            .finally(() => {
                if (!cancelled) queryLoading = false;
            });
        return () => {
            cancelled = true;
        };
    });

    $effect(() => {
        const active = allMatching || selectedIds.length > 0;
        const scope: InvoiceSelectionScope = {
            ids: allMatching ? null : [...selectedIds],
            filters: currentFilters,
            excludedIds: allMatching ? [...excludedIds] : [],
        };
        void revision;
        if (!active) {
            summary = { count: 0, blocked: 0, unpaid: 0, totals: [] };
            return;
        }
        let cancelled = false;
        queryDatabase((repositories) =>
            repositories.invoices.querySelection({ direction, today, scope } satisfies InvoiceSelectionRequest),
        )
            .then((result) => {
                if (!cancelled) summary = result;
            })
            .catch(() => {
                if (!cancelled) summary = { count: 0, blocked: 0, unpaid: 0, totals: [] };
            });
        return () => {
            cancelled = true;
        };
    });

    const visibleRows = $derived(queryResult?.rows ?? []);
    const matchCount = $derived(queryResult?.matchCount ?? 0);
    const totalCount = $derived(queryResult?.totalCount ?? 0);
    const pageCount = $derived(queryResult?.pageCount ?? 1);
    const currentPage = $derived(queryResult?.page ?? page);
    const noneMatch = $derived(hasFilters && matchCount === 0);

    const selectedSet = $derived(new Set(selectedIds));
    const excludedSet = $derived(new Set(excludedIds));
    const pageSelected = $derived(visibleRows.filter((row) => isRowSelected(row.id)));
    const pageFullySelected = $derived(visibleRows.length > 0 && pageSelected.length === visibleRows.length);
    const selectionCount = $derived(allMatching ? Math.max(0, matchCount - excludedIds.length) : selectedIds.length);
    const blockedCount = $derived(summary.blocked);
    const unpaidCount = $derived(summary.unpaid);
    const partyOptions = $derived(queryResult?.parties ?? []);
    const issuedDates = $derived(queryResult?.issuedDates ?? []);
    const dueDates = $derived(queryResult?.dueDates ?? []);
    const taxPointDates = $derived(queryResult?.taxPointDates ?? []);

    /** Under the Issued sort the page reads by month; any other sort stays one flat run. */
    const rowGroups = $derived.by(() => {
        if (currentSort.id !== 'issued') return [{ key: 'all', title: '', sum: '', rows: visibleRows }];
        const groups: Array<{ key: string; title: string; sum: string; rows: InvoiceListRow[] }> = [];
        for (const row of visibleRows) {
            const key = row.issued.slice(0, 7) || 'none';
            let group = groups[groups.length - 1];
            if (!group || group.key !== key) {
                const date = row.issued ? new Date(`${row.issued.slice(0, 7)}-01T12:00:00`) : null;
                group = {
                    key,
                    title: date ? date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : 'No issue date',
                    sum: '',
                    rows: [],
                };
                groups.push(group);
            }
            group.rows.push(row);
        }
        if (pageCount === 1) {
            for (const group of groups) {
                const currencies = new Set(group.rows.map((row) => row.currency));
                if (currencies.size !== 1 || group.rows.some((row) => row.afterVat === null)) continue;
                group.sum = money(
                    group.rows.reduce((total, row) => total + (row.afterVat ?? 0), 0),
                    group.rows[0]!.currency,
                );
            }
        }
        return groups;
    });

    function isRowSelected(id: string): boolean {
        return allMatching ? !excludedSet.has(id) : selectedSet.has(id);
    }

    function toggleRow(id: string): void {
        if (allMatching) {
            excludedIds = excludedSet.has(id)
                ? excludedIds.filter((value) => value !== id)
                : [...excludedIds, id];
            return;
        }
        selectedIds = selectedSet.has(id)
            ? selectedIds.filter((value) => value !== id)
            : [...selectedIds, id];
    }

    function togglePage(): void {
        const ids = visibleRows.map((row) => row.id);
        if (allMatching) {
            excludedIds = pageFullySelected
                ? [...new Set([...excludedIds, ...ids])]
                : excludedIds.filter((value) => !ids.includes(value));
            return;
        }
        selectedIds = pageFullySelected
            ? selectedIds.filter((value) => !ids.includes(value))
            : [...new Set([...selectedIds, ...ids])];
    }

    function selectAllMatching(): void {
        allMatching = true;
        excludedIds = [];
        selectedIds = [];
    }

    function selectPage(): void {
        allMatching = false;
        excludedIds = [];
        selectedIds = visibleRows.map((row) => row.id);
    }

    function clearSelection(): void {
        selectedIds = [];
        allMatching = false;
        excludedIds = [];
    }

    function selectionPayload(): InvoiceSelection {
        return {
            ids: allMatching ? null : [...selectedIds],
            filters: currentFilters,
            excludedIds: allMatching ? [...excludedIds] : [],
            rows: visibleRows,
            count: selectionCount,
            pageRows: visibleRows.length,
        };
    }

    const filterChips = $derived.by(() => {
        const chips: Array<{ id: string; label: string }> = [];
        if (invoiceFilter.trim()) chips.push({ id: 'invoiceNumber', label: `Invoice: ${invoiceFilter.trim()}` });
        if (partyFilter.trim()) chips.push({ id: 'party', label: `${partyLabel}: ${partyFilter.trim()}` });
        if (typeFilter) chips.push({ id: 'expenseType', label: `Type: ${typeFilter === EXPENSE_TYPE_UNSET ? 'Not set' : expenseTypeLabel(typeFilter) || typeFilter}` });
        if (issuedRange.from || issuedRange.to) chips.push({ id: 'issued', label: `Issued: ${issuedRange.from || '…'} – ${issuedRange.to || '…'}` });
        if (dueRange.from || dueRange.to) chips.push({ id: 'due', label: `Due: ${dueRange.from || '…'} – ${dueRange.to || '…'}` });
        if (taxPointRange.from || taxPointRange.to) chips.push({ id: 'taxPoint', label: `DUZP: ${taxPointRange.from || '…'} – ${taxPointRange.to || '…'}` });
        if (beforeRange.min || beforeRange.max) chips.push({ id: 'beforeVat', label: `Before VAT: ${beforeRange.min || '…'} – ${beforeRange.max || '…'}` });
        if (afterRange.min || afterRange.max) chips.push({ id: 'afterVat', label: `After VAT: ${afterRange.min || '…'} – ${afterRange.max || '…'}` });
        return chips;
    });

    function resetFilters(): void {
        searchFilter = '';
        invoiceFilter = '';
        partyFilter = '';
        statusFilter = 'all';
        typeFilter = '';
        issuedRange = { from: '', to: '' };
        dueRange = { from: '', to: '' };
        taxPointRange = { from: '', to: '' };
        beforeRange = { min: '', max: '' };
        afterRange = { min: '', max: '' };
        page = 1;
    }

    function clearFilter(id: string): void {
        switch (id) {
            case 'search': searchFilter = ''; break;
            case 'invoiceNumber': invoiceFilter = ''; break;
            case 'party': partyFilter = ''; break;
            case 'status': statusFilter = 'all'; break;
            case 'expenseType': typeFilter = ''; break;
            case 'issued': issuedRange = { from: '', to: '' }; break;
            case 'due': dueRange = { from: '', to: '' }; break;
            case 'taxPoint': taxPointRange = { from: '', to: '' }; break;
            case 'beforeVat': beforeRange = { min: '', max: '' }; break;
            case 'afterVat': afterRange = { min: '', max: '' }; break;
        }
        page = 1;
    }

    function setStatus(value: string): void {
        statusFilter = value;
        page = 1;
    }

    function toggleSort(id: string): void {
        if (sortState.id === id) sortState = { id, desc: !sortState.desc };
        else sortState = { id, desc: !['party', 'invoiceNumber', 'status', 'due'].includes(id) };
        page = 1;
    }

    function money(value: number | null, currency: string): string {
        if (value === null) return '—';
        try {
            return new Intl.NumberFormat('cs-CZ', { style: 'currency', currency }).format(value);
        } catch {
            return `${new Intl.NumberFormat('cs-CZ').format(value)} ${currency}`;
        }
    }

    async function markSelectedPaid(): Promise<void> {
        if (markingPaid || blockedCount > 0 || unpaidCount === 0) return;
        markingPaid = true;
        try {
            if (await onMarkPaid(selectionPayload())) clearSelection();
        } finally {
            markingPaid = false;
        }
    }

    const phone = new MediaQuery('max-width: 767px');
    let pressEnding = false;
    let allParties = $state(false);
    let dueCustom = $state(false);
    let issuedCustom = $state(false);
    let moreFiltersOpen = $state(false);

    const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const DUE_PRESETS = [
        { value: 'overdue', label: 'Overdue' },
        { value: 'next30', label: 'Next 30 days' },
        { value: 'month', label: 'This month' },
    ];
    const ISSUED_PRESETS = [
        { value: 'quarter', label: 'This quarter' },
        { value: 'year', label: 'This year' },
        { value: 'lastYear', label: 'Last year' },
    ];
    function presetRange(preset: string): DateRange {
        const now = new Date(`${today}T12:00:00`);
        const y = now.getFullYear();
        const m = now.getMonth();
        switch (preset) {
            case 'next30': { const end = new Date(now); end.setDate(end.getDate() + 30); return { from: today, to: iso(end) }; }
            case 'month': return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
            case 'quarter': { const q = Math.floor(m / 3) * 3; return { from: iso(new Date(y, q, 1)), to: iso(new Date(y, q + 3, 0)) }; }
            case 'year': return { from: `${y}-01-01`, to: `${y}-12-31` };
            case 'lastYear': return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
            default: return { from: '', to: '' };
        }
    }
    const sameRange = (a: DateRange, b: DateRange) => a.from === b.from && a.to === b.to;
    const duePreset = $derived(statusFilter === 'overdue' ? 'overdue' : DUE_PRESETS.find((preset) => preset.value !== 'overdue' && sameRange(presetRange(preset.value), dueRange))?.value ?? null);
    const issuedPreset = $derived(ISSUED_PRESETS.find((preset) => sameRange(presetRange(preset.value), issuedRange))?.value ?? null);

    function setDuePreset(value: string): void {
        if (value === duePreset) { if (value === 'overdue') statusFilter = 'all'; else dueRange = { from: '', to: '' }; page = 1; return; }
        if (value === 'overdue') { statusFilter = 'overdue'; dueRange = { from: '', to: '' }; }
        else { if (statusFilter === 'overdue') statusFilter = 'all'; dueRange = presetRange(value); }
        page = 1;
    }

    function setIssuedPreset(value: string): void {
        issuedRange = value === issuedPreset ? { from: '', to: '' } : presetRange(value);
        page = 1;
    }

    let selectMode = $state(false);
    const selectingNow = $derived(selectionCount > 0 || selectMode);

    function selectingClick(event: MouseEvent): void {
        if (pressEnding) { pressEnding = false; return; }
        if (!phone.current || !selectingNow) return;
        const target = event.target as HTMLElement;
        const row = target.closest<HTMLElement>('[data-invoice-row]');
        if (!row || target.closest('[data-row-check]')) return;
        event.preventDefault();
        event.stopPropagation();
        toggleRow(row.dataset.invoiceRow ?? '');
    }

    $effect(() => {
        if (!phone.current || !selectingNow || !isActive) return;
        phoneHeader.selection = {
            label: selectionCount === 0 ? 'Select' : `${selectionCount} selected`,
            onSelectAll: allMatching ? undefined : selectAllMatching,
            onCancel: () => { selectMode = false; clearSelection(); },
        };
        return () => { phoneHeader.selection = null; };
    });

    const SORT_FIELDS = [
        { id: 'issued', label: 'Issued' },
        { id: 'due', label: 'Due' },
        { id: 'afterVat', label: 'Total payable' },
        { id: 'beforeVat', label: 'Before VAT' },
        { id: 'party', label: 'Party' },
        { id: 'invoiceNumber', label: 'Number' },
        { id: 'status', label: 'Status' },
    ];

    const statusSegments = $derived(
        [{ value: 'all', label: 'All' }, ...statusOptions.filter((option) => option.value !== 'all')].map((option) => ({
            value: option.value,
            label: option.label,
            count: (queryResult?.statusCounts[option.value] ?? 0) > 0 ? queryResult?.statusCounts[option.value] : undefined,
        })),
    );

    const activeFilterBadge = $derived(filterChips.length + (statusFilter !== 'all' ? 1 : 0));

    function handleKeydown(event: KeyboardEvent): void {
        if (!isActive || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu']")) return;
        if (event.key === 'Escape' && selectionCount) {
            selectMode = false;
            clearSelection();
            return;
        }
        // ArrowUp / ArrowDown step through rows while an invoice is selected in the inspector.
        if (activeId && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && visibleRows.length > 0) {
            const index = visibleRows.findIndex((row) => row.id === activeId);
            if (index === -1) return;
            const next = visibleRows[index + (event.key === 'ArrowDown' ? 1 : -1)];
            if (next) {
                event.preventDefault();
                onSelect(next);
            }
        }
    }
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- Integrated sheet toolbar: inline SearchField + SegmentedControl status pills + single Filter drawer button -->
<section class="stor-inv-bar shrink-0" aria-label={`${tableLabel} filters`}>
    <SearchField
        compact
        shortcut={isActive ? '/' : undefined}
        class="min-w-[11rem] flex-1 sm:max-w-[17rem]"
        placeholder={`Search number or ${partyLabel.toLocaleLowerCase()}…`}
        ariaLabel={`Search ${tableLabel.toLocaleLowerCase()}`}
        value={searchFilter}
        onInput={(value) => { searchFilter = value; page = 1; }}
        onClear={() => { searchFilter = ''; page = 1; }}
    />

    <div class="mobile-scroll min-w-0 max-w-full overflow-x-auto max-sm:order-3 max-sm:w-full">
        <SegmentedControl
            label="Filter by status"
            size="sm"
            options={statusSegments}
            value={statusFilter}
            onChange={(value) => setStatus(value)}
        />
    </div>

    <div class="ml-auto flex shrink-0 items-center gap-1.5">
        {#if overdueCount > 0 && statusFilter !== 'overdue'}
            <button
                type="button"
                class="hidden h-8 items-center gap-1.5 rounded-full bg-[var(--stor-negative-soft)] px-2.5 text-xs font-semibold text-[var(--stor-negative)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stor-focus)] xl:inline-flex"
                data-testid="overdue-banner"
                onclick={() => setStatus('overdue')}
            >
                <span class="h-1.5 w-1.5 rounded-full bg-[var(--stor-negative)]" aria-hidden="true"></span>
                {overdueCount} overdue
            </button>
        {/if}

        {@render toolbar?.()}

        <Button
            variant="secondary"
            size="sm"
            onclick={() => (filtersOpen = true)}
            aria-label="Filters and sort"
            data-options-fab
        >
            <IconFilter class="h-4 w-4" />
            <span class="max-sm:sr-only">Filters</span>
            {#if activeFilterBadge > 0}
                <span class="rounded-full bg-[var(--stor-accent-soft)] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--stor-accent-text)]">
                    {activeFilterBadge}
                </span>
            {/if}
        </Button>
    </div>

    {#if filterChips.length > 0}
        <div class="flex w-full flex-wrap items-center gap-1.5 pt-1" aria-label="Active filters">
            {#each filterChips as chip (chip.id)}
                <button
                    type="button"
                    aria-label={`Remove ${chip.id} filter`}
                    onclick={() => clearFilter(chip.id)}
                    class="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full bg-[var(--stor-accent-soft)] px-2.5 text-xs font-medium text-[var(--stor-accent-text)] transition hover:opacity-80 focus-visible:outline-2 focus-visible:outline-[var(--stor-focus)]"
                >
                    <span class="truncate">{chip.label}</span>
                    <IconClose class="h-3.5 w-3.5 shrink-0" />
                </button>
            {/each}
            <button type="button" onclick={resetFilters} class="px-2 text-xs font-semibold text-[var(--stor-muted-text)] hover:text-[var(--stor-ink)]">
                Clear all
            </button>
        </div>
    {/if}
</section>

<!-- Single Filters & Sort Drawer for all viewports (replaces the old mobile Modal -> Drawer double-overlay) -->
<Drawer show={filtersOpen} title="Filters and sort" size="lg" onClose={() => (filtersOpen = false)}>
    <div class="flex flex-col gap-5">
        <div class="flex flex-col gap-1.5">
            <span class="text-sm font-medium text-[var(--stor-ink)]">Status</span>
            <ChoiceChips
                label="Status"
                options={statusSegments.map((option) => ({
                    value: option.value,
                    label: option.count ? `${option.label} · ${option.count}` : option.label,
                }))}
                value={statusFilter}
                onChange={(value) => setStatus(value)}
            />
        </div>

        <div class="flex flex-col gap-1.5">
            <span class="text-sm font-medium text-[var(--stor-ink)]">Sort by</span>
            <ChoiceChips
                label="Sort by"
                options={SORT_FIELDS.map((option) => ({ value: option.id, label: option.id === 'party' ? partyLabel : option.label }))}
                value={currentSort.id}
                onChange={(value) => toggleSort(value)}
            />
            <ChoiceChips
                label="Sort direction"
                options={[{ value: 'desc', label: 'Descending' }, { value: 'asc', label: 'Ascending' }]}
                value={currentSort.desc ? 'desc' : 'asc'}
                onChange={(value) => { sortState = { id: currentSort.id, desc: value === 'desc' }; page = 1; }}
            />
        </div>

        {#if partyOptions.length > 0}
            <div class="flex flex-col gap-1.5">
                <span class="text-sm font-medium text-[var(--stor-ink)]">{partyLabel}</span>
                <ChoiceChips
                    label={partyLabel}
                    options={(allParties ? partyOptions : partyOptions.slice(0, 4)).map((party) => ({ value: party, label: party }))}
                    value={partyFilter}
                    onChange={(value) => { partyFilter = partyFilter === value ? '' : value; page = 1; }}
                    more={!allParties && partyOptions.length > 4 ? 'All' : undefined}
                    onMore={() => (allParties = true)}
                />
            </div>
        {/if}

        <div class="flex flex-col gap-1.5">
            <span class="text-sm font-medium text-[var(--stor-ink)]">Due</span>
            <ChoiceChips label="Due" options={DUE_PRESETS} value={duePreset} onChange={(value) => setDuePreset(value)} more="Pick" onMore={() => (dueCustom = !dueCustom)} moreActive={dueCustom} />
            {#if dueCustom}<InvoiceDateRange label="Due date" idPrefix={`${direction}-due`} dates={dueDates} bind:range={dueRange} />{/if}
        </div>

        <div class="flex flex-col gap-1.5">
            <span class="text-sm font-medium text-[var(--stor-ink)]">Issued</span>
            <ChoiceChips label="Issued" options={ISSUED_PRESETS} value={issuedPreset} onChange={(value) => setIssuedPreset(value)} more="Pick" onMore={() => (issuedCustom = !issuedCustom)} moreActive={issuedCustom} />
            {#if issuedCustom}<InvoiceDateRange label="Issued date" idPrefix={`${direction}-issued`} dates={issuedDates} bind:range={issuedRange} />{/if}
        </div>

        <FoldLine bind:open={moreFiltersOpen} tone="link" summary={showExpenseType ? 'Expense type, amount, tax point' : 'Amount, tax point'}>
            {#if showExpenseType}
                <label class="text-xs font-medium text-[var(--stor-muted-text)]">
                    Expense type
                    <Select
                        ariaLabel="Filter expense type"
                        value={typeFilter}
                        options={[
                            { value: '', label: 'All types' },
                            { value: EXPENSE_TYPE_UNSET, label: 'Not set' },
                            ...EXPENSE_TYPES.map((type) => ({ value: type.value, label: type.label })),
                        ]}
                        onValueChange={(value) => { typeFilter = value; page = 1; }}
                        class="mt-1"
                    />
                </label>
            {/if}
            <InvoiceAmountRange label="Before VAT" bounds={queryResult?.beforeBounds ?? null} bind:range={beforeRange} />
            <InvoiceAmountRange label="After VAT" bounds={queryResult?.afterBounds ?? null} bind:range={afterRange} />
            <InvoiceDateRange label="Tax point (DUZP)" idPrefix={`${direction}-taxpoint`} dates={taxPointDates} bind:range={taxPointRange} />
        </FoldLine>

        <CommandOnly>
            <div class="flex flex-wrap gap-2 pt-2 shadow-[inset_0_1px_0_var(--stor-border)] md:hidden">
                <Button variant="secondary" size="sm" onclick={() => { filtersOpen = false; selectMode = true; }}>
                    Select {tableLabel.toLocaleLowerCase()}
                </Button>
                {#if onImport}
                    <Button variant="secondary" size="sm" onclick={() => { filtersOpen = false; onImport?.(); }}>
                        Import PDF / ISDOC
                    </Button>
                {/if}
            </div>
        </CommandOnly>
    </div>

    {#snippet footer()}
        <Button variant="ghost" size="sm" disabled={!hasFilters} onclick={resetFilters}>Clear all</Button>
        <Button size="sm" onclick={() => (filtersOpen = false)}>
            {queryLoading ? 'Updating…' : `Show ${matchCount} invoice${matchCount === 1 ? '' : 's'}`}
        </Button>
    {/snippet}
</Drawer>

{#snippet invoiceIllustration()}
    <svg viewBox="0 0 120 84" class="h-[84px] w-[120px]" aria-hidden="true">
        <rect x="18" y="14" width="64" height="64" rx="8" fill="var(--stor-surface-muted)" stroke="var(--stor-border-strong)" stroke-width="1.5" />
        <rect x="38" y="6" width="64" height="64" rx="8" fill="var(--stor-surface)" stroke="var(--stor-muted-text)" stroke-width="1.5" />
        <path d="M50 24h40M50 34h28M50 50h16" stroke="var(--stor-faint-text)" stroke-width="1.5" stroke-linecap="round" fill="none" />
        <path d="M76 50h14" stroke="var(--stor-accent-strong)" stroke-width="2.5" stroke-linecap="round" fill="none" />
        <circle cx="96" cy="66" r="11" fill="var(--stor-accent)" />
        <path d="M96 61v10M91 66h10" stroke="var(--stor-action-text, #fff)" stroke-width="2" stroke-linecap="round" fill="none" />
    </svg>
{/snippet}

<!-- Single container-responsive month-grouped invoice list -->
<div
    class="stor-inv-scroll {selectionCount ? 'pb-28' : 'pb-20 lg:pb-6'}"
    data-invoice-list
    data-selecting={selectingNow ? 'true' : 'false'}
    use:longPress={{
        selector: '[data-invoice-row]',
        onLongPress: (element) => {
            pressEnding = true;
            setTimeout(() => (pressEnding = false), 800);
            toggleRow(element.dataset.invoiceRow ?? '');
        },
    }}
    onclickcapture={selectingClick}
>
    {#if loading || (!queryResult && !queryError)}
        <div class="p-5 text-sm text-[var(--stor-muted-text)]">Loading invoices…</div>
    {:else if queryError}
        <div class="flex items-center gap-3 p-5 text-sm text-[var(--stor-negative)]" role="alert">
            Could not load invoices.
            <button type="button" class="font-semibold underline" onclick={() => (queryNonce += 1)}>Retry</button>
        </div>
    {:else if visibleRows.length === 0}
        <div class="p-6">
            <EmptyState
                title={noneMatch ? 'No invoices match these filters' : emptyTitle}
                description={noneMatch ? 'Adjust or clear the filters to see more invoices.' : emptyDescription}
                surface={false}
                illustration={!noneMatch && totalCount === 0 ? invoiceIllustration : undefined}
            >
                {#if hasFilters}
                    <Button variant="secondary" onclick={resetFilters}>Clear filters</Button>
                {/if}
                {#if !hasFilters && totalCount === 0 && onCreate}
                    <CommandOnly>
                        <Button onclick={onCreate}>{createLabel}</Button>
                        {#if onImport}<Button variant="secondary" onclick={onImport}>Import PDF</Button>{/if}
                    </CommandOnly>
                {/if}
            </EmptyState>
        </div>
    {:else}
        <!-- Quiet desktop column sort header -->
        <div class="hidden items-center gap-3 px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--stor-muted-text)] shadow-[inset_0_-1px_0_color-mix(in_srgb,var(--stor-border)_65%,transparent)] md:flex">
            <input
                type="checkbox"
                aria-label="Select all invoices on this page"
                checked={pageFullySelected}
                indeterminate={pageSelected.length > 0 && !pageFullySelected}
                onchange={togglePage}
            />
            <button type="button" class="inline-flex items-center gap-1 hover:text-[var(--stor-ink)]" onclick={() => toggleSort('party')}>
                {partyLabel}
                {#if currentSort.id === 'party'}{#if currentSort.desc}<IconArrowDown class="h-3.5 w-3.5" />{:else}<IconArrowUp class="h-3.5 w-3.5" />{/if}{/if}
            </button>
            <span class="text-[var(--stor-border-strong)]" aria-hidden="true">/</span>
            <button type="button" class="inline-flex items-center gap-1 hover:text-[var(--stor-ink)]" onclick={() => toggleSort('invoiceNumber')}>
                Invoice
                {#if currentSort.id === 'invoiceNumber'}{#if currentSort.desc}<IconArrowDown class="h-3.5 w-3.5" />{:else}<IconArrowUp class="h-3.5 w-3.5" />{/if}{/if}
            </button>
            <div class="ml-auto flex items-center gap-4">
                <button type="button" class="inline-flex items-center gap-1 hover:text-[var(--stor-ink)]" onclick={() => toggleSort('issued')}>
                    Issued
                    {#if currentSort.id === 'issued'}{#if currentSort.desc}<IconArrowDown class="h-3.5 w-3.5" />{:else}<IconArrowUp class="h-3.5 w-3.5" />{/if}{/if}
                </button>
                <button type="button" class="inline-flex items-center gap-1 hover:text-[var(--stor-ink)]" onclick={() => toggleSort('due')}>
                    Due
                    {#if currentSort.id === 'due'}{#if currentSort.desc}<IconArrowDown class="h-3.5 w-3.5" />{:else}<IconArrowUp class="h-3.5 w-3.5" />{/if}{/if}
                </button>
                <button type="button" class="inline-flex items-center gap-1 hover:text-[var(--stor-ink)]" onclick={() => toggleSort('afterVat')}>
                    Payable
                    {#if currentSort.id === 'afterVat'}{#if currentSort.desc}<IconArrowDown class="h-3.5 w-3.5" />{:else}<IconArrowUp class="h-3.5 w-3.5" />{/if}{/if}
                </button>
            </div>
        </div>

        <div role="list" aria-label={tableLabel}>
            {#each rowGroups as group (group.key)}
                {#if group.title}
                    <div class="stor-inv-month">
                        <h2 class="stor-title-2 m-0 text-[var(--stor-ink)]">{group.title}</h2>
                        <span class="text-xs tabular-nums text-[var(--stor-muted-text)]">
                            {#if group.sum}<strong class="font-semibold text-[var(--stor-ink)]">{group.sum}</strong> · {/if}
                            {group.rows.length} {group.rows.length === 1 ? 'invoice' : 'invoices'}
                        </span>
                    </div>
                {/if}

                {#each group.rows as row (row.id)}
                    {@const selected = isRowSelected(row.id)}
                    {@const active = activeId === row.id}
                    {@const rel = dueRelative(row.due, today, row.status)}
                    <div
                        role="listitem"
                        class="stor-inv-row group"
                        data-invoice-row={row.id}
                        data-selected={selected ? 'true' : undefined}
                        data-active={active ? 'true' : undefined}
                        data-has-type={showExpenseType ? 'true' : undefined}
                    >
                        <input
                            type="checkbox"
                            class="stor-inv-row-check"
                            data-row-check
                            aria-label={`Select invoice ${row.invoiceNumber}`}
                            checked={selected}
                            onchange={() => toggleRow(row.id)}
                        />

                        <button
                            type="button"
                            data-invoice-open={row.id}
                            aria-current={active ? 'true' : undefined}
                            aria-label={`${tableLabel === 'Invoices' ? 'View invoice' : 'View received invoice'} ${row.invoiceNumber}`}
                            onclick={() => onSelect(row)}
                            class="flex min-w-0 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stor-focus)] rounded-lg"
                        >
                            <span class="stor-monogram" aria-hidden="true">{partyInitials(row.party || row.invoiceNumber) || '·'}</span>
                            <span class="flex min-w-0 flex-1 flex-col">
                                <span class="truncate text-sm font-medium text-[var(--stor-ink)]">
                                    {row.party || row.invoiceNumber}
                                </span>
                                <span class="flex flex-wrap items-center gap-x-2 text-xs text-[var(--stor-muted-text)]">
                                    {#if row.party}
                                        <span class="tabular-nums">{row.invoiceNumber}</span>
                                    {:else}
                                        <span>No {partyLabel.toLocaleLowerCase()}</span>
                                    {/if}
                                    {#if row.storageStatus !== null && storageLabel && row.storageStatus !== 'uploaded'}
                                        <span class="text-[var(--stor-warning)]">· {storageLabel(row.storageStatus)}</span>
                                    {/if}
                                    <span class="sm:hidden">· Due {formatInvoiceDate(row.due)}</span>
                                </span>
                            </span>
                        </button>

                        <div class="stor-inv-col-dates text-xs tabular-nums">
                            <span class="block text-[var(--stor-ink)]">{formatInvoiceDate(row.due)}</span>
                            {#if row.status === 'paid' && row.paidAt}
                                <span class="block font-medium text-[var(--stor-positive)]">Paid {formatInvoiceDate(row.paidAt).slice(0, -5)}</span>
                            {:else if rel}
                                <span class="block {rel.late ? 'font-semibold text-[var(--stor-negative)]' : 'text-[var(--stor-muted-text)]'}">{rel.text}</span>
                            {:else}
                                <span class="block text-[var(--stor-muted-text)]">Issued {formatInvoiceDate(row.issued)}</span>
                            {/if}
                        </div>

                        <div class="stor-inv-col-net text-right text-xs tabular-nums text-[var(--stor-muted-text)]">
                            <span class="block">{money(row.beforeVat, row.currency)}</span>
                            <span class="block text-[11px]">before VAT</span>
                        </div>

                        <div class="text-right tabular-nums">
                            <span class="block whitespace-nowrap text-sm font-semibold text-[var(--stor-ink)]">
                                {money(row.afterVat, row.currency)}
                            </span>
                            <span class="mt-0.5 block sm:hidden">{@render statusBadge(row)}</span>
                        </div>

                        {#if showExpenseType}
                            <div class="stor-inv-col-type truncate text-xs text-[var(--stor-muted-text)]">
                                {expenseTypeLabel(row.expenseType) || '—'}
                            </div>
                        {/if}

                        <div class="stor-inv-col-status">{@render statusBadge(row)}</div>

                        <div class="flex justify-end opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                            {@render actions(row)}
                        </div>
                    </div>
                {/each}
            {/each}
        </div>

        {#if pageCount > 1}
            <nav class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm" aria-label="Invoice pages">
                <span class="text-xs tabular-nums text-[var(--stor-muted-text)]">Page {currentPage} of {pageCount} · {matchCount} matching</span>
                <div class="flex items-center gap-2">
                    <Button variant="secondary" size="sm" disabled={currentPage <= 1} onclick={() => (page = Math.max(1, currentPage - 1))}>Previous</Button>
                    <Button variant="secondary" size="sm" disabled={currentPage >= pageCount} onclick={() => (page = Math.min(pageCount, currentPage + 1))}>Next</Button>
                </div>
            </nav>
        {/if}
    {/if}
</div>

{#if selectionCount > 0}
    <InvoiceSelectionDock
        count={selectionCount}
        {allMatching}
        {pageFullySelected}
        pageRows={visibleRows.length}
        {matchCount}
        excludedCount={excludedIds.length}
        totals={summary.totals}
        totalsLoading={queryLoading}
        blocked={blockedCount}
        unpaid={unpaidCount}
        {markingPaid}
        {deleteLabel}
        {money}
        onSelectPage={selectPage}
        onSelectAll={selectAllMatching}
        onMarkPaid={markSelectedPaid}
        onDelete={() => onDelete(selectionPayload())}
        onClear={() => { selectMode = false; clearSelection(); }}
    />
{/if}
