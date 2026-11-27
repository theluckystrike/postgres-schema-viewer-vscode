-- Production-safe PostgreSQL schema with RLS enabled and CONCURRENTLY indexes.

CREATE TABLE public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_email text NOT NULL,
  role text NOT NULL DEFAULT 'member'
);

ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;

CREATE POLICY workspaces_tenant_isolation ON public.workspaces
  FOR ALL
  USING (id = current_setting('app.workspace_id')::uuid);

CREATE POLICY memberships_tenant_isolation ON public.memberships
  FOR ALL
  USING (workspace_id = current_setting('app.workspace_id')::uuid);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_memberships_workspace
  ON public.memberships (workspace_id);

DROP TABLE IF EXISTS public.old_staging_cache;
