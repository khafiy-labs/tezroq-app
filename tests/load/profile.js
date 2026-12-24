import http from "k6/http";
import exec from "k6/execution";
import crypto from "k6/crypto";
import { Rate, Trend } from "k6/metrics";

const full = __ENV.PROFILE === "full";
const stores = Number(__ENV.STORES || 10);
const rate = Number(__ENV.RATE || 100);
const base = __ENV.BASE_URL || "http://api:8080";
const origin = "http://localhost:5173";

// Core document 7.1. The short profile keeps the order and the rates.
const phases = [
	{ name: "cold", rate, seconds: full ? 120 : 10 },
	{ name: "steady", rate, seconds: full ? 900 : 25 },
	{ name: "peak", rate: rate * 2, seconds: full ? 120 : 10 },
	{ name: "recovery", rate, seconds: full ? 300 : 10 },
];
// Share of the traffic in percent and the p95 target of the steady phase.
const operations = {
	catalog: { share: 50, p95: 150 },
	search: { share: 15, p95: 200 },
	stock: { share: 10, p95: 100 },
	simple: { share: 10, p95: 100 },
	checkout: { share: 5, p95: 300 },
	dashboard: { share: 5, p95: 300 },
	webhook: { share: 5, p95: 100 },
};
const slots = Object.entries(operations).flatMap(([op, { share }]) =>
	Array(share).fill(op),
);

const unexpected = new Rate("unexpected");
const pool = new Trend("pool_acquired");
const outbox = new Trend("outbox_age_seconds");

const scenarios = {};
const thresholds = {
	unexpected: ["rate<0.005"],
	dropped_iterations: ["count==0"],
	pool_acquired: ["max>=0"],
	outbox_age_seconds: ["max>=0"],
};
let start = 0;
let first = 0;
for (const phase of phases) {
	scenarios[phase.name] = {
		executor: "constant-arrival-rate",
		rate: phase.rate,
		duration: `${phase.seconds}s`,
		startTime: `${start}s`,
		preAllocatedVUs: 100,
		gracefulStop: "5s",
		tags: { phase: phase.name },
		env: { FIRST: String(first) },
	};
	start += phase.seconds;
	first += phase.rate * phase.seconds;
	for (const [op, { p95 }] of Object.entries(operations)) {
		// Only the full profile is long enough to judge the latency targets.
		const limit = full && phase.name === "steady" ? p95 : 60000;
		thresholds[`http_req_duration{op:${op},phase:${phase.name}}`] = [
			`p(95)<${limit}`,
		];
		thresholds[`unexpected{op:${op},phase:${phase.name}}`] = ["rate<=1"];
	}
}
scenarios.monitor = {
	executor: "constant-arrival-rate",
	exec: "monitor",
	rate: 1,
	timeUnit: "5s",
	duration: `${start}s`,
	preAllocatedVUs: 2,
	tags: { phase: "monitor" },
};
export const options = {
	scenarios,
	thresholds,
	summaryTrendStats: ["count", "med", "p(95)", "p(99)", "max"],
};

// The same IDs as md5(text)::uuid in v1.sql.
function id(key) {
	return crypto
		.md5(key, "hex")
		.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
}
const json = { "Content-Type": "application/json", Origin: origin };
function buyer(n) {
	return Object.assign(
		{
			Cookie: `__Host-session=buyer${n}`,
			"X-Telegram-User": String(1000000 + n),
		},
		json,
	);
}
function order(variant, revision) {
	return JSON.stringify({
		lines: [{ variant_id: id(`variant${variant}`), quantity: "1" }],
		name: "Load",
		phone: "+998900000000",
		delivery: null,
		recipient: null,
		pricing_revision: revision,
	});
}

// The price revision depends on the variant and the price, not on the store.
export function setup() {
	const revisions = [];
	for (let variant = 1; variant <= 5; variant++) {
		const response = http.post(
			`${base}/api/v1/shop/load-1/checkout/preview`,
			order(variant, ""),
			{ headers: buyer(0), tags: { op: "setup" } },
		);
		if (response.status !== 200)
			exec.test.abort(`preview ${response.status} ${response.body}`);
		revisions.push(response.json("pricing_revision"));
	}
	return revisions;
}

export default function (revisions) {
	const i = Number(__ENV.FIRST) + exec.scenario.iterationInTest;
	const batch = Math.floor(i / 100);
	// 37 and 100 have no common factor, so each batch has the exact shares.
	const op = slots[(i * 37) % 100];
	const n = 1 + ((batch + i) % stores);
	const params = { tags: { op, name: op }, timeout: "10s", headers: {} };
	const seller = { Cookie: `__Host-session=fixture${n}` };
	const shop = `${base}/api/v1/shop/load-${n}`;
	const store = `${base}/api/v1/stores/${id(`store${n}`)}`;
	// One order or update for each checkout and webhook of the test.
	const nth = batch * 5 + (((i * 37) % 100) % 5);
	let response;
	let expected = 200;
	switch (op) {
		case "catalog":
			response = http.get(`${shop}/products?limit=20`, params);
			break;
		case "search":
			response = http.get(
				`${shop}/products?limit=20&q=Product%20${1 + (i % 1000)}`,
				params,
			);
			break;
		case "stock":
			params.headers = seller;
			response = http.get(
				`${store}/inventory?warehouse_id=${id(`warehouse${n}`)}&all=true`,
				params,
			);
			break;
		case "simple":
			params.headers = seller;
			response = http.get(`${base}/api/v1/store`, params);
			break;
		case "dashboard":
			params.headers = seller;
			response = http.get(`${store}/dashboard`, params);
			break;
		case "checkout":
			// A buyer can hold only a few unpaid orders, so each order has its own.
			params.headers = buyer(nth % 10000);
			params.headers["Idempotency-Key"] = `load-${nth}`;
			response = http.post(
				`${shop}/checkout`,
				order(1 + (nth % 5), revisions[nth % 5]),
				params,
			);
			expected = 201;
			break;
		case "webhook":
			// The seller starts the work on one of the 500 confirmed orders of v1.sql.
			params.headers = {
				"Content-Type": "application/json",
				"X-Telegram-Bot-Api-Secret-Token": "load-fixture",
			};
			response = http.post(
				`${base}/api/v1/webhooks/telegram/1`,
				JSON.stringify({
					update_id: nth,
					callback_query: {
						id: String(nth),
						from: { id: n },
						data: `process:${id(`order${1 + (nth % 500)}`)}:1`,
					},
				}),
				params,
			);
			break;
	}
	const failed = response.status !== expected;
	unexpected.add(failed, { op });
	if (failed && exec.vu.iterationInScenario < 2)
		console.error(op, response.status, String(response.body).slice(0, 200));
}

export function monitor() {
	const response = http.get(`${base}/metrics`, {
		tags: { op: "metrics", name: "metrics" },
	});
	unexpected.add(response.status !== 200, { op: "metrics" });
	const read = (name) =>
		Number(
			(new RegExp(`^tezroq_${name} (.+)$`, "m").exec(response.body) || [])[1],
		);
	if (response.status === 200) {
		pool.add(read("pgxpool_acquired"));
		outbox.add(read("oldest_pending_seconds"));
	}
}

export function handleSummary({ metrics }) {
	const ms = (value) => value.toFixed(1).padStart(9);
	const lines = [
		`profile=${full ? "full" : "short"} rate=${rate}/${rate * 2} stores=${stores}`,
		"phase     operation   requests  errors   p50 ms   p95 ms   p99 ms  target p95",
	];
	for (const phase of phases)
		for (const [op, { p95 }] of Object.entries(operations)) {
			const tags = `{op:${op},phase:${phase.name}}`;
			const time = metrics[`http_req_duration${tags}`]?.values;
			const errors = metrics[`unexpected${tags}`]?.values;
			if (!time?.count) continue;
			lines.push(
				`${phase.name.padEnd(9)} ${op.padEnd(10)} ${String(time.count).padStart(9)} ${String(errors?.passes).padStart(7)}${ms(time.med)}${ms(time["p(95)"])}${ms(time["p(99)"])} ${String(p95).padStart(11)}`,
			);
		}
	const { rate: share, passes } = metrics.unexpected.values;
	lines.push(
		`unexpected=${passes} (${(share * 100).toFixed(3)}%) dropped=${metrics.dropped_iterations?.values.count || 0}`,
		`pool acquired max=${metrics.pool_acquired?.values.max} outbox age max=${metrics.outbox_age_seconds?.values.max}s`,
	);
	for (const [name, metric] of Object.entries(metrics))
		for (const [rule, result] of Object.entries(metric.thresholds || {}))
			if (!result.ok) lines.push(`FAILED ${name} ${rule}`);
	return { stdout: `${lines.join("\n")}\n` };
}
