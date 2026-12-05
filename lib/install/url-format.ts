export type InstallUrlFormat = "http" | "postgres";

export function isInstallUrl(value: string, format: InstallUrlFormat): boolean {
  try {
    const { protocol } = new URL(value);
    return format === "http"
      ? protocol === "http:" || protocol === "https:"
      : protocol === "postgres:" || protocol === "postgresql:";
  } catch {
    return false;
  }
}
