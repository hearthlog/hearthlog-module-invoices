<script lang="ts">
    import IconAlert from "~icons/mdi/alert-circle-outline";
    import IconDownload from "~icons/mdi/download-outline";
    import IconLoading from "~icons/mdi/loading";
    import IconOpenInNew from "~icons/mdi/open-in-new";
    import { Button } from "@hearthlog/sdk/ui";
    import type { ReceivedInvoice } from "../../data/invoices.js";
    import { getReceivedPdf } from "../../invoices/received-file-store.js";

    let {
        invoice = null,
        file = null,
        active = true,
    }: {
        invoice?: ReceivedInvoice | null;
        file?: File | null;
        active?: boolean;
    } = $props();

    let url = $state<string | null>(null);
    let loading = $state(false);
    let error = $state("");
    let attempt = $state(0);
    const fileName = $derived(file?.name || invoice?.file_name || "invoice.pdf");

    $effect(() => {
        void attempt;
        if (!active || (!file && !invoice)) return;
        let cancelled = false;
        let objectUrl: string | null = null;
        loading = true;
        error = "";
        url = null;
        const source = file ? Promise.resolve(file) : getReceivedPdf(invoice!);
        source.then((blob) => {
            if (cancelled) return;
            objectUrl = URL.createObjectURL(blob);
            url = objectUrl;
        }).catch((cause) => {
            if (!cancelled) error = cause instanceof Error ? cause.message : "The PDF could not be loaded.";
        }).finally(() => {
            if (!cancelled) loading = false;
        });
        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    });
</script>

<div class="flex min-h-0 flex-1 flex-col">
    <div
        class="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2 sm:px-4"
    >
        <p class="min-w-0 flex-1 truncate text-xs text-[var(--stor-muted-text)]">
            {fileName}
        </p>
        {#if url}
            <div class="flex shrink-0 items-center gap-1.5">
                <a
                    class="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-[var(--stor-ink)] transition hover:bg-[var(--stor-surface-muted)]"
                    href={url}
                    download={fileName}
                >
                    <IconDownload class="h-4 w-4" />
                    Download
                </a>
                <a
                    class="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-[var(--stor-ink)] transition hover:bg-[var(--stor-surface-muted)]"
                    href={url}
                    target="_blank"
                    rel="noopener"
                >
                    <IconOpenInNew class="h-4 w-4" />
                    Open
                </a>
            </div>
        {/if}
    </div>

    <div
        class="relative min-h-0 flex-1 overflow-y-auto bg-stone-200/70 dark:bg-stone-900/50"
    >
        {#if loading || (!url && !error)}
            <div
                class="flex h-full min-h-[16rem] flex-col items-center justify-center gap-3 p-6"
                role="status"
                aria-live="polite"
            >
                <IconLoading
                    class="h-8 w-8 animate-spin text-[var(--stor-muted-text)]"
                />
                <p class="text-sm font-medium text-[var(--stor-ink)]">
                    Loading invoice…
                </p>
            </div>
        {:else if error}
            <div
                class="flex h-full min-h-[16rem] flex-col items-center justify-center gap-4 p-6 text-center"
                role="alert"
            >
                <IconAlert class="h-8 w-8 text-[var(--stor-negative)]" />
                <p class="max-w-md text-sm text-[var(--stor-ink)]">{error}</p>
                <Button size="sm" onclick={() => attempt++}>Retry</Button>
            </div>
        {:else if url}
            <iframe
                class="h-full min-h-[16rem] w-full border-0 bg-white"
                title="Received invoice PDF"
                src={url + "#toolbar=0&navpanes=0&view=FitH"}
            ></iframe>
        {/if}
    </div>
</div>
