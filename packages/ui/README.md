# @tezroq/ui

Shared React components for the admin and the storefront. Styling comes only from `@tezroq/design-tokens` (Tailwind utilities such as `bg-panel`, `text-muted`, `type-body`); never write hex colours here.

| Import | What |
|---|---|
| `@tezroq/ui/button` | `Button` (`primary`, `secondary`, `ghost`, `danger`; `md`, `sm`, `block`) |
| `@tezroq/ui/components` | `DynamicForm`, `FieldRenderer`, `MoneyInput`, `QuantityInput`, `MediaUploader`, `VariantBuilder`, `FilterBar`, `DataTable`, `StatusBadge` + `toneOf`, `PermissionGate`, `FeatureGate`, `ActivityTimeline`, `ConfirmDialog` (Base UI) |
| `@tezroq/ui/form-schema` | Zod schema from field definitions, `uzMessages`, `ruMessages` |
| `@tezroq/ui/inputs` | `QuantityStepper`, `VariantMatrix`, `stepQuantity` |
| `@tezroq/ui/order` | `PriceBreakdown`, `PaymentSummary`, `KpiCard` |
| `@tezroq/ui/states` | `Skeleton`, `EmptyState`, `ErrorState`, `OfflineBanner`, `LockedNotice` |
| `@tezroq/ui/storefront` | Mini App: `ProductCard`, `VariantPicker`, `ReservationTimer`, `QuoteCard`, `useDocumentScheme` |
| `@tezroq/ui/store-theme` | `storeTheme`, `applyStoreTheme`, `telegramScheme`, `onTelegramTheme` |
| `@tezroq/ui/format` | `formatMoney` (tiyin strings), `formatQuantity` |

Rules: components take translated text as props; money is always `{ amount_minor: string, currency: "UZS" }` and is never converted to a JavaScript number; a status is always shown with its word, not colour alone.
