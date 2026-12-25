import type { Tone } from "./components";

/** The facts that show how far an order is. Lists and pages send them. */
export type OrderFacts = {
	status: string;
	/** The time when the buyer received the order. An older server sends none. */
	handed_over_at?: string | null;
	pickup?: { handed_at?: string | null } | null;
	pickup_handed_at?: string | null;
	payment?: { status: string; remaining_minor?: string };
};
export const handedOverAt = (order: OrderFacts) =>
	order.handed_over_at ?? order.pickup?.handed_at ?? order.pickup_handed_at;

/**
 * The state that people see. An order that the buyer has keeps the status
 * "ready" until its completion, so the status alone does not show the handover.
 */
export function orderStage(order: OrderFacts) {
	if (order.status !== "ready" || !handedOverAt(order)) return order.status;
	const { payment } = order;
	const unpaid = payment?.remaining_minor
		? BigInt(payment.remaining_minor) > 0n
		: !!payment && payment.status !== "paid";
	return unpaid ? "handed_over_unpaid" : "handed_over";
}
export const handedStages: Record<string, [string, string, Tone]> = {
	handed_over: ["Topshirildi", "Выдан", "success"],
	handed_over_unpaid: [
		"Topshirildi · To‘lov kutilmoqda",
		"Выдан · Ожидает оплаты",
		"warning",
	],
};

/** The status changes together with the handover, oldest first. */
export function orderHistory<T extends { status: string; at: string }>(
	order: OrderFacts & { history?: T[] | null },
) {
	const events: { status: string; at: string }[] = [...(order.history ?? [])];
	const handed = handedOverAt(order);
	if (!handed) return events;
	const next = events.findIndex((e) => Date.parse(e.at) > Date.parse(handed));
	events.splice(next < 0 ? events.length : next, 0, {
		status: "handed_over",
		at: handed,
	});
	return events;
}
