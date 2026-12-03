<script lang="ts">
	import { Asterisk, Bot, Eye, Hand, History } from 'lucide-svelte';
	import type { HindsightSection } from '$lib/review/hindsight.js';

	interface Props {
		/** Null while loading. */
		section: HindsightSection | null;
		class?: string;
	}

	let { section, class: className = '' }: Props = $props();

	function fmt(seconds: number): string {
		const h = Math.floor(seconds / 3600);
		const m = Math.floor((seconds % 3600) / 60);
		return m > 0 ? `${h}h ${m}m` : `${h}h`;
	}
</script>

<div
	class="border border-border-card rounded-card shadow-card p-8 max-md:p-4 flex flex-col gap-4 {className}"
>
	<div class="flex gap-2 items-center">
		<History size={14} class="text-text-primary" />
		<span class="font-bold text-[15px] text-text-primary tracking-[-0.4px]">Hindsight</span>
	</div>

	{#if section === null}
		<div class="flex flex-col gap-3 w-full animate-pulse">
			<!-- eslint-disable-next-line @typescript-eslint/no-unused-vars -->
			{#each Array(4) as _, i (i)}
				<div class="flex items-center justify-between w-full">
					<div class="flex gap-2 items-center">
						<div class="w-[14px] h-[14px] rounded-sm bg-surface"></div>
						<div class="h-3.5 w-24 rounded bg-surface"></div>
					</div>
					<div class="h-3.5 w-12 rounded bg-surface"></div>
				</div>
			{/each}
		</div>
	{:else if section.status === 'no_account'}
		<p class="text-sm text-text-tertiary tracking-[-0.3px]">
			No Hindsight account matches this author.
		</p>
	{:else if section.status === 'unavailable'}
		<p class="text-sm text-text-tertiary tracking-[-0.3px]">Hindsight couldn't be loaded.</p>
	{:else}
		{@const total = section.report.total}
		<div class="flex flex-col gap-3 w-full">
			<div class="flex items-center justify-between w-full">
				<div class="flex gap-2 items-center">
					<Asterisk size={14} class="text-text-primary" />
					<span class="text-sm text-text-primary tracking-[-0.3px]">Effort</span>
				</div>
				<span class="font-bold text-sm text-text-primary tracking-[-0.3px]">
					{fmt(total.effortSeconds)}
				</span>
			</div>
			<div class="flex items-center justify-between w-full">
				<div class="flex gap-2 items-center">
					<Hand size={14} class="text-text-secondary" />
					<span class="text-sm text-text-secondary tracking-[-0.3px]">Hands-on</span>
				</div>
				<span class="text-sm text-text-secondary tracking-[-0.3px]"
					>{fmt(total.handsOnSeconds)}</span
				>
			</div>
			<div class="flex items-center justify-between w-full">
				<div class="flex gap-2 items-center">
					<Eye size={14} class="text-text-secondary" />
					<span class="text-sm text-text-secondary tracking-[-0.3px]">Watching</span>
				</div>
				<span class="text-sm text-text-secondary tracking-[-0.3px]"
					>{fmt(total.watchingSeconds)}</span
				>
			</div>
			<div
				class="flex items-center justify-between w-full"
				title="Agents working while nobody watched. Shown, never counted."
			>
				<div class="flex gap-2 items-center">
					<Bot size={14} class="text-text-tertiary" />
					<span class="text-sm text-text-tertiary tracking-[-0.3px]">Unattended (not counted)</span>
				</div>
				<span class="text-sm text-text-tertiary tracking-[-0.3px]"
					>{fmt(total.unattendedSeconds)}</span
				>
			</div>
		</div>
	{/if}
</div>
