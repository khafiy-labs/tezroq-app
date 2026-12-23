import type { ComponentProps } from "react";
import { cn } from "./cn";

const SCALE = 1_000_000n;
export function toMicro(value: string) {
	if (!/^\d+([.,]\d{1,6})?$/.test(value)) return undefined;
	const [whole, fraction = ""] = value.replace(",", ".").split(".");
	return BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, "0"));
}
export function fromMicro(micro: bigint) {
	const whole = micro / SCALE;
	const fraction = (micro % SCALE)
		.toString()
		.padStart(6, "0")
		.replace(/0+$/, "");
	return fraction ? `${whole}.${fraction}` : `${whole}`;
}
/** Adds `step` to a decimal string without floating point and clamps to [min, max]. */
export function stepQuantity(
	value: string,
	step: string,
	direction: 1 | -1,
	min = "0",
	max?: string,
) {
	const current = toMicro(value) ?? 0n;
	const delta = toMicro(step) ?? SCALE;
	let next = current + delta * BigInt(direction);
	const low = toMicro(min) ?? 0n;
	if (next < low) next = low;
	const high = max === undefined ? undefined : toMicro(max);
	if (high !== undefined && next > high) next = high;
	return fromMicro(next);
}

/** − / + quantity control for pieces (step 1) and weight (e.g. step 0.25 kg). */
export function QuantityStepper({
	label,
	value,
	onChange,
	step = "1",
	min = "0",
	max,
	unit,
	decrease,
	increase,
	large,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	step?: string;
	min?: string;
	max?: string;
	unit?: string;
	decrease: string;
	increase: string;
	large?: boolean;
}) {
	const micro = toMicro(value);
	const atMin = micro !== undefined && micro <= (toMicro(min) ?? 0n);
	const maxMicro = max === undefined ? undefined : toMicro(max);
	const atMax =
		micro !== undefined && maxMicro !== undefined && micro >= maxMicro;
	const button = cn(
		"border-0 bg-transparent p-0 text-xl text-ink disabled:cursor-not-allowed disabled:bg-disabled disabled:text-on-disabled",
		large ? "w-(--size-tap)" : "w-(--size-control)",
	);
	return (
		<fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
			<legend className="mb-1.5 p-0 type-small font-semibold text-ink">
				{label}
			</legend>
			<div
				className={cn(
					"inline-flex w-fit items-stretch overflow-hidden rounded-sm border border-border bg-panel focus-within:border-focus",
					large ? "min-h-(--size-tap)" : "min-h-(--size-control)",
				)}
			>
				<button
					type="button"
					className={button}
					aria-label={decrease}
					disabled={atMin}
					onClick={() => onChange(stepQuantity(value, step, -1, min, max))}
				>
					−
				</button>
				<input
					aria-label={label}
					inputMode="decimal"
					className="w-18 border-x border-y-0 border-divider bg-transparent text-center type-input font-semibold text-ink tabular-nums outline-none"
					value={value.replace(".", ",")}
					onChange={(e) => onChange(e.target.value.replace(",", "."))}
				/>
				{unit && (
					<span className="self-center px-3 type-body text-muted">{unit}</span>
				)}
				<button
					type="button"
					className={button}
					aria-label={increase}
					disabled={atMax}
					onClick={() => onChange(stepQuantity(value, step, 1, min, max))}
				>
					+
				</button>
			</div>
		</fieldset>
	);
}

/** On/off control. The children are its label, and the whole row is the touch target. */
export function Switch({
	className,
	children,
	...props
}: Omit<ComponentProps<"input">, "type" | "role" | "checked"> & {
	checked: boolean;
}) {
	return (
		<label className={cn("flex min-h-(--size-tap) items-center", className)}>
			{children}
			<input
				{...props}
				type="checkbox"
				role="switch"
				aria-checked={props.checked}
				className="relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-border transition-colors duration-150 after:absolute after:top-0.5 after:start-0.5 after:size-4 after:rounded-full after:bg-panel after:transition-[inset-inline-start] after:duration-150 checked:bg-accent checked:after:start-4.5 checked:after:bg-on-accent disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none motion-reduce:after:transition-none"
			/>
		</label>
	);
}

/** Option × value matrix (e.g. colour × size); each switch turns one combination on or off. */
export function VariantMatrix({
	caption,
	corner,
	rows,
	columns,
	enabled,
	locked,
	onToggle,
	summary,
}: {
	caption: string;
	corner: string;
	rows: string[];
	columns: string[];
	enabled: (row: string, column: string) => boolean;
	/** A locked combination cannot change. */
	locked?: (row: string, column: string) => boolean;
	onToggle: (row: string, column: string, on: boolean) => void;
	summary?: string;
}) {
	return (
		<div className="relative min-w-0 overflow-x-auto rounded-md border border-divider bg-panel">
			<table className="w-full border-collapse type-table">
				<caption className="sr-only">{caption}</caption>
				<thead>
					<tr>
						<th
							scope="col"
							className="sticky start-0 z-1 bg-panel-sunken px-3 py-2.5 text-start type-caption text-muted"
						>
							{corner}
						</th>
						{columns.map((c) => (
							<th
								key={c}
								scope="col"
								className="bg-panel-sunken px-2.5 py-2.5 text-start type-caption text-muted"
							>
								{c}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => (
						<tr key={r}>
							<th
								scope="row"
								className="sticky start-0 z-1 max-w-40 border-t border-divider bg-panel px-3 text-start font-semibold wrap-anywhere text-ink"
							>
								{r}
							</th>
							{columns.map((c) => (
								<td key={c} className="border-t border-divider p-0">
									<Switch
										className="px-2.5"
										aria-label={`${r} ${c}`}
										checked={enabled(r, c)}
										disabled={locked?.(r, c)}
										onChange={(e) => onToggle(r, c, e.target.checked)}
									/>
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			{summary && (
				<p className="m-0 border-t border-divider px-3 py-2 type-small text-muted">
					{summary}
				</p>
			)}
		</div>
	);
}

/** The same switches as a list, for one attribute or for more than two. */
export function VariantList({
	caption,
	items,
	onToggle,
	summary,
}: {
	caption: string;
	items: { key: string; name: string; on: boolean; locked?: boolean }[];
	onToggle: (key: string, on: boolean) => void;
	summary?: string;
}) {
	return (
		<div className="min-w-0">
			<ul aria-label={caption} className="m-0 list-none p-0">
				{items.map(({ key, name, on, locked }) => (
					<li key={key} className="border-t border-divider">
						<Switch
							className="justify-between gap-3"
							checked={on}
							disabled={locked}
							onChange={(e) => onToggle(key, e.target.checked)}
						>
							<span
								className={cn("min-w-0 wrap-anywhere", !on && "text-muted")}
							>
								{name}
							</span>
						</Switch>
					</li>
				))}
			</ul>
			{summary && (
				<p className="m-0 border-t border-divider pt-2 type-small text-muted">
					{summary}
				</p>
			)}
		</div>
	);
}
