import { getInstallationConfig } from "@/lib/install/config";

export function validateEnvOrThrow() {
  // No configured database is a valid first launch. Malformed or partial credentials
  // still fail closed so an existing installation cannot be claimed through setup.
  getInstallationConfig();
}
