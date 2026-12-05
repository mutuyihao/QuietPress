import {
  getInstallationConfig,
  usesPlatformSecrets,
} from "@/lib/install/config";
import { LocalStorage } from "@/lib/storage/local";

export const dynamic = "force-dynamic";
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const config = getInstallationConfig();
  if (!config || usesPlatformSecrets())
    return new Response(null, { status: 404 });
  const { path } = await params;
  try {
    const { bytes, contentType } = await new LocalStorage().read(
      path.join("/"),
    );
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=3600",
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
