import http from "k6/http";
import exec from "k6/execution";
import crypto from "k6/crypto";
import { Rate, Trend } from "k6/metrics";

const rate = Number(__ENV.RATE);
const stores = Number(__ENV.STORES);
const unexpected = new Rate("unexpected");
const workload = new Trend("workload", true);
const first = new Trend("first_5s", true);
const warm = new Trend("remaining_25s", true);
export function teardown() {
	console.log(
		"Cumulative pool acquisition time",
		http
			.get("http://api:8080/metrics", { tags: { op: "metrics" } })
			.body.trim(),
	);
}
const names = ["catalog", "search", "stock", "simple", "checkout", "dashboard"];
const thresholds = {
	unexpected: ["rate<0.005"],
	dropped_iterations: ["count==0"],
};
for (const name of names)
	thresholds[`http_req_duration{op:${name}}`] = ["p(99)<5000"];
export const options = {
	scenarios: {
		load: {
			executor: "constant-arrival-rate",
			rate,
			timeUnit: "1s",
			duration: "30s",
			preAllocatedVUs: 48,
			gracefulStop: "5s",
		},
	},
	summaryTrendStats: ["avg", "p(95)", "p(99)"],
	thresholds,
};
function id(key) {
	return crypto
		.md5(key, "hex")
		.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
}
export default function () {
	const i = exec.scenario.iterationInTest;
	const batch = Math.floor(i / 19);
	const slot = i % 19;
	const n = 1 + ((batch + slot) % stores);
	const op =
		names[
			slot < 10 ? 0 : slot < 13 ? 1 : slot < 15 ? 2 : slot < 17 ? 3 : slot - 13
		];
	const key = rate * 10000 + i;
	const params = { tags: { op, name: op }, timeout: "5s" };
	const base = "http://api:8080";
	let response;
	if (op === "simple" || op === "dashboard") {
		params.cookies = { "__Host-session": `fixture${n}` };
		const path =
			op === "simple" ? "store" : `stores/${id(`store${n}`)}/dashboard`;
		response = http.get(`${base}/api/v1/${path}`, params);
	} else {
		response = http.post(`${base}/load/${op}/${n}/${key}`, null, params);
	}
	(i < rate * 5 ? first : warm).add(response.timings.duration);
	workload.add(response.timings.duration);
	unexpected.add(response.status !== 200, { op });
	if (response.status !== 200 && i < 40) console.error(op, response.status);
}
