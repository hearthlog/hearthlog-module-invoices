<script lang="ts">
    import IconPlus from "~icons/mdi/plus";
    import IconUpload from "~icons/mdi/upload-outline";
    import {
        Button,
        CommandConfirmDialog,
        CommandOnly,
        Drawer,
        MobilePageAction,
        PageDataStatus,
        PageHeader,
        PageSheet,
        SegmentedControl,
    } from "@hearthlog/sdk/ui";
    import {
        appClock,
        notify,
        providePageResource,
        refreshPageData as invalidate,
        runCommandAction as runWorkspaceCommandAction,
    } from "@hearthlog/sdk/runtime";
    import { executeLocalCommand, queryDatabase, type ExtendedAppEvent } from "@hearthlog/sdk/data";
    import { browser } from '$app/env';
    import { goto } from "$app/navigation";
    import { page } from "$app/state";
    import { MediaQuery } from 'svelte/reactivity';
    import type { Invoice } from "../data/invoices.js";
    import InvoiceDrawer, { type InvoiceDraft } from "../components/invoices/InvoiceDrawer.svelte";
    import InvoiceActionsMenu from "../components/invoices/InvoiceActionsMenu.svelte";
    import InvoiceDetailPanel from "../components/invoices/InvoiceDetailPanel.svelte";
    import InvoiceListPanel from "../components/invoices/InvoiceListPanel.svelte";
    import InvoiceOverview from "../components/invoices/InvoiceOverview.svelte";
    import ReceivedGlance from "../components/invoices/ReceivedGlance.svelte";
    import InvoicePdfViewer from "../components/invoices/InvoicePdfViewer.svelte";
    import ReceivedInvoices from "../components/invoices/ReceivedInvoices.svelte";
    import InvoiceParties from "../components/invoices/InvoiceParties.svelte";
    import InvoiceAnalytics from "../components/invoices/InvoiceAnalytics.svelte";
    import {
        activeParties,
        invoiceDueDate,
        resolveDirectoryParty,
        resolveInvoiceParty,
        type InvoicePartySource,
    } from "../invoices/document.js";
    import { isInvoiceOverdue, invoiceToday } from "../invoices/filters.js";
    import { emptyInvoiceFilters, type InvoiceListRow, type InvoiceSelection } from "../invoices/list-contracts.js";
    import type { InvoicePartyDraft } from '../components/invoices/InvoicePartyForm.svelte';
    import { invoiceRouteState, navigateInvoices } from '../invoices/url.js';
    import { queueInvoicePdfDeletion } from '../api/invoice-pdf-cache.js';
    import {
        discardQueuedIssuedFile,
        queueIssuedIsdoc,
        queueIssuedPdf,
        runIssuedFileUploads,
        validateIssuedPdf,
    } from '../invoices/issued-file-store.js';
    import {
        duplicatePromptMessage,
        findDuplicates,
        findPartyMatch,
        issuedDuplicateCandidate,
        normalizeInvoiceNumber,
        partyIdentityFromSnapshot,
        partyMatchMessage,
        type DuplicateInvoice,
        type DuplicateTarget,
    } from '../invoices/duplicates.js';

    let { data: routeData } = $props();
    const resource = $derived(routeData.pageResource);
    const data = $derived(resource.data);
    providePageResource(() => resource);

    function runCommandAction(action: () => void): boolean {
        return !resource.loading && runWorkspaceCommandAction(action);
    }

    const invoiceTab = $derived(invoiceRouteState().tab);
    const today = $derived(invoiceToday(appClock.now()));
    const phone = new MediaQuery('max-width: 767px');

    let issuedListRef = $state<ReturnType<typeof InvoiceListPanel>>();
    let receivedRef = $state<ReturnType<typeof ReceivedInvoices>>();
    let uploadRequested = $state(0);
    let partyCreateRequested = $state(0);

    let parties = $derived<InvoicePartySource[]>(data.parties || []);
    const activeDirectory = $derived(activeParties(parties));

    let duplicatePrompt = $state<{
        matches: DuplicateInvoice[];
        resolve: (proceed: boolean) => void;
    } | null>(null);

    function promptDuplicate(matches: DuplicateInvoice[]): Promise<boolean> {
        return new Promise((resolve) => {
            duplicatePrompt = { matches, resolve };
        });
    }

    function resolveDuplicate(proceed: boolean): void {
        const prompt = duplicatePrompt;
        duplicatePrompt = null;
        prompt?.resolve(proceed);
    }

    let partyMatchPrompt = $state<{
        match: InvoicePartySource;
        resolve: (choice: "existing" | "create" | "cancel") => void;
    } | null>(null);

    function promptPartyMatch(match: InvoicePartySource): Promise<"existing" | "create" | "cancel"> {
        return new Promise((resolve) => {
            partyMatchPrompt = { match, resolve };
        });
    }

    function resolvePartyMatch(choice: "existing" | "create" | "cancel"): void {
        const prompt = partyMatchPrompt;
        partyMatchPrompt = null;
        prompt?.resolve(choice);
    }

    async function findIssuedDuplicates(target: DuplicateTarget): Promise<DuplicateInvoice[]> {
        const number = normalizeInvoiceNumber(target.invoiceNumber);
        if (!number) return [];
        const rows = await queryDatabase((repositories) => repositories.invoices.findInvoicesByNumber(number));
        return findDuplicates(
            { ...target, invoiceNumber: number },
            rows.map((row) => issuedDuplicateCandidate(row, parties)),
        );
    }

    const selectedInvoiceId = $derived(invoiceRouteState().invoice);
    const invoiceView = $derived(invoiceRouteState().view);

    const invoiceCache = new Map<string, Invoice>();
    let selectedInvoice = $state<Invoice | null>(null);

    async function loadInvoice(id: string, options: { refresh?: boolean } = {}): Promise<Invoice | null> {
        const cached = invoiceCache.get(id);
        if (cached && !options.refresh) return cached;
        const invoice = await queryDatabase((repositories) => repositories.invoices.getInvoice(id));
        if (invoice) invoiceCache.set(invoice.id, invoice);
        return invoice ?? cached ?? null;
    }

    $effect(() => {
        const id = selectedInvoiceId;
        void resource.revision;
        if (!id || invoiceTab !== 'issued') {
            selectedInvoice = null;
            return;
        }
        selectedInvoice = invoiceCache.get(id) ?? null;
        let cancelled = false;
        loadInvoice(id, { refresh: true })
            .then((invoice) => {
                if (cancelled || !invoice) return;
                if (invoiceRouteState().invoice === invoice.id) selectedInvoice = invoice;
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    });

    function selectInvoice(
        row: InvoiceListRow,
        options: { view?: "details" | "pdf"; history?: "push" | "replace" } = {},
    ): void {
        const history = options.history ?? (selectedInvoiceId === null ? "push" : "replace");
        navigateInvoices({ invoice: row.id, view: options.view ?? "details" }, history);
    }

    function showInvoicePdf(row: InvoiceListRow): void {
        selectInvoice(row, { view: "pdf" });
    }

    function selectInvoiceView(view: "details" | "pdf"): void {
        if (!selectedInvoiceId) return;
        navigateInvoices({ view });
    }

    function clearInvoiceSelection(): void {
        navigateInvoices({ invoice: null, view: "details" });
    }

    let isAddingInvoice = $state(false);
    let isImportingInvoice = $state(false);
    let handledNewInvoiceUrl = $state("");
    let editingInvoice = $state<Invoice | null>(null);
    let cloningInvoice = $state<Invoice | null>(null);

    // A new invoice has its row from the start, at the top of its month, and the side panel grows from it. Phones have a sheet.
    const desktop = new MediaQuery("min-width: 1024px");
    let newInvoiceId = $state("");
    let invoiceDraft = $state.raw<InvoiceDraft | null>(null);
    const adding = $derived(isAddingInvoice || isImportingInvoice || cloningInvoice !== null);
    /** Set while a saved invoice's own row is still being read, so its place does not close up. */
    let landing = $state(false);
    /** The last whole issue date: the field is empty or in year 2 for a moment while a date is typed. */
    let typedIssued = "";
    const draftRow = $derived.by<InvoiceListRow | null>(() => {
        if (!desktop.current || !(adding || landing)) return null;
        const items = invoiceDraft?.items ?? [];
        const cents = (vat: boolean) => Math.round(items.reduce((sum, item) =>
            sum + (Number(item.quantity) || 0) * (Number(item.unitPrice) || 0) * (vat ? 1 + (Number(item.vatRate) || 0) / 100 : 1), 0) * 100) / 100;
        if (!invoiceDraft) typedIssued = today;
        else if (invoiceDraft.issueDate >= "1900") typedIssued = invoiceDraft.issueDate;
        const issued = typedIssued;
        return {
            id: newInvoiceId,
            invoiceNumber: invoiceDraft?.invoiceNumber ?? "",
            party: parties.find((party) => party.id === invoiceDraft?.customerId)?.name ?? "",
            issued,
            due: invoiceDraft ? invoiceDueDate(issued, Number(invoiceDraft.paymentTermDays)) : "",
            taxPoint: invoiceDraft?.taxPointDate ?? "",
            beforeVat: cents(false),
            afterVat: cents(true),
            currency: "CZK",
            status: isImportingInvoice ? "sent" : "draft",
            documentState: invoiceDraft?.documentState ?? "draft",
            storageStatus: null,
            expenseType: "",
            paidAt: "",
        };
    });

    function beginDraft(): void {
        landing = false;
        invoiceDraft = null;
        newInvoiceId = crypto.randomUUID();
    }

    let showConfirmDialog = $state(false);
    let confirmTitle = $state('Delete invoice?');
    let confirmMessage = $state("");
    let confirmAction = $state<(() => Promise<void>) | null>(null);

    async function saveInvoice(draft: InvoiceDraft) {
        const snapshotCustomer = partyIdentityFromSnapshot(draft.customerSnapshot);
        const directoryCustomer = draft.customerId
            ? parties.find((party) => party.id === draft.customerId)
            : undefined;
        const duplicateMatches = await findIssuedDuplicates({
            id: editingInvoice?.id ?? null,
            invoiceNumber: draft.invoiceNumber,
            partyName: snapshotCustomer.name || directoryCustomer?.name,
            partyIco: snapshotCustomer.ico || directoryCustomer?.ico,
        });

        if (duplicateMatches.length && !(await promptDuplicate(duplicateMatches))) return;

        const amount = draft.items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
        const invoiceId = editingInvoice?.id ?? newInvoiceId;
        const dueDate = invoiceDueDate(draft.issueDate, draft.paymentTermDays);
        const documentFields = {
            document_state: draft.documentState,
            document_uuid: editingInvoice?.document_uuid || invoiceId,
            vat_applicable: draft.vatApplicable ? draft.vatApplicable === "true" : null,
            electronic_agreement_reference: editingInvoice?.electronic_agreement_reference ?? "",
            supplier_snapshot: draft.supplierSnapshot ?? "",
            customer_snapshot: draft.customerSnapshot ?? "",
            payment_snapshot: "",
        };
        try {
            if (editingInvoice) {
                await executeLocalCommand({
                    id: crypto.randomUUID(),
                    type: "INVOICE_UPDATED",
                    timestamp: Date.now(),
                    payload: {
                        id: editingInvoice.id,
                        ...documentFields,
                        invoice_number: draft.invoiceNumber,
                        amount,
                        supplier_id: draft.supplierId,
                        customer_id: draft.customerId,
                        description: draft.description,
                        issue_date: new Date(`${draft.issueDate}T12:00:00`).toISOString(),
                        due_date: new Date(`${dueDate}T12:00:00`).toISOString(),
                        tax_point_date: new Date(`${draft.taxPointDate}T12:00:00`).toISOString(),
                        items: JSON.stringify(draft.items),
                    },
                });
                await invalidate("app:invoices");
                editingInvoice = null;
                notify.success("Invoice updated");
                return;
            }

            const wasClone = cloningInvoice !== null;
            const attachment = draft.import ?? null;
            const queuedScopes: Array<Awaited<ReturnType<typeof queueIssuedPdf>>> = [];
            const importFields = attachment
                ? {
                      file_id: crypto.randomUUID(),
                      file_name: attachment.file.name,
                      size_bytes: attachment.file.size,
                      storage_status: "queued",
                      isdoc_file_id: attachment.isdocXml ? crypto.randomUUID() : "",
                      isdoc_file_name: attachment.isdocXml ? attachment.isdocName || "invoice.isdoc" : "",
                      isdoc_size_bytes: attachment.isdocXml ? new TextEncoder().encode(attachment.isdocXml).byteLength : 0,
                      isdoc_storage_status: attachment.isdocXml ? "queued" : "",
                      extraction_source: attachment.source,
                      extraction_metadata: attachment.metadata,
                  }
                : {};
            try {
                if (attachment) {
                    await validateIssuedPdf(attachment.file);
                    queuedScopes.push(await queueIssuedPdf(invoiceId, String(importFields.file_id), attachment.file));
                    if (attachment.isdocXml) {
                        queuedScopes.push(await queueIssuedIsdoc(
                            invoiceId,
                            String(importFields.isdoc_file_id),
                            new File([attachment.isdocXml], String(importFields.isdoc_file_name), { type: "application/xml;charset=utf-8" }),
                        ));
                    }
                }
                await executeLocalCommand({
                    id: crypto.randomUUID(),
                    type: "INVOICE_ADDED",
                    timestamp: Date.now(),
                    payload: {
                        id: invoiceId,
                        ...documentFields,
                        ...importFields,
                        invoice_number: draft.invoiceNumber,
                        amount,
                        supplier_id: draft.supplierId,
                        customer_id: draft.customerId,
                        description: draft.description,
                        issue_date: new Date(`${draft.issueDate}T12:00:00`).toISOString(),
                        due_date: new Date(`${dueDate}T12:00:00`).toISOString(),
                        tax_point_date: new Date(`${draft.taxPointDate}T12:00:00`).toISOString(),
                        status: attachment ? "sent" : "draft",
                        items: JSON.stringify(draft.items),
                    },
                });

                landing = true;
                setTimeout(() => { landing = false; }, 2000);
                await invalidate("app:invoices");
                isAddingInvoice = false;
                isImportingInvoice = false;
                cloningInvoice = null;
                if (attachment) void runIssuedFileUploads();
                notify.success(attachment ? "Invoice imported" : wasClone ? "Invoice cloned" : "Invoice created");
            } catch (error) {
                newInvoiceId = crypto.randomUUID();
                for (const scope of queuedScopes) await discardQueuedIssuedFile(scope);
                throw error;
            }
        } catch (error) {
            console.error("Failed to save invoice:", error);
            throw new Error(
                editingInvoice
                    ? "Could not update the invoice. Your values were kept."
                    : "Could not create the invoice. Your values were kept.",
                { cause: error },
            );
        }
    }

    function partyPayload(draft: InvoicePartyDraft) {
        return {
            name: draft.name,
            street: draft.street,
            city: draft.city,
            ico: draft.ico,
            dic: draft.dic ?? "",
            bank_account: draft.bank_account ?? "",
            registration: draft.registration ?? "",
            postal_address: draft.postal_address ?? "",
        };
    }

    async function createParty(draft: InvoicePartyDraft): Promise<{ id: string; name: string } | null> {
        const match = findPartyMatch(activeDirectory, { id: draft.id || null, name: draft.name, ico: draft.ico });
        if (match) {
            const choice = await promptPartyMatch(match);
            if (choice === "cancel") return null;
            if (choice === "existing") return { id: match.id, name: match.name };
        }
        const id = crypto.randomUUID();
        await executeLocalCommand({
            id: crypto.randomUUID(),
            type: "INVOICEPARTY_ADDED",
            timestamp: Date.now(),
            payload: { id, ...partyPayload(draft) },
        });
        await invalidate("app:invoices");
        notify.success("Party added");
        return { id, name: draft.name };
    }

    async function updateParty(draft: InvoicePartyDraft): Promise<{ id: string; name: string } | null> {
        if (!draft.id) return null;
        try {
            await executeLocalCommand({
                id: crypto.randomUUID(),
                type: "INVOICEPARTY_UPDATED",
                timestamp: Date.now(),
                payload: { id: draft.id, ...partyPayload(draft) },
            });
            await invalidate("app:invoices");
            notify.success("Party updated");
            return { id: draft.id, name: draft.name };
        } catch (error) {
            console.error("Failed to update party:", error);
            throw new Error("Could not update the party. Your values were kept.");
        }
    }

    function resolvePartyForIssue(invoice: Invoice, role: "supplier" | "customer"): InvoicePartySource | null {
        const id = role === "supplier" ? invoice.supplier_id : invoice.customer_id;
        try {
            return resolveInvoiceParty(invoice, parties, role) ?? null;
        } catch {
            return resolveDirectoryParty(parties, id) ?? null;
        }
    }

    async function handleUpdateStatus(invoice: Invoice, newStatus: string) {
        try {
            const issuing = newStatus !== "draft";
            const supplier = issuing ? resolvePartyForIssue(invoice, "supplier") : null;
            const customer = issuing ? resolvePartyForIssue(invoice, "customer") : null;
            await executeLocalCommand({
                id: crypto.randomUUID(),
                type: "INVOICE_UPDATED",
                timestamp: Date.now(),
                payload: {
                    id: invoice.id,
                    status: newStatus,
                    ...(issuing
                        ? {
                              document_state: "issued",
                              document_uuid: invoice.document_uuid || invoice.id,
                              ...(supplier ? { supplier_snapshot: JSON.stringify(supplier) } : {}),
                              ...(customer ? { customer_snapshot: JSON.stringify(customer) } : {}),
                          }
                        : {}),
                },
            });
            await invalidate("app:invoices");
            notify.success(`Invoice marked ${newStatus}`);
        } catch (error) {
            console.error("Failed to update invoice status:", error);
            notify.error("Could not update the invoice status");
        }
    }

    async function resolveSelectionIds(selection: InvoiceSelection): Promise<string[]> {
        return queryDatabase((repositories) =>
            repositories.invoices.querySelectionIds({
                direction: 'issued',
                today,
                scope: {
                    ids: selection.ids,
                    filters: selection.filters,
                    excludedIds: selection.excludedIds,
                },
            }),
        );
    }

    async function markInvoicesPaid(selection: InvoiceSelection): Promise<boolean> {
        try {
            const ids = await resolveSelectionIds(selection);
            if (!ids.length) return true;
            const invoices = await queryDatabase((repositories) => repositories.invoices.getInvoicesByIds(ids));
            const unpaid = invoices.filter((invoice) => invoice.status !== 'paid');
            if (!unpaid.length) return true;
            const events = unpaid.map((invoice) => {
                const supplier = resolvePartyForIssue(invoice, 'supplier');
                const customer = resolvePartyForIssue(invoice, 'customer');
                return {
                    id: crypto.randomUUID(),
                    type: 'INVOICE_UPDATED',
                    timestamp: Date.now(),
                    payload: {
                        id: invoice.id,
                        status: 'paid',
                        document_state: 'issued',
                        document_uuid: invoice.document_uuid || invoice.id,
                        ...(supplier ? { supplier_snapshot: JSON.stringify(supplier) } : {}),
                        ...(customer ? { customer_snapshot: JSON.stringify(customer) } : {}),
                    },
                };
            }) as ExtendedAppEvent[];
            await executeLocalCommand(events);
            await invalidate('app:invoices');
            notify.success(`${unpaid.length} invoice${unpaid.length === 1 ? '' : 's'} marked paid`);
            return true;
        } catch (error) {
            console.error('Failed to mark invoices paid:', error);
            notify.error('Could not mark the selected invoices paid');
            return false;
        }
    }

    function startEdit(invoice: Invoice) {
        isAddingInvoice = false;
        isImportingInvoice = false;
        cloningInvoice = null;
        editingInvoice = invoice;
    }

    function startClone(invoice: Invoice) {
        isAddingInvoice = false;
        isImportingInvoice = false;
        editingInvoice = null;
        beginDraft();
        cloningInvoice = invoice;
    }

    async function startEditRow(row: InvoiceListRow): Promise<void> {
        const invoice = await loadInvoice(row.id);
        if (invoice) startEdit(invoice);
    }

    async function startCloneRow(row: InvoiceListRow): Promise<void> {
        const invoice = await loadInvoice(row.id);
        if (invoice) startClone(invoice);
    }

    async function prepareRemoval(selection: InvoiceSelection) {
        const ids = await resolveSelectionIds(selection);
        if (!ids.length) return null;
        const invoices = await queryDatabase((repositories) => repositories.invoices.getInvoicesByIds(ids));
        const numbers = invoices.map((invoice) => invoice.invoice_number);
        const run = async () => {
            const events = ids.map((id) => ({
                id: crypto.randomUUID(),
                type: 'INVOICE_REMOVED',
                timestamp: Date.now(),
                payload: { id },
            })) as ExtendedAppEvent[];
            await executeLocalCommand(events);
            await invalidate("app:invoices");
            if (selectedInvoiceId && ids.includes(selectedInvoiceId)) clearInvoiceSelection();
            await Promise.allSettled(invoices.map((invoice, index) => {
                const event = events[index];
                return event ? queueInvoicePdfDeletion(invoice, event.id) : Promise.resolve();
            }));
            notify.success(ids.length === 1 ? 'Invoice removed' : `${ids.length} invoices removed`);
        };
        return { ids, numbers, run };
    }

    async function requestRemoveMany(selection: InvoiceSelection): Promise<void> {
        const removal = await prepareRemoval(selection);
        if (!removal) return;
        const { ids, numbers } = removal;
        confirmTitle = ids.length === 1 ? 'Delete invoice?' : `Delete ${ids.length} invoices?`;
        confirmMessage = ids.length === 1
            ? `Remove invoice "${numbers[0] ?? ''}"?`
            : `Remove these ${ids.length} invoices: ${numbers.slice(0, 10).join(', ')}${numbers.length > 10 ? ', …' : ''}?`;
        confirmAction = removal.run;
        showConfirmDialog = true;
    }

    async function removeConfirmed(selection: InvoiceSelection): Promise<void> {
        try {
            await (await prepareRemoval(selection))?.run();
        } catch (error) {
            console.error('Failed to remove invoices:', error);
            notify.error('Could not remove the selected invoices');
        }
    }

    function requestRemove(invoice: Invoice): void {
        void requestRemoveMany({
            ids: [invoice.id],
            filters: emptyInvoiceFilters(),
            excludedIds: [],
            rows: [],
            count: 1,
            pageRows: 1,
        });
    }

    function closeCommandUi(): void {
        isAddingInvoice = false;
        isImportingInvoice = false;
        editingInvoice = null;
        cloningInvoice = null;
        showConfirmDialog = false;
        confirmAction = null;
    }

    function closeInvoiceDrawer(): void {
        isAddingInvoice = false;
        isImportingInvoice = false;
        editingInvoice = null;
        cloningInvoice = null;
    }

    async function handleConfirm() {
        if (confirmAction) await confirmAction();
        showConfirmDialog = false;
        confirmAction = null;
    }

    function handleCancel() {
        showConfirmDialog = false;
        confirmAction = null;
    }

    $effect(() => {
        if (resource.loading || !browser) return;
        if (page.url.searchParams.get("newInvoice") !== "1") return;
        if (handledNewInvoiceUrl === page.url.href) return;
        if (!runCommandAction(startNewInvoice)) return;
        handledNewInvoiceUrl = page.url.href;
        const nextUrl = new URL(page.url);
        nextUrl.searchParams.delete("newInvoice");
        const query = nextUrl.searchParams.toString();
        void goto(`${nextUrl.pathname}${query ? `?${query}` : ""}${nextUrl.hash}`, {
            reset: false,
            replace: true,
        });
    });

    function startNewInvoice(): void {
        beginDraft();
        isImportingInvoice = false;
        isAddingInvoice = true;
    }

    function startImportInvoice(): void {
        beginDraft();
        isAddingInvoice = false;
        isImportingInvoice = true;
    }

    function handleWindowKeydown(event: KeyboardEvent): void {
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
        if (isAddingInvoice || isImportingInvoice || editingInvoice || cloningInvoice || showConfirmDialog) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], [role='menu']")) return;
        if (event.key.toLowerCase() === 'n') {
            event.preventDefault();
            if (invoiceTab === 'issued') runCommandAction(startNewInvoice);
            else if (invoiceTab === 'received') runCommandAction(() => (uploadRequested += 1));
            else if (invoiceTab === 'parties') runCommandAction(() => (partyCreateRequested += 1));
        }
    }

    const invoiceFormOpen = $derived(isAddingInvoice || isImportingInvoice || !!editingInvoice || !!cloningInvoice);
    const showIssuedDrawer = $derived(invoiceTab === 'issued' && selectedInvoiceId !== null && !invoiceFormOpen);
</script>

<svelte:window onkeydown={handleWindowKeydown} />
<svelte:head><title>Invoices | stor</title></svelte:head>
<PageDataStatus {resource} />
<CommandOnly onUnavailable={closeCommandUi} />

<div class="stor-sheet-page stor-sheet-page-fill">
    <PageHeader title="Invoices" class="stor-module-header max-md:sr-only">
        {#if invoiceTab === 'issued'}
            <InvoiceOverview
                {today}
                revision={resource.revision}
                loading={resource.loading}
                onFilterOverdue={() => issuedListRef?.applyStatus('overdue')}
                onFilterOutstanding={() => issuedListRef?.applyStatus('outstanding')}
            />
        {:else if invoiceTab === 'received'}
            <ReceivedGlance
                {today}
                revision={resource.revision}
                loading={resource.loading}
                onFilterStatus={(status) => receivedRef?.applyStatus(status)}
                onTypeUntyped={() => receivedRef?.openTypeSheet()}
            />
        {/if}

        <CommandOnly>
            {#if invoiceTab === 'issued'}
                <Button class="hidden lg:inline-flex" variant="ghost" aria-label="Import invoice" onclick={startImportInvoice}>
                    <IconUpload class="h-4 w-4" /> Import
                </Button>
                <Button class="hidden lg:inline-flex" aria-label="New invoice" data-stor-new shortcut="N" onclick={startNewInvoice}>
                    <IconPlus class="h-4 w-4" /> New invoice
                </Button>
            {:else if invoiceTab === 'received'}
                <Button class="hidden lg:inline-flex" aria-label="Upload invoice" data-stor-new shortcut="N" onclick={() => (uploadRequested += 1)}>
                    <IconUpload class="h-4 w-4" /> Upload invoice
                </Button>
            {:else if invoiceTab === 'parties'}
                <Button class="hidden lg:inline-flex" aria-label="Add party" data-stor-new shortcut="N" onclick={() => (partyCreateRequested += 1)}>
                    <IconPlus class="h-4 w-4" /> Add party
                </Button>
            {/if}
        </CommandOnly>
    </PageHeader>

    <div class="flex min-h-0 flex-1 flex-col" class:hidden={invoiceTab !== 'issued'}>
        <PageSheet label="Issued invoices" fullHeight underAction>
            <div class="stor-inv-split">
                <div class="stor-inv-main">
                    <InvoiceListPanel
                        bind:this={issuedListRef}
                        {today}
                        revision={resource.revision}
                        loading={resource.loading}
                        selectedId={selectedInvoiceId}
                        draft={draftRow}
                        {adding}
                        onSelect={selectInvoice}
                        onEdit={(row) => void startEditRow(row)}
                        onClone={(row) => void startCloneRow(row)}
                        onRemove={(row) => void requestRemoveMany({ ids: [row.id], filters: emptyInvoiceFilters(), excludedIds: [], rows: [row], count: 1, pageRows: 1 })}
                        onViewPdf={showInvoicePdf}
                        onMarkPaid={markInvoicesPaid}
                        onDelete={(selection) => void removeConfirmed(selection)}
                        onCreate={startNewInvoice}
                        onImport={startImportInvoice}
                    />
                </div>
            </div>
        </PageSheet>
    </div>

    <!-- Received tab stays mounted so switching preserves scroll/filter state -->
    <div class="flex min-h-0 flex-1 flex-col" class:hidden={invoiceTab !== 'received'}>
        <ReceivedInvoices
            bind:this={receivedRef}
            {parties}
            {today}
            revision={resource.revision}
            loading={resource.loading}
            {uploadRequested}
        />
    </div>

    {#if invoiceTab === 'analytics'}
        <InvoiceAnalytics revision={resource.revision} loading={resource.loading} />
    {:else if invoiceTab === 'parties'}
        <InvoiceParties
            {parties}
            revision={resource.revision}
            loading={resource.loading}
            createRequested={partyCreateRequested}
            onCreateParty={createParty}
            onUpdateParty={updateParty}
        />
    {/if}
</div>

{#if invoiceTab === 'issued'}
    <MobilePageAction>
        <Button variant="secondary" class="!w-11 !px-0 max-md:hidden" aria-label="Import invoice" onclick={startImportInvoice}><IconUpload class="h-5 w-5" /></Button>
        <Button class="text-[15px]" aria-label="New invoice" onclick={startNewInvoice}><IconPlus class="h-5 w-5" /> <span class="stor-action-label">New invoice</span></Button>
    </MobilePageAction>
{:else if invoiceTab === 'received'}
    <MobilePageAction>
        <Button class="text-[15px]" aria-label="Upload invoice" onclick={() => (uploadRequested += 1)}><IconUpload class="h-5 w-5" /> <span class="stor-action-label">Upload invoice</span></Button>
    </MobilePageAction>
{:else if invoiceTab === 'parties'}
    <MobilePageAction>
        <Button class="text-[15px]" aria-label="Add party" onclick={() => (partyCreateRequested += 1)}><IconPlus class="h-5 w-5" /> <span class="stor-action-label">Add party</span></Button>
    </MobilePageAction>
{/if}

{#snippet invoiceFooter()}
    {@const invoice = selectedInvoice}
    {#if invoice}
        <CommandOnly>
            {#if invoice.status === 'draft'}
                <Button variant="secondary" size="sm" onclick={() => handleUpdateStatus(invoice, 'sent')}>Mark sent</Button>
            {/if}
            {#if invoice.status !== 'paid'}
                <Button variant="secondary" size="sm" class="max-md:hidden" onclick={() => handleUpdateStatus(invoice, 'paid')}>Mark paid</Button>
            {/if}
        </CommandOnly>
        <InvoiceActionsMenu
            label={`invoice ${invoice.invoice_number}`}
            items={[
                { label: 'View details', onSelect: () => selectInvoiceView('details') },
                { label: 'View PDF', onSelect: () => selectInvoiceView('pdf') },
                { label: 'Edit invoice', commandOnly: true, onSelect: () => startEdit(invoice) },
                { label: 'Clone invoice', commandOnly: true, onSelect: () => startClone(invoice) },
                { label: 'Delete', tone: 'danger', commandOnly: true, onSelect: () => requestRemove(invoice) },
            ]}
        />
        <CommandOnly>
            <Button size="sm" onclick={() => startEdit(invoice)}>Edit invoice</Button>
        </CommandOnly>
    {/if}
{/snippet}

{#snippet invoiceMenu(invoice: Invoice)}
    <InvoiceActionsMenu
        label={`invoice ${invoice.invoice_number}`}
        items={[
            { label: 'Edit invoice', commandOnly: true, onSelect: () => startEdit(invoice) },
            ...(invoice.status === 'draft' ? [{ label: 'Mark sent', commandOnly: true, onSelect: () => void handleUpdateStatus(invoice, 'sent') }] : []),
            { label: 'Clone invoice', commandOnly: true, onSelect: () => startClone(invoice) },
            { label: 'Delete', tone: 'danger' as const, commandOnly: true, onSelect: () => requestRemove(invoice) },
        ]}
    />
{/snippet}

{#snippet issuedDrawerBody(invoice: Invoice)}
    <div class="mb-4 {invoiceView === 'details' ? 'max-md:hidden' : ''}">
        <SegmentedControl
            label="Invoice view"
            size="sm"
            value={invoiceView}
            options={[{ value: 'details', label: 'Details' }, { value: 'pdf', label: 'PDF' }]}
            onChange={(value) => selectInvoiceView(value)}
        />
    </div>
    {#if invoiceView === 'pdf'}
        <div class="flex h-[65dvh] min-h-[20rem] flex-col overflow-hidden rounded-xl">
            <InvoicePdfViewer
                {invoice}
                {parties}
                isOverdue={isInvoiceOverdue(invoice, today)}
                active={invoiceView === 'pdf'}
            />
        </div>
    {:else}
        <InvoiceDetailPanel
            {invoice}
            {parties}
            onMarkPaid={() => handleUpdateStatus(invoice, 'paid')}
            onShowPdf={() => selectInvoiceView('pdf')}
            menu={invoiceMenu}
        />
    {/if}
{/snippet}

<Drawer
    show={showIssuedDrawer}
    title={selectedInvoice ? `Invoice ${selectedInvoice.invoice_number}` : 'Invoice'}
    description={selectedInvoice ? resolveInvoiceParty(selectedInvoice, parties, 'customer')?.name ?? 'No customer' : ''}
    onClose={clearInvoiceSelection}
    footer={phone.current ? undefined : invoiceFooter}
>
    {#if selectedInvoice}
        {@render issuedDrawerBody(selectedInvoice)}
    {:else}
        <p class="text-sm text-[var(--stor-muted-text)]">Loading invoice…</p>
    {/if}
</Drawer>

<InvoiceDrawer
    show={invoiceFormOpen}
    importMode={isImportingInvoice}
    invoice={editingInvoice}
    cloneFrom={cloningInvoice}
    {parties}
    onClose={closeInvoiceDrawer}
    onSave={saveInvoice}
    onDraft={(draft) => (invoiceDraft = draft)}
    onCreateParty={createParty}
    onUpdateParty={updateParty}
/>

<CommandConfirmDialog
    show={showConfirmDialog}
    title={confirmTitle}
    message={confirmMessage}
    onConfirm={handleConfirm}
    onCancel={handleCancel}
/>

<CommandConfirmDialog
    show={duplicatePrompt !== null}
    title="Possible duplicate invoice"
    message={duplicatePrompt ? duplicatePromptMessage(duplicatePrompt.matches, 'customer') : ''}
    confirmLabel={editingInvoice ? 'Save anyway' : isImportingInvoice ? 'Import anyway' : 'Save anyway'}
    tone="primary"
    onConfirm={() => resolveDuplicate(true)}
    onCancel={() => resolveDuplicate(false)}
/>

<CommandConfirmDialog
    show={partyMatchPrompt !== null}
    title="Possible duplicate party"
    message={partyMatchPrompt ? partyMatchMessage(partyMatchPrompt.match) : ''}
    confirmLabel="Use existing"
    alternateLabel="Create anyway"
    tone="primary"
    onConfirm={() => resolvePartyMatch('existing')}
    onAlternate={() => resolvePartyMatch('create')}
    onCancel={() => resolvePartyMatch('cancel')}
/>
