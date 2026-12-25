import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { oneLanguage, oneLanguageFiles, rules } from "./glossary/rules";
import {
	cyrillic,
	type Found,
	type Pair,
	readGo,
	readScript,
	uzbek,
} from "./glossary/texts";

/** The issue that must replace the phrases of each file. */
type Pending = Record<string, string[]>;
const issues = ["KHA-210", "KHA-211", "KHA-212"];
const listOf = (issue: string) => `tests/glossary/${issue}.json`;
const pending = issues.flatMap((issue) => {
	if (!existsSync(listOf(issue))) return [];
	const list: Pending = JSON.parse(readFileSync(listOf(issue), "utf8"));
	return Object.entries(list).flatMap(([file, phrases]) =>
		phrases.map((phrase) => ({ issue, file, phrase })),
	);
});

const letter = /\p{L}/u;
/** The language switch names the other language in that language. */
const languageNames = new Set(["Русский", "RU", "UZ"]);
/** Uzbek puts these words after a value, and Russian puts them before it. */
const affixes = new Set(["до", "gacha", "boshqaruv panelidasiz"]);

function read(file: string, source: string): Found {
	return (file.endsWith(".go") ? readGo : readScript)(file, source);
}
const found = execFileSync(
	"git",
	[
		"ls-files",
		"--cached",
		"--others",
		"--exclude-standard",
		"apps",
		"packages",
		"internal",
	],
	{ encoding: "utf8" },
)
	.split("\n")
	.filter(
		(file) =>
			/\.(tsx?|go)$/.test(file) &&
			!/(\.d\.ts|_test\.go)$/.test(file) &&
			existsSync(file),
	)
	.map((file) => ({ file, ...read(file, readFileSync(file, "utf8")) }));

/** Why a pair is not complete. */
function problem({ uz, ru }: Pair): string | undefined {
	const [left, right] = [uz.join(" "), ru.join(" ")];
	if (languageNames.has(left) || affixes.has(left + right)) return;
	if (letter.test(left) && !letter.test(right)) return "no Russian text";
	if (letter.test(right) && !letter.test(left)) return "no Uzbek text";
	if (cyrillic.test(left)) return "Cyrillic letters in the Uzbek text";
	if (cyrillic.test(right)) return;
	if (uzbek.test(right) || (left === right && /\p{L} \p{L}/u.test(left)))
		return "no translation";
}

/** The old phrases that the texts of a file have. */
function oldPhrases({ file, texts }: { file: string; texts: Found["texts"] }) {
	return rules
		.filter((rule) => !rule.in || rule.in.test(file))
		.flatMap(({ old, find, except, uz, ru }) => {
			const text = texts.find((t) =>
				find.test(except ? t.text.replace(except, "") : t.text),
			)?.text;
			return text === undefined ? [] : [{ old, text, uz, ru }];
		});
}

function hasOneLanguage({ texts }: Pick<Found, "texts">) {
	const russian = texts.some((t) => cyrillic.test(t.text));
	const uz = texts.some(
		(t) =>
			t.language === "uz" || (!cyrillic.test(t.text) && uzbek.test(t.text)),
	);
	return russian !== uz;
}

test("each text has the two languages", () => {
	expect(found.flatMap((f) => f.pairs).length).toBeGreaterThan(2000);
	const problems = found.flatMap(({ file, pairs, missing }) => [
		...missing.map((key) => `${file}: "${key}" has one language`),
		...pairs.flatMap((pair) => {
			const reason = problem(pair);
			return reason
				? [`${file}: ${reason}: ${JSON.stringify([pair.uz, pair.ru])}`]
				: [];
		}),
	]);
	expect(problems).toEqual([]);
});

test("a file with texts in one language has a reason", () => {
	const single = found.filter(hasOneLanguage).map(({ file }) => file);
	const expected = [
		...Object.keys(oneLanguageFiles),
		...pending.filter((p) => p.phrase === oneLanguage).map((p) => p.file),
	];
	expect(single.sort()).toEqual(expected.sort());
});

test("the texts for sellers and buyers have no old phrases", () => {
	// The platform panel is for the staff of the platform.
	const used = found
		.filter(({ file }) => !file.startsWith("apps/platform/"))
		.flatMap((f) => oldPhrases(f).map((hit) => ({ file: f.file, ...hit })));
	const waits = (file: string, phrase: string) =>
		pending.some((p) => p.file === file && p.phrase === phrase);
	const problems = [
		...used
			.filter(({ file, old }) => !waits(file, old))
			.map(
				({ file, old, text, uz, ru }) =>
					`${file}: "${text}" has the old phrase "${old}". Use "${uz}" / "${ru}" (docs/glossary.md).`,
			),
		...pending
			.filter(
				({ file, phrase }) =>
					phrase !== oneLanguage &&
					!used.some((u) => u.file === file && u.old === phrase),
			)
			.map(
				({ issue, file, phrase }) =>
					`${listOf(issue)}: ${file} does not have "${phrase}" now. Remove this entry.`,
			),
	];
	expect(problems).toEqual([]);
});

test("each pending phrase has one issue", () => {
	const entries = pending.map(({ file, phrase }) => `${file}: ${phrase}`);
	expect(entries.length).toBe(new Set(entries).size);
	const names = new Set([oneLanguage, ...rules.map((rule) => rule.old)]);
	expect(pending.filter(({ phrase }) => !names.has(phrase))).toEqual([]);
});

test("the glossary document has each phrase and its new terms", () => {
	const rows = readFileSync("docs/glossary.md", "utf8")
		.split("\n")
		.filter((line) => line.startsWith("|"));
	const absent = rules.filter(
		({ old, uz, ru }) =>
			!rows.some((row) =>
				[`**${old}**`, uz, ru].every((term) => row.includes(term)),
			),
	);
	expect(absent.map((rule) => rule.old)).toEqual([]);
});

test("the reader finds pairs, tables and incomplete texts", () => {
	const script = (source: string) => read("a.tsx", source);
	const problems = (source: string) =>
		script(source).pairs.map(problem).filter(Boolean);
	expect(problems('const a = ru ? "Заказ" : "Buyurtma";')).toEqual([]);
	expect(problems('const a = ru ? "" : "Buyurtma";')).toEqual([
		"no Russian text",
	]);
	expect(problems('const a = !ru ? "" : "Заказ";')).toEqual(["no Uzbek text"]);
	expect(problems('const a = ["x", "Do‘kon", "Магазин"];')).toEqual([]);
	expect(problems('t("Do‘kon", "Do‘kon");')).toEqual(["no translation"]);
	expect(problems('t("Заказ", "Заказ");')).toEqual([
		"Cyrillic letters in the Uzbek text",
	]);
	const table = script(
		'const uz = { a: "Bir", b: "Ikki", c: { d: "" } }; const ru = { a: "Один", c: { d: "Два" } };',
	);
	expect(table.missing).toEqual(["b"]);
	expect(table.pairs.map(problem)).toEqual([undefined, "no Uzbek text"]);

	const go = readGo(
		"a.go",
		'// "Do‘kon"\nx := say(ru, "Bot tayyor", "Бот готов")\ny := say(ru, "Do‘kon", "")\nerrors.New("token failed")',
	);
	expect(go.pairs.map(problem)).toEqual([undefined, "no Russian text"]);
	expect(go.texts.map((t) => t.text)).toEqual([
		"Bot tayyor",
		"Бот готов",
		"Do‘kon",
	]);
	expect(hasOneLanguage(readGo("a.go", 'x := "Do‘kon topilmadi"'))).toBe(true);
});

test("the search ignores code and permitted names", () => {
	const old = (source: string, file = "a.tsx") =>
		oldPhrases({ file, ...read(file, source) }).map((hit) => hit.old);
	expect(old('<input name="sku" aria-label="SKU" />')).toEqual(["SKU"]);
	expect(old('const token = headers["webhook"]; fail("SKU_TAKEN");')).toEqual(
		[],
	);
	expect(old('ru ? "Код товара (SKU)" : "Mahsulot kodi (SKU)"')).toEqual([]);
	expect(old('ru ? "Нажмите API Token" : "API Token’ni bosing"')).toEqual([]);
	expect(old('ru ? "Забронировано" : "Band qilingan"')).toEqual([]);
	expect(old('ru ? "Отмена" : "Bekor qilish"')).toEqual(["Bekor qilish"]);
	expect(old('ru ? "Отменить заказ" : "Buyurtmani bekor qilish"')).toEqual([]);
	expect(old('ru ? "Клиент" : "Mijoz"')).toEqual([]);
	expect(old('ru ? "Клиент" : "Mijoz"', "apps/storefront/a.tsx")).toEqual([
		"Mijoz (xaridorga)",
	]);
	expect(old('errors.New("invalid token")', "a.go")).toEqual([]);
});
