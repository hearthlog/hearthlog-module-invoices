<script lang="ts">
    import { validateIssuedPdf } from '../../invoices/issued-file-store.js';
    import InvoiceDocumentUpload, { type ExtractedDocumentPayload } from './InvoiceDocumentUpload.svelte';

    export type ImportedDocumentPayload = ExtractedDocumentPayload;

    let {
        onFileSelected,
        onExtracted,
        disabled = false,
    }: {
        onFileSelected: (file: File | null) => void;
        onExtracted: (payload: ImportedDocumentPayload) => void;
        disabled?: boolean;
    } = $props();
</script>

<InvoiceDocumentUpload
    label="Choose or drop issued invoice PDF"
    validatePdf={validateIssuedPdf}
    {onFileSelected}
    {onExtracted}
    {disabled}
/>
