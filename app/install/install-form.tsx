"use client";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isInstallUrl, type InstallUrlFormat } from "@/lib/install/url-format";

const MAX_ADMIN_PASSWORD_LENGTH = 128;

type FieldProps = {
  name: string;
  label: string;
  type?: string;
  hint?: string;
  minLength?: number;
  placeholder?: string;
  defaultValue?: string;
  pattern?: string;
  autoComplete?: string;
  maxLength?: number;
  urlFormat?: InstallUrlFormat;
};
function Field({ name, label, hint, urlFormat, ...props }: FieldProps) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={name} className="text-sm font-medium">
        {label}
      </label>
      <Input
        key={name}
        id={name}
        name={name}
        required
        data-url-format={urlFormat}
        onInput={(event) => event.currentTarget.setCustomValidity("")}
        aria-describedby={hint ? name + "-hint" : undefined}
        {...props}
      />
      {hint && (
        <p
          id={name + "-hint"}
          className="text-xs leading-5 text-muted-foreground"
        >
          {hint}
        </p>
      )}
    </div>
  );
}

export function InstallForm({ platformSecrets }: { platformSecrets: boolean }) {
  const [step, setStep] = useState(0);
  const [provider, setProvider] = useState<
    "sqlite" | "postgres" | "supabase" | "d1"
  >(platformSecrets ? "supabase" : "sqlite");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [configuration, setConfiguration] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  function move(next: number) {
    setError("");
    setStep(next);
    requestAnimationFrame(() => title.current?.focus());
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !form.current) return;
    for (const field of form.current.querySelectorAll<HTMLInputElement>(
      "input[data-url-format]:enabled",
    )) {
      const format = field.dataset.urlFormat as InstallUrlFormat;
      const message =
        format === "http"
          ? "请输入有效的 HTTP 或 HTTPS 地址。"
          : "请输入有效的 PostgreSQL 连接串，例如 postgres:// 或 postgresql:// 开头的地址。";
      field.setCustomValidity(
        field.value && !isInstallUrl(field.value, format) ? message : "",
      );
    }
    const password = form.current.querySelector<HTMLInputElement>(
      "input[name=password]:enabled",
    );
    if (password) {
      password.setCustomValidity(
        password.value.length > MAX_ADMIN_PASSWORD_LENGTH
          ? `管理员密码最多 ${MAX_ADMIN_PASSWORD_LENGTH} 个字符。`
          : "",
      );
    }
    if (!form.current.reportValidity()) return;
    if (step === 0) {
      move(1);
      return;
    }
    const payload: Record<string, string> = { provider };
    // Disabled previous-step fieldsets retain their DOM values.
    form.current
      .querySelectorAll<HTMLInputElement>("input[name]")
      .forEach((el) => {
        if (el.type !== "radio") payload[el.name] = el.value;
      });
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          result.message || result.error?.message || "安装未完成，请重试。",
        );
      if (result.mode === "environment") {
        setConfiguration(result.configuration);
        move(2);
      } else {
        window.location.replace("/auth/login");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法连接服务器。");
    } finally {
      setBusy(false);
    }
  }
  if (configuration)
    return (
      <section className="mt-8 space-y-4">
        <h2 ref={title} tabIndex={-1} className="text-xl font-semibold">
          保存安装配置
        </h2>
        <p className="text-sm leading-6">
          数据库和管理员已就绪。请把下方内容保存为部署平台的私密环境变量{" "}
          <code>QUIETPRESS_INSTALLATION</code>
          ，重新部署后登录。配置含数据库密钥，请仅保存到平台的密钥设置中。
        </p>
        <label className="block text-sm" htmlFor="configuration">
          运行配置
        </label>
        <textarea
          id="configuration"
          readOnly
          value={configuration}
          className="w-full rounded-md border p-3 font-mono text-xs"
          rows={5}
          onFocus={(e) => e.target.select()}
        />
        <a className="inline-block underline" href="/auth/login">
          前往登录
        </a>
      </section>
    );
  return (
    <form
      ref={form}
      onSubmit={submit}
      noValidate
      className="mt-9 space-y-6"
      autoComplete="off"
    >
      <p className="text-xs text-muted-foreground" aria-live="polite">
        第 {step + 1} 步，共 2 步
      </p>
      <h2 ref={title} tabIndex={-1} className="text-xl font-semibold">
        {step === 0 ? "连接数据库" : "站点与管理员"}
      </h2>
      <fieldset
        disabled={step !== 0 || busy}
        hidden={step !== 0}
        className="space-y-5"
      >
        <legend className="sr-only">数据库连接信息</legend>
        <div className="grid grid-cols-2 gap-2">
          {(["sqlite", "postgres", "supabase", "d1"] as const)
            .filter((id) => id !== "sqlite" || !platformSecrets)
            .map((id) => (
              <label
                key={id}
                className={
                  "inline-flex items-center gap-2 rounded-md border px-3 py-2.5 text-sm " +
                  (id === provider
                    ? "border-foreground bg-muted"
                    : "border-border")
                }
              >
                <input
                  type="radio"
                  name="provider"
                  value={id}
                  checked={provider === id}
                  onChange={() => setProvider(id)}
                />
                {
                  {
                    d1: "Cloudflare D1",
                    supabase: "Supabase",
                    sqlite: "本地 SQLite",
                    postgres: "PostgreSQL",
                  }[id]
                }
              </label>
            ))}
        </div>
        {provider === "sqlite" ? (
          <p className="text-sm leading-6 text-muted-foreground">
            文章、账号和图片保存在这台服务器的持久化目录。安装时自动建库，无需数据库账号。
          </p>
        ) : provider === "postgres" ? (
          <Field
            name="connectionString"
            label="PostgreSQL 连接串"
            urlFormat="postgres"
            type="password"
            hint="使用有权在目标数据库创建 quietpress schema 的账号。远程连接请启用 TLS。"
          />
        ) : provider === "supabase" ? (
          <>
            <Field
              name="url"
              label="Supabase 项目地址"
              urlFormat="http"
              type="url"
              placeholder="https://项目标识.supabase.co"
            />
            <Field
              name="anonKey"
              label="公开密钥"
              hint="使用 publishable key 或 anon key。"
            />
            <Field
              name="serviceKey"
              label="服务端密钥"
              type="password"
              hint="使用 secret key 或 service_role key。"
            />
            <Field
              name="databaseUrl"
              label="Postgres 连接串"
              urlFormat="postgres"
              type="password"
              hint="安装时用于建表，使用直连或 session pooler 的完整连接串。"
            />
          </>
        ) : (
          <>
            <Field
              name="accountId"
              label="Cloudflare 账户 ID"
              pattern="[0-9a-fA-F]{32}"
              hint="账户概览中的 32 位十六进制标识。"
            />
            <Field
              name="databaseId"
              label="D1 数据库 ID"
              pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
              hint="先在 Cloudflare 创建一个 D1 数据库，复制它的 UUID。"
            />
            <Field
              name="apiToken"
              label="Cloudflare API 令牌"
              type="password"
              hint="令牌需要目标账户的 D1 写入权限。媒体存储可以稍后连接 R2。"
            />
          </>
        )}
      </fieldset>
      <fieldset
        disabled={step !== 1 || busy}
        hidden={step !== 1}
        className="space-y-5"
      >
        <legend className="sr-only">站点名称与管理员凭据</legend>
        <Field
          name="siteName"
          label="站点名称"
          defaultValue="QuietPress"
          maxLength={100}
        />
        <Field
          name="siteUrl"
          label="站点地址"
          urlFormat="http"
          defaultValue={
            typeof window === "undefined" ? "" : window.location.origin
          }
          type="url"
        />
        <Field
          name="email"
          label="管理员邮箱"
          type="email"
          autoComplete="username"
        />
        <Field
          name="password"
          label="管理员密码"
          type="password"
          autoComplete="new-password"
          minLength={12}
          hint={`至少 12 个字符，最多 ${MAX_ADMIN_PASSWORD_LENGTH} 个字符。`}
        />
        <Field
          name="setupKey"
          label="安装密钥"
          type="password"
          hint={
            platformSecrets
              ? "在部署平台设置至少 24 位的随机私密变量 QUIETPRESS_SETUP_TOKEN，并使其生效。安装后将得到站点运行配置。"
              : "在服务器的项目目录执行 pnpm setup:key 获取，用于确认你是部署者。Docker 中执行 node scripts/setup-key.mjs。"
          }
        />
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-3 border-t border-border pt-5">
        {step > 0 && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => move(0)}
          >
            上一步
          </Button>
        )}
        <Button type="submit" disabled={busy}>
          {step === 0 ? "下一步" : busy ? "正在初始化…" : "安装 QuietPress"}
        </Button>
      </div>
    </form>
  );
}
