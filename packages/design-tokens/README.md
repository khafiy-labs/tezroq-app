# Design tokens

`tokens.json` is the only place where colours, type, spacing, radii and shadows are defined. It mirrors the Tezroq design system (brand package A: `06-Colors/tezroq.json`).

- `pnpm tokens` regenerates `tokens.css` (CSS variables for the light and dark themes, Tailwind v4 `@theme` mappings and `type-*` utilities). Never edit `tokens.css` by hand: `tests/tokens.spec.ts` fails when it is out of date.
- `theme.css` loads Tailwind and `tokens.css`. Apps import only `theme.css`.
- Components use semantic names, never hex values: `bg-panel`, `text-ink`, `text-muted`, `border-border`, `bg-accent text-on-accent`, `text-link`, `bg-success-soft text-success`, `type-body`, `rounded-md`, `shadow-pop`.
- Dark mode is `data-theme="dark"` on `<html>`; tokens switch by themselves, so components need no `dark:` classes.
