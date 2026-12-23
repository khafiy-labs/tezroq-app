# Design tokens

`tokens.json` is the only place where colours, type, spacing, radii and shadows are defined. Values come from the [Tijoratchi brand canvas](https://claude.ai/artifact/5edcxTeDuuVjNNnUVKRb6f). Headings use Days One. All other text uses Onest. This file is the source of truth: change tokens here first, then update the Tezroq design-system reference from it, never the other way round.

Packages: `@tezroq/design-tokens` (this folder), `@tezroq/ui` (components, imports `@tezroq/design-tokens/theme.css`) and `@tezroq/i18n`. Apps import only these package names, never relative `../../packages/...` paths.

- `pnpm tokens` (root) or `pnpm --filter @tezroq/design-tokens build` regenerates `tokens.css` (CSS variables for the light and dark themes, Tailwind v4 `@theme` mappings and `type-*` utilities). Never edit `tokens.css` by hand: `tests/tokens.spec.ts` fails when it is out of date.
- `theme.css` loads Tailwind and `tokens.css`. Apps import only `theme.css`.
- Components use semantic names, never hex values: `bg-panel`, `text-ink`, `text-muted`, `border-border`, `bg-accent text-on-accent`, `text-link`, `bg-success-soft text-success`, `type-body`, `rounded-md`, `shadow-pop`.
- Dark mode is `data-theme="dark"` on `<html>`; tokens switch by themselves, so components need no `dark:` classes.
