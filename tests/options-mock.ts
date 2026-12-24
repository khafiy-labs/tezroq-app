// Checkout options of contracts/openapi/buyer.yaml.
const option = (option_id: string, name: string) => ({
	option_id,
	name,
	price_minor: "0" as string | null,
	currency: "UZS",
	required_fields: [] as string[],
	expires_at: null,
});

export const pickup = {
	...option("aaaaaaaa-0000-5000-8000-000000000001", "Olib ketish"),
	type: "pickup",
	free_from_minor: "0",
	zones: [],
	pickup_point: { address: "Chilonzor 9, 12-uy", hours: "Har kuni 9:00–20:00" },
};
/** Delivery with a fee for each zone. */
export const delivery = (zones: Record<string, string>) => ({
	...option("aaaaaaaa-0000-5000-8000-000000000002", "Yetkazish"),
	type: "delivery",
	price_minor: null,
	required_fields: ["phone", "address", "zone"],
	free_from_minor: "0",
	zones: Object.entries(zones).map(([zone, fee_minor]) => ({
		zone,
		fee_minor,
	})),
	pickup_point: null,
});
export const cash = {
	...option("bbbbbbbb-0000-5000-8000-000000000001", "Naqd pul"),
	type: "cash",
	due_minor: "0",
	instruction: "",
	details: null,
};
export const transfer = {
	...option(
		"bbbbbbbb-0000-5000-8000-000000000002",
		"Karta yoki hisobga o‘tkazma",
	),
	type: "transfer",
	due_minor: "13250000",
	instruction: "Izohga buyurtma raqamini yozing",
	details: {
		kind: "card",
		holder: "ALI VALIYEV",
		account_mask: "•••• 3333",
		bank: "Sinov bank",
	},
};

/** The part of the store answer that tells how the store sells. */
export const sells = (...fulfillment_options: object[]) => ({
	sales_path: "direct",
	consultation: false,
	fulfillment_options,
});
/** The options in the answer to a preview with this body. */
export const offered = (
	body: { delivery?: object },
	payment_options: object[] = [cash],
) => ({
	fulfillment_option_id: (body.delivery ? delivery({}) : pickup).option_id,
	fulfillment_options: [pickup, delivery({})],
	payment_options,
});
