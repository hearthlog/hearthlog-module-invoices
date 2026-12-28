<script lang="ts">
    import { MediaQuery } from 'svelte/reactivity';
    import IconClose from '~icons/mdi/close';
    import {
        Badge,
        Button,
        CommandConfirmDialog,
        CommandOnly,
        DataPlaceholder,
        Drawer,
        EmptyState,
        Notice,
        PageSheet,
        SearchField,
        SegmentedControl,
    } from '@hearthlog/sdk/ui';
    import InvoiceDetailCard from './InvoiceDetailCard.svelte';
    import InvoicePartyForm from './InvoicePartyForm.svelte';
    import type { InvoicePartyDraft } from './InvoicePartyForm.svelte';
    import { executeLocalCommand, queryDatabase, type ExtendedAppEvent } from '@hearthlog/sdk/data';
    import { activeParties, resolveDirectoryParty, type InvoicePartySource } from '../../invoices/document.js';
    import { normalizeIco, normalizePartyName } from '../../invoices/duplicates.js';
    import { formatInvoiceAmount, formatInvoiceDate } from '../../invoices/format.js';
    import { navigateInvoices } from '../../invoices/url.js';
    import { notify, refreshPageData } from '@hearthlog/sdk/runtime';
    import type { Invoice, ReceivedInvoice } from '../../data/invoices.js';

    let {
        parties = [],
        revision = 0,
        loading = false,
        createRequested = 0,
        onCreateParty,
        onUpdateParty,
    }: {
        parties?: InvoicePartySource[];
        revision?: number;
        loading?: boolean;
        createRequested?: number;
        onCreateParty: (draft: InvoicePartyDraft) => Promise<{ id: string; name: string } | null>;
        onUpdateParty: (draft: InvoicePartyDraft) => Promise<{ id: string; name: string } | null>;
    } = $props();

    const wide = new MediaQuery('min-width: 1160px');

    let search = $state('');
    type PartyScope = 'all' | 'customer' | 'supplier' | 'unused';
    let scope = $state<PartyScope>('all');
    let editor = $state<{ mode: 'create' } | { mode: 'edit'; party: InvoicePartySource } | null>(null);
    let selectedId = $state<string | null>(null);
    let removal = $state<InvoicePartySource | null>(null);
    let merge = $state<{ members: InvoicePartySource[]; survivorId: string } | null>(null);
    let savingMerge = $state(false);
    let handledCreateRequest = 0;

    $effect(() => {
        if (createRequested === handledCreateRequest) return;
        const requested = createRequested > handledCreateRequest;
        handledCreateRequest = createRequested;
        if (requested) editor = { mode: 'create' };
    });

    let invoices = $state<Invoice[]>([]);
    let receivedInvoices = $state<ReceivedInvoice[]>([]);
    let usageLoading = $state(true);

    $effect(() => {
        void revision;
        let cancelled = false;
        usageLoading = true;
        queryDatabase(async (repositories) => ({
            issued: await repositories.invoices.getInvoices(),
            received: await repositories.invoices.getReceivedInvoices(),
        }))
            .then((result) => {
                if (cancelled) return;
                invoices = result.issued;
                receivedInvoices = result.received;
            })
            .catch(() => undefined)
            .finally(() => {
                if (!cancelled) usageLoading = false;
            });
        return () => {
            cancelled = true;
        };
    });

    const active = $derived(activeParties(parties));
    const selected = $derived(active.find((party) => party.id === selectedId) ?? null);

    const usage = $derived.by(() => {
        const counts = new Map<string, { supplier: number; customer: number }>();
        const bump = (id: string | null | undefined, side: 'supplier' | 'customer'): void => {
            const survivor = resolveDirectoryParty(parties, id)?.id;
            if (!survivor) return;
            const entry = counts.get(survivor) ?? { supplier: 0, customer: 0 };
            entry[side] += 1;
            counts.set(survivor, entry);
        };
        for (const invoice of invoices) {
            bump(invoice.supplier_id, 'supplier');
            bump(invoice.customer_id, 'customer');
        }
        for (const invoice of receivedInvoices) bump(invoice.supplier_id, 'supplier');
        return counts;
    });

    const duplicateGroups = $derived.by(() => {
        const parent = new Map<string, string>();
        const find = (id: string): string => {
            let root = id;
            while (parent.get(root) && parent.get(root) !== root) root = parent.get(root)!;
            return root;
        };
        const union = (left: string, right: string): void => {
            const rootLeft = find(left);
            const rootRight = find(right);
            if (rootLeft !== rootRight) parent.set(rootRight, rootLeft);
        };
        const byKey = new Map<string, string>();
        for (const party of active) {
            parent.set(party.id, parent.get(party.id) ?? party.id);
            const keys = [
                normalizeIco(party.ico) ? `ico:${normalizeIco(party.ico)}` : '',
                normalizePartyName(party.name) ? `name:${normalizePartyName(party.name)}` : '',
            ].filter(Boolean);
            for (const key of keys) {
                const first = byKey.get(key);
                if (first) union(first, party.id);
                else byKey.set(key, party.id);
            }
        }
        const groups = new Map<string, InvoicePartySource[]>();
        for (const party of active) {
            const root = find(party.id);
            const members = groups.get(root) ?? [];
            members.push(party);
            groups.set(root, members);
        }
        return [...groups.values()].filter((members) => members.length > 1);
    });

    const filtered = $derived.by(() => {
        const needle = search.trim().toLocaleLowerCase('cs-CZ');
        if (!needle) return active;
        return active.filter((party) =>
            [party.name, party.ico, party.city, party.dic]
                .filter(Boolean)
                .some((value) => String(value).toLocaleLowerCase('cs-CZ').includes(needle)),
        );
    });

    function usageCount(party: InvoicePartySource): number {
        const entry = usage.get(party.id);
        return entry ? entry.supplier + entry.customer : 0;
    }

    const SCOPES: Array<{ id: PartyScope; label: string; test: (party: InvoicePartySource) => boolean }> = [
        { id: 'all', label: 'All', test: () => true },
        { id: 'customer', label: 'Customers', test: (party) => (usage.get(party.id)?.customer ?? 0) > 0 },
        { id: 'supplier', label: 'Suppliers', test: (party) => (usage.get(party.id)?.supplier ?? 0) > 0 },
        { id: 'unused', label: 'Unused', test: (party) => usageCount(party) === 0 },
    ];

    const scopeOptions = $derived(
        SCOPES.map((entry) => ({
            value: entry.id,
            label: entry.label,
            count: filtered.filter(entry.test).length,
        })),
    );

    const rows = $derived.by(() => {
        const test = SCOPES.find((entry) => entry.id === scope)?.test ?? (() => true);
        return filtered.filter(test).sort((left, right) => left.name.localeCompare(right.name, 'cs-CZ'));
    });

    const duplicateIds = $derived(new Set(duplicateGroups.flat().map((party) => party.id)));

    /** Inline invoice history for the selected party (latest 10 across issued & received). */
    const selectedHistory = $derived.by(() => {
        const party = selected;
        if (!party) return [];
        const list: Array<{ id: string; tab: 'issued' | 'received'; number: string; date: string; amount: number; role: string }> = [];
        for (const inv of invoices) {
            const cust = resolveDirectoryParty(parties, inv.customer_id)?.id;
            const supp = resolveDirectoryParty(parties, inv.supplier_id)?.id;
            if (cust === party.id || supp === party.id) {
                list.push({
                    id: inv.id,
                    tab: 'issued',
                    number: inv.invoice_number,
                    date: inv.issue_date,
                    amount: inv.amount,
                    role: cust === party.id ? 'Customer' : 'Supplier',
                });
            }
        }
        for (const inv of receivedInvoices) {
            const supp = resolveDirectoryParty(parties, inv.supplier_id)?.id;
            if (supp === party.id) {
                list.push({
                    id: inv.id,
                    tab: 'received',
                    number: inv.invoice_number || inv.file_name || 'Received',
                    date: inv.issue_date,
                    amount: inv.amount,
                    role: 'Supplier (received)',
                });
            }
        }
        return list.sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 10);
    });

    function initials(name: string): string {
        return name
            .replace(/[,.]/g, ' ')
            .split(/\s+/)
            .filter((word) => word && !/^(s|r|o|a|a\.s|spol|ltd|gmbh)$/i.test(word))
            .slice(0, 2)
            .map((word) => word[0]!.toLocaleUpperCase('cs-CZ'))
            .join('');
    }

    function usageLabel(party: InvoicePartySource): string {
        const entry = usage.get(party.id);
        if (!entry) return 'Unused';
        const parts: string[] = [];
        if (entry.customer) parts.push(`${entry.customer}× customer`);
        if (entry.supplier) parts.push(`${entry.supplier}× supplier`);
        return parts.join(' · ');
    }

    async function saveCreated(draft: InvoicePartyDraft) {
        const saved = await onCreateParty(draft);
        if (!saved) return null;
        editor = null;
        selectedId = saved.id;
        return saved;
    }

    async function saveEdited(draft: InvoicePartyDraft) {
        const saved = await onUpdateParty(draft);
        if (!saved) return null;
        editor = null;
        return saved;
    }

    async function removeParty(): Promise<void> {
        const target = removal;
        removal = null;
        if (!target) return;
        try {
            await executeLocalCommand({
                id: crypto.randomUUID(),
                type: 'INVOICEPARTY_REMOVED',
                timestamp: Date.now(),
                payload: { id: target.id },
            });
            if (selectedId === target.id) selectedId = null;
            await refreshPageData('app:invoices');
            notify.success('Party removed');
        } catch {
            notify.error('The party could not be removed.');
        }
    }

    async function mergeGroup(): Promise<void> {
        const target = merge;
        if (!target || savingMerge) return;
        savingMerge = true;
        try {
            const losers = target.members.filter((party) => party.id !== target.survivorId);
            const events = losers.map(
                (party): ExtendedAppEvent => ({
                    id: crypto.randomUUID(),
                    type: 'INVOICEPARTY_UPDATED',
                    timestamp: Date.now(),
                    payload: { id: party.id, merged_into: target.survivorId },
                }),
            );
            await executeLocalCommand(events);
            await refreshPageData('app:invoices');
            merge = null;
            notify.success(losers.length === 1 ? 'Duplicate party merged' : `${losers.length} duplicate parties merged`);
        } catch {
            notify.error('The parties could not be merged.');
        } finally {
            savingMerge = false;
        }
    }

    const showBeside = $derived(wide.current && selected !== null && editor === null);
    const showDrawer = $derived(!wide.current && selected !== null && editor === null);
</script>

{#snippet partyInspectorBody(party: InvoicePartySource)}
    <div class="space-y-5">
        <section class="grid gap-3 sm:grid-cols-2" aria-label="Party details">
            <InvoiceDetailCard label="Address" details={[party.street, party.city].filter(Boolean)} emptyText="Not set" />
            <InvoiceDetailCard label="Company ID (IČO)" title={party.ico} emptyText="Not set" />
            <InvoiceDetailCard label="VAT ID (DIČ)" title={party.dic ?? ''} emptyText="Not set" />
            <InvoiceDetailCard label="Bank account" title={party.bank_account ?? ''} emptyText="Not set" />
            {#if party.registration}
                <div class="sm:col-span-2">
                    <InvoiceDetailCard label="Registration footer" details={[party.registration]} />
                </div>
            {/if}
        </section>

        <section aria-label="Recent invoices for this party">
            <h3 class="stor-section-title mb-2">Invoice history</h3>
            {#if selectedHistory.length === 0}
                <p class="text-sm text-[var(--stor-muted-text)]">Not referenced on any invoice yet.</p>
            {:else}
                <ul class="divide-y divide-[color-mix(in_srgb,var(--stor-border)_65%,transparent)]">
                    {#each selectedHistory as item (item.tab + ':' + item.id)}
                        <li>
                            <button
                                type="button"
                                class="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2.5 text-left text-sm transition hover:bg-[var(--stor-surface-hover)]"
                                onclick={() => navigateInvoices({ tab: item.tab, invoice: item.id, view: 'details' }, 'push')}
                            >
                                <span class="min-w-0">
                                    <span class="block truncate font-medium text-[var(--stor-ink)]">{item.number}</span>
                                    <span class="block text-xs text-[var(--stor-muted-text)]">{item.role} · {formatInvoiceDate(item.date)}</span>
                                </span>
                                <span class="shrink-0 font-semibold tabular-nums text-[var(--stor-ink)]">
                                    {formatInvoiceAmount(item.amount)}
                                </span>
                            </button>
                        </li>
                    {/each}
                </ul>
            {/if}
        </section>
    </div>
{/snippet}

{#snippet partyInspectorFooter(party: InvoicePartySource)}
    <CommandOnly>
        <Button variant="ghost" size="sm" onclick={() => (removal = party)}>Remove</Button>
        <Button size="sm" data-panel-row={party.id} onclick={() => (editor = { mode: 'edit', party })}>Edit party</Button>
    </CommandOnly>
{/snippet}

<PageSheet label="Party directory" fullHeight underAction>
    {#if loading || usageLoading}
        <div class="p-5"><DataPlaceholder rows={6} label="Loading parties" /></div>
    {:else}
        <div class="stor-inv-split">
            <div class="stor-inv-main">
                <div class="stor-inv-bar shrink-0">
                    <SearchField
                        compact
                        shortcut="/"
                        class="min-w-[11rem] flex-1 sm:max-w-[18rem]"
                        placeholder="Search name, IČO, city…"
                        ariaLabel="Search parties"
                        bind:value={search}
                    />
                    <div class="mobile-scroll min-w-0 max-w-full overflow-x-auto max-sm:order-3 max-sm:w-full">
                        <SegmentedControl
                            label="Show parties used as"
                            size="sm"
                            options={scopeOptions}
                            value={scope}
                            onChange={(value) => (scope = value)}
                        />
                    </div>
                    <span class="ml-auto hidden text-xs tabular-nums text-[var(--stor-muted-text)] md:inline" role="status">
                        {rows.length} of {active.length}
                    </span>
                </div>

                <div class="stor-inv-scroll pb-24 lg:pb-6">
                    {#if duplicateGroups.length > 0}
                        <div class="space-y-2 px-4 pt-3">
                            {#each duplicateGroups as group (group[0]?.id)}
                                <Notice tone="warning" title={`${group.length} records look like one company`}>
                                    {group.map((member) => member.name).join(' · ')}{#if group[0]?.ico} · IČO {group[0].ico}{/if}
                                    {#snippet action()}
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            onclick={() =>
                                                (merge = {
                                                    members: group,
                                                    survivorId: [...group].sort((a, b) => usageCount(b) - usageCount(a))[0]!.id,
                                                })}
                                        >
                                            Review & merge
                                        </Button>
                                    {/snippet}
                                </Notice>
                            {/each}
                        </div>
                    {/if}

                    {#if merge}
                        <section class="mx-4 mt-3 rounded-xl bg-[var(--stor-surface-muted)] p-4" aria-label="Merge parties">
                            <h2 class="text-sm font-semibold text-[var(--stor-ink)]">Merge duplicate parties</h2>
                            <p class="mt-0.5 text-xs text-[var(--stor-muted-text)]">
                                Choose the record to keep. Others become aliases so existing invoices still resolve.
                            </p>
                            <div class="mt-3 space-y-2">
                                {#each merge.members as member (member.id)}
                                    <label class="flex cursor-pointer items-start gap-2.5 rounded-xl bg-[var(--stor-surface)] p-3 text-sm">
                                        <input
                                            type="radio"
                                            name="merge-survivor"
                                            class="mt-1"
                                            checked={merge.survivorId === member.id}
                                            onchange={() => (merge = merge ? { ...merge, survivorId: member.id } : null)}
                                        />
                                        <span class="min-w-0">
                                            <span class="block font-semibold text-[var(--stor-ink)]">{member.name}{#if member.ico} · IČO {member.ico}{/if}</span>
                                            <span class="block text-xs text-[var(--stor-muted-text)]">
                                                {[member.street, member.city].filter(Boolean).join(', ')} · {usageLabel(member)}
                                            </span>
                                        </span>
                                    </label>
                                {/each}
                            </div>
                            <div class="mt-3 flex justify-end gap-2">
                                <Button variant="ghost" size="sm" onclick={() => (merge = null)}>Cancel</Button>
                                <Button size="sm" disabled={savingMerge} onclick={() => void mergeGroup()}>
                                    {savingMerge ? 'Merging…' : 'Merge duplicates'}
                                </Button>
                            </div>
                        </section>
                    {/if}

                    {#if rows.length === 0}
                        <div class="p-6">
                            <EmptyState
                                title={active.length === 0 ? 'No parties yet' : 'No matching parties'}
                                description={active.length === 0
                                    ? 'Add the companies you bill or buy from; one record serves both sides of an invoice.'
                                    : 'Adjust the search or scope filter to find a company.'}
                                surface={false}
                            >
                                {#if active.length === 0}
                                    <CommandOnly>
                                        <Button onclick={() => (editor = { mode: 'create' })}>Add party</Button>
                                    </CommandOnly>
                                {/if}
                            </EmptyState>
                        </div>
                    {:else}
                        <div role="list" aria-label="Parties">
                            {#each rows as party (party.id)}
                                {@const entry = usage.get(party.id)}
                                <div
                                    role="listitem"
                                    data-panel-origin={party.id}
                                    class="group flex min-h-16 items-center gap-3 px-4 py-2.5 shadow-[inset_0_-1px_0_color-mix(in_srgb,var(--stor-border)_55%,transparent)] transition hover:bg-[var(--stor-surface-hover)] {selectedId === party.id ? 'bg-[var(--stor-accent-soft)]' : ''}"
                                >
                                    <button
                                        type="button"
                                        data-party-open={party.id}
                                        aria-current={selectedId === party.id ? 'true' : undefined}
                                        aria-label={`View party ${party.name}`}
                                        onclick={() => (selectedId = party.id)}
                                        class="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stor-focus)] rounded-lg"
                                    >
                                        <span class="stor-monogram" aria-hidden="true">{initials(party.name) || '·'}</span>
                                        <span class="min-w-0 flex-1">
                                            <span class="flex flex-wrap items-center gap-2">
                                                <span class="truncate text-sm font-semibold text-[var(--stor-ink)]">{party.name}</span>
                                                {#if duplicateIds.has(party.id)}
                                                    <Badge variant="warning">Duplicate?</Badge>
                                                {/if}
                                            </span>
                                            <span class="block truncate text-xs text-[var(--stor-muted-text)]">
                                                {[
                                                    party.ico ? `IČO ${party.ico}` : '',
                                                    party.dic ? `DIČ ${party.dic}` : '',
                                                    party.city || '',
                                                ].filter(Boolean).join(' · ') || 'No company details'}
                                            </span>
                                        </span>
                                    </button>

                                    <div class="hidden shrink-0 items-center gap-4 text-right text-xs tabular-nums text-[var(--stor-muted-text)] sm:flex">
                                        {#if entry?.customer}<span>{entry.customer}× cust</span>{/if}
                                        {#if entry?.supplier}<span>{entry.supplier}× supp</span>{/if}
                                        {#if !entry}<span class="opacity-60">Unused</span>{/if}
                                    </div>

                                    <CommandOnly>
                                        <div class="hidden shrink-0 gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 md:flex">
                                            <Button variant="ghost" size="sm" onclick={() => (editor = { mode: 'edit', party })}>Edit</Button>
                                        </div>
                                    </CommandOnly>
                                </div>
                            {/each}
                        </div>
                    {/if}
                </div>
            </div>

            {#if showBeside && selected}
                <aside class="stor-inv-aside" aria-label={`Party ${selected.name}`}>
                    <header class="flex items-start justify-between gap-3 px-5 py-4 shadow-[inset_0_-1px_0_color-mix(in_srgb,var(--stor-border)_70%,transparent)]">
                        <div class="min-w-0">
                            <h2 class="truncate text-base font-semibold text-[var(--stor-ink)]">{selected.name}</h2>
                            <p class="truncate text-xs text-[var(--stor-muted-text)]">{usageLabel(selected)}</p>
                        </div>
                        <Button variant="ghost" size="icon" aria-label="Close party details" onclick={() => (selectedId = null)}>
                            <IconClose class="h-4 w-4" />
                        </Button>
                    </header>
                    <div class="stor-inv-scroll px-5 py-4">
                        {@render partyInspectorBody(selected)}
                    </div>
                    <footer class="flex flex-wrap items-center justify-end gap-2 px-5 py-3 shadow-[inset_0_1px_0_color-mix(in_srgb,var(--stor-border)_70%,transparent)]">
                        {@render partyInspectorFooter(selected)}
                    </footer>
                </aside>
            {/if}
        </div>
    {/if}
</PageSheet>

<Drawer
    show={showDrawer}
    title={selected?.name ?? 'Party'}
    description={selected ? usageLabel(selected) : ''}
    onClose={() => (selectedId = null)}
>
    {#if selected}
        {@render partyInspectorBody(selected)}
    {/if}
    {#snippet footer()}
        {#if selected}
            {@render partyInspectorFooter(selected)}
        {/if}
    {/snippet}
</Drawer>

<InvoicePartyForm
    variant="drawer"
    show={editor !== null}
    initial={editor?.mode === 'edit' ? editor.party : undefined}
    title={editor?.mode === 'edit' ? 'Edit party' : 'New party'}
    description={editor?.mode === 'edit'
        ? 'Update the directory record; issued documents keep their saved details.'
        : 'Add a company to the directory; one record serves both invoice slots.'}
    onSave={editor?.mode === 'edit' ? saveEdited : saveCreated}
    onSaved={() => (editor = null)}
    onCancel={() => (editor = null)}
/>

<CommandConfirmDialog
    show={removal !== null}
    title="Remove party?"
    message={removal
        ? `${removal.name} is referenced by ${usageCount(removal)} invoice${usageCount(removal) === 1 ? '' : 's'}; their document snapshots keep the details, so issued invoices stay readable.`
        : ''}
    confirmLabel="Remove party"
    onConfirm={() => void removeParty()}
    onCancel={() => (removal = null)}
/>
