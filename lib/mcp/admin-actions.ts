"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin-auth";
import { createServiceDataClient } from "@/lib/db/service";
import {
  createMcpClient,
  revokeMcpToken,
  setMcpClientEnabled,
  setMcpEnabled,
} from "@/lib/mcp/store";
import { normalizeOAuthRedirectUris } from "@/lib/mcp/oauth";
import { MCP_SCOPES, normalizeScopes } from "@/lib/mcp/scopes";

function parseRedirectUris(value: FormDataEntryValue | null): string[] {
  const raw = String(value || "");
  return normalizeOAuthRedirectUris(
    raw
      .split(/\r?\n|,/)
      .map((item) => item.trim())
      .filter(Boolean),
  );
}

function getSelectedScopes(formData: FormData): string[] {
  const scopes = formData.getAll("scopes").map(String);
  return normalizeScopes(scopes.length > 0 ? scopes : [...MCP_SCOPES]);
}

export async function setMcpEnabledAction(formData: FormData) {
  await requireAdmin();
  const enabled = formData.get("enabled") === "true";
  const service = createServiceDataClient();

  await setMcpEnabled(service, enabled);
  revalidatePath("/admin/ai-access");
}

export async function createMcpClientAction(formData: FormData) {
  const { user } = await requireAdmin();
  const service = createServiceDataClient();
  const name = String(formData.get("name") || "").trim();
  if (!name) {
    throw new Error("Client name is required.");
  }

  await createMcpClient(service, {
    name,
    redirectUris: parseRedirectUris(formData.get("redirect_uris")),
    scopes: getSelectedScopes(formData),
    createdBy: user.id,
  });

  revalidatePath("/admin/ai-access");
  redirect("/admin/ai-access");
}

export async function setMcpClientEnabledAction(formData: FormData) {
  await requireAdmin();
  const clientId = String(formData.get("client_id") || "");
  const enabled = formData.get("enabled") === "true";
  if (!clientId) throw new Error("client_id is required.");

  const service = createServiceDataClient();
  await setMcpClientEnabled(service, clientId, enabled);
  revalidatePath("/admin/ai-access");
}

export async function revokeMcpTokenAction(formData: FormData) {
  await requireAdmin();
  const tokenId = String(formData.get("token_id") || "");
  if (!tokenId) throw new Error("token_id is required.");

  const service = createServiceDataClient();
  await revokeMcpToken(service, tokenId);
  revalidatePath("/admin/ai-access");
}
