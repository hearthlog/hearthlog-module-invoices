<script lang="ts">
    /**
     * Theme-native, zero-dependency SVG column/stacked-bar chart with optional
     * dashed comparison line overlay, current-period highlight band, interactive
     * hover/focus tooltip, and keyboard/click drill-through.
     */
    export interface ColumnChartSeries {
        name: string;
        data: number[];
        /** Theme token resolved directly via CSS var(), e.g. `--stor-chart-issued`. */
        colorVar: string;
        type?: 'column' | 'line';
        dashStyle?: 'Solid' | 'ShortDash' | 'Dash' | 'Dot';
        opacity?: number;
    }

    let {
        categories = [],
        series = [],
        stacked = false,
        height = 260,
        ariaLabel,
        formatValue,
        emptyMessage = 'No data for this period.',
        markerIndex = null,
        onPointClick,
    }: {
        categories: string[];
        series: ColumnChartSeries[];
        stacked?: boolean;
        height?: number;
        ariaLabel: string;
        formatValue: (value: number) => string;
        emptyMessage?: string;
        markerIndex?: number | null;
        onPointClick?: (point: { seriesIndex: number; index: number; name: string }) => void;
    } = $props();

    let host = $state<HTMLElement | null>(null);
    let width = $state(640);
    let hoveredIndex = $state<number | null>(null);

    $effect(() => {
        if (!host) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry.contentRect.width > 0) width = Math.round(entry.contentRect.width);
        });
        observer.observe(host);
        return () => observer.disconnect();
    });

    const hasData = $derived(categories.length > 0);
    const columnSeries = $derived(
        series.map((entry, seriesIndex) => ({ entry, seriesIndex })).filter((item) => (item.entry.type ?? 'column') === 'column'),
    );
    const lineSeries = $derived(
        series.map((entry, seriesIndex) => ({ entry, seriesIndex })).filter((item) => item.entry.type === 'line'),
    );

    const pad = { top: 14, right: 12, bottom: 28, left: 52 };
    const plotWidth = $derived(Math.max(120, width - pad.left - pad.right));
    const plotHeight = $derived(Math.max(110, height - pad.top - pad.bottom));

    function niceCeiling(maxVal: number): number {
        if (!Number.isFinite(maxVal) || maxVal <= 0) return 100;
        const exp = 10 ** Math.floor(Math.log10(maxVal));
        const frac = maxVal / exp;
        const step = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 2.5 ? 2.5 : frac <= 5 ? 5 : 10;
        return step * exp;
    }

    const maxValue = $derived.by(() => {
        let peak = 0;
        for (let i = 0; i < categories.length; i += 1) {
            if (stacked) {
                const sum = columnSeries.reduce((acc, item) => acc + Math.max(0, item.entry.data[i] ?? 0), 0);
                if (sum > peak) peak = sum;
            } else {
                for (const item of columnSeries) {
                    const v = Math.max(0, item.entry.data[i] ?? 0);
                    if (v > peak) peak = v;
                }
            }
            for (const item of lineSeries) {
                const v = Math.max(0, item.entry.data[i] ?? 0);
                if (v > peak) peak = v;
            }
        }
        return niceCeiling(peak);
    });

    const ticks = $derived([0, 0.25, 0.5, 0.75, 1].map((t) => maxValue * t));
    const slotWidth = $derived(categories.length > 0 ? plotWidth / categories.length : plotWidth);
    const yOf = (value: number) => pad.top + plotHeight - (Math.max(0, value) / (maxValue || 1)) * plotHeight;
    const xCenter = (index: number) => pad.left + (index + 0.5) * slotWidth;

    function axisLabel(value: number): string {
        const abs = Math.abs(value);
        if (abs >= 1_000_000) return `${(value / 1_000_000).toLocaleString('cs-CZ', { maximumFractionDigits: 1 })} M`;
        if (abs >= 1_000) return `${(value / 1_000).toLocaleString('cs-CZ', { maximumFractionDigits: 0 })} k`;
        return String(Math.round(value));
    }

    const labelStep = $derived(Math.max(1, Math.ceil((categories.length * 56) / plotWidth)));

    function dashArray(style?: ColumnChartSeries['dashStyle']): string | undefined {
        if (style === 'Dash') return '6 4';
        if (style === 'ShortDash') return '4 3';
        if (style === 'Dot') return '2 3';
        return undefined;
    }

    const tooltipLeftPct = $derived(
        hoveredIndex === null || categories.length === 0
            ? 50
            : Math.min(82, Math.max(18, ((xCenter(hoveredIndex) / width) * 100))),
    );
</script>

{#if hasData}
    <div bind:this={host} class="relative w-full select-none" onmouseleave={() => (hoveredIndex = null)}>
        {#if series.length > 1}
            <div class="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium text-[var(--stor-muted-text)]">
                {#each series as entry (entry.name)}
                    <span class="inline-flex items-center gap-1.5">
                        {#if entry.type === 'line'}
                            <span
                                class="inline-block h-0.5 w-3.5 rounded-full"
                                style:background={`var(${entry.colorVar})`}
                                style:opacity={entry.opacity ?? 0.6}
                                aria-hidden="true"
                            ></span>
                        {:else}
                            <span
                                class="inline-block h-2.5 w-2.5 rounded-[3px]"
                                style:background={`var(${entry.colorVar})`}
                                aria-hidden="true"
                            ></span>
                        {/if}
                        {entry.name}
                    </span>
                {/each}
            </div>
        {/if}

        <div class="relative">
            <svg
                viewBox={`0 0 ${width} ${height}`}
                class="block w-full overflow-visible"
                style:height={`${height}px`}
                role="img"
                aria-label={ariaLabel}
            >
                <!-- Horizontal gridlines & Y ticks -->
                {#each ticks as tick (tick)}
                    {@const y = yOf(tick)}
                    <line
                        x1={pad.left}
                        x2={pad.left + plotWidth}
                        y1={y}
                        y2={y}
                        stroke="var(--stor-border)"
                        stroke-opacity={tick === 0 ? 0.9 : 0.45}
                        stroke-width="1"
                    />
                    <text
                        x={pad.left - 8}
                        y={y + 4}
                        text-anchor="end"
                        fill="var(--stor-chart-axis, var(--stor-muted-text))"
                        font-size="11"
                        font-variant-numeric="tabular-nums"
                    >{axisLabel(tick)}</text>
                {/each}

                <!-- Highlight current period band -->
                {#if markerIndex !== null && markerIndex >= 0 && markerIndex < categories.length}
                    <rect
                        x={pad.left + markerIndex * slotWidth}
                        y={pad.top}
                        width={slotWidth}
                        height={plotHeight}
                        rx="6"
                        fill="var(--stor-accent-soft)"
                        opacity="0.7"
                    />
                {/if}

                <!-- Hover slot highlight -->
                {#if hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex < categories.length}
                    <rect
                        x={pad.left + hoveredIndex * slotWidth}
                        y={pad.top}
                        width={slotWidth}
                        height={plotHeight}
                        rx="6"
                        fill="var(--stor-surface-hover)"
                    />
                {/if}

                <!-- Bars (grouped or stacked) -->
                {#each categories as cat, catIndex (cat + ':' + catIndex)}
                    {@const groupPad = Math.min(10, slotWidth * 0.16)}
                    {@const innerWidth = Math.max(6, slotWidth - groupPad * 2)}
                    {#if stacked}
                        {@const barWidth = Math.min(44, innerWidth)}
                        {@const x = xCenter(catIndex) - barWidth / 2}
                        {@const segments = (() => {
                            let running = 0;
                            return columnSeries.map(({ entry, seriesIndex }) => {
                                const val = Math.max(0, entry.data[catIndex] ?? 0);
                                const yBottom = yOf(running);
                                running += val;
                                const yTop = yOf(running);
                                return { entry, seriesIndex, val, yTop, h: Math.max(0, yBottom - yTop) };
                            });
                        })()}
                        {#each segments as seg (seg.seriesIndex)}
                            {#if seg.h > 0}
                                <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                                <rect
                                    {x}
                                    y={seg.yTop}
                                    width={barWidth}
                                    height={seg.h}
                                    rx="2"
                                    fill={`var(${seg.entry.colorVar})`}
                                    opacity={hoveredIndex === null || hoveredIndex === catIndex ? 1 : 0.45}
                                    class={onPointClick ? 'cursor-pointer transition-opacity duration-150' : 'transition-opacity duration-150'}
                                    role={onPointClick ? 'button' : undefined}
                                    tabindex={onPointClick ? 0 : undefined}
                                    aria-label={`${cat} · ${seg.entry.name}: ${formatValue(seg.val)}`}
                                    onmouseenter={() => (hoveredIndex = catIndex)}
                                    onfocus={() => (hoveredIndex = catIndex)}
                                    onclick={() => onPointClick?.({ seriesIndex: seg.seriesIndex, index: catIndex, name: cat })}
                                    onkeydown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            onPointClick?.({ seriesIndex: seg.seriesIndex, index: catIndex, name: cat });
                                        }
                                    }}
                                />
                            {/if}
                        {/each}
                    {:else}
                        {@const count = Math.max(1, columnSeries.length)}
                        {@const gap = count > 1 ? Math.min(4, innerWidth * 0.12) : 0}
                        {@const barWidth = Math.min(34, Math.max(4, (innerWidth - gap * (count - 1)) / count))}
                        {@const totalGroupW = barWidth * count + gap * (count - 1)}
                        {@const startX = xCenter(catIndex) - totalGroupW / 2}
                        {#each columnSeries as { entry, seriesIndex }, colPos (seriesIndex)}
                            {@const val = Math.max(0, entry.data[catIndex] ?? 0)}
                            {@const y = yOf(val)}
                            {@const h = Math.max(0, pad.top + plotHeight - y)}
                            {#if h > 0}
                                <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                                <rect
                                    x={startX + colPos * (barWidth + gap)}
                                    {y}
                                    width={barWidth}
                                    height={h}
                                    rx="3"
                                    fill={`var(${entry.colorVar})`}
                                    opacity={hoveredIndex === null || hoveredIndex === catIndex ? 1 : 0.45}
                                    class={onPointClick ? 'cursor-pointer transition-opacity duration-150' : 'transition-opacity duration-150'}
                                    role={onPointClick ? 'button' : undefined}
                                    tabindex={onPointClick ? 0 : undefined}
                                    aria-label={`${cat} · ${entry.name}: ${formatValue(val)}`}
                                    onmouseenter={() => (hoveredIndex = catIndex)}
                                    onfocus={() => (hoveredIndex = catIndex)}
                                    onclick={() => onPointClick?.({ seriesIndex, index: catIndex, name: cat })}
                                    onkeydown={(e) => {
                                        if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault();
                                            onPointClick?.({ seriesIndex, index: catIndex, name: cat });
                                        }
                                    }}
                                />
                            {/if}
                        {/each}
                    {/if}

                    <!-- Invisible full-slot hover/click hit target behind text -->
                    <rect
                        x={pad.left + catIndex * slotWidth}
                        y={pad.top}
                        width={slotWidth}
                        height={plotHeight}
                        fill="transparent"
                        class={onPointClick ? 'cursor-pointer' : ''}
                        onmouseenter={() => (hoveredIndex = catIndex)}
                        onclick={() => onPointClick?.({ seriesIndex: 0, index: catIndex, name: cat })}
                    />

                    <!-- X-axis labels -->
                    {#if catIndex % labelStep === 0 || catIndex === categories.length - 1}
                        <text
                            x={xCenter(catIndex)}
                            y={pad.top + plotHeight + 18}
                            text-anchor="middle"
                            fill={markerIndex === catIndex || hoveredIndex === catIndex ? 'var(--stor-ink)' : 'var(--stor-chart-axis, var(--stor-muted-text))'}
                            font-weight={markerIndex === catIndex || hoveredIndex === catIndex ? '600' : '400'}
                            font-size="11"
                        >{cat}</text>
                    {/if}
                {/each}

                <!-- Comparison line overlays -->
                {#each lineSeries as { entry, seriesIndex } (seriesIndex)}
                    {@const points = categories
                        .map((_, idx) => ({ idx, val: entry.data[idx] }))
                        .filter((p): p is { idx: number; val: number } => typeof p.val === 'number' && Number.isFinite(p.val))
                        .map((p) => `${xCenter(p.idx)},${yOf(p.val)}`)
                        .join(' ')}
                    {#if points}
                        <polyline
                            fill="none"
                            stroke={`var(${entry.colorVar})`}
                            stroke-width="2"
                            stroke-dasharray={dashArray(entry.dashStyle)}
                            stroke-opacity={entry.opacity ?? 0.55}
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            {points}
                            pointer-events="none"
                        />
                    {/if}
                {/each}
            </svg>

            <!-- Floating hover tooltip -->
            {#if hoveredIndex !== null && categories[hoveredIndex] !== undefined}
                <div
                    class="pointer-events-none absolute top-1 z-10 min-w-[11rem] -translate-x-1/2 rounded-xl bg-[var(--stor-surface-raised)] px-3 py-2 text-xs shadow-[var(--stor-elevation-2)]"
                    style:left={`${tooltipLeftPct}%`}
                >
                    <p class="font-semibold text-[var(--stor-ink)]">{categories[hoveredIndex]}</p>
                    <ul class="mt-1 space-y-0.5">
                        {#each series as entry (entry.name)}
                            <li class="flex items-center justify-between gap-3">
                                <span class="flex items-center gap-1.5 text-[var(--stor-muted-text)]">
                                    <span class="h-2 w-2 rounded-full" style:background={`var(${entry.colorVar})`}></span>
                                    {entry.name}
                                </span>
                                <span class="font-semibold tabular-nums text-[var(--stor-ink)]">
                                    {formatValue(entry.data[hoveredIndex] ?? 0)}
                                </span>
                            </li>
                        {/each}
                    </ul>
                </div>
            {/if}
        </div>
    </div>
{:else}
    <div class="flex min-h-[11rem] items-center justify-center rounded-xl bg-[var(--stor-surface-muted)] px-6 py-8 text-center text-sm text-[var(--stor-muted-text)]">
        <p>{emptyMessage}</p>
    </div>
{/if}
