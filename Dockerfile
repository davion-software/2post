FROM node:24.24.0-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN npm install --global "$(node -p "require('./package.json').packageManager")"

FROM dependencies AS build
RUN pnpm install --frozen-lockfile
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY scripts/lib/runtime.mjs scripts/lib/runtime.mjs
COPY scripts/clean-build.mjs scripts/clean-build.mjs
COPY src/ src/
RUN pnpm build
# Enlaza cada archivo con su sourcemap. No usa red ni token. Los mapas no llegan a la imagen final.
RUN SENTRY_CLI_NO_TELEMETRY=1 SENTRY_CLI_NO_UPDATE_CHECK=1 pnpm exec sentry sourcemap inject dist \
  && find dist -name '*.js.map' -delete

FROM dependencies AS runtime-deps
RUN pnpm install --prod --frozen-lockfile

FROM node:24.24.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
# Devuelve al sistema los búferes grandes de cada imagen. Por defecto, glibc los retiene.
# Un umbral menor también devuelve los pequeños, y pedirlos de nuevo es muy lento en Railway.
ENV MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=4194304
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY db/migrations/ db/migrations/
# El despliegue añade .twopost-release con el commit. Es opcional.
COPY package.json .twopost-release* ./
USER node
EXPOSE 8080
CMD ["node","dist/entrypoints/api.js"]
