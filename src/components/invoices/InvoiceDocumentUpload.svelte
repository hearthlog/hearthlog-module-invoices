<script lang="ts" module>
    import type { ExtractionResult } from '../../invoices/extraction/types.js';

    /** A document selected for upload/import, paired with what the reader found. */
    export interface ExtractedDocumentPayload {
        result: ExtractionResult;
        xml: string | null;
        file: File;
        origin: 'embedded' | 'separate';
    }
</script>

<script lang="ts">
    import { onDestroy } from 'svelte';
    import IconFilePdf from '~icons/mdi/file-pdf-box';
    import IconFileUpload from '~icons/mdi/file-upload-outline';
    import { Button, Notice } from '@hearthlog/sdk/ui';
    import { readIsdocFromPdf } from '../../invoices/extraction/pdf-extract.js';
    import { readIsdocFile } from '../../invoices/extraction/isdoc.js';
    import { readInvoiceWithAi } from '../../invoices/extraction/ai.js';
    import type { ExtractionWarning } from '../../invoices/extraction/types.js';

    /**
     * Shared drag-and-drop PDF dropzone + local ISDOC / AI extraction card
     * reused by both Issued Import and Received Upload drawers.
     */
    let {
        existingFileName = '',
        validatePdf,
        onFileSelected,
        onExtracted,
        disabled = false,
        hint = 'PDF, up to 25 MiB. The original is kept with the invoice.',
        label = 'Choose or drop invoice PDF',
    }: {
        existingFileName?: string;
        validatePdf: (file: File) => Promise<void>;
        onFileSelected: (file: File | null) => void;
        onExtracted: (payload: ExtractedDocumentPayload) => void;
        disabled?: boolean;
        hint?: string;
        label?: string;
    } = $props();

    let file = $state<File | null>(null);
    let fileError = $state('');
    let status = $state<'idle' | 'reading' | 'found' | 'none' | 'unreadable'>('idle');
    let notice = $state('');
    let warnings = $state<ExtractionWarning[]>([]);
    let run = 0;
    let dragging = $state(false);
    let aiBusy = $state(false);
    let aiDisabled = $state(false);
    let aiFound = $state(false);
    let aiNotice = $state('');
    let aiProvider = $state('');
    let aiModel = $state('');
    let origin = $state<'embedded' | 'separate' | null>(null);
    let isdocFileBusy = $state(false);
    let isdocFileError = $state('');

    onDestroy(() => { run += 1; });

    export function isReading(): boolean {
        return status === 'reading' || isdocFileBusy || aiBusy;
    }

    export function reset(): void {
        run += 1;
        file = null;
        fileError = '';
        status = 'idle';
        notice = '';
        warnings = [];
        aiBusy = false;
        aiFound = false;
        aiNotice = '';
        aiProvider = '';
        aiModel = '';
        origin = null;
        isdocFileBusy = false;
        isdocFileError = '';
    }

    function clearExtraction(): void {
        run += 1;
        status = 'idle';
        notice = '';
        warnings = [];
        aiBusy = false;
        aiFound = false;
        aiNotice = '';
        aiProvider = '';
        aiModel = '';
        origin = null;
        isdocFileBusy = false;
        isdocFileError = '';
    }

    function apply(result: ExtractionResult, xml: string | null, source: 'embedded' | 'separate'): void {
        if (!file) return;
        origin = source;
        status = 'found';
        warnings = result.warnings;
        notice = '';
        onExtracted({ result, xml, file, origin: source });
    }

    async function handleFileChange(selected: File | null): Promise<void> {
        file = selected;
        fileError = '';
        clearExtraction();
        onFileSelected(null);
        if (!selected) return;
        const current = ++run;
        status = 'reading';
        try {
            await validatePdf(selected);
        } catch (error) {
            if (current !== run) return;
            status = 'idle';
            fileError = error instanceof Error ? error.message : 'Choose a valid PDF file.';
            file = null;
            onFileSelected(null);
            return;
        }
        if (current !== run) return;
        onFileSelected(selected);
        try {
            const outcome = await readIsdocFromPdf(selected);
            if (current !== run) return;
            if (outcome.kind === 'unreadable') {
                status = 'unreadable';
                notice = outcome.message;
                return;
            }
            if (outcome.kind === 'none') {
                status = 'none';
                return;
            }
            apply(outcome.result, outcome.xml, 'embedded');
        } catch {
            if (current !== run) return;
            status = 'none';
        }
    }

    async function handleIsdocFileChange(selected: File | null): Promise<void> {
        if (!selected || isdocFileBusy) return;
        isdocFileError = '';
        isdocFileBusy = true;
        try {
            const current = run;
            const outcome = await readIsdocFile(selected);
            if (current !== run) return;
            if (outcome.kind === 'invalid') {
                isdocFileError = outcome.message;
                return;
            }
            apply(
                {
                    ...outcome.result,
                    metadata: { ...outcome.result.metadata, origin: 'separate' },
                },
                outcome.xml,
                'separate',
            );
        } catch {
            isdocFileError = 'The ISDOC file could not be read.';
        } finally {
            isdocFileBusy = false;
        }
    }

    async function readWithAi(): Promise<void> {
        if (!file || aiBusy || aiDisabled) return;
        aiBusy = true;
        aiFound = false;
        aiNotice = '';
        try {
            const current = run;
            const outcome = await readInvoiceWithAi(file);
            if (current !== run) return;
            if (outcome.kind === 'found') {
                apply(
                    {
                        source: 'ai',
                        invoice: outcome.invoice,
                        warnings: outcome.warnings,
                        metadata: {
                            provider: outcome.provider,
                            model: outcome.model,
                            ...(outcome.usage ? {
                                promptTokenCount: outcome.usage.promptTokenCount,
                                candidatesTokenCount: outcome.usage.candidatesTokenCount,
                                thoughtsTokenCount: outcome.usage.thoughtsTokenCount,
                                totalTokenCount: outcome.usage.totalTokenCount,
                            } : {}),
                        },
                    },
                    null,
                    origin ?? 'embedded',
                );
                aiFound = true;
                aiProvider = outcome.provider;
                aiModel = outcome.model;
            } else if (outcome.kind === 'offline') {
                aiNotice = 'Connect to the internet to read with AI.';
            } else if (outcome.kind === 'unavailable') {
                aiDisabled = true;
                aiNotice = outcome.message;
            } else {
                aiNotice = outcome.message;
            }
        } finally {
            aiBusy = false;
        }
    }

    function handleDrop(event: DragEvent): void {
        event.preventDefault();
        dragging = false;
        if (disabled) return;
        const dropped = event.dataTransfer?.files?.[0] ?? null;
        if (dropped) void handleFileChange(dropped);
    }

    const displayFileName = $derived(file?.name ?? existingFileName);
    const subtitleText = $derived(
        status === 'reading'
            ? 'Looking for an attached ISDOC on this device…'
            : status === 'found' || aiFound
              ? aiFound
                  ? `Filled by AI (${aiProvider}${aiModel ? ` ${aiModel}` : ''}) — check the values`
                  : origin === 'separate'
                    ? 'Filled from uploaded ISDOC — review the values'
                    : 'Filled from attached ISDOC — review the values'
              : displayFileName
                ? 'PDF kept with the invoice'
                : hint,
    );
</script>

<section
    class="stor-inv-dropzone"
    data-dragging={dragging ? 'true' : undefined}
    aria-label="Invoice PDF document"
    ondragover={(event) => { event.preventDefault(); if (!disabled) dragging = true; }}
    ondragleave={() => (dragging = false)}
    ondrop={handleDrop}
>
    <label class="flex min-h-14 cursor-pointer items-center gap-3">
        <span class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--stor-negative-soft)] text-[var(--stor-negative)]">
            <IconFilePdf class="h-6 w-6" />
        </span>
        <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-semibold text-[var(--stor-ink)]">
                {displayFileName || label}
            </span>
            <span class="block text-xs {status === 'found' || aiFound ? 'text-[var(--stor-positive)]' : 'text-[var(--stor-muted-text)]'}">
                {subtitleText}
            </span>
        </span>
        <span class="shrink-0 rounded-lg bg-[var(--stor-surface-raised)] px-3 py-1.5 text-xs font-semibold text-[var(--stor-accent-text)] shadow-[var(--stor-elevation-2)]">
            {displayFileName ? 'Replace' : 'Choose'}
        </span>
        <input
            type="file"
            accept="application/pdf,.pdf"
            class="sr-only"
            {disabled}
            onchange={(event) => {
                const input = event.currentTarget;
                const picked = input.files?.[0] ?? null;
                input.value = '';
                void handleFileChange(picked);
            }}
        />
    </label>

    {#if fileError}
        <Notice tone="negative" role="alert" class="mt-3">{fileError}</Notice>
    {/if}

    {#if status === 'found' && warnings.length > 0}
        <Notice tone="warning" class="mt-3">
            <ul class="list-disc space-y-0.5 pl-4 text-xs">
                {#each warnings as warning (warning.message)}
                    <li>{warning.message}</li>
                {/each}
            </ul>
        </Notice>
    {/if}

    {#if file && status !== 'reading' && status !== 'found'}
        <div class="mt-3 rounded-xl bg-[var(--stor-surface)] p-3 text-sm" role="status">
            <p class="font-semibold text-[var(--stor-ink)]">
                {status === 'unreadable' ? 'The PDF could not be read' : 'No attached ISDOC found'}
            </p>
            <p class="mt-0.5 text-xs text-[var(--stor-muted-text)]">
                {status === 'unreadable' ? `${notice} ` : ''}Upload a separate ISDOC, read with AI, or fill the fields manually.
            </p>
            <div class="mt-2.5 flex flex-wrap items-center gap-2">
                <label class="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--stor-surface-muted)] px-3 text-xs font-semibold text-[var(--stor-ink)] transition hover:bg-[var(--stor-surface-hover)] {isdocFileBusy || disabled ? 'pointer-events-none opacity-60' : ''}">
                    <IconFileUpload class="h-4 w-4" />
                    {isdocFileBusy ? 'Reading…' : 'Upload ISDOC'}
                    <input
                        type="file"
                        class="sr-only"
                        accept=".isdoc,.xml,application/xml,text/xml"
                        onchange={(event) => {
                            const input = event.currentTarget;
                            const picked = input.files?.[0] ?? null;
                            input.value = '';
                            void handleIsdocFileChange(picked);
                        }}
                    />
                </label>
                {#if !aiDisabled}
                    <Button size="sm" variant="secondary" onclick={() => void readWithAi()} disabled={aiBusy || disabled}>
                        {aiBusy ? 'Reading…' : aiFound ? 'Read again' : 'Read with AI'}
                    </Button>
                {/if}
            </div>
            {#if isdocFileError}<Notice tone="negative" role="alert" class="mt-2">{isdocFileError}</Notice>{/if}
            {#if aiNotice}<Notice tone="warning" class="mt-2">{aiNotice}</Notice>{/if}
            {#if aiDisabled}<p class="mt-2 text-xs text-[var(--stor-muted-text)]">AI reading is not configured for this site.</p>{/if}
        </div>
    {/if}
</section>
