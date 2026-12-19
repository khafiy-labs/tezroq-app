import { useId } from "react";
import type { ReactNode } from "react";

type Field = {
	name: string;
	label: string;
	kind: "text" | "money" | "quantity";
	required?: boolean;
};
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
	const { label, kind, ...input } = field;
	const props = { ...input, id: useId() };
	return (
		<label htmlFor={props.id}>
			{label}
			{kind === "money" ? (
				<MoneyInput {...props} />
			) : kind === "quantity" ? (
				<QuantityInput {...props} />
			) : (
				<input {...props} pattern=".*\S.*" />
			)}
		</label>
	);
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
	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				onSubmit(new FormData(event.currentTarget));
			}}
		>
			{fields.map((field) => (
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
