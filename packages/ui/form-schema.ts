import { z } from "zod";
import type { Field } from "./components";

export type FormMessages = {
	required: string;
	format: string;
	minLength: (n: number) => string;
	maxLength: (n: number) => string;
	min: (n: number | string) => string;
	max: (n: number | string) => string;
};

export const uzMessages: FormMessages = {
	required: "Majburiy maydon",
	format: "Noto‘g‘ri yozilgan, tuzating",
	minLength: (n) => `Kamida ${n} belgi`,
	maxLength: (n) => `Ko‘pi bilan ${n} belgi`,
	min: (n) => `Kamida ${n}`,
	max: (n) => `Ko‘pi bilan ${n}`,
};

export const ruMessages: FormMessages = {
	required: "Обязательное поле",
	format: "Введено неверно, исправьте",
	minLength: (n) => `Минимум ${n} символов`,
	maxLength: (n) => `Максимум ${n} символов`,
	min: (n) => `Не меньше ${n}`,
	max: (n) => `Не больше ${n}`,
};

const patterns = {
	money: /^[0-9]{1,16}([.,][0-9]{1,2})?$/,
	quantity: /^[0-9]{1,14}([.,][0-9]{1,6})?$/,
};

/** Zod schema for one field, mirroring the HTML constraints FieldRenderer sets. */
export function fieldSchema(field: Field, m: FormMessages): z.ZodType {
	const required = field.required ?? false;
	switch (field.kind) {
		case "checkbox":
			return z
				.boolean()
				.optional()
				.refine((v) => !required || v === true, m.required);
		case "multi-select":
			return z
				.array(z.string())
				.optional()
				.refine((v) => !required || (v?.length ?? 0) > 0, m.required);
		case "image":
			return z
				.any()
				.refine(
					(v) =>
						!required || (typeof v === "object" && v !== null && v.length > 0),
					m.required,
				);
		default:
			return z
				.string()
				.optional()
				.superRefine((raw, ctx) => {
					const value = raw ?? "";
					const issue = (message: string) =>
						ctx.addIssue({ code: "custom", message });
					if (value.trim() === "") {
						if (required) issue(m.required);
						return;
					}
					switch (field.kind) {
						case "text":
							if (field.min !== undefined && value.length < field.min)
								issue(m.minLength(field.min));
							else if (field.max !== undefined && value.length > field.max)
								issue(m.maxLength(field.max));
							return;
						case "number": {
							const n = Number(value);
							if (!Number.isFinite(n)) issue(m.format);
							else if (field.min !== undefined && n < field.min)
								issue(m.min(field.min));
							else if (field.max !== undefined && n > field.max)
								issue(m.max(field.max));
							return;
						}
						case "date":
						case "time":
							// ISO dates and HH:MM times compare correctly as strings.
							if (field.min !== undefined && value < field.min)
								issue(m.min(field.min));
							else if (field.max !== undefined && value > field.max)
								issue(m.max(field.max));
							return;
						case "money":
						case "quantity":
							if (!patterns[field.kind].test(value)) issue(m.format);
							return;
						case "select":
							if (!field.options.includes(value)) issue(m.format);
							return;
					}
				});
	}
}

/** Schema for the given (already visible) fields. */
export function formSchema(fields: Field[], m: FormMessages = uzMessages) {
	return z.object(
		Object.fromEntries(fields.map((f) => [f.name, fieldSchema(f, m)])),
	);
}

/** Converts form values to FormData the way the browser would submit them. */
export function toFormData(values: Record<string, unknown>, fields: Field[]) {
	const data = new FormData();
	for (const { name } of fields) {
		const value = values[name];
		if (
			value === undefined ||
			value === null ||
			value === false ||
			value === ""
		)
			continue;
		if (value === true) data.append(name, "on");
		else if (Array.isArray(value))
			for (const v of value) data.append(name, String(v));
		else if (typeof FileList !== "undefined" && value instanceof FileList)
			for (const file of value) data.append(name, file);
		else data.append(name, String(value));
	}
	return data;
}
