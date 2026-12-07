-- 053: Lock down RLS/grants on brand_ad_accounts and social_comments.
-- All access to these tables is server-side via service_role; anon/authenticated
-- must have no path to encrypted ad tokens or cross-brand comment data.

-- brand_ad_accounts
REVOKE ALL ON TABLE smarttalk.brand_ad_accounts FROM anon, authenticated;

DROP POLICY IF EXISTS brand_ad_accounts_service ON smarttalk.brand_ad_accounts;
CREATE POLICY brand_ad_accounts_service ON smarttalk.brand_ad_accounts
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

-- social_comments
REVOKE ALL ON TABLE smarttalk.social_comments FROM anon, authenticated;

DROP POLICY IF EXISTS social_comments_service ON smarttalk.social_comments;
CREATE POLICY social_comments_service ON smarttalk.social_comments
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);
