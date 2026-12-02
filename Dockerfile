# syntax=docker/dockerfile:1
# Stage 1: Dependencies
FROM node:22-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN corepack enable pnpm && pnpm install --frozen-lockfile

# Stage 2: Builder
FROM node:22-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1

# Next embeds public configuration and reads public content during prerendering.
# BuildKit supplies the environment for this RUN without copying it to image layers.
RUN --mount=type=secret,id=quietpress_env \
    node --env-file-if-exists=/run/secrets/quietpress_env --run build

# Stage 3: Runner
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

RUN mkdir -p /app/.quietpress && chown nextjs:nodejs /app/.quietpress
COPY --from=builder /app/scripts/setup-key.mjs ./scripts/setup-key.mjs
COPY --from=builder /app/.quietpress-tools ./.quietpress-tools
COPY --from=builder /app/supabase/migrations ./supabase/migrations
VOLUME ["/app/.quietpress"]

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/health || exit 1

CMD ["node", "server.js"]
