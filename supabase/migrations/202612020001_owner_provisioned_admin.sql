-- Provision the first administrator through the deployment's trusted credentials.
-- Existing admin profiles and sessions are unaffected.
drop policy if exists "First authenticated user can claim admin" on public.admin_profiles;
revoke execute on function public.claim_first_admin(text) from public, anon, authenticated;
