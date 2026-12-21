// Generates tokens.css from tokens.json, the single source of design values.
// Usage: node packages/design-tokens/build.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "tokens.json");
const target = join(here, "tokens.css");

export function render(tokens) {
	const themes = tokens.color.themes.map((t) => t.id);
	const [first, ...rest] = themes;
	const value = (v) => v.replace(/^\{(.+)\}$/, "var(--$1)");
	const perTheme = (v, theme) =>
		typeof v === "string" ? (theme === first ? v : undefined) : v[theme];
	const block = (selector, lines) =>
		lines.length ? [`${selector} {`, ...lines, "}", ""] : [];

	const themed = (theme) => {
		const lines = [];
		for (const t of tokens.color.tokens) {
			const v = perTheme(t.value, theme);
			if (v !== undefined) lines.push(`\t--${t.name}: ${value(v)};`);
		}
		for (const t of tokens.shadow?.tokens ?? []) {
			const v = perTheme(t.value, theme);
			if (v !== undefined)
				lines.push(`\t--elevation-${t.name.replace(/^shadow-/, "")}: ${v};`);
		}
		return lines;
	};

	const plain = [];
	for (const family of ["spacing", "size"])
		for (const t of tokens[family]?.tokens ?? [])
			plain.push(`\t--${t.name}: ${t.value};`);

	const theme = [];
	for (const t of tokens.radius.tokens)
		theme.push(`\t--${t.name}: ${t.value};`);
	for (const [key, stack] of Object.entries(tokens.type.families))
		theme.push(`\t--font-${key}: ${stack};`);
	for (const t of tokens.breakpoint?.tokens ?? [])
		theme.push(`\t--breakpoint-${t.name.replace(/^bp-/, "")}: ${t.value};`);

	const inline = [];
	for (const t of tokens.color.tokens)
		inline.push(`\t--color-${t.name}: var(--${t.name});`);
	for (const t of tokens.shadow?.tokens ?? []) {
		const short = t.name.replace(/^shadow-/, "");
		inline.push(`\t--shadow-${short}: var(--elevation-${short});`);
	}

	const utilities = [];
	for (const group of tokens.type.groups)
		for (const s of group.styles) {
			const family = s.family ?? group.family;
			utilities.push(
				`@utility type-${s.name} {`,
				`\tfont-family: var(--font-${family});`,
				`\tfont-size: ${s.fontSize};`,
				`\tline-height: ${s.lineHeight};`,
				`\tfont-weight: ${s.fontWeight};`,
				...(s.letterSpacing ? [`\tletter-spacing: ${s.letterSpacing};`] : []),
				"}",
			);
		}

	return [
		"/* Generated from tokens.json by build.mjs. Do not edit by hand. */",
		"",
		...block(`:root, :root[data-theme="${first}"]`, themed(first)),
		...rest.flatMap((t) => block(`:root[data-theme="${t}"]`, themed(t))),
		...block(":root", plain),
		...block("@theme static", theme),
		...block("@theme inline", inline),
		...utilities,
		"",
	].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const css = render(JSON.parse(readFileSync(source, "utf8")));
	if (process.argv.includes("--check")) {
		if (readFileSync(target, "utf8") !== css) {
			console.error(
				"tokens.css is out of date: run node packages/design-tokens/build.mjs",
			);
			process.exit(1);
		}
	} else writeFileSync(target, css);
}
