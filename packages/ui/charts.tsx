import { useState } from "react";
import { cn } from "./cn";

export type Bar = { day: string; value: bigint };
const months = [
	"yan",
	"fev",
	"mar",
	"apr",
	"may",
	"iyn",
	"iyl",
	"avg",
	"sen",
	"okt",
	"noy",
	"dek",
];
/** "24-dek" for an axis or a tooltip. Browsers have no Uzbek month names. */
export function dayText(day: string, ru: boolean) {
	const date = new Date(day + "T00:00:00");
	if (!ru) return `${date.getDate()}-${months[date.getMonth()]}`;
	return date.toLocaleDateString("ru", { day: "numeric", month: "short" });
}
/**
 * One column for each day. The whole height of a day shows its value, so a
 * small column is easy to point at.
 */
export function DayBars({
	bars,
	label,
	format,
	ru,
}: {
	bars: Bar[];
	/** Names the measure for a screen reader. */
	label: string;
	format: (value: bigint) => string;
	ru: boolean;
}) {
	const [active, setActive] = useState<number>();
	const peak = bars.reduce((max, { value }) => (value > max ? value : max), 0n);
	const total = bars.reduce((sum, { value }) => sum + value, 0n);
	const shown = active === undefined ? undefined : bars[active];
	const width = 100 / Math.max(bars.length, 1);
	return (
		<div className="grid min-w-0 gap-2">
			<div
				role="img"
				aria-label={`${label}: ${format(total)}`}
				className="relative h-44 min-w-0"
				onPointerLeave={() => setActive(undefined)}
			>
				<div className="absolute inset-x-0 top-0 border-t border-dashed border-divider" />
				<div className="absolute inset-x-0 top-1/2 border-t border-dashed border-divider" />
				<div className="absolute inset-0 flex border-b border-divider">
					{bars.map(({ day, value }, i) => (
						<div
							key={day}
							className="flex h-full min-w-0 flex-1 items-end justify-center"
							onPointerEnter={() => setActive(i)}
							onPointerDown={() => setActive(i)}
						>
							<div
								className={cn(
									"w-full max-w-6 rounded-t-xs bg-accent",
									bars.length > 45 ? "mx-px" : "mx-[12%]",
									active !== undefined && active !== i && "opacity-45",
								)}
								style={{
									height:
										peak > 0n && value > 0n
											? `max(2px, ${Number((value * 1000n) / peak) / 10}%)`
											: 0,
								}}
							/>
						</div>
					))}
				</div>
				{shown && active !== undefined && (
					<div
						className="pointer-events-none absolute top-1 z-10 grid w-max max-w-52 rounded-sm border border-divider bg-panel-raised px-3 py-2 type-small shadow-pop"
						style={
							active < bars.length / 2
								? { insetInlineStart: `${(active + 1) * width}%` }
								: { insetInlineEnd: `${(bars.length - active) * width}%` }
						}
					>
						<span className="text-muted">{dayText(shown.day, ru)}</span>
						<strong className="tabular-nums">{format(shown.value)}</strong>
					</div>
				)}
			</div>
			<div className="flex justify-between gap-3 type-caption text-muted tabular-nums">
				<span>{bars[0] && dayText(bars[0].day, ru)}</span>
				<span>
					{ru ? "Максимум" : "Eng ko‘p"} · {format(peak)}
				</span>
				<span>{bars.length > 1 && dayText(bars[bars.length - 1].day, ru)}</span>
			</div>
		</div>
	);
}
