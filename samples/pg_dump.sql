-- Sample PostgreSQL dump with tables, foreign keys, views, triggers, RLS policy,
-- and static migration & security findings for offline inspection.

CREATE ROLE app_migrator WITH LOGIN PASSWORD 'super_secret_demo_pw';

CREATE TABLE public.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  plan text NOT NULL DEFAULT 'free',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.invoices (
  id bigserial PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  amount_cents integer NOT NULL,
  status text NOT NULL DEFAULT 'open',
  issued_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY accounts_owner_read ON public.accounts
  FOR SELECT
  USING (id = current_setting('app.account_id')::uuid);

CREATE INDEX idx_invoices_account_status ON public.invoices (account_id, status);

CREATE VIEW public.open_invoices AS
  SELECT id, account_id, amount_cents, issued_at
  FROM public.invoices
  WHERE status = 'open';

CREATE TRIGGER trg_invoices_audit
  AFTER INSERT OR UPDATE ON public.invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.log_invoice_change();

GRANT ALL ON TABLE public.invoices TO PUBLIC;

DROP TABLE public.legacy_sessions;
TRUNCATE TABLE public.temp_imports;
