import { NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { install, setupSchema, SetupFailure } from "@/lib/install/setup";
import { validateSameOriginRequest } from "@/lib/csrf";

export const runtime = "nodejs";
export const maxDuration = 120;
export async function POST(request: Request) {
  const headers = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  };
  const csrf = validateSameOriginRequest(request);
  if (csrf) return csrf;
  try {
    const raw = await request.text();
    if (raw.length > 32_768) throw new SetupFailure(413, "安装参数过大。");
    const parsed = setupSchema.safeParse(JSON.parse(raw));
    if (!parsed.success)
      throw new SetupFailure(
        400,
        "请检查站点地址、数据库连接、邮箱和密码格式。",
      );
    const result = await install(parsed.data);
    if (result.mode === "file") revalidatePath("/", "layout");
    return NextResponse.json(result, { headers });
  } catch (error) {
    const known = error instanceof SetupFailure;
    // Provider errors may include connection strings or form fields.
    return NextResponse.json(
      {
        message: known
          ? error.message
          : error instanceof SyntaxError
            ? "安装请求格式无效。"
            : "初始化未完成。请核对数据库连接、写入权限与管理员凭据，再重试。",
      },
      { status: known ? error.status : 400, headers },
    );
  }
}
