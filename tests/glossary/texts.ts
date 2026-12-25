import ts from "typescript";

export type Language = "uz" | "ru";
/** One visible text. A template has "{}" in place of each value. */
export type Text = { file: string; text: string; language?: Language };
/** The two sides of one bilingual pair. Each side has all its literals. */
export type Pair = { file: string; uz: string[]; ru: string[] };
export type Found = { texts: Text[]; pairs: Pair[]; missing: string[] };

export const cyrillic = /\p{Script=Cyrillic}/u;
export const uzbek = /[oOgG]‘|\p{L}’\p{L}/u;
const letters = /\p{L}{2}/u;
// The TypeScript code uses sku and SKU_TAKEN, so the word SKU is always a visible text.
const productCode = /(?<!\w)SKU(?!\w)/;
const localeCode = /^(uz|ru)(-\w+)?$/;
const bilingual = new Set(["t", "say", "msg"]);
const visibleAttributes = new Set([
	"alt",
	"aria-label",
	"cancel",
	"description",
	"hint",
	"label",
	"legend",
	"placeholder",
	"text",
	"title",
]);
const hiddenAttributes = new Set(["className", "href", "key", "name", "type"]);

const plain = (text: string) => text.replace(/\s+/g, " ").trim();

function literal(node: ts.Node): string | undefined {
	if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) return node.text;
	if (ts.isTemplateExpression(node))
		return (
			node.head.text +
			node.templateSpans.map((s) => `{}${s.literal.text}`).join("")
		);
}

/** The language that a condition selects when it is true. */
function selected(condition: ts.Expression): Language | undefined {
	const test = plain(condition.getText());
	if (/^(ru|russian|\w+ === "ru")$/.test(test)) return "ru";
	if (/^(!ru|!russian|\w+ !== "ru")$/.test(test)) return "uz";
}

const isBilingualCall = (node: ts.Node): node is ts.CallExpression =>
	ts.isCallExpression(node) &&
	bilingual.has(node.expression.getText()) &&
	node.arguments.length > 1;
/** [key, ru ? "…" : "…"] has both languages in its second element. */
const hasBoth = (node: ts.Node): boolean =>
	(ts.isConditionalExpression(node) && !!selected(node.condition)) ||
	isBilingualCall(node) ||
	!!ts.forEachChild(node, hasBoth);

function nameOf(node: ts.Node): string | undefined {
	if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node))
		return ts.isStringLiteral(node.name) ? node.name.text : node.name.getText();
}
const languageOf = (node: ts.Node) => {
	const name = nameOf(node);
	return name === "uz" || name === "ru" ? name : undefined;
};

const hidden = (node: ts.Node) =>
	ts.isJsxAttribute(node) && hiddenAttributes.has(node.name.getText());

/** The literals of one side. A condition gives its results, not its test. */
function literals(node: ts.Node): string[] {
	if (hidden(node)) return [];
	if (ts.isConditionalExpression(node))
		return [...literals(node.whenTrue), ...literals(node.whenFalse)];
	const own = literal(node);
	const out = own === undefined || localeCode.test(own) ? [] : [plain(own)];
	node.forEachChild((child) => {
		out.push(...literals(child));
	});
	return out;
}

/** Reads a TypeScript file. */
export function readScript(file: string, source: string): Found {
	const found: Found = { texts: [], pairs: [], missing: [] };
	const root = ts.createSourceFile(
		file,
		source,
		ts.ScriptTarget.Latest,
		true,
		file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const pair = (uz: ts.Node, ru: ts.Node) => {
		if (ts.isObjectLiteralExpression(uz) && ts.isObjectLiteralExpression(ru)) {
			const by = (table: ts.ObjectLiteralExpression) =>
				new Map(
					table.properties
						.filter(ts.isPropertyAssignment)
						.map((p) => [nameOf(p) ?? "", p.initializer]),
				);
			const [left, right] = [by(uz), by(ru)];
			for (const key of new Set([...left.keys(), ...right.keys()])) {
				const [a, b] = [left.get(key), right.get(key)];
				if (a && b) pair(a, b);
				else found.missing.push(key);
			}
			return;
		}
		found.pairs.push({ file, uz: literals(uz), ru: literals(ru) });
	};
	const tables = new Map<ts.Node, Partial<Record<Language, ts.Expression>>>();
	const walk = (node: ts.Node, language?: Language, visible = false) => {
		if (hidden(node)) return;
		const text = literal(node);
		if (
			text !== undefined &&
			letters.test(text) &&
			!localeCode.test(text) &&
			(language ||
				visible ||
				ts.isJsxText(node) ||
				[cyrillic, uzbek, productCode].some((mark) => mark.test(text)))
		)
			found.texts.push({ file, text: plain(text), language });
		const sides = new Map<ts.Node, Language>();
		const add = (uz: ts.Node, ru: ts.Node) => {
			sides.set(uz, "uz").set(ru, "ru");
			pair(uz, ru);
		};
		if (ts.isConditionalExpression(node)) {
			const first = selected(node.condition);
			if (first === "ru") add(node.whenFalse, node.whenTrue);
			if (first === "uz") add(node.whenTrue, node.whenFalse);
		} else if (isBilingualCall(node)) {
			const [uz, ru] = node.arguments.slice(-2);
			add(uz, ru);
		} else if (ts.isArrayLiteralExpression(node)) {
			// [uz, ru], [key, uz, ru] and [uz, ru, uz, ru]: the Russian text follows the Uzbek text.
			node.elements.forEach((ru, i) => {
				const uz = node.elements[i - 1];
				if (!uz || sides.has(uz) || ts.isArrayLiteralExpression(ru)) return;
				if (localeCode.test(literal(uz) ?? "") || hasBoth(ru)) return;
				if (cyrillic.test(literals(uz).join())) return;
				if (cyrillic.test(literals(ru).join())) add(uz, ru);
			});
		} else if (ts.isObjectLiteralExpression(node)) {
			const by = new Map(node.properties.map((p) => [languageOf(p), p]));
			const [uz, ru] = [by.get("uz"), by.get("ru")];
			if (
				uz &&
				ru &&
				ts.isPropertyAssignment(uz) &&
				ts.isPropertyAssignment(ru)
			) {
				sides.set(uz, "uz").set(ru, "ru");
				pair(uz.initializer, ru.initializer);
			}
		} else if (ts.isVariableDeclaration(node) && node.initializer) {
			const own = languageOf(node);
			if (own) {
				sides.set(node.initializer, own);
				const scope = node.parent.parent.parent;
				const table = { ...tables.get(scope), [own]: node.initializer };
				tables.set(scope, table);
				if (table.uz && table.ru) pair(table.uz, table.ru);
			}
		}
		const attribute =
			ts.isJsxAttribute(node) && visibleAttributes.has(node.name.getText());
		node.forEachChild((child) =>
			walk(
				child,
				sides.get(child) ?? language,
				attribute || (visible && !ts.isCallExpression(node)),
			),
		);
	};
	walk(root);
	return found;
}

const goToken =
	/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])+'|"(?:\\.|[^"\\\n])*"|`[^`]*`/g;

/** Reads a Go file. It ignores the English literals of the program. */
export function readGo(file: string, source: string): Found {
	const found: Found = { texts: [], pairs: [], missing: [] };
	const values: string[] = [];
	const skeleton = source.replace(goToken, (token) => {
		if (token.startsWith("/") || token.startsWith("'")) return "";
		const text = token.slice(1, -1);
		return `§${values.push(token[0] === "`" ? text : text.replace(/\\n/g, " ").replace(/\\(.)/g, "$1")) - 1}§`;
	});
	const language = new Map<number, Language>();
	const pair = (uz: number, ru: number) => {
		if (language.has(uz) || language.has(ru)) return;
		language.set(uz, "uz").set(ru, "ru");
		found.pairs.push({
			file,
			uz: [plain(values[uz])],
			ru: [plain(values[ru])],
		});
	};
	for (const [, uz, ru] of skeleton.matchAll(
		/\b(?:say|reply)\(\s*(?:\w+\s*,\s*)?§(\d+)§\s*,\s*§(\d+)§/g,
	))
		pair(Number(uz), Number(ru));
	for (const [, uz, ru] of skeleton.matchAll(/§(\d+)§(?=\s*,\s*§(\d+)§)/g))
		if (!cyrillic.test(values[Number(uz)]) && cyrillic.test(values[Number(ru)]))
			pair(Number(uz), Number(ru));
	values.forEach((text, i) => {
		if (!letters.test(text)) return;
		if (language.has(i) || cyrillic.test(text) || uzbek.test(text))
			found.texts.push({ file, text: plain(text), language: language.get(i) });
	});
	return found;
}
