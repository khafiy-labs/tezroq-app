import { ChevronDown } from "lucide-react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { cva, type VariantProps } from "class-variance-authority";
import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useId, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { useForm, type UseFormRegisterReturn } from "react-hook-form";
import { Button } from "./button";
import { cn } from "./cn";
import {
	formSchema,
	toFormData,
	uzMessages,
	type FormMessages,
} from "./form-schema";

export const controlClass =
	"mt-1.5 block w-full min-w-0 rounded-sm border border-border bg-panel px-3.5 py-2.5 type-input text-ink placeholder:text-muted focus-visible:border-focus focus-visible:ring-4 focus-visible:ring-accent-soft focus-visible:outline-1 focus-visible:outline-offset-0 user-invalid:border-danger";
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
	if (multiple)
		return (
			<select {...props} multiple className={cn(controlClass, className)}>
				{children}
			</select>
		);
	return (
		<span className="relative block min-w-0">
			<select
				{...props}
				className={cn(
					controlClass,
					"tz-select peer mt-0 cursor-pointer appearance-none truncate border-divider pe-10 hover:border-accent disabled:cursor-wait disabled:opacity-60",
					className,
				)}
			>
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
	children,
}: {
	label: string;
	required?: boolean;
	hint?: string;
	error?: string;
	/** Puts the control before the label, for a checkbox. */
	inline?: boolean;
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
				<span className="text-ink">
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
				<span id={`${id}-error`} className="type-small text-danger">
					{error}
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
const imageTypes = ["image/png", "image/jpeg", "image/webp"];
/**
 * One product image: JPG, PNG or WebP up to 10 MiB. Shows a preview; a wrong
 * file shows `wrongFile` and calls onSelect(undefined) without uploading.
 */
export function MediaUploader({
	label,
	onSelect,
	maxBytes = 10 * 1024 * 1024,
	wrongFile = "Faqat JPG, PNG yoki WebP, 10 MiB gacha",
}: {
	label: string;
	onSelect: (file: File | undefined) => void;
	maxBytes?: number;
	wrongFile?: string;
}) {
	const [preview, setPreview] = useState<string>();
	const [invalid, setInvalid] = useState(false);
	const errorId = useId();
	useEffect(
		() => () => {
			if (preview) URL.revokeObjectURL(preview);
		},
		[preview],
	);
	return (
		<div className="flex min-w-0 flex-col gap-2">
			<label className={fieldLabel}>
				<span className="text-ink">{label}</span>
				<input
					className={fileControl}
					type="file"
					accept={imageTypes.join(",")}
					aria-invalid={invalid || undefined}
					aria-describedby={invalid ? errorId : undefined}
					onChange={(e) => {
						const file = e.target.files?.[0];
						const ok =
							!file ||
							(imageTypes.includes(file.type) && file.size <= maxBytes);
						setInvalid(!ok);
						setPreview(ok && file ? URL.createObjectURL(file) : undefined);
						onSelect(ok ? file : undefined);
					}}
				/>
			</label>
			{preview && (
				<img
					src={preview}
					alt=""
					className="size-18 rounded-sm bg-panel-sunken object-cover"
				/>
			)}
			{invalid && (
				<span id={errorId} role="alert" className="type-small text-danger">
					{wrongFile}
				</span>
			)}
		</div>
	);
}
export function VariantBuilder({
	label,
	values,
	onChange,
}: {
	label: string;
	values: string[];
	onChange: (values: string[]) => void;
}) {
	return (
		<label className={fieldLabel}>
			<span className="text-ink">{label}</span>
			<input
				className={controlClass}
				onChange={(e) =>
					onChange([
						...new Set(
							e.target.value
								.split(",")
								.map((s) => s.trim())
								.filter(Boolean),
						),
					])
				}
			/>
			<output className="mt-1.5 type-small font-normal text-muted">
				{values.join(" · ")}
			</output>
		</label>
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
}: {
	rows: T[];
	columns: { label: string; cell: (row: T) => ReactNode }[];
	empty: string;
}) {
	return rows.length ? (
		<div className="mt-4 overflow-x-auto rounded-md border border-divider bg-panel">
			<table className="w-full border-collapse type-table">
				<thead>
					<tr>
						{columns.map((c) => (
							<th
								key={c.label}
								scope="col"
								className="bg-panel-sunken px-3 py-2.5 text-start type-caption whitespace-nowrap text-muted"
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
									className="border-t border-divider px-3 py-2.5 text-start align-middle"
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
	"inline-flex h-6 items-center gap-1.5 rounded-full ps-2 pe-2.5 type-caption whitespace-nowrap before:size-1.5 before:rounded-full before:bg-current",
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
/** Confirmation for risky actions. Escape, the backdrop's close and Cancel all call onCancel. */
export function ConfirmDialog({
	title,
	cancel,
	confirm,
	onConfirm,
	onCancel,
	tone = "primary",
}: {
	title: string;
	cancel: string;
	confirm: string;
	onConfirm: () => void;
	onCancel: () => void;
	tone?: "primary" | "danger";
}) {
	return (
		<AlertDialog.Root
			open
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
		>
			<AlertDialog.Portal>
				<AlertDialog.Backdrop className="fixed inset-0 bg-scrim" />
				<AlertDialog.Popup className="fixed top-1/2 left-1/2 flex w-[min(calc(100%-2rem),25rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-md bg-panel-raised p-5 text-ink shadow-pop">
					<AlertDialog.Title className="m-0 type-heading text-ink">
						{title}
					</AlertDialog.Title>
					<div className="mt-2 flex flex-wrap justify-end gap-2">
						<AlertDialog.Close render={<Button variant="secondary" />}>
							{cancel}
						</AlertDialog.Close>
						<Button variant={tone} onClick={onConfirm}>
							{confirm}
						</Button>
					</div>
				</AlertDialog.Popup>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
}
