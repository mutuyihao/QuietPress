import { createClient } from "@/lib/supabase/server";
import { getInstallationConfig, isReadOnlyPreview } from "@/lib/install/config";
import {
  getApplicationExecutor,
  createSqlDataClient,
} from "@/lib/db/application";
import { OWNER_SESSION_COOKIE, readOwnerSession } from "@/lib/auth/owner";
import { cookies } from "next/headers";
import { observeOperation } from "@/lib/observability";

export async function getAdminSession() {
  const config = getInstallationConfig();
  if (isReadOnlyPreview(config)) return null;
  if (config && config.provider !== "supabase") {
    const db = getApplicationExecutor(config);
    const token = (await cookies()).get(OWNER_SESSION_COOKIE)?.value;
    const user = await observeOperation("auth", "readSession", () =>
      readOwnerSession(db, token),
    );
    if (!user) return null;
    return {
      supabase: createSqlDataClient(config, "admin", user.id),
      user,
      adminProfile: { user_id: user.id, role: "admin" },
    };
  }
  const supabase = await createClient();
  const {
    data: { user },
    error: userError,
  } = await observeOperation("auth", "getUser", () => supabase.auth.getUser());

  if (userError || !user) {
    return null;
  }

  const { data: adminProfile, error: adminError } = await supabase
    .from("admin_profiles")
    .select("user_id, role")
    .eq("user_id", user.id)
    .maybeSingle();

  if (adminError || !adminProfile || adminProfile.role !== "admin") {
    return null;
  }

  return { supabase, user, adminProfile };
}

export async function requireAdmin() {
  const session = await getAdminSession();
  if (!session) {
    throw new Error("Unauthorized");
  }
  return session;
}
