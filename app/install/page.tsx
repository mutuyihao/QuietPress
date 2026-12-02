import { redirect } from "next/navigation";
import {
  getInstallationConfig,
  usesPlatformSecrets,
} from "@/lib/install/config";
import { InstallForm } from "./install-form";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "安装 QuietPress",
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};

export default function InstallPage() {
  if (getInstallationConfig()) redirect("/auth/login");
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-10 sm:py-16">
      <p className="font-serif text-2xl tracking-tight">QuietPress</p>
      <div className="mt-6 border-t border-border pt-8">
        <h1 className="font-serif text-2xl font-semibold sm:text-3xl">
          欢迎使用 QuietPress
        </h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          连接数据库，创建管理员，即可开始写作。
        </p>
      </div>
      <InstallForm platformSecrets={usesPlatformSecrets()} />
    </main>
  );
}
