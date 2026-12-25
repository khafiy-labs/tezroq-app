-- name: NewStoreOnboarding :exec
INSERT INTO tezroq.store_onboarding(organization_id,store_id) VALUES(@organization_id,@store_id)
ON CONFLICT DO NOTHING;

-- name: GetStoreOnboarding :one
SELECT address_at,telegram_at,telegram_skipped FROM tezroq.store_onboarding
WHERE organization_id= @organization_id AND store_id= @store_id;

-- name: LockStoreAddress :one
SELECT slug FROM tezroq.stores WHERE organization_id= @organization_id AND id= @store_id FOR UPDATE;

-- name: AvailableStoreAddress :one
SELECT tezroq.store_address_available(@candidate::text)::boolean AS available;

-- name: ClaimStoreAddress :execrows
UPDATE tezroq.store_onboarding SET address_at=clock_timestamp()
WHERE organization_id= @organization_id AND store_id= @store_id AND address_at IS NULL;

-- name: FinishStoreOnboarding :execrows
UPDATE tezroq.store_onboarding SET telegram_at=clock_timestamp(),telegram_skipped= @skipped
WHERE organization_id= @organization_id AND store_id= @store_id AND address_at IS NOT NULL AND telegram_at IS NULL;

-- name: OnboardingBot :one
SELECT username,has_main_app,(synced_at IS NOT NULL AND sync_error='' AND NOT ('webhook'=ANY(pending) OR 'menu'=ANY(pending)))::bool AS ready
FROM tezroq.store_bots WHERE organization_id= @organization_id AND store_id= @store_id;
