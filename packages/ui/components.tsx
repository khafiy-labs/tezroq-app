import { useId, useState } from "react";
import type { ReactNode } from "react";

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

type Input = Pick<Field, "name" | "required"> & { id?: string };
export function MoneyInput(props: Input) {
	return (
		<input
			{...props}
			inputMode="decimal"
			pattern="[0-9]{1,16}([.,][0-9]{1,2})?"
			placeholder="125000.00"
		/>
	);
}
export function QuantityInput(props: Input) {
	return (
		<input
			{...props}
			inputMode="decimal"
			pattern="[0-9]{1,14}([.,][0-9]{1,6})?"
			placeholder="1.000000"
		/>
	);
}
export function FieldRenderer({ field }: { field: Field }) {
	const { label, kind, name, required } = field;
	const props = { name, required, id: useId() };
	function control() {
		switch (kind) {
			case "money":
				return <MoneyInput {...props} />;
			case "quantity":
				return <QuantityInput {...props} />;
			case "text":
				return (
					<input
						{...props}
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
						type={kind}
						min={field.min}
						max={field.max}
						step={kind === "number" ? "any" : undefined}
					/>
				);
			case "checkbox":
				return <input {...props} type="checkbox" />;
			case "image":
				return <input {...props} type="file" accept="image/*" />;
			case "select":
			case "multi-select":
				return (
					<select {...props} multiple={kind === "multi-select"}>
						{kind === "select" && <option value="" />}
						{field.options.map((value) => (
							<option key={value} value={value}>
								{value}
							</option>
						))}
					</select>
				);
			default:
				throw new Error("Unknown field kind");
		}
	}
	return (
		<label htmlFor={props.id}>
			{label}
			{control()}
		</label>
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
export function DynamicForm({
	fields,
	children,
	onSubmit,
}: {
	fields: Field[];
	children: ReactNode;
	onSubmit: (data: FormData) => void;
}) {
	const [values, setValues] = useState(() => new FormData());
	const shown = visibleFields(fields, values);
	return (
		<form
			onChange={(event) => {
				const data = new FormData(event.currentTarget);
				const active = new FormData();
				for (const field of visibleFields(fields, data)) {
					for (const value of data.getAll(field.name))
						active.append(field.name, value);
				}
				setValues(active);
			}}
			onReset={() => setValues(new FormData())}
			onSubmit={(event) => {
				event.preventDefault();
				onSubmit(new FormData(event.currentTarget));
			}}
		>
			{shown.map((field) => (
				<FieldRenderer key={field.name} field={field} />
			))}
			{children}
		</form>
	);
}
export function MediaUploader({
	label,
	onSelect,
}: {
	label: string;
	onSelect: (file: File | undefined) => void;
}) {
	return (
		<label>
			{label}
			<input
				type="file"
				accept="image/png,image/jpeg,image/webp"
				onChange={(e) => onSelect(e.target.files?.[0])}
			/>
		</label>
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
		<label>
			{label}
			<input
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
			<output>{values.join(" · ")}</output>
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
		<label>
			{label}
			<input type="search" onChange={(e) => onChange(e.target.value)} />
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
		<div style={{ overflowX: "auto" }}>
			<table>
				<thead>
					<tr>
						{columns.map((c) => (
							<th key={c.label} scope="col">
								{c.label}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={row.id}>
							{columns.map((c) => (
								<td key={c.label}>{c.cell(row)}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	) : (
		<p>{empty}</p>
	);
}
export function StatusBadge({ children }: { children: ReactNode }) {
	return <strong className="badge">{children}</strong>;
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
		<ol>
			{events.map((e) => (
				<li key={e.id}>
					<time dateTime={e.time}>{e.time.slice(11, 19)} UTC</time> · {e.text}
				</li>
			))}
		</ol>
	);
}
export function ConfirmDialog({
	title,
	cancel,
	confirm,
	onConfirm,
	onCancel,
}: {
	title: string;
	cancel: string;
	confirm: string;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	return (
		<dialog
			aria-label={title}
			ref={(node) => {
				if (node && !node.open) node.showModal();
			}}
			onCancel={onCancel}
		>
			<p>{title}</p>
			<button type="button" onClick={onCancel}>
				{cancel}
			</button>{" "}
			<button type="button" onClick={onConfirm}>
				{confirm}
			</button>
		</dialog>
	);
}
