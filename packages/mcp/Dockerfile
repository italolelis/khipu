# The MCP server over Streamable HTTP (khipu-private#277, ADR-0012). NOT the app image: the root
# Dockerfile is unchanged and still ignores `packages/`. Build with this directory as
# the context, so nothing else in the repository (and never `data/`) enters it:
#
#   docker build -t khipu-mcp packages/mcp
#   docker run --rm -p 127.0.0.1:3333:3333 -e KHIPU_URL=http://host.docker.internal:3000 khipu-mcp
#
# The server holds no token: each client sends its own `Authorization: Bearer`. Inside a
# container it must bind 0.0.0.0 to be reachable, so the PUBLISHED port is where it is
# kept local (`127.0.0.1:` above). A deployment behind a real hostname sets
# KHIPU_MCP_ALLOWED_HOSTS and KHIPU_MCP_ALLOWED_ORIGINS, or every request is a 403.
#
# Liveness is `GET /live` (200 `{"status":"live"}`). It is answered before the Host,
# Origin and token gates, because a kubelet probe sends the pod IP as Host and no token;
# there is no HEALTHCHECK here since the runtime image has no shell or curl to run one.
# CI publishes this image as ghcr.io/italolelis/khipu-mcp, built and tagged with the app.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
# Exactly what the committed lockfile says, compiler included: TypeScript and @types/node
# are this package's own devDependencies, so the image builds the same bytes on every day
# (`npm install` here would float every transitive version). Pruned again below.
RUN npm ci --no-audit --no-fund
COPY src ./src
RUN npx tsc -p . && npm prune --omit=dev

FROM gcr.io/distroless/nodejs22-debian12 AS runtime
WORKDIR /app
USER nonroot
ENV KHIPU_MCP_HOST=0.0.0.0 KHIPU_MCP_PORT=3333
COPY --from=build --chown=nonroot:nonroot /app/package.json ./
COPY --from=build --chown=nonroot:nonroot /app/node_modules ./node_modules
COPY --from=build --chown=nonroot:nonroot /app/dist ./dist
EXPOSE 3333
CMD ["dist/main.js", "--http"]
