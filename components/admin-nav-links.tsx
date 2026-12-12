"use client";

import Link from "next/link";
import { Menu } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { usePathname } from "next/navigation";

import { cn } from "@/lib/utils";

const navItems = [
  {
    href: "/admin",
    label: "仪表盘",
    isActive: (pathname: string) => pathname === "/admin",
  },
  {
    href: "/admin/posts/new",
    label: "新建文章",
    isActive: (pathname: string) => pathname.startsWith("/admin/posts"),
  },
  {
    href: "/admin/tags",
    label: "标签",
    isActive: (pathname: string) => pathname.startsWith("/admin/tags"),
  },
  {
    href: "/admin/comments",
    label: "评论",
    isActive: (pathname: string) => pathname.startsWith("/admin/comments"),
  },
  {
    href: "/admin/storage",
    label: "存储",
    isActive: (pathname: string) => pathname.startsWith("/admin/storage"),
  },
  {
    href: "/admin/media",
    label: "媒体",
    isActive: (pathname: string) => pathname.startsWith("/admin/media"),
  },
  {
    href: "/admin/settings",
    label: "设置",
    isActive: (pathname: string) => pathname.startsWith("/admin/settings"),
  },
  {
    href: "/admin/ai-access",
    label: "AI",
    isActive: (pathname: string) => pathname.startsWith("/admin/ai-access"),
  },
];

export function AdminNavLinks() {
  const pathname = usePathname();

  return (
    <nav aria-label="后台导航">
      <div className="lg:hidden">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="inline-flex h-10 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted"
              aria-label="打开后台导航"
            >
              <Menu className="size-4" aria-hidden="true" />
              菜单
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-44">
            {navItems.map((item) => (
              <DropdownMenuItem key={item.href} asChild>
                <Link
                  href={item.href}
                  className="min-h-10 aria-[current=page]:font-semibold"
                  aria-current={item.isActive(pathname) ? "page" : undefined}
                >
                  {item.label}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="hidden items-center gap-4 lg:flex">
        {navItems.map((item) => {
          const active = item.isActive(pathname);

          return (
            <Link
              key={item.href}
              href={item.href}
              data-active={active ? "true" : undefined}
              className={cn(
                "admin-header-link admin-header-nav-link inline-flex h-14 shrink-0 items-center text-sm font-medium transition-colors",
                active
                  ? "text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              aria-current={active ? "page" : undefined}
            >
              {item.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
