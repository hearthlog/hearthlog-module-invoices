<script lang="ts">
    import { MediaQuery } from 'svelte/reactivity';
    import {
        Button,
        ChoiceChips,
        CommandConfirmDialog,
        CommandDrawer,
        CommandOnly,
        Drawer,
        FoldLine,
        Notice,
        PageSheet,
        SegmentedControl,
        SuggestButton,
        SuggestionChip,
        SuggestionMark,
        SyncStateBadge,
    } from '@hearthlog/sdk/ui';
    import IconCheck from '~icons/mdi/check';
    import IconFile from '~icons/mdi/file-document-outline';
    import InvoiceBatchTable from './InvoiceBatchTable.svelte';
    import InvoiceActionsMenu from './InvoiceActionsMenu.svelte';
    import InvoiceDocumentUpload, { type ExtractedDocumentPayload } from './InvoiceDocumentUpload.svelte';
    import { emptyInvoiceFilters, type InvoiceListRow, type InvoiceSelection } from '../../invoices/list-contracts.js';
    import type { ExtendedAppEvent } from '@hearthlog/sdk/data';
    import ReceivedInvoicePdfViewer from './ReceivedInvoicePdfViewer.svelte';
    import { isAiCapabilityEnabled } from '@hearthlog/sdk/runtime';
    import TypeInvoicesSheet, { type ExpenseTypeChange } from './TypeInvoicesSheet.svelte';
    import { differenceInCalendarDays, format, parseISO } from 'date-fns';
    import { EXPENSE_TYPES, expenseTypeLabel } from '../../invoices/expense-types.js';
    import { expenseTypeHistoryReason, suggestExpenseTypesDetailed, type ExpenseTypeSuggestion } from '../../invoices/expense-type-suggestions.js';
    import InvoiceDetailCard from './InvoiceDetailCard.svelte';
    import InvoiceDetailLineItems from './InvoiceDetailLineItems.svelte';
    import InvoiceDetailSummary from './InvoiceDetailSummary.svelte';
    import InvoiceIsdocCard from './InvoiceIsdocCard.svelte';
    import InvoiceStatusBadge from './InvoiceStatusBadge.svelte';
    import type { ReceivedInvoice } from '../../data/invoices.js';
    import { queryDatabase } from '@hearthlog/sdk/data';
    import { parseExtractionMetadata, receivedBreakdown, receivedLineNet } from '../../invoices/received-document.js';
    import { executeLocalCommand } from '@hearthlog/sdk/data';
    import { appClock, commandActionsAvailable, notify, refreshPageData } from '@hearthlog/sdk/runtime';
    import { formatFileSize, formatInvoiceAmount } from '../../invoices/format.js';
    import { invoiceRouteState, navigateInvoices } from '../../invoices/url.js';
    import { invoiceStatusOf } from '../../invoices/status.js';
    import {
        discardQueuedReceivedFile,
        getReceivedIsdoc,
        queueReceivedIsdoc,
        queueReceivedPdf,
        retryReceivedPdf,
        runReceivedFileUploads,
        validateReceivedPdf,
    } from '../../invoices/received-file-store.js';
    import { invoiceStorageLabel } from '../../invoices/invoice-file-store.js';
    import { activeParties, type InvoicePartySource } from '../../invoices/document.js';
    import { matchImportParty } from '../../invoices/import.js';
    import {
        duplicatePromptMessage,
        findDuplicates,
        normalizeInvoiceNumber,
        receivedDuplicateCandidate,
        type DuplicateInvoice,
    } from '../../invoices/duplicates.js';
    import {
        formValuesFrom,
        mergeExtraction,
        serializeExtractionMetadata,
        serializeItems,
        type FormValues,
    } from '../../invoices/extraction/merge.js';
    import { parseDecimalString } from '../../invoices/extraction/decimal.js';
    import type { ExtractionResult } from '../../invoices/extraction/types.js';

    type Filter = 'review' | 'unpaid' | 'paid' | 'overdue';

    let {
        parties = [],
        today,
        revision = 0,
        loading = false,
        uploadRequested = 0,
    }: {
        parties?: InvoicePartySource[];
        today: string;
        revision?: number;
        loading?: boolean;
        uploadRequested?: number;
    } = $props();


    let batchTable = $state<ReturnType<typeof InvoiceBatchTable>>();
    let uploadWidget = $state<ReturnType<typeof InvoiceDocumentUpload>>();
    let drawerOpen = $state(false);
    let editing = $state<ReceivedInvoice | null>(null);
    let file = $state<File | null>(null);
    let supplierName = $state('');
    let invoiceNumber = $state('');
    let amount = $state('');
    let issueDate = $state('');
    let dueDate = $state('');
    let description = $state('');
    let expenseType = $state('');
    const phone = new MediaQuery('max-width: 767px');
    let preview = $state(false);
    let variableSymbol = $state('');
    let symbolTouched = $state(false);
    let queue = $state<string[]>([]);
    let reviewRun = 0;
    let advancing = $state(false);
    const reviewing = $derived(editing?.status === 'review');
    const hasPdf = $derived(!!file || !!editing?.file_id);
    const currency = $derived(extraction?.result.invoice.currency || editing?.currency || 'CZK');
    const vat = $derived(extraction ? parseDecimalString(extraction.result.invoice.vatTotal) : editing?.vat_total);
    const enteredAmount = $derived(parseAmount(amount));
    const showPreview = $derived(hasPdf && (!phone.current || preview));
    let allTypes = $state(false);
    let notesOpen = $state(false);
    let expenseTouched = $state(false);
    let appliedExpense = $state<ExpenseTypeSuggestion | null>(null);
    let offeredExpense = $state<ExpenseTypeSuggestion | null>(null);
    let expenseRun = 0;
    let expenseAsked = '';
    let expenseState = $state<'idle' | 'busy' | 'none' | 'unavailable'>('idle');
    const expenseAiEnabled = isAiCapabilityEnabled('invoice-expense-type');
    let saving = $state(false);
    let formError = $state('');
    let handledUploadRequest = 0;
    let pendingRemoval = $state<{ ids: string[]; label: string; count: number } | null>(null);
    let extraction = $state<{ result: ExtractionResult; xml: string | null } | null>(null);
    let lastApplied = $state<FormValues | null>(null);
    let extractionNotice = $state('');

    let duplicatePrompt = $state<{
        matches: DuplicateInvoice[];
        resolve: (proceed: boolean) => void;
    } | null>(null);

    export function applyStatus(status: string): void {
        if (status === 'review' && commandActionsAvailable()) void startReview();
        else batchTable?.applyStatus(status);
    }

    export function openTypeSheet(): void {
        typeSheetOpen = true;
    }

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

    async function findReceivedDuplicates(
        matchedSupplier: InvoicePartySource | undefined,
    ): Promise<DuplicateInvoice[]> {
        const number = normalizeInvoiceNumber(invoiceNumber);
        if (!number) return [];
        const rows = await queryDatabase((repositories) =>
            repositories.invoices.findReceivedInvoicesByNumber(number),
        );
        return findDuplicates(
            {
                id: editing?.id ?? null,
                invoiceNumber: number,
                partyName: supplierName.trim() || matchedSupplier?.name,
                partyIco:
                    extraction?.result.invoice.supplierIco ||
                    editing?.supplier_ico ||
                    matchedSupplier?.ico,
            },
            rows.map(receivedDuplicateCandidate),
        );
    }

    const isActive = $derived(invoiceRouteState().tab === 'received');
    const selectedId = $derived(isActive ? invoiceRouteState().invoice : null);
    const activeView = $derived(invoiceRouteState().view);
    let selectedInvoice = $state<ReceivedInvoice | null>(null);

    $effect(() => {
        const id = selectedId;
        void revision;
        if (!id) {
            selectedInvoice = null;
            return;
        }
        let cancelled = false;
        queryDatabase((repositories) => repositories.invoices.getReceivedInvoice(id))
            .then((invoice) => { if (!cancelled) selectedInvoice = invoice; })
            .catch(() => { if (!cancelled) selectedInvoice = null; });
        return () => { cancelled = true; };
    });

    function selectInvoice(
        row: Pick<InvoiceListRow, 'id'>,
        options: { view?: 'details' | 'pdf'; history?: 'push' | 'replace' } = {},
    ): void {
        reviewRun += 1;
        const history = options.history ?? (selectedId === null ? 'push' : 'replace');
        navigateInvoices({ invoice: row.id, view: options.view ?? 'details' }, history);
    }

    function selectView(view: 'details' | 'pdf'): void {
        if (!selectedId) return;
        navigateInvoices({ view });
    }

    function clearSelection(): void {
        navigateInvoices({ invoice: null, view: 'details' });
    }

    $effect(() => {
        if (uploadRequested === handledUploadRequest) return;
        const requested = uploadRequested > handledUploadRequest;
        handledUploadRequest = uploadRequested;
        if (requested) openCreate();
    });

    $effect(() => {
        if (!isActive) {
            reviewRun += 1;
            drawerOpen = false;
        }
    });
    $effect(() => {
        if (!drawerOpen) expenseRun += 1;
    });
    $effect(() => {
        void description;
        if (!drawerOpen || supplierName.trim().length < 3) return;
        const timer = setTimeout(() => void suggestExpense(), 700);
        return () => clearTimeout(timer);
    });
    $effect(() => {
        if (!isActive) typeSheetOpen = false;
    });

    function displayStatus(invoice: ReceivedInvoice): Filter {
        return invoiceStatusOf(invoice, today) as Filter;
    }

    function storageLabel(status: string): string {
        switch (status) {
            case 'uploaded': return 'Uploaded';
            case 'failed': return 'Upload failed';
            case 'missing': return 'File unavailable';
            default: return 'Saved on this device';
        }
    }

    const typeChips = $derived.by(() => {
        const chips: Array<{ value: string; label: string }> = EXPENSE_TYPES.slice(0, 3).map((type) => ({ value: type.value, label: type.label }));
        if (expenseType && !chips.some((chip) => chip.value === expenseType)) chips.unshift({ value: expenseType, label: expenseTypeLabel(expenseType) });
        return chips;
    });
    function closeEditor() {
        reviewRun += 1;
        drawerOpen = false;
        queue = [];
        preview = false;
    }

    async function startReview(id?: string) {
        const run = ++reviewRun;
        const { filters, sort } = invoiceRouteState();
        try {
            // A header action starts the entire backlog. A row respects the current search.
            const ids = await queryDatabase((repositories) => repositories.invoices.querySelectionIds({
                direction: 'received', today, sort,
                scope: { ids: null, excludedIds: [], filters: { ...(id ? filters : emptyInvoiceFilters()), status: 'review' } },
            }));
            if (run !== reviewRun || !isActive) return;
            const start = id ? ids.indexOf(id) : 0;
            if (start < 0 || !ids.length) {
                if (id) selectInvoice({ id });
                return;
            }
            queue = [...ids.slice(start), ...ids.slice(0, start)];
            await advanceReview();
        } catch {
            notify.error('Could not load invoices for review.');
        }
    }

    async function advanceReview() {
        const run = ++reviewRun;
        advancing = true;
        preview = false;
        try {
            while (queue.length) {
                const [id, ...rest] = queue;
                const invoice = await queryDatabase((repositories) => repositories.invoices.getReceivedInvoice(id!));
                if (run !== reviewRun || !isActive || !commandActionsAvailable()) return;
                queue = rest;
                if (invoice?.status !== 'review') continue;
                openEdit(invoice, true);
                return;
            }
            closeEditor();
        } catch {
            closeEditor();
            notify.error('Could not load the next invoice.');
        } finally {
            advancing = false;
        }
    }

    function openRow(row: InvoiceListRow) {
        if (row.status === 'review' && commandActionsAvailable()) void startReview(row.id);
        else selectInvoice(row);
    }

    function resetExpenseSuggestion(): void {
        expenseRun += 1;
        expenseTouched = false;
        appliedExpense = null;
        offeredExpense = null;
        expenseAsked = '';
        expenseState = 'idle';
    }

    function applyExpenseSuggestion(suggestion: ExpenseTypeSuggestion): void {
        expenseType = suggestion.expenseType;
        appliedExpense = suggestion;
        offeredExpense = null;
    }

    function chooseExpenseType(value: string): void {
        expenseRun += 1;
        expenseState = 'idle';
        expenseTouched = true;
        appliedExpense = null;
        offeredExpense = null;
        expenseType = value;
    }

    function currentLines(): string[] {
        if (extraction) return extraction.result.invoice.items.map((item) => item.description);
        try {
            const stored: unknown = JSON.parse(editing?.items ?? '[]');
            return Array.isArray(stored)
                ? stored.map((item) => (item as { description?: unknown })?.description).filter((value): value is string => typeof value === 'string')
                : [];
        } catch {
            return [];
        }
    }

    async function suggestExpense(manual = false): Promise<void> {
        const supplier = supplierName.trim();
        if (!drawerOpen || !supplier) return;
        const unsettled = !expenseTouched && expenseType === '';
        if (!manual && !unsettled) return;
        const lines = currentLines();
        const key = `${supplier}|${description.trim()}|${lines.join('|')}`;
        if (!manual && key === expenseAsked) return;
        expenseAsked = key;
        const run = ++expenseRun;
        if (manual) {
            expenseState = 'busy';
            appliedExpense = null;
            offeredExpense = null;
        }
        const result = await suggestExpenseTypesDetailed([{
            id: 'draft',
            supplierName: supplier,
            supplierIco: extraction?.result.invoice.supplierIco || editing?.supplier_ico || '',
            description,
            lines,
        }]).catch(() => null);
        if (run !== expenseRun || !drawerOpen) return;
        if (!manual && (expenseTouched || expenseType !== '')) return;
        const found = result?.suggestions.get('draft');
        if (manual) expenseState = found ? 'idle' : !result || result.aiUnavailable ? 'unavailable' : 'none';
        if (!found) return;
        if (found.origin.kind === 'ai' && found.origin.band === 'offer') offeredExpense = found;
        else applyExpenseSuggestion(found);
    }

    function applyExtractedDocument(payload: ExtractedDocumentPayload): void {
        const incoming = formValuesFrom(payload.result.invoice);
        const merged = mergeExtraction(
            { supplierName, invoiceNumber, amount, issueDate, dueDate },
            lastApplied,
            incoming,
        );
        supplierName = merged.values.supplierName;
        invoiceNumber = merged.values.invoiceNumber;
        amount = merged.values.amount;
        issueDate = merged.values.issueDate;
        dueDate = merged.values.dueDate;
        if (!symbolTouched && payload.result.invoice.variableSymbol) variableSymbol = payload.result.invoice.variableSymbol;
        lastApplied = incoming;
        extraction = { result: payload.result, xml: payload.xml ?? extraction?.xml ?? null };
        extractionNotice = merged.preserved.length
            ? `Kept your edits for: ${merged.preserved.join(', ')}.`
            : '';
        void suggestExpense();
    }

    function openCreate() {
        closeEditor();
        variableSymbol = '';
        symbolTouched = false;
        allTypes = notesOpen = false;
        editing = null;
        file = null;
        supplierName = '';
        invoiceNumber = '';
        amount = '';
        issueDate = '';
        dueDate = '';
        description = '';
        expenseType = '';
        formError = '';
        extraction = null;
        lastApplied = null;
        extractionNotice = '';
        uploadWidget?.reset();
        resetExpenseSuggestion();
        drawerOpen = true;
    }

    function openEdit(invoice: ReceivedInvoice, inQueue = false) {
        if (!commandActionsAvailable()) return;
        if (!inQueue) closeEditor();
        variableSymbol = invoice.variable_symbol ?? '';
        symbolTouched = false;
        allTypes = notesOpen = false;
        editing = invoice;
        file = null;
        supplierName = invoice.supplier_name;
        invoiceNumber = invoice.invoice_number;
        amount = invoice.amount > 0 ? String(invoice.amount) : '';
        issueDate = invoice.issue_date.slice(0, 10);
        dueDate = invoice.due_date.slice(0, 10);
        description = invoice.description;
        expenseType = invoice.expense_type ?? '';
        formError = '';
        extraction = null;
        lastApplied = null;
        extractionNotice = '';
        uploadWidget?.reset();
        resetExpenseSuggestion();
        drawerOpen = true;
    }

    async function openEditById(id: string): Promise<void> {
        if (!commandActionsAvailable()) return;
        const invoice = await queryDatabase((repositories) => repositories.invoices.getReceivedInvoice(id));
        if (invoice) openEdit(invoice);
    }

    function complete(): boolean {
        return Boolean(supplierName.trim() && invoiceNumber.trim() && String(amount).trim() &&
            parseAmount(amount) > 0 && issueDate && dueDate);
    }

    function parseAmount(value: string): number {
        const normalized = String(value).replace(/[\s\u00a0\u202f]/g, '');
        if (!/^\d+(?:[.,]\d{1,2})?$/.test(normalized)) return NaN;
        const parsed = Number(normalized.replace(',', '.'));
        return Number.isFinite(parsed) && parsed <= 1_000_000_000_000 ? parsed : NaN;
    }

    async function save() {
        if (saving || advancing || uploadWidget?.isReading()) return;
        saving = true;
        try {
            await saveDocument();
        } catch (error) {
            formError = error instanceof Error ? error.message : 'The invoice could not be saved.';
        } finally {
            saving = false;
        }
    }

    async function saveDocument() {
        formError = '';
        if (!editing && !file) { formError = 'Choose a PDF to continue.'; return; }
        if (file) {
            try { await validateReceivedPdf(file); }
            catch (error) { formError = error instanceof Error ? error.message : 'Choose a valid PDF.'; return; }
        }
        if (String(amount).trim() && (!Number.isFinite(parseAmount(amount)) || parseAmount(amount) < 0)) {
            formError = 'Enter a valid amount.';
            return;
        }
        if (issueDate && dueDate && dueDate < issueDate) {
            formError = 'Due date must be on or after the issue date.';
            return;
        }
        const matchedSupplier = matchImportParty(activeParties(parties), {
            name: supplierName.trim(),
            ico: extraction?.result.invoice.supplierIco || editing?.supplier_ico || '',
        });
        const matches = await findReceivedDuplicates(matchedSupplier);
        if (matches.length && !(await promptDuplicate(matches))) return;
        if (!drawerOpen || !commandActionsAvailable()) return;
        const id = editing?.id ?? crypto.randomUUID();
        const fileId = file ? crypto.randomUUID() : editing!.file_id;
        const extracted = extraction?.result.invoice ?? null;
        const isdocXml = extraction?.xml ?? null;
        const isdocFileId = isdocXml ? crypto.randomUUID() : editing?.isdoc_file_id ?? '';
        const attachmentName = typeof extraction?.result.metadata.attachmentName === 'string'
            ? extraction.result.metadata.attachmentName
            : '';
        const isdocName = isdocXml
            ? (attachmentName.endsWith('.isdoc') || attachmentName.endsWith('.xml')
                ? attachmentName
                : `${attachmentName || isdocFileId}.isdoc`)
            : editing?.isdoc_file_name ?? '';
        const isdocSize = isdocXml ? new TextEncoder().encode(isdocXml).byteLength : editing?.isdoc_size_bytes ?? 0;
        const queuedScopes: Array<Awaited<ReturnType<typeof queueReceivedPdf>>> = [];
        try {
            if (file) queuedScopes.push(await queueReceivedPdf(id, fileId, file));
            if (isdocXml) {
                queuedScopes.push(await queueReceivedIsdoc(
                    id, isdocFileId,
                    new File([isdocXml], isdocName, { type: 'application/xml;charset=utf-8' }),
                ));
            }
            const supplier = matchedSupplier;
            const status = complete() ? (editing?.status === 'paid' ? 'paid' : 'unpaid') : 'review';
            const fields = {
                supplierId: supplier?.id ?? '', supplierName: supplierName.trim(),
                supplierIco: extracted?.supplierIco || editing?.supplier_ico || '',
                supplierDic: extracted?.supplierDic || editing?.supplier_dic || '',
                invoiceNumber: invoiceNumber.trim(), amount: String(amount).trim() ? parseAmount(amount) : 0,
                subtotal: extracted ? parseDecimalString(extracted.subtotal) ?? 0 : editing?.subtotal ?? 0,
                vatTotal: extracted ? parseDecimalString(extracted.vatTotal) ?? 0 : editing?.vat_total ?? 0,
                vatApplicable: extracted ? extracted.vatApplicable : editing?.vat_applicable ?? null,
                items: extracted ? serializeItems(extracted.items) : editing?.items ?? '[]',
                taxPointDate: extracted?.taxPointDate || editing?.tax_point_date || '',
                currency: extracted?.currency || editing?.currency || 'CZK',
                issueDate, dueDate, description: description.trim(), status,
                paidAt: status === 'paid' ? editing?.paid_at ?? '' : '',
                bankAccount: extracted?.bankAccount || editing?.bank_account || '',
                variableSymbol: variableSymbol.trim(),
                fileId, fileName: file?.name ?? editing?.file_name ?? '',
                sizeBytes: file?.size ?? editing?.size_bytes ?? 0,
                storageStatus: file ? 'queued' : editing?.storage_status ?? 'queued',
                isdocFileId, isdocFileName: isdocName, isdocSizeBytes: isdocSize,
                isdocStorageStatus: isdocXml ? 'queued' : editing?.isdoc_storage_status ?? '',
                extractionSource: extraction ? extraction.result.source : editing?.extraction_source ?? '',
                extractionMetadata: extraction ? serializeExtractionMetadata(extraction.result) : editing?.extraction_metadata ?? '',
                expenseType,
            };
            await executeLocalCommand({
                id: crypto.randomUUID(),
                type: editing ? 'RECEIVED_INVOICE_UPDATED' : 'RECEIVED_INVOICE_ADDED',
                timestamp: Date.now(),
                payload: { id, ...fields },
            });
        } catch (error) {
            for (const scope of queuedScopes) await discardQueuedReceivedFile(scope);
            throw error;
        }
        // The command has committed. A subsequent refresh must never discard its files.
        const next = reviewing && complete() && queue.length > 0;
        notify.success(complete() ? 'Received invoice saved' : 'Invoice saved for review');
        void runReceivedFileUploads();
        if (next && drawerOpen) await advanceReview();
        else closeEditor();
        await refreshPageData('app:invoices');
    }

    async function updateStatus(id: string, status: 'paid' | 'unpaid') {
        if (!commandActionsAvailable()) return;
        try {
            await executeLocalCommand({
                id: crypto.randomUUID(), type: 'RECEIVED_INVOICE_UPDATED', timestamp: Date.now(),
                payload: { id, status, paidAt: status === 'paid' ? new Date().toISOString() : '' },
            });
            await refreshPageData('app:invoices');
            notify.success(status === 'paid' ? 'Invoice marked paid' : 'Invoice marked unpaid');
        } catch (error) { console.error('Could not update received invoice', error); notify.error('Could not update the invoice.'); }
    }

    async function resolveSelectionIds(selection: InvoiceSelection): Promise<string[]> {
        return queryDatabase((repositories) =>
            repositories.invoices.querySelectionIds({
                direction: 'received',
                today,
                scope: {
                    ids: selection.ids,
                    filters: selection.filters,
                    excludedIds: selection.excludedIds,
                },
            }),
        );
    }

    async function removeMany(ids: string[]) {
        if (!ids.length) return;
        try {
            const events = ids.map((id) => ({
                id: crypto.randomUUID(), type: 'RECEIVED_INVOICE_REMOVED', timestamp: Date.now(),
                payload: { id },
            })) as ExtendedAppEvent[];
            await executeLocalCommand(events);
            await refreshPageData('app:invoices');
            if (selectedId && ids.includes(selectedId)) clearSelection();
            notify.success(ids.length === 1 ? 'Received invoice removed' : `${ids.length} received invoices removed`);
        } catch { notify.error('Could not remove the selected invoices.'); }
    }

    async function requestRemoval(selection: InvoiceSelection): Promise<void> {
        if (!commandActionsAvailable()) return;
        const ids = await resolveSelectionIds(selection);
        if (!ids.length) return;
        pendingRemoval = {
            ids,
            label: selection.rows.find((row) => ids.includes(row.id))?.invoiceNumber ?? 'this invoice',
            count: ids.length,
        };
    }

    async function removeSelection(selection: InvoiceSelection): Promise<void> {
        if (!commandActionsAvailable()) return;
        await removeMany(await resolveSelectionIds(selection));
    }

    async function markReceivedPaid(selection: InvoiceSelection): Promise<boolean> {
        if (!commandActionsAvailable()) return false;
        try {
            const ids = await resolveSelectionIds(selection);
            if (!ids.length) return true;
            const invoices = await queryDatabase((repositories) => repositories.invoices.getReceivedInvoicesByIds(ids));
            const unpaid = invoices.filter((invoice) => invoice.status !== 'paid');
            if (!unpaid.length) return true;
            const paidAt = new Date().toISOString();
            const events = unpaid.map((invoice) => ({
                id: crypto.randomUUID(), type: 'RECEIVED_INVOICE_UPDATED', timestamp: Date.now(),
                payload: { id: invoice.id, status: 'paid', paidAt },
            })) as ExtendedAppEvent[];
            await executeLocalCommand(events);
            await refreshPageData('app:invoices');
            notify.success(`${unpaid.length} invoice${unpaid.length === 1 ? '' : 's'} marked paid`);
            return true;
        } catch (error) {
            console.error('Could not mark received invoices paid', error);
            notify.error('Could not mark the selected invoices paid.');
            return false;
        }
    }

    // The expense type action uses the full untyped count.
    let untyped = $state(0);

    let typeSheetOpen = $state(false);

    $effect(() => {
        void revision;
        if (loading || !today) return;
        let current = true;
        void queryDatabase((repositories) => repositories.invoices.queryReceivedOverview({ today }))
            .then((summary) => {
                if (!current) return;
                untyped = summary.untypedCount;
            })
            .catch(() => undefined);
        return () => { current = false; };
    });

    async function writeExpenseTypes(ids: string[], expenseTypeFor: (id: string) => string): Promise<void> {
        const submissionId = crypto.randomUUID();
        await executeLocalCommand(ids.map((id) => ({
            id: crypto.randomUUID(), type: 'RECEIVED_INVOICE_UPDATED', timestamp: Date.now(),
            payload: { id, expenseType: expenseTypeFor(id) },
        })) as ExtendedAppEvent[], { submissionId });
        await refreshPageData('app:invoices');
    }

    async function applyExpenseTypes(changes: ExpenseTypeChange[]): Promise<void> {
        const byId = new Map(changes.map((change) => [change.id, change.expenseType]));
        try {
            await writeExpenseTypes([...byId.keys()], (id) => byId.get(id) ?? '');
        } catch (error) {
            console.error('Could not type received invoices', error);
            throw error;
        }
        typeSheetOpen = false;
        notify.success(`${changes.length} invoice${changes.length === 1 ? '' : 's'} typed`, {
            label: 'Undo',
            run: () => undoExpenseTypes(changes.map((change) => change.id)).catch(() => undefined),
        });
    }

    async function undoExpenseTypes(ids: string[]): Promise<void> {
        try {
            await writeExpenseTypes(ids, () => '');
            notify.success(`${ids.length} invoice${ids.length === 1 ? '' : 's'} restored`);
        } catch (error) {
            console.error('Could not undo typing', error);
            notify.error('Could not undo the typing.');
            throw error;
        }
    }

    async function retry(id: string) {
        if (!commandActionsAvailable()) return;
        try {
            const invoice = await queryDatabase((repositories) => repositories.invoices.getReceivedInvoice(id));
            if (!invoice) return;
            await retryReceivedPdf(invoice);
            notify.success('PDF upload retried');
        } catch (error) {
            notify.error(error instanceof Error ? error.message : 'Could not retry the upload.');
        }
    }

    function receivedStatusLine(invoice: ReceivedInvoice, status: Filter): string {
        const label = status === 'review' ? 'To review' : status === 'overdue' ? 'Overdue' : status === 'paid' ? 'Paid' : 'Unpaid';
        if (!invoice.due_date) return label;
        const due = parseISO(invoice.due_date.slice(0, 10));
        if (Number.isNaN(due.getTime())) return label;
        if (status === 'paid') return `${label} · was due ${format(due, 'EEE d MMM')}`;
        const days = differenceInCalendarDays(due, appClock.now());
        const when = days === 0 ? 'today' : days > 0 ? `in ${days} ${days === 1 ? 'day' : 'days'}` : `${-days} ${days === -1 ? 'day' : 'days'} late`;
        return `${label} · due ${format(due, 'EEE d MMM')}, ${when}`;
    }

    const showDrawer = $derived(selectedId !== null && !drawerOpen);
</script>

{#snippet statusBadge(row: InvoiceListRow)}
    <InvoiceStatusBadge status={row.status} />
{/snippet}

{#snippet typeInvoicesAction()}
    {#if untyped > 0}
        <CommandOnly>
            <Button variant="secondary" size="sm" onclick={() => (typeSheetOpen = true)}>
                Type {untyped}
            </Button>
        </CommandOnly>
    {/if}
{/snippet}

{#snippet actionsMenu(row: InvoiceListRow)}
    <InvoiceActionsMenu
        label={`received invoice ${row.invoiceNumber}`}
        items={[
            { label: 'View details', onSelect: () => selectInvoice(row, { view: 'details' }) },
            { label: 'View PDF', onSelect: () => selectInvoice(row, { view: 'pdf' }) },
            { label: 'Edit details', commandOnly: true, onSelect: () => void openEditById(row.id) },
            ...(row.status === 'review'
                ? []
                : [{ label: row.status === 'paid' ? 'Mark unpaid' : 'Mark paid', commandOnly: true, onSelect: () => void updateStatus(row.id, row.status === 'paid' ? 'unpaid' : 'paid') }]),
            ...(row.storageStatus === 'failed' || row.storageStatus === 'missing'
                ? [{ label: 'Retry upload', commandOnly: true, onSelect: () => void retry(row.id) }]
                : []),
            { label: 'Remove', tone: 'danger' as const, commandOnly: true, onSelect: () => void requestRemoval({ ids: [row.id], filters: invoiceRouteState().filters, excludedIds: [], rows: [row], count: 1, pageRows: 1 }) },
        ]}
    />
{/snippet}

{#snippet detailsPanel(invoice: ReceivedInvoice)}
    {@const breakdown = receivedBreakdown(invoice)}
    {@const sourceInfo = parseExtractionMetadata(invoice.extraction_metadata)}
    {@const status = displayStatus(invoice)}
    <div class="space-y-5">
        <!-- Mobile hero & primary actions matching Issued -->
        <section class="md:hidden" aria-label="Received invoice total">
            <p class="text-[32px] font-semibold leading-tight tracking-tight tabular-nums text-[var(--stor-ink)]">
                {formatInvoiceAmount(breakdown.total, invoice.currency)}
            </p>
            <p class="mt-1 text-sm font-medium {status === 'overdue' ? 'text-[var(--stor-negative)]' : 'text-[var(--stor-muted-text)]'}">
                {receivedStatusLine(invoice, status)}
            </p>
            <div class="mt-4 flex gap-2">
                {#if status !== 'review' && status !== 'paid'}
                    <CommandOnly>
                        <Button class="h-12 flex-1 text-[15px]" onclick={() => void updateStatus(invoice.id, 'paid')}>
                            <IconCheck class="h-5 w-5" /> Mark paid
                        </Button>
                    </CommandOnly>
                {/if}
                <Button variant="secondary" class="h-12 text-[15px] {status === 'paid' || status === 'review' ? 'flex-1' : ''}" onclick={() => selectView('pdf')}>
                    <IconFile class="h-5 w-5" /> PDF
                </Button>
            </div>
        </section>

        <div class="flex flex-wrap items-center gap-2 max-md:hidden">
            <InvoiceStatusBadge {status} />
            <SyncStateBadge entityId={`received_invoice:${invoice.id}`} />
        </div>

        <div class="max-md:hidden">
            <InvoiceDetailSummary
                total={breakdown.total}
                currency={invoice.currency}
                vatTotal={breakdown.vatTotal}
                issueDate={invoice.issue_date}
                dueDate={invoice.due_date}
                taxPointDate={invoice.tax_point_date}
                {status}
            />
        </div>

        <section class="grid gap-3 sm:grid-cols-2" aria-label="Supplier and payment">
            <InvoiceDetailCard
                label="Supplier"
                title={invoice.supplier_name || 'Supplier needed'}
                details={[
                    invoice.supplier_ico ? `IČO: ${invoice.supplier_ico}` : '',
                    invoice.supplier_dic ? `DIČ: ${invoice.supplier_dic}` : '',
                ].filter((line) => line.length > 0)}
            />
            <InvoiceDetailCard
                label="Payment"
                title={invoice.bank_account || 'Not set'}
                details={invoice.variable_symbol ? [`VS ${invoice.variable_symbol}`] : []}
            />
            <InvoiceDetailCard
                label="Expense type"
                title={expenseTypeLabel(invoice.expense_type) || 'Not set'}
            />
        </section>

        <InvoiceDetailLineItems
            items={breakdown.lines.map((line) => ({ ...line, net: receivedLineNet(line) }))}
            subtotal={breakdown.subtotal}
            total={breakdown.total}
                currency={invoice.currency}
            vatByRate={breakdown.groups.map((group): [number, number] => [group.rate, group.vat])}
        />

        {#if invoice.description}
            <section aria-label="Invoice notes">
                <h3 class="stor-panel-title pb-1.5">Notes</h3>
                <p class="whitespace-pre-wrap text-sm text-[var(--stor-muted-text)]">{invoice.description}</p>
            </section>
        {/if}

        <div class="space-y-3">
            <InvoiceDetailCard
                label="Original document"
                title={invoice.file_name || 'No file'}
                details={[`${formatFileSize(invoice.size_bytes)} · ${invoiceStorageLabel(invoice.storage_status)}`]}
            />
            {#if invoice.isdoc_file_id}
                <InvoiceIsdocCard
                    fileName={invoice.isdoc_file_name || 'invoice.isdoc'}
                    load={() => getReceivedIsdoc(invoice)}
                    sizeBytes={invoice.isdoc_size_bytes}
                    storageStatus={invoice.isdoc_storage_status}
                />
            {:else}
                <InvoiceIsdocCard message="No electronic invoice (ISDOC) is attached to this document." />
            {/if}
        </div>

        {#if sourceInfo}
            <section aria-label="Data source">
                <h3 class="stor-panel-title pb-1.5">Data source</h3>
                <div class="rounded-xl bg-[var(--stor-surface-muted)] p-3 text-sm text-[var(--stor-ink)]">
                    <p class="font-semibold">
                        {sourceInfo.source === 'isdoc' ? (sourceInfo.origin === 'separate' ? 'Uploaded ISDOC file' : 'Attached ISDOC') : sourceInfo.source === 'ai' ? `AI (${sourceInfo.provider || 'provider'}${sourceInfo.model ? ` ${sourceInfo.model}` : ''})` : 'Entered manually'}{#if sourceInfo.isdocVersion} · ISDOC {sourceInfo.isdocVersion}{/if}
                    </p>
                    {#if sourceInfo.warnings.some((warning) => warning.message)}
                        <ul class="mt-1 list-disc space-y-0.5 pl-4 text-xs text-[var(--stor-warning)]">
                            {#each sourceInfo.warnings.filter((warning) => warning.message) as warning (warning.message)}
                                <li>{warning.message}</li>
                            {/each}
                        </ul>
                    {/if}
                </div>
            </section>
        {/if}
    </div>
{/snippet}

{#snippet drawerBody(invoice: ReceivedInvoice)}
    <div class="mb-4">
        <SegmentedControl
            label="Received invoice view"
            size="sm"
            value={activeView}
            options={[{ value: 'details', label: 'Details' }, { value: 'pdf', label: 'PDF' }]}
            onChange={(value) => selectView(value)}
        />
    </div>
    {#if activeView === 'pdf'}
        <div class="flex h-[65dvh] min-h-[20rem] flex-col overflow-hidden rounded-xl">
            <ReceivedInvoicePdfViewer {invoice} active={activeView === 'pdf'} />
        </div>
    {:else}
        {@render detailsPanel(invoice)}
    {/if}
{/snippet}

{#snippet drawerFooter(invoice: ReceivedInvoice)}
    <CommandOnly>
        {#if invoice.status !== 'review'}
            <Button variant="secondary" size="sm" onclick={() => void updateStatus(invoice.id, invoice.status === 'paid' ? 'unpaid' : 'paid')}>
                Mark {invoice.status === 'paid' ? 'unpaid' : 'paid'}
            </Button>
        {/if}
        {#if invoice.storage_status === 'failed' || invoice.storage_status === 'missing'}
            <Button variant="secondary" size="sm" onclick={() => void retry(invoice.id)}>Retry upload</Button>
        {/if}
        <Button variant="ghost" size="sm" onclick={() => void requestRemoval({ ids: [invoice.id], filters: invoiceRouteState().filters, excludedIds: [], rows: [], count: 1, pageRows: 1 })}>Remove</Button>
        <Button size="sm" onclick={() => openEdit(invoice)}>Edit details</Button>
    </CommandOnly>
{/snippet}

<PageSheet label="Received invoices" fullHeight underAction>
    <div class="stor-inv-split">
        <div class="stor-inv-main">
            <InvoiceBatchTable
                bind:this={batchTable}
                direction="received"
                {today}
                {revision}
                {loading}
                tableLabel="Received invoices"
                activeId={drawerOpen ? editing?.id : selectedId}
                partyLabel="Supplier"
                statusOptions={[
                    { value: 'all', label: 'All statuses' },
                    { value: 'review', label: 'To review' },
                    { value: 'unpaid', label: 'Unpaid' },
                    { value: 'paid', label: 'Paid' },
                    { value: 'overdue', label: 'Overdue' },
                ]}
                emptyTitle="No received invoices yet"
                emptyDescription="Upload a supplier PDF to track its payment."
                {storageLabel}
                {statusBadge}
                actions={actionsMenu}
                onSelect={openRow}
                onMarkPaid={markReceivedPaid}
                onDelete={(selection) => void removeSelection(selection)}
                deleteLabel="Remove"
                onCreate={openCreate}
                createLabel="Upload invoice"
                showExpenseType
                toolbar={typeInvoicesAction}
            />
        </div>
    </div>
</PageSheet>

<Drawer
    show={showDrawer}
    title={selectedInvoice ? `Received invoice ${selectedInvoice.invoice_number || selectedInvoice.file_name}` : 'Received invoice'}
    description={selectedInvoice?.supplier_name || ''}
    onClose={clearSelection}
>
    {#if selectedInvoice}
        {@render drawerBody(selectedInvoice)}
    {:else}
        <p class="text-sm text-[var(--stor-muted-text)]">Loading received invoice…</p>
    {/if}
    {#snippet footer()}
        {#if selectedInvoice}
            {@render drawerFooter(selectedInvoice)}
        {/if}
    {/snippet}
</Drawer>

<CommandDrawer
    show={drawerOpen}
    title={reviewing ? 'Review invoice' : editing ? 'Edit received invoice' : 'Upload received invoice'}
    description={reviewing && queue.length ? `${queue.length + 1} remaining` : ''}
    size="lg"
    onClose={() => { if (!saving) closeEditor(); }}
>
    {#key editing?.id}
    <div class:stor-inv-review={hasPdf}>
        {#if showPreview}
            <div class="stor-inv-proof">
                <ReceivedInvoicePdfViewer invoice={editing} {file} />
            </div>
        {/if}
        <form id="received-invoice-form" class="stor-inv-fields" hidden={phone.current && showPreview}
            onsubmit={(event) => { event.preventDefault(); void save(); }}>
            <div class:stor-inv-replace={!!editing && !file}>
                <InvoiceDocumentUpload
                    bind:this={uploadWidget}
                    existingFileName={editing?.file_name ?? ''}
                    label="Choose or drop supplier PDF"
                    validatePdf={validateReceivedPdf}
                    disabled={saving}
                    onFileSelected={(picked) => { file = picked; extraction = null; extractionNotice = ''; }}
                    onExtracted={applyExtractedDocument}
                />

                {#if extractionNotice}
                    <p class="text-xs text-[var(--stor-muted-text)]" role="status">{extractionNotice}</p>
                {/if}
            </div>
            {#if editing && !file}
                {@const source = parseExtractionMetadata(editing.extraction_metadata)}
                <div class="flex items-center justify-between gap-2 text-xs">
                    <InvoiceStatusBadge status={displayStatus(editing)} />
                    <span class="truncate text-[var(--stor-muted-text)]">{editing.invoice_number || editing.file_name}</span>
                </div>
                {#each source?.warnings ?? [] as warning}
                    <Notice tone="warning">{warning.message}</Notice>
                {/each}
            {/if}
            {#if formError}<Notice tone="negative" role="alert">{formError}</Notice>{/if}
            <label class="block text-sm">Supplier
                <input list="received-invoice-suppliers" placeholder="Supplier" bind:value={supplierName} onblur={() => void suggestExpense()} class="stor-field-control mt-1 h-11 w-full px-3 text-base" />
            </label>
            <div class="grid grid-cols-2 gap-2">
                <label class="min-w-0 text-sm">Invoice number<input placeholder="From PDF" bind:value={invoiceNumber} class="stor-field-control mt-1 h-11 w-full px-3 text-base" /></label>
                <label class="min-w-0 text-sm">Variable symbol<input bind:value={variableSymbol} oninput={() => symbolTouched = true} class="stor-field-control mt-1 h-11 w-full px-3 text-base" /></label>
            </div>
            <div class="grid grid-cols-2 gap-2">
                <label class="min-w-0 text-sm">Issued<input type="date" bind:value={issueDate} class="stor-field-control mt-1 h-11 w-full min-w-0 px-3" /></label>
                <label class="min-w-0 text-sm">Due<input type="date" bind:value={dueDate} class="stor-field-control mt-1 h-11 w-full min-w-0 px-3" /></label>
            </div>

            <datalist id="received-invoice-suppliers">{#each activeParties(parties) as party (party.id)}<option value={party.name}>{party.ico ? `${party.name} · IČO ${party.ico}` : party.name}</option>{/each}</datalist>

            <div class="block text-sm">
                <div class="flex items-center justify-between gap-2">
                    <span id="received-expense-type-label">Expense type (optional)</span>
                    {#if expenseAiEnabled}
                        <SuggestButton label="Suggest an expense type" busy={expenseState === 'busy'} disabled={!supplierName.trim()} onclick={() => void suggestExpense(true)} />
                    {/if}
                </div>
                <ChoiceChips class="mt-1.5" label="Expense type" options={allTypes ? EXPENSE_TYPES.map((type) => ({ value: type.value as string, label: type.label })) : typeChips} value={expenseType} onChange={chooseExpenseType} more={allTypes ? undefined : 'All'} onMore={() => (allTypes = true)} />
                <div class="mt-1.5 flex min-h-5 items-center" aria-live="polite">
                    {#if appliedExpense}
                        <SuggestionMark
                            kind={appliedExpense.origin.kind}
                            reason={appliedExpense.origin.kind === 'history' ? expenseTypeHistoryReason(appliedExpense.origin.via) : ''}
                        />
                    {:else if offeredExpense}
                        <SuggestionChip label={expenseTypeLabel(offeredExpense.expenseType)} onclick={() => { if (offeredExpense) { expenseTouched = true; applyExpenseSuggestion(offeredExpense); } }} />
                    {:else if expenseState === 'none'}
                        <span class="text-[11px] leading-4 text-[var(--stor-muted-text)]">No suggestion for this supplier.</span>
                    {:else if expenseState === 'unavailable'}
                        <span class="text-[11px] leading-4 text-[var(--stor-muted-text)]">Suggestions aren’t available right now.</span>
                    {/if}
                </div>
            </div>

            <label class="block text-sm">Amount including VAT · {currency}
                <input type="text" inputmode="decimal" placeholder="0" bind:value={amount} class="stor-field-control mt-1 h-11 w-full px-3 text-base tabular-nums" />
            </label>
            {#if enteredAmount > 0}
                <div class="space-y-2 rounded-xl bg-[var(--stor-surface-muted)] p-4 text-sm tabular-nums">
                    {#if vat != null && vat > 0}
                        <div class="flex justify-between text-[var(--stor-muted-text)]"><span>VAT</span>{formatInvoiceAmount(vat, currency)}</div>
                    {/if}
                    <div class="flex justify-between font-semibold"><span>Total</span>{formatInvoiceAmount(enteredAmount, currency)}</div>
                </div>
            {/if}

            {#if !notesOpen && !description}
                <FoldLine bind:open={notesOpen} tone="link" summary="Description" />
            {:else}
                <label class="block text-sm">Description (optional)<textarea rows="2" bind:value={description} onblur={() => void suggestExpense()} class="stor-field-control mt-1 w-full px-3 py-2"></textarea></label>
            {/if}
        </form>
    </div>
    {/key}

    {#snippet footer()}
        {#if phone.current && hasPdf}
            <Button variant="secondary" onclick={() => preview = !preview}>
                <IconFile class="h-4 w-4" /> {preview ? 'Back to fields' : 'PDF'}
            </Button>
        {/if}
        {#if !phone.current || !showPreview}
            {#if reviewing && queue.length}
                <Button variant="secondary" disabled={saving || advancing} onclick={() => void advanceReview()}>Skip</Button>
            {:else}
                <Button variant="secondary" disabled={saving} onclick={closeEditor}>Cancel</Button>
            {/if}
            <Button type="submit" form="received-invoice-form" disabled={saving || advancing || uploadWidget?.isReading()}>
                {saving ? 'Saving…' : reviewing && complete() && queue.length ? 'Save & next' : !complete() ? 'Save for review' : editing ? 'Save changes' : 'Save received invoice'}
            </Button>
        {/if}
    {/snippet}
</CommandDrawer>

<TypeInvoicesSheet show={typeSheetOpen && isActive} onClose={() => (typeSheetOpen = false)} onApply={applyExpenseTypes} />

<CommandConfirmDialog
    show={pendingRemoval !== null}
    title={pendingRemoval?.count === 1 ? 'Remove received invoice?' : `Remove ${pendingRemoval?.count ?? 0} received invoices?`}
    message={pendingRemoval?.count === 1
        ? `Remove ${pendingRemoval?.label}? The original PDF is retained in the log.`
        : `Remove these ${pendingRemoval?.count ?? 0} received invoices? The original PDFs are retained in the log.`}
    onConfirm={async () => { const pending = pendingRemoval; pendingRemoval = null; if (pending) await removeMany(pending.ids); }}
    onCancel={() => (pendingRemoval = null)}
/>

<CommandConfirmDialog
    show={duplicatePrompt !== null}
    title="Possible duplicate invoice"
    message={duplicatePrompt ? duplicatePromptMessage(duplicatePrompt.matches, 'supplier') : ''}
    confirmLabel="Import anyway"
    tone="primary"
    onConfirm={() => resolveDuplicate(true)}
    onCancel={() => resolveDuplicate(false)}
/>
