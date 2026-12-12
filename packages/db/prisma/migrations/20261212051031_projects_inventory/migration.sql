-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('PLANNED', 'PRE_LAUNCH', 'LAUNCHED', 'READY_TO_MOVE', 'COMPLETED');

-- CreateEnum
CREATE TYPE "UnitCategory" AS ENUM ('APARTMENT', 'VILLA', 'ROW_HOUSE', 'PLOT', 'SHOP', 'OFFICE');

-- CreateEnum
CREATE TYPE "UnitStatus" AS ENUM ('AVAILABLE', 'HELD', 'BLOCKED', 'BOOKED', 'SOLD');

-- CreateEnum
CREATE TYPE "HoldStatus" AS ENUM ('ACTIVE', 'RELEASED', 'EXPIRED', 'CONVERTED');

-- CreateEnum
CREATE TYPE "PriceListStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rera_number" TEXT,
    "city" TEXT NOT NULL,
    "locality" TEXT,
    "address" TEXT,
    "status" "ProjectStatus" NOT NULL DEFAULT 'PLANNED',
    "possession_date" DATE,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "towers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "floors" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "towers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_types" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" "UnitCategory" NOT NULL,
    "bedrooms" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "unit_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "units" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "tower_id" UUID,
    "unit_type_id" UUID NOT NULL,
    "unit_number" TEXT NOT NULL,
    "floor" INTEGER,
    "carpet_area_sqft" DECIMAL(10,2) NOT NULL,
    "built_up_area_sqft" DECIMAL(10,2),
    "facing" TEXT,
    "list_price_minor" BIGINT,
    "status" "UnitStatus" NOT NULL DEFAULT 'AVAILABLE',
    "blocked_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_holds" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "held_by_id" UUID NOT NULL,
    "note" TEXT,
    "status" "HoldStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "released_at" TIMESTAMPTZ(3),
    "released_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "unit_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_lists" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "status" "PriceListStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by_id" UUID NOT NULL,
    "submitted_by_id" UUID,
    "submitted_at" TIMESTAMPTZ(3),
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "price_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_list_items" (
    "organization_id" UUID NOT NULL,
    "price_list_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "price_minor" BIGINT NOT NULL,

    CONSTRAINT "price_list_items_pkey" PRIMARY KEY ("organization_id","price_list_id","unit_id")
);

-- CreateIndex
CREATE INDEX "projects_organization_id_status_idx" ON "projects"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "projects_organization_id_name_key" ON "projects"("organization_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "projects_organization_id_id_key" ON "projects"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "towers_organization_id_project_id_name_key" ON "towers"("organization_id", "project_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "towers_organization_id_id_key" ON "towers"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "unit_types_organization_id_project_id_name_key" ON "unit_types"("organization_id", "project_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "unit_types_organization_id_id_key" ON "unit_types"("organization_id", "id");

-- CreateIndex
CREATE INDEX "units_organization_id_project_id_status_idx" ON "units"("organization_id", "project_id", "status");

-- CreateIndex
CREATE INDEX "units_organization_id_project_id_tower_id_floor_idx" ON "units"("organization_id", "project_id", "tower_id", "floor");

-- CreateIndex
CREATE UNIQUE INDEX "units_organization_id_project_id_unit_number_key" ON "units"("organization_id", "project_id", "unit_number");

-- CreateIndex
CREATE UNIQUE INDEX "units_organization_id_id_key" ON "units"("organization_id", "id");

-- CreateIndex
CREATE INDEX "unit_holds_organization_id_unit_id_idx" ON "unit_holds"("organization_id", "unit_id");

-- CreateIndex
CREATE INDEX "unit_holds_organization_id_status_expires_at_idx" ON "unit_holds"("organization_id", "status", "expires_at");

-- CreateIndex
CREATE INDEX "price_lists_organization_id_project_id_status_idx" ON "price_lists"("organization_id", "project_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "price_lists_organization_id_id_key" ON "price_lists"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_company_id_fkey" FOREIGN KEY ("organization_id", "company_id") REFERENCES "companies"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "towers" ADD CONSTRAINT "towers_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_types" ADD CONSTRAINT "unit_types_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_tower_id_fkey" FOREIGN KEY ("tower_id") REFERENCES "towers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_organization_id_unit_type_id_fkey" FOREIGN KEY ("organization_id", "unit_type_id") REFERENCES "unit_types"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_holds" ADD CONSTRAINT "unit_holds_organization_id_unit_id_fkey" FOREIGN KEY ("organization_id", "unit_id") REFERENCES "units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_organization_id_project_id_fkey" FOREIGN KEY ("organization_id", "project_id") REFERENCES "projects"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_organization_id_price_list_id_fkey" FOREIGN KEY ("organization_id", "price_list_id") REFERENCES "price_lists"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_organization_id_unit_id_fkey" FOREIGN KEY ("organization_id", "unit_id") REFERENCES "units"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- At most one active hold per unit: the database, not only the service, prevents double holds.
CREATE UNIQUE INDEX "unit_holds_one_active_per_unit" ON "unit_holds" ("unit_id") WHERE status = 'ACTIVE';

-- Sanity checks that hold whatever the application does.
ALTER TABLE "units" ADD CONSTRAINT "units_carpet_area_positive" CHECK (carpet_area_sqft > 0);
ALTER TABLE "units" ADD CONSTRAINT "units_list_price_positive" CHECK (list_price_minor IS NULL OR list_price_minor > 0);
ALTER TABLE "units" ADD CONSTRAINT "units_blocked_has_reason" CHECK (status <> 'BLOCKED' OR blocked_reason IS NOT NULL);
ALTER TABLE "price_list_items" ADD CONSTRAINT "price_list_items_price_positive" CHECK (price_minor > 0);
ALTER TABLE "towers" ADD CONSTRAINT "towers_floors_positive" CHECK (floors IS NULL OR floors > 0);

-- Row-level security for the new tenant tables (see ADR 0004).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['projects','towers','unit_types','units','unit_holds','price_lists','price_list_items']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (organization_id = app_current_org() OR app_rls_bypass()) WITH CHECK (organization_id = app_current_org() OR app_rls_bypass())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reos_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON projects, towers, unit_types, units, unit_holds, price_lists, price_list_items TO reos_app';
  END IF;
END $$;
