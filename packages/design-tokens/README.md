# Design tokens

Edit the Selgo palette and font stacks in `tokens.json`. Seller and platform dashboards use [Inter Variable](https://github.com/rsms/inter/blob/master/docs/font-files/InterVariable.woff2), served locally under the [SIL Open Font License](fonts/Inter-LICENSE.txt). The storefront keeps Days One and Onest, with seller-selected colours taking precedence.

Packages: `@tezroq/design-tokens` (this folder), `@tezroq/ui` (components, imports `@tezroq/design-tokens/theme.css`) and `@tezroq/i18n`. Apps import only these package names, never relative `../../packages/...` paths.

- `pnpm tokens` (root) or `pnpm --filter @tezroq/design-tokens build` regenerates `tokens.css` (CSS variables for the light and dark themes, Tailwind v4 `@theme` mappings and `type-*` utilities). Never edit `tokens.css` by hand: `tests/tokens.spec.ts` fails when it is out of date.
- `theme.css` loads Tailwind and `tokens.css`. Apps import only `theme.css`.
- Components use semantic names, never hex values: `bg-panel`, `text-ink`, `text-muted`, `border-border`, `bg-accent text-on-accent`, `text-link`, `bg-success-soft text-success`, `type-body`, `rounded-md`, `shadow-pop`.
- Dark mode is `data-theme="dark"` on `<html>`; tokens switch by themselves, so components need no `dark:` classes.
