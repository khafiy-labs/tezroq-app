// Package starter gives a new store its first categories. The caller owns the
// transaction and scopes it to the store.
package starter

import (
	"context"
	"errors"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
)

// Category is one suggestion. Key is permanent: the database keeps it for each
// store that received the category, so do not rename or reuse a key.
type Category struct {
	Key, Uz, Ru string
}

// lists has the categories of each business type in their order.
var lists = map[string][]Category{
	"clothing": {
		{"clothing.tshirts", "Futbolkalar", "Футболки"},
		{"clothing.dresses", "Ko‘ylaklar", "Платья"},
		{"clothing.trousers", "Shimlar", "Брюки"},
		{"clothing.outerwear", "Ustki kiyimlar", "Верхняя одежда"},
	},
	"confectionery": {
		{"confectionery.cakes", "Tortlar", "Торты"},
		{"confectionery.pastries", "Pishiriqlar", "Выпечка"},
		{"confectionery.desserts", "Desertlar", "Десерты"},
		{"confectionery.cookies", "Pechenyelar", "Печенье"},
	},
	"cosmetics": {
		{"cosmetics.makeup", "Makiyaj", "Макияж"},
		{"cosmetics.face", "Yuz parvarishi", "Уход за лицом"},
		{"cosmetics.hair", "Soch parvarishi", "Уход за волосами"},
		{"cosmetics.perfume", "Atirlar", "Парфюмерия"},
	},
	"flowers": {
		{"flowers.bouquets", "Guldastalar", "Букеты"},
		{"flowers.roses", "Atirgullar", "Розы"},
		{"flowers.arrangements", "Kompozitsiyalar", "Композиции"},
		{"flowers.gifts", "Sovg‘alar", "Подарки"},
	},
	"furniture": {
		{"furniture.sofas", "Divanlar", "Диваны"},
		{"furniture.tables", "Stollar", "Столы"},
		{"furniture.chairs", "Stullar", "Стулья"},
		{"furniture.wardrobes", "Shkaflar", "Шкафы"},
	},
	"other": {
		{"other.products", "Mahsulotlar", "Товары"},
	},
}

// For returns the categories of a business type. An unknown type has none.
func For(business string) []Category { return slices.Clone(lists[business]) }

// KnownLocale reports whether a starter category has a name in the locale. An
// empty locale means the locale of the store.
func KnownLocale(locale string) bool { return slices.Contains([]string{"", "uz-Latn", "ru"}, locale) }

// Shop is the store and the member who selected its business type.
type Shop struct{ Organization, ID, User string }

// Apply gives the store the starter categories of its business type. A repeated
// call changes nothing. After a change of the type, Apply removes a starter
// category of the earlier type if the seller did not change it and it has no
// products and no subcategories. All other categories stay. A category that the
// seller deleted never returns, and a store with only its own categories gets
// nothing.
//
// Call Apply only before the launch, after a write that locks the store against
// a parallel change of the type.
func Apply(ctx context.Context, tx pgx.Tx, s Shop, business, locale string) error {
	list := lists[business]
	if len(list) == 0 {
		return nil
	}
	q := dbsql.New(tx)
	state, err := q.GetStarterState(ctx, dbsql.GetStarterStateParams{OrganizationID: s.Organization, StoreID: s.ID})
	if err != nil || len(state.Keys) == 0 && state.Filled {
		return err
	}
	member, err := access.Load(ctx, tx, s.Organization, s.ID, s.User)
	if err != nil || !member.Allows(access.CatalogWrite) {
		return err
	}
	keep := make([]string, len(list))
	for i, c := range list {
		keep[i] = c.Key
	}
	if err := removeUntouched(ctx, q, s, keep); err != nil {
		return err
	}
	for i, c := range list {
		if slices.Contains(state.Keys, c.Key) {
			continue
		}
		err := plan.Authorize(ctx, tx, s.Organization, s.ID, plan.Check{Action: plan.AddCategory, Member: &member})
		var full *plan.Refusal
		if errors.As(err, &full) {
			// The suggestions are optional, so a full plan must not stop the owner.
			return nil
		}
		if err != nil {
			return err
		}
		if err := q.AddStarter(ctx, dbsql.AddStarterParams{OrganizationID: s.Organization, StoreID: s.ID, Key: c.Key,
			Position: int32(i + 1), NameUz: c.Uz, NameRu: c.Ru, Locale: locale}); err != nil {
			return err
		}
	}
	return nil
}

// removeUntouched deletes the untouched starter categories that are not in keep.
func removeUntouched(ctx context.Context, q *dbsql.Queries, s Shop, keep []string) error {
	ids, err := q.LockUntouchedStarters(ctx, dbsql.LockUntouchedStartersParams{OrganizationID: s.Organization, StoreID: s.ID, Keep: keep})
	if err != nil || len(ids) == 0 {
		return err
	}
	keys, err := q.DeleteEmptyStarters(ctx, dbsql.DeleteEmptyStartersParams{OrganizationID: s.Organization, StoreID: s.ID, IDs: ids})
	if err != nil || len(keys) == 0 {
		return err
	}
	return q.ForgetStarters(ctx, dbsql.ForgetStartersParams{OrganizationID: s.Organization, StoreID: s.ID, Keys: keys})
}
