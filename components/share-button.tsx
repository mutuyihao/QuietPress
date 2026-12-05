"use client";

import { useEffect, useId, useState } from "react";
import { Share2, Check } from "lucide-react";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export function ShareButton() {
  const [state, setState] = useState<"ready" | "sharing" | "copied">("ready");
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const labelId = useId();

  useEffect(() => {
    if (state !== "copied") return;
    const timeout = window.setTimeout(() => setState("ready"), 2000);
    return () => window.clearTimeout(timeout);
  }, [state]);

  const handleShare = async () => {
    if (state === "sharing") return;
    setState("sharing");
    const url = window.location.href;

    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url });
        setState("ready");
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          setState("ready");
          return;
        }
      }
    }

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setState("copied");
        return;
      }
    } catch {
      // Fall back to manual copying when the browser denies clipboard access.
    }
    setState("ready");
    setManualUrl(url);
  };

  const copied = state === "copied";
  return (
    <Popover
      open={manualUrl !== null}
      onOpenChange={(open) => {
        if (open) void handleShare();
        else setManualUrl(null);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-sm text-[13px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-label="分享文章"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400" />
              <span className="text-green-600 dark:text-green-400">已复制</span>
            </>
          ) : (
            <>
              <Share2 className="h-3.5 w-3.5" />
              <span>分享</span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <span role="status" className="sr-only">
        {copied ? "链接已复制" : ""}
      </span>
      <PopoverContent
        aria-labelledby={labelId}
        collisionPadding={12}
        className="max-w-[calc(100vw-1.5rem)]"
      >
        <label className="block space-y-2 text-sm">
          <span id={labelId}>手动复制文章链接</span>
          <Input
            readOnly
            value={manualUrl ?? ""}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
      </PopoverContent>
    </Popover>
  );
}
