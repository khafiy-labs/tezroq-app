export type QuoteLine = {
	variant_id?: string;
	name: string;
	quantity: number;
	unit_minor: string;
	discount_minor: string;
	unit: string;
	options?: string[];
};
export type PriceOffer = {
	id: string;
	inquiry_id: string;
	version: number;
	status: string;
	valid_until: string;
	order_id?: string | null;
	agreement: {
		lines: QuoteLine[];
		fulfillment: "pickup" | "delivery";
		address: string;
		phone?: string;
		delivery_minor: string;
		ready_at: string;
		requested_date?: string;
		slot_id?: string;
		slot_units?: number;
		payment_method?: string;
		method: string;
		timing: "receipt" | "advance" | "full";
		advance_percent: number;
		advance_basis?: "total" | "merchandise";
		advance_fixed_minor?: string;
		deadlines?: { individual_payment_minutes: number };
		total_minor: string;
		due_minor: string;
		currency: string;
	};
};
export const quoteMethod = (method: string, ru: boolean) =>
	method === "cash"
		? ru
			? "При получении"
			: "Olganda to‘lov"
		: method === "transfer"
			? ru
				? "Перевод на карту или счёт"
				: "Bank yoki kartaga o‘tkazma"
			: "CLICK";

export type OrderWork = {
	requested_date?: string;
	ready_at?: string;
	scheduled: boolean;
	custom_lines?: {
		name: string;
		quantity: string;
		unit: string;
		total_minor: string;
	}[];
};
export type ProductionTask = {
	id: string;
	version: number;
	status: "queued" | "active" | "review" | "ready";
	history: {
		version: number;
		status: string;
		reason?: string;
		at: string;
		legacy_snapshot?: boolean;
	}[];
};
