import { AlertDialog } from "@base-ui/react/alert-dialog";
import { zodResolver } from "@hookform/resolvers/zod";
import { cva, type VariantProps } from "class-variance-authority";
import {
	Camera,
	ChevronDown,
	Plus,
	RotateCw,
	TriangleAlert,
	X,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import {
	createElement,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { type UseFormRegisterReturn, useForm } from "react-hook-form";
import { Button } from "./button";
import { cn } from "./cn";
import {
	type FormMessages,
	formSchema,
	toFormData,
	uzMessages,
} from "./form-schema";

export const controlClass =
	"mt-1.5 block w-full min-w-0 rounded-sm border border-border bg-panel px-3.5 py-2.5 type-input text-ink placeholder:text-muted focus-visible:border-focus focus-visible:ring-4 focus-visible:ring-accent-soft focus-visible:outline-1 focus-visible:outline-offset-0 user-invalid:border-danger aria-invalid:border-danger";
const fileControl = cn(
	controlClass,
	"type-small file:me-3 file:rounded-xs file:border-0 file:bg-accent-soft file:px-3 file:py-1.5 file:font-semibold file:text-link",
);
export const fieldLabel = "flex min-w-0 flex-col type-small font-semibold";

export function Select({
	className,
	multiple,
	children,
	...props
}: ComponentProps<"select">) {
	const box = useRef<HTMLSpanElement>(null);
	// The browser copies the chosen option here, but not when only its text changes, for example with the language.
	useLayoutEffect(() => {
		const shown = box.current?.querySelector("selectedcontent");
		const text =
			box.current?.querySelector("select")?.selectedOptions[0]?.text ?? "";
		if (shown && shown.textContent !== text) shown.textContent = text;
	});
	if (multiple)
		return (
			<select {...props} multiple className={cn(controlClass, className)}>
				{children}
			</select>
		);
	return (
		<span ref={box} className="relative block min-w-0">
			<select
				{...props}
				className={cn(
					controlClass,
					"tz-select peer mt-0 cursor-pointer appearance-none truncate border-divider pe-10 hover:border-accent disabled:cursor-wait disabled:text-muted",
					className,
				)}
			>
				<button type="button">{createElement("selectedcontent")}</button>
				{children}
			</select>
			<ChevronDown
				aria-hidden="true"
				strokeWidth={1.8}
				className="pointer-events-none absolute end-3 top-1/2 size-5 -translate-y-1/2 text-muted peer-open:rotate-180 peer-open:text-link"
			/>
		</span>
	);
}
export type Field = {
	name: string;
	label: string;
	when?: { field: string; equals: string | boolean };
	required?: boolean;
} & (
	| { kind: "text" | "number"; min?: number; max?: number }
	| { kind: "date" | "time"; min?: string; max?: string }
	| { kind: "select" | "multi-select"; options: string[] }
	| { kind: "money" | "quantity" | "checkbox" | "image" }
);

type Input = Omit<ComponentProps<"input">, "type"> & {
	/** Unit at the end of the control, for example "so‘m" or "kg". */
	affix?: string;
};
function NumberInput({ className, affix, ...props }: Input) {
	const input = (
		<input
			{...props}
			className={cn(
				controlClass,
				"text-end tabular-nums",
				affix && "mt-0 pe-20",
				className,
			)}
			inputMode="decimal"
		/>
	);
	if (!affix) return input;
	return (
		<span className="relative mt-1.5 block min-w-0">
			{input}
			<span
				aria-hidden="true"
				className="pointer-events-none absolute end-3.5 top-1/2 max-w-14 -translate-y-1/2 truncate font-normal text-muted"
			>
				{affix}
			</span>
		</span>
	);
}
export function MoneyInput(props: Input) {
	return (
		<NumberInput
			pattern="[0-9]{1,16}([.,][0-9]{1,2})?"
			placeholder="125000.00"
			{...props}
		/>
	);
}
export function QuantityInput(props: Input) {
	return (
		<NumberInput
			pattern="[0-9]{1,14}([.,][0-9]{1,6})?"
			placeholder="1.000000"
			{...props}
		/>
	);
}
/** Label, control, hint and error of one field. `children` puts the given props on the control. */
export function FormField({
	label,
	required,
	hint,
	error,
	inline,
	labelClassName,
	children,
}: {
	label: string;
	required?: boolean;
	hint?: string;
	error?: string;
	/** Puts the control before the label, for a checkbox. */
	inline?: boolean;
	/** Styles the label text, for example to hide it below a column header. */
	labelClassName?: string;
	children: (props: {
		id: string;
		"aria-invalid"?: true;
		"aria-describedby"?: string;
	}) => ReactNode;
}) {
	const id = useId();
	const described = [hint && `${id}-hint`, error && `${id}-error`]
		.filter(Boolean)
		.join(" ");
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<label
				htmlFor={id}
				className={
					inline
						? "flex min-w-0 flex-row-reverse items-center justify-end gap-2 type-small font-semibold"
						: fieldLabel
				}
			>
				<span className={cn("text-ink", labelClassName)}>
					{label}
					{required && (
						<span aria-hidden="true" className="ms-0.5 text-danger">
							*
						</span>
					)}
				</span>
				{children({
					id,
					"aria-invalid": error ? true : undefined,
					"aria-describedby": described || undefined,
				})}
			</label>
			{hint && (
				<span id={`${id}-hint`} className="type-small text-muted">
					{hint}
				</span>
			)}
			{error && (
				<span
					id={`${id}-error`}
					className="flex items-start gap-1.5 type-small text-danger"
				>
					<TriangleAlert
						aria-hidden="true"
						size={14}
						className="mt-0.5 shrink-0"
					/>
					<span className="min-w-0">{error}</span>
				</span>
			)}
		</div>
	);
}
/**
 * Label, control and error for one schema field. Inside DynamicForm it gets the
 * react-hook-form registration and the error message; alone it renders a plain
 * named control with native constraints.
 */
export function FieldRenderer({
	field,
	registration,
	error,
}: {
	field: Field;
	registration?: UseFormRegisterReturn;
	error?: string;
}) {
	const { label, kind, name, required } = field;
	function control(aria: { id: string }) {
		const props = { name, ...registration, required, ...aria };
		switch (kind) {
			case "money":
				return <MoneyInput {...props} />;
			case "quantity":
				return <QuantityInput {...props} />;
			case "text":
				return (
					<input
						{...props}
						className={controlClass}
						pattern=".*\S.*"
						minLength={field.min}
						maxLength={field.max}
					/>
				);
			case "number":
			case "date":
			case "time":
				return (
					<input
						{...props}
						className={controlClass}
						type={kind}
						min={field.min}
						max={field.max}
						step={kind === "number" ? "any" : undefined}
					/>
				);
			case "checkbox":
				return (
					<input
						{...props}
						className="size-4.5 accent-accent"
						type="checkbox"
					/>
				);
			case "image":
				return (
					<input
						{...props}
						className={fileControl}
						type="file"
						accept="image/*"
					/>
				);
			case "select":
			case "multi-select":
				return (
					<Select {...props} multiple={kind === "multi-select"}>
						{kind === "select" && <option value="" />}
						{field.options.map((value) => (
							<option key={value} value={value}>
								{value}
							</option>
						))}
					</Select>
				);
			default:
				throw new Error("Unknown field kind");
		}
	}
	return (
		<FormField
			label={label}
			required={required}
			error={error}
			inline={kind === "checkbox"}
		>
			{control}
		</FormField>
	);
}

export function visibleFields(fields: Field[], data: FormData) {
	const schema = new Map(fields.map((field) => [field.name, field]));
	if (schema.size !== fields.length) throw new Error("Duplicate field");
	const visible = new Map<string, boolean>();
	const visiting = new Set<string>();
	function visit({ name, when }: Field): boolean {
		if (visiting.has(name)) throw new Error("Cyclic dependency");
		const cached = visible.get(name);
		if (cached !== undefined) return cached;
		let show = true;
		if (when) {
			const parent = schema.get(when.field);
			if (!parent) throw new Error("Unknown dependency");
			visiting.add(name);
			show =
				visit(parent) &&
				(typeof when.equals === "boolean"
					? data.has(parent.name) === when.equals
					: data.getAll(parent.name).includes(when.equals));
			visiting.delete(name);
		}
		visible.set(name, show);
		return show;
	}
	return fields.filter(visit);
}
/**
 * Form built from a field schema. Validation runs in react-hook-form with a Zod
 * schema made from the visible fields; the first invalid field gets focus.
 * Hidden (conditional) fields are unregistered and never submitted. onSubmit
 * receives the browser FormData of the form.
 */
export function DynamicForm({
	fields,
	children,
	onSubmit,
	messages = uzMessages,
	className = "my-6 grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] items-start gap-4",
}: {
	className?: string;
	fields: Field[];
	children: ReactNode;
	onSubmit: (data: FormData) => void;
	messages?: FormMessages;
}) {
	const form = useRef<HTMLFormElement>(null);
	const latest = useRef({ fields, messages });
	latest.current = { fields, messages };
	const {
		register,
		handleSubmit,
		watch,
		reset,
		formState: { errors },
	} = useForm<Record<string, unknown>>({
		shouldUnregister: true,
		shouldFocusError: true,
		resolver: (values, context, options) => {
			const { fields: all, messages: text } = latest.current;
			const shown = visibleFields(all, toFormData(values, all));
			return zodResolver(formSchema(shown, text))(values, context, options);
		},
	});
	const shown = visibleFields(fields, toFormData(watch(), fields));
	return (
		<form
			ref={form}
			noValidate
			className={className}
			onReset={() => reset()}
			onSubmit={handleSubmit(() => {
				if (form.current) onSubmit(new FormData(form.current));
			})}
		>
			{shown.map((field) => (
				<FieldRenderer
					key={field.name}
					field={field}
					registration={register(field.name)}
					error={errors[field.name]?.message?.toString()}
				/>
			))}
			{children}
		</form>
	);
}
export const imageTypes = ["image/png", "image/jpeg", "image/webp"];
export type MediaItem = {
	key: string;
	name: string;
	/** State in words, for example "Yuklanmoqda, 62%". */
	text: string;
	preview?: string;
	/** 0–100 while the file uploads. */
	percent?: number;
	error?: boolean;
	retry?: boolean;
};
function hasFiles(e: { dataTransfer: DataTransfer | null }) {
	return !!e.dataTransfer?.types.includes("Files");
}
/**
 * List of images with a file button and a drop area. It only shows the items:
 * the owner checks the files, uploads them and gives the state back as text.
 */
export function MediaUploader({
	label,
	dropText,
	hint,
	items,
	disabled,
	readOnly,
	onFiles,
	onRemove,
	onRetry,
	removeLabel,
	retryLabel,
}: {
	label: string;
	/** Continues the label where a mouse can drop files. */
	dropText: string;
	hint: string;
	items: MediaItem[];
	disabled?: boolean;
	/** Shows the images without any action. */
	readOnly?: boolean;
	onFiles: (files: File[]) => void;
	onRemove: (key: string) => void;
	onRetry: (key: string) => void;
	removeLabel: (name: string) => string;
	retryLabel: (name: string) => string;
}) {
	const [over, setOver] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const choose = useRef<HTMLButtonElement>(null);
	const hintId = useId();
	useEffect(() => {
		// The browser opens a file that misses the area, and the form is lost.
		const stay = (e: DragEvent) => {
			if (hasFiles(e)) e.preventDefault();
		};
		window.addEventListener("dragover", stay);
		window.addEventListener("drop", stay);
		return () => {
			window.removeEventListener("dragover", stay);
			window.removeEventListener("drop", stay);
		};
	}, []);
	const action = "size-(--size-tap) shrink-0 p-0";
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the button does the same with a keyboard.
		<div
			className="grid min-w-0 gap-2"
			onDragOver={(e) => {
				if (hasFiles(e) && !disabled && !readOnly) setOver(true);
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null))
					setOver(false);
			}}
			onDrop={(e) => {
				if (!hasFiles(e)) return;
				e.preventDefault();
				setOver(false);
				if (!disabled && !readOnly) onFiles([...e.dataTransfer.files]);
			}}
		>
			{items.length > 0 && (
				<ul className="m-0 grid min-w-0 list-none gap-x-6 p-0 md:grid-cols-2">
					{items.map((item) => (
						<li
							key={item.key}
							className="flex min-w-0 items-center gap-3 border-t border-divider py-3"
						>
							<span
								className={cn(
									"relative grid size-18 shrink-0 place-items-center overflow-hidden rounded-sm bg-panel-sunken text-muted",
									item.error && "bg-danger-soft text-danger",
								)}
							>
								{item.error ? (
									<TriangleAlert aria-hidden="true" size={22} />
								) : item.preview ? (
									<img
										src={item.preview}
										alt=""
										className="size-full object-cover"
									/>
								) : (
									<Camera aria-hidden="true" size={22} />
								)}
								{item.percent !== undefined && (
									<span
										aria-hidden="true"
										className="absolute inset-x-1.5 bottom-1.5 h-1 overflow-hidden rounded-full bg-panel"
									>
										<span
											className="block h-full bg-accent"
											style={{ width: `${item.percent}%` }}
										/>
									</span>
								)}
							</span>
							<span className="grid min-w-0 flex-1 gap-0.5">
								<span className="truncate font-semibold text-ink">
									{item.name}
								</span>
								<span
									role={item.error ? "alert" : undefined}
									className={cn(
										"type-small",
										item.error ? "text-danger" : "text-muted",
									)}
								>
									{item.text}
								</span>
							</span>
							{item.retry && !readOnly && (
								<Button
									variant="ghost"
									className={action}
									disabled={disabled}
									aria-label={retryLabel(item.name)}
									onClick={() => {
										onRetry(item.key);
										choose.current?.focus();
									}}
								>
									<RotateCw aria-hidden="true" size={20} />
								</Button>
							)}
							{!readOnly && (
								<Button
									variant="ghost"
									className={cn(action, "text-muted")}
									disabled={disabled}
									aria-label={removeLabel(item.name)}
									onClick={() => {
										onRemove(item.key);
										choose.current?.focus();
									}}
								>
									<X aria-hidden="true" size={20} />
								</Button>
							)}
						</li>
					))}
				</ul>
			)}
			{!readOnly && (
				<>
					<input
						ref={input}
						hidden
						type="file"
						multiple
						accept={imageTypes.join(",")}
						aria-label={label}
						disabled={disabled}
						onChange={(e) => {
							onFiles([...(e.target.files ?? [])]);
							// The same file can be selected again.
							e.target.value = "";
						}}
					/>
					<button
						ref={choose}
						type="button"
						disabled={disabled}
						aria-describedby={hintId}
						className={cn(
							"flex min-h-(--size-tap) w-full items-center justify-center gap-2 rounded-sm border border-dashed border-border bg-panel px-4 type-body text-ink hover:bg-panel-sunken disabled:cursor-not-allowed disabled:text-on-disabled md:min-h-24",
							over && "border-accent bg-accent-soft",
						)}
						onClick={() => input.current?.click()}
					>
						<Camera aria-hidden="true" size={20} className="shrink-0" />
						<span>
							<strong>{label}</strong>
							<span className="max-md:hidden"> {dropText}</span>
						</span>
					</button>
					<span id={hintId} className="type-small text-muted">
						{hint}
					</span>
				</>
			)}
		</div>
	);
}
const chip =
	"inline-flex min-h-(--size-tap) max-w-full items-center rounded-full border border-divider bg-panel type-small font-semibold text-ink";
/** Values of one attribute as chips. A comma or Enter ends a value. */
export function VariantBuilder({
	label,
	values,
	onChange,
	add,
	openerLabel,
	addLabel,
	removeLabel,
	locked,
	error,
}: {
	/** Names the group and the input for a screen reader. */
	label: string;
	values: string[];
	onChange: (values: string[]) => void;
	/** Text of the button that opens the input. */
	add: string;
	openerLabel?: string;
	addLabel: string;
	removeLabel: (value: string) => string;
	/** Values that can not be removed. New values can always be added. */
	locked?: boolean | ((value: string) => boolean);
	error?: string;
}) {
	const [text, setText] = useState<string>();
	const opener = useRef<HTMLButtonElement>(null);
	const apply = useRef<HTMLButtonElement>(null);
	const errorId = useId();
	const fixed = (value: string) =>
		typeof locked === "function" ? locked(value) : !!locked;
	function commit(typed: string) {
		const next = [
			...new Set([
				...values,
				...typed
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean),
			]),
		];
		if (next.length > values.length) onChange(next);
	}
	return (
		<fieldset
			aria-label={label}
			className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0"
		>
			{values.map((value) => (
				<span key={value} className={cn(chip, fixed(value) ? "px-4" : "ps-4")}>
					<span className="min-w-0 truncate">{value}</span>
					{!fixed(value) && (
						<button
							type="button"
							aria-label={removeLabel(value)}
							className="grid size-(--size-tap) shrink-0 place-items-center rounded-full border-0 bg-transparent p-0 text-muted hover:text-ink"
							onClick={() => {
								onChange(values.filter((other) => other !== value));
								opener.current?.focus();
							}}
						>
							<X aria-hidden="true" size={16} />
						</button>
					)}
				</span>
			))}
			{text === undefined ? (
				<button
					ref={opener}
					type="button"
					data-invalid={error ? true : undefined}
					aria-label={addLabel}
					aria-describedby={error ? errorId : undefined}
					className={cn(
						chip,
						"gap-1.5 border-dashed border-border px-4 text-link hover:bg-accent-soft",
						error && "border-danger",
					)}
					onClick={() => setText("")}
				>
					<Plus aria-hidden="true" size={16} />
					{openerLabel ?? add}
				</button>
			) : (
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<input
						// The seller just opened this input.
						ref={(node) => {
							if (node && !node.dataset.ready) {
								node.dataset.ready = "true";
								node.focus();
							}
						}}
						aria-label={addLabel}
						autoComplete="off"
						className={cn(
							controlClass,
							"mt-0 min-h-(--size-tap) w-36 rounded-full",
						)}
						value={text}
						onChange={(e) => {
							const typed = e.target.value;
							if (!typed.includes(",")) return setText(typed);
							const end = typed.lastIndexOf(",");
							commit(typed.slice(0, end));
							setText(typed.slice(end + 1).trimStart());
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								commit(text);
								setText("");
							} else if (e.key === "Escape") {
								setText(undefined);
								requestAnimationFrame(() => opener.current?.focus());
							}
						}}
						onBlur={(e) => {
							if (e.relatedTarget === apply.current) return;
							commit(text);
							setText(undefined);
						}}
					/>
					<Button
						ref={apply}
						type="button"
						variant="secondary"
						aria-label={addLabel + ": " + add}
						disabled={!text.trim()}
						className="min-h-(--size-tap)"
						onMouseDown={(e) => e.preventDefault()}
						onClick={() => {
							commit(text);
							setText(undefined);
							requestAnimationFrame(() => opener.current?.focus());
						}}
					>
						<Plus aria-hidden="true" size={16} />
						{add}
					</Button>
				</div>
			)}
			{error && (
				<span id={errorId} className="w-full type-small text-danger">
					{error}
				</span>
			)}
		</fieldset>
	);
}
export function FilterBar({
	label,
	onChange,
}: {
	label: string;
	onChange: (query: string) => void;
}) {
	return (
		<label className={cn(fieldLabel, "mt-6 max-w-md")}>
			<span className="text-ink">{label}</span>
			<input
				className={controlClass}
				type="search"
				onChange={(e) => onChange(e.target.value)}
			/>
		</label>
	);
}
export function DataTable<T extends { id: string }>({
	rows,
	columns,
	empty,
	plain,
}: {
	rows: T[];
	/** Leaves out the border, for a table inside a panel. */
	plain?: boolean;
	/** `className` applies to the heading and the cells, e.g. to hide a column on a phone. */
	columns: {
		label: string;
		cell: (row: T) => ReactNode;
		className?: string;
	}[];
	empty: string;
}) {
	return rows.length ? (
		<div
			className={cn(
				"overflow-x-auto",
				!plain && "mt-4 rounded-md border border-divider bg-panel",
			)}
		>
			<table className="w-full border-collapse type-table">
				<thead>
					<tr>
						{columns.map((c) => (
							<th
								key={c.label}
								scope="col"
								className={cn(
									"bg-panel-sunken px-3 py-2.5 text-start type-caption whitespace-nowrap text-muted",
									c.className,
								)}
							>
								{c.label}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={row.id} className="hover:bg-panel-sunken">
							{columns.map((c) => (
								<td
									key={c.label}
									className={cn(
										"border-t border-divider px-3 py-2.5 text-start align-middle",
										c.className,
									)}
								>
									{c.cell(row)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	) : (
		<p className="mt-4 type-body text-muted">{empty}</p>
	);
}
export const badgeVariants = cva(
	"status-badge inline-flex h-6 items-center gap-1.5 rounded-full ps-2 pe-2.5 type-caption whitespace-nowrap before:size-1.5 before:rounded-full before:bg-current",
	{
		variants: {
			tone: {
				neutral: "bg-neutral-soft text-muted",
				warning: "bg-warning-soft text-warning",
				info: "bg-info-soft text-info",
				accent: "bg-accent text-on-accent",
				success: "bg-success-soft text-success",
				danger: "bg-danger-soft text-danger",
			},
		},
		defaultVariants: { tone: "neutral" },
	},
);
export type Tone = NonNullable<VariantProps<typeof badgeVariants>["tone"]>;

const tones: Record<string, Tone> = {
	pending: "warning",
	partial: "warning",
	held: "warning",
	awaiting_pickup: "warning",
	quoted: "warning",
	review: "warning",
	expired: "warning",
	confirmed: "info",
	processing: "info",
	assigned: "info",
	in_transit: "info",
	committed: "info",
	active: "info",
	ready: "accent",
	handed_over: "success",
	handed_over_unpaid: "warning",
	accepted: "accent",
	completed: "success",
	paid: "success",
	delivered: "success",
	picked_up: "success",
	consumed: "success",
	converted: "success",
	published: "success",
	cancelled: "danger",
	failed: "danger",
	returned: "danger",
	rejected: "danger",
	full: "danger",
};
/** Maps a status code to its badge tone; unknown codes stay neutral. */
export function toneOf(status: string): Tone {
	return tones[status] ?? "neutral";
}

/** Status label. Always pass the translated word: colour alone never carries the state. */
export function StatusBadge({
	children,
	tone,
}: {
	children: ReactNode;
	tone?: Tone;
}) {
	return <span className={badgeVariants({ tone })}>{children}</span>;
}
export function PermissionGate({
	allowed,
	children,
	fallback = null,
}: {
	allowed: boolean;
	children: ReactNode;
	fallback?: ReactNode;
}) {
	return allowed ? children : fallback;
}
export const FeatureGate = PermissionGate;
export function ActivityTimeline({
	events,
}: {
	events: { id: string; time: string; text: string }[];
}) {
	return (
		<ol className="mt-4 list-none p-0">
			{events.map((e) => (
				<li
					key={e.id}
					className="relative pb-4 ps-6 type-small text-ink before:absolute before:start-[5px] before:top-1 before:size-2.5 before:rounded-full before:border-2 before:border-border before:bg-panel after:absolute after:start-[9.5px] after:top-4.5 after:bottom-0.5 after:w-px after:bg-divider last:pb-0 last:after:hidden first:before:border-accent first:before:bg-accent"
				>
					<time className="text-muted" dateTime={e.time}>
						{e.time.slice(11, 19)} UTC
					</time>{" "}
					· {e.text}
				</li>
			))}
		</ol>
	);
}
/** A bottom sheet on a phone and a window in the middle of a wider screen. */
export const sheetClass =
	"fixed inset-x-0 bottom-0 z-50 max-h-dvh overflow-y-auto rounded-t-lg bg-panel-raised px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom),var(--tg-safe-bottom,0px))] text-ink shadow-pop [overflow-wrap:anywhere] md:inset-x-auto md:top-1/2 md:bottom-auto md:left-1/2 md:w-[26rem] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-md md:p-5";
export function SheetGrip() {
	return (
		<span
			aria-hidden="true"
			className="mx-auto h-1 w-9 shrink-0 rounded-full bg-divider md:hidden"
		/>
	);
}
/**
 * Confirmation for risky actions. Escape and Cancel call onCancel. Then the
 * focus returns to the element that had it before.
 */
export function ConfirmDialog({
	title,
	text,
	error,
	busy,
	cancel,
	confirm,
	confirmDisabled,
	other,
	onConfirm,
	onCancel,
	finalFocus,
	tone = "primary",
	children,
}: {
	title: string;
	text?: string;
	/** Why the action failed. The dialog stays open. */
	error?: string;
	/** Disables the buttons while the confirmed action runs. */
	busy?: boolean;
	cancel: string;
	confirm: string;
	/** The confirmed action is not possible now, but the others are. */
	confirmDisabled?: boolean;
	/** A second way out, for example to leave without a save. */
	other?: { label: string; onClick: () => void };
	onConfirm: () => void;
	onCancel: () => void;
	finalFocus?: ComponentProps<typeof AlertDialog.Popup>["finalFocus"];
	tone?: "primary" | "danger";
	/** Fields of the action, between the text and the buttons. */
	children?: ReactNode;
}) {
	const button = "min-h-(--size-tap) flex-[1_1_9rem]";
	const confirmButton = (
		<Button
			type="submit"
			variant={tone}
			disabled={busy || confirmDisabled}
			className={cn(button, other && "flex-[1_0_100%]")}
		>
			{confirm}
		</Button>
	);
	return (
		<AlertDialog.Root
			open
			onOpenChange={(open) => {
				if (!open && !busy) onCancel();
			}}
		>
			<AlertDialog.Portal>
				<AlertDialog.Backdrop className="fixed inset-0 z-40 bg-scrim" />
				<AlertDialog.Popup finalFocus={finalFocus} className={sheetClass}>
					<form
						noValidate
						className="flex flex-col gap-3"
						onSubmit={(e) => {
							e.preventDefault();
							// React sends the event of a portal to the form around it too.
							e.stopPropagation();
							onConfirm();
						}}
					>
						<SheetGrip />
						<AlertDialog.Title className="m-0 type-heading text-ink">
							{title}
						</AlertDialog.Title>
						{text && (
							<AlertDialog.Description className="m-0 text-muted">
								{text}
							</AlertDialog.Description>
						)}
						{children}
						{error && (
							<p role="alert" className="m-0 type-small text-danger">
								{error}
							</p>
						)}
						<div className="mt-1 flex flex-wrap gap-2">
							{other && confirmButton}
							{other && (
								<Button
									variant="secondary"
									disabled={busy}
									className={cn(button, "text-danger")}
									onClick={other.onClick}
								>
									{other.label}
								</Button>
							)}
							<AlertDialog.Close
								disabled={busy}
								render={<Button variant="secondary" className={button} />}
							>
								{cancel}
							</AlertDialog.Close>
							{!other && confirmButton}
						</div>
					</form>
				</AlertDialog.Popup>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
}
