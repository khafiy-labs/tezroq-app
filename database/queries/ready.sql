-- name: IsPrimary :one
SELECT primary_node::boolean AS ready FROM tezroq.readiness;
