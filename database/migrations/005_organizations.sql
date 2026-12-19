-- +goose Up
-- Global seller identity is the verified email from the login session.
CREATE TABLE tezroq.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE CHECK (email <> '')
);
CREATE TABLE tezroq.organizations (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (btrim(name) <> '')
);
CREATE TABLE tezroq.stores (
    organization_id uuid NOT NULL REFERENCES tezroq.organizations,
    id uuid NOT NULL,
    name text NOT NULL CHECK (btrim(name) <> ''),
    PRIMARY KEY (organization_id, id)
);
CREATE TABLE tezroq.branches (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    id uuid NOT NULL,
    name text NOT NULL CHECK (btrim(name) <> ''),
    PRIMARY KEY (organization_id, store_id, id),
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores
);
CREATE TABLE tezroq.warehouses (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (btrim(name) <> ''),
    is_default boolean NOT NULL DEFAULT false,
    PRIMARY KEY (organization_id, store_id, id),
    FOREIGN KEY (organization_id, store_id, branch_id) REFERENCES tezroq.branches
);
CREATE UNIQUE INDEX one_default_warehouse ON tezroq.warehouses (organization_id, store_id) WHERE is_default;
CREATE TABLE tezroq.memberships (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES tezroq.users,
    role text NOT NULL CHECK (role = 'owner'),
    PRIMARY KEY (organization_id, store_id, user_id),
    FOREIGN KEY (organization_id, store_id) REFERENCES tezroq.stores
);
REVOKE ALL ON tezroq.users, tezroq.organizations, tezroq.stores, tezroq.branches,
    tezroq.warehouses, tezroq.memberships FROM tezroq_worker, tezroq_api;
GRANT SELECT, INSERT ON tezroq.users, tezroq.organizations, tezroq.stores, tezroq.branches,
    tezroq.warehouses, tezroq.memberships TO tezroq_api;

ALTER TABLE tezroq.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.organizations USING (
    id = nullif(current_setting('app.organization_id', true), '')::uuid
);

ALTER TABLE tezroq.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.stores FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.stores USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid AND id = nullif(current_setting('app.store_id', true), '')::uuid
);

ALTER TABLE tezroq.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.branches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.branches USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);

ALTER TABLE tezroq.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.warehouses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.warehouses USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);

ALTER TABLE tezroq.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.memberships USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);

-- +goose Down
DROP TABLE tezroq.memberships, tezroq.warehouses, tezroq.branches, tezroq.stores, tezroq.organizations, tezroq.users;
