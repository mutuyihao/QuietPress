/* eslint-disable @next/next/no-img-element -- Cover previews can be temporary or custom storage URLs. */

import type { ImageUploadConfig } from "@/lib/image-upload-config";
import {
  isSupportedCover,
  coverImageSource,
  unsupportedCoverMessage,
} from "@/lib/storage/media-url";
import { Button } from "@/components/ui/button";
import { ImageUpload } from "@/components/image-upload";
import { Input } from "@/components/ui/input";

interface CoverPanelProps {
  coverImageUrl: string;
  siteUrl?: string;
  uploadConfig: ImageUploadConfig;
  onCoverImageUrlChange: (url: string) => void;
}

export function CoverPanel({
  coverImageUrl,
  siteUrl = "",
  uploadConfig,
  onCoverImageUrlChange,
}: CoverPanelProps) {
  const supported = isSupportedCover(coverImageUrl.trim(), siteUrl);
  return (
    <section className="admin-panel p-4">
      <h2 className="mb-3 text-sm font-medium text-foreground">封面</h2>
      <div className="space-y-3">
        {coverImageUrl && supported && (
          <img
            src={coverImageSource(coverImageUrl, siteUrl)}
            alt="Cover preview"
            loading="lazy"
            decoding="async"
            className="aspect-video w-full rounded-md border border-border object-cover"
          />
        )}
        <Input
          id="cover"
          type="url"
          value={coverImageUrl}
          onChange={(event) => onCoverImageUrlChange(event.target.value)}
          placeholder="上传图片或粘贴媒体库地址"
          aria-invalid={!supported}
          aria-describedby={supported ? undefined : "cover-error"}
          className="h-8 text-xs"
          aria-label="封面图片 URL"
        />
        {!supported && (
          <p role="alert" id="cover-error" className="text-xs text-destructive">
            {unsupportedCoverMessage}
          </p>
        )}
        <div className="flex items-center gap-2">
          <ImageUpload
            compact
            config={uploadConfig}
            onUploaded={onCoverImageUrlChange}
          />
          {coverImageUrl && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onCoverImageUrlChange("")}
              className="text-muted-foreground"
            >
              清除
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
