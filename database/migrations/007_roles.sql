-- +goose Up
-- Global role and permission catalog. Every action is a resource.action code.
-- scope: store = whole active store; branch = only branches in the member's
-- scope (all branches when the member has no member_scopes rows);
-- assigned = only records assigned to the member (courier deliveries).
CREATE TABLE tezroq.roles (
    code text PRIMARY KEY CHECK (code ~ '^[a-z_]+$'),
    name text NOT NULL
);
CREATE TABLE tezroq.permissions (
    code text PRIMARY KEY CHECK (code ~ '^[a-z_]+(\.[a-z_]+)+$'),
    description text NOT NULL
);
CREATE TABLE tezroq.role_permissions (
    role text NOT NULL REFERENCES tezroq.roles,
    permission text NOT NULL REFERENCES tezroq.permissions,
    scope text NOT NULL CHECK (scope IN ('store', 'branch', 'assigned')),
    PRIMARY KEY (role, permission)
);

INSERT INTO tezroq.roles (code, name) VALUES
    ('owner', 'Ega'),
    ('admin', 'Administrator'),
    ('seller', 'Sotuvchi'),
    ('warehouse', 'Omborchi'),
    ('finance', 'Moliya xodimi'),
    ('courier', 'Kuryer');

INSERT INTO tezroq.permissions (code, description) VALUES
    ('store.read', 'Do‘kon va sozlamalarni ko‘rish'),
    ('store.settings_update', 'Do‘kon sozlamalarini o‘zgartirish'),
    ('branch.read', 'Filiallarni ko‘rish'),
    ('catalog.read', 'Katalogni ko‘rish'),
    ('catalog.write', 'Katalogni o‘zgartirish'),
    ('product.cost_read', 'Tannarxni ko‘rish'),
    ('order.read', 'Buyurtmalarni ko‘rish'),
    ('order.create', 'Buyurtma yaratish'),
    ('order.update', 'Buyurtma holatini o‘zgartirish'),
    ('order.refund', 'Pulni qaytarish'),
    ('inventory.read', 'Qoldiqni ko‘rish'),
    ('inventory.adjust', 'Kirim, chiqim va tuzatish'),
    ('customer.read', 'Mijozlarni ko‘rish'),
    ('delivery.read', 'Yetkazmalarni ko‘rish'),
    ('delivery.update', 'Yetkazma holatini o‘zgartirish'),
    ('finance.read', 'Moliya va jurnalni ko‘rish'),
    ('finance.record', 'To‘lov va xarajatni qayd etish'),
    ('report.read', 'Hisobotlarni ko‘rish'),
    ('report.export', 'Eksport'),
    ('plan.manage', 'Tarifni boshqarish'),
    ('role.manage', 'Rollar va huquqlarni boshqarish'),
    ('staff.manage', 'Xodimlarni taklif qilish va bloklash'),
    ('audit.read', 'Audit tarixini ko‘rish');

-- Owner has every permission store-wide.
INSERT INTO tezroq.role_permissions (role, permission, scope)
    SELECT 'owner', code, 'store' FROM tezroq.permissions;

-- Admin: everything except plan and role management.
INSERT INTO tezroq.role_permissions (role, permission, scope)
    SELECT 'admin', code, 'store' FROM tezroq.permissions
    WHERE code NOT IN ('plan.manage', 'role.manage');

INSERT INTO tezroq.role_permissions (role, permission, scope) VALUES
    -- Seller works in its branches; no cost, refund, export or finance.
    ('seller', 'store.read', 'store'),
    ('seller', 'branch.read', 'branch'),
    ('seller', 'catalog.read', 'store'),
    ('seller', 'order.read', 'branch'),
    ('seller', 'order.create', 'branch'),
    ('seller', 'order.update', 'branch'),
    ('seller', 'inventory.read', 'branch'),
    ('seller', 'customer.read', 'store'),
    ('seller', 'delivery.read', 'branch'),
    -- Warehouse keeps stock in its branches; never refunds.
    ('warehouse', 'store.read', 'store'),
    ('warehouse', 'branch.read', 'branch'),
    ('warehouse', 'catalog.read', 'store'),
    ('warehouse', 'order.read', 'branch'),
    ('warehouse', 'inventory.read', 'branch'),
    ('warehouse', 'inventory.adjust', 'branch'),
    ('warehouse', 'delivery.read', 'branch'),
    -- Finance sees money store-wide, including cost, refunds and exports.
    ('finance', 'store.read', 'store'),
    ('finance', 'branch.read', 'store'),
    ('finance', 'catalog.read', 'store'),
    ('finance', 'product.cost_read', 'store'),
    ('finance', 'order.read', 'store'),
    ('finance', 'order.refund', 'store'),
    ('finance', 'customer.read', 'store'),
    ('finance', 'finance.read', 'store'),
    ('finance', 'finance.record', 'store'),
    ('finance', 'report.read', 'store'),
    ('finance', 'report.export', 'store'),
    -- Courier sees and updates only deliveries assigned to it.
    ('courier', 'store.read', 'store'),
    ('courier', 'delivery.read', 'assigned'),
    ('courier', 'delivery.update', 'assigned');

-- The catalog changes only through migrations.
REVOKE ALL ON tezroq.roles, tezroq.permissions, tezroq.role_permissions FROM tezroq_worker, tezroq_api;
GRANT SELECT ON tezroq.roles, tezroq.permissions, tezroq.role_permissions TO tezroq_api;

-- Memberships take any standard role.
ALTER TABLE tezroq.memberships DROP CONSTRAINT memberships_role_check,
    ADD CONSTRAINT memberships_role FOREIGN KEY (role) REFERENCES tezroq.roles;

-- Branch scope of a member. No rows means every branch of the store.
CREATE TABLE tezroq.member_scopes (
    organization_id uuid NOT NULL,
    store_id uuid NOT NULL,
    user_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    PRIMARY KEY (organization_id, store_id, user_id, branch_id),
    FOREIGN KEY (organization_id, store_id, user_id) REFERENCES tezroq.memberships ON DELETE CASCADE,
    FOREIGN KEY (organization_id, store_id, branch_id) REFERENCES tezroq.branches ON DELETE CASCADE
);
REVOKE ALL ON tezroq.member_scopes FROM tezroq_worker, tezroq_api;
GRANT SELECT ON tezroq.member_scopes TO tezroq_api;
ALTER TABLE tezroq.member_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE tezroq.member_scopes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tezroq.member_scopes USING (
    organization_id = nullif(current_setting('app.organization_id', true), '')::uuid
    AND store_id = nullif(current_setting('app.store_id', true), '')::uuid
);

-- +goose Down
DROP TABLE tezroq.member_scopes;
ALTER TABLE tezroq.memberships DROP CONSTRAINT memberships_role;
DELETE FROM tezroq.memberships WHERE role <> 'owner';
ALTER TABLE tezroq.memberships ADD CONSTRAINT memberships_role_check CHECK (role = 'owner');
DROP TABLE tezroq.role_permissions, tezroq.permissions, tezroq.roles;
