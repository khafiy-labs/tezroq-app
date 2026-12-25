# @tezroq/ui

Shared React components for the admin and the storefront. Styling comes only from `@tezroq/design-tokens` (Tailwind utilities such as `bg-panel`, `text-muted`, `type-body`); never write hex colours here.

| Import | What |
|---|---|
| `@tezroq/ui/button` | `Button` (`primary`, `secondary`, `ghost`, `danger`, `danger-soft`; `md`, `sm`, `block`) |
| `@tezroq/ui/components` | `DynamicForm`, `FieldRenderer`, `FormField`, `MoneyInput`, `QuantityInput` (both take an `affix`), `MediaUploader` (image list, file button and drop area; the owner uploads), `VariantBuilder` (values as chips), `FilterBar`, `DataTable`, `StatusBadge` + `toneOf`, `PermissionGate`, `FeatureGate`, `ActivityTimeline`, `ConfirmDialog` (Base UI; a bottom sheet on a phone, takes fields as `children`, an `error` and an `other` way out) |
| `@tezroq/ui/form-schema` | Zod schema from field definitions, `uzMessages`, `ruMessages` |
| `@tezroq/ui/inputs` | `QuantityStepper`, `Switch`, `VariantMatrix` (two attributes), `VariantList` (one or three), `stepQuantity` |
| `@tezroq/ui/order` | `PriceBreakdown`, `PaymentSummary`, `KpiCard` |
| `@tezroq/ui/leave` | `useLeaveQuestion` (a form asks before it closes), `mayLeave` (call it before a change of the store or a sign-out) |
| `@tezroq/ui/states` | `Skeleton`, `EmptyState` (takes an `icon`), `ErrorState`, `OfflineBanner`, `LockedNotice`, `Notice` (result at the top of a form, with one action) |
| `@tezroq/ui/plan-limit` | `limitText` (text of a refusal by the plan), `PlanLink` (opens the plan page in a new tab), `planAmount` |
| `@tezroq/ui/storefront` | Mini App: `ProductCard`, `VariantPicker`, `ReservationTimer`, `QuoteCard`, `useDocumentScheme` |
| `@tezroq/ui/store-theme` | `storeTheme`, `applyStoreTheme`, `storePreviewStyle` |
| `@tezroq/ui/telegram` | Mini App layer: `startTelegram` (ready, expand, theme, safe area → `--tg-safe-*`), `useBackButton`, `useMainButton`, `useSettingsButton`, `useClosingConfirmation`, `haptic`, `isTelegram`. No-ops outside Telegram. |
| `@tezroq/ui/format` | `formatMoney` (tiyin strings), `formatQuantity`, `parseMoney`, `parseQuantity`, `groupMoney` (typed text), `formatSize` |

Take each Uzbek and Russian term from docs/glossary.md. `tests/glossary.spec.ts` checks the texts.

Rules: components take translated text as props; money is always `{ amount_minor: string, currency: "UZS" }` and is never converted to a JavaScript number; a status is always shown with its word, not colour alone.

The storefront opens only in Telegram. A browser shows a page that sends the buyer to Telegram, and the app requests no store data. The admin works in a browser.

In Telegram the storefront hides its own theme toggle (Telegram decides light/dark), moves the language choice into Telegram's Settings menu, and uses Telegram's back button instead of an in-page one. Primary actions (add to cart, place order, accept quote) should use `useMainButton` and render the in-page `Button` only when it returns false.
