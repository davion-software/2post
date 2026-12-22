ARG NODE_VERSION=24.24.0
FROM ghcr.io/gitleaks/gitleaks:v8.30.1 AS gitleaks

FROM node:${NODE_VERSION}-bookworm-slim
ARG NODE_VERSION

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git gosu \
    && rm -rf /var/lib/apt/lists/*

COPY --from=gitleaks /usr/bin/gitleaks /usr/local/bin/gitleaks
COPY .nvmrc package.json /tmp/2post-metadata/
RUN test "$(cat /tmp/2post-metadata/.nvmrc)" = "$NODE_VERSION" \
    && npm install --global "$(node -p "require('/tmp/2post-metadata/package.json').packageManager")" \
    && rm -rf /tmp/2post-metadata \
    && mkdir -p /workspace/node_modules /workspace/dist /home/node/.local/share/pnpm/store \
    && chown -R node:node /workspace /home/node/.local \
    && git config --system --add safe.directory /workspace

COPY .devcontainer/entrypoint.sh /usr/local/bin/2post-development
RUN chmod 755 /usr/local/bin/2post-development

WORKDIR /workspace
ENTRYPOINT ["2post-development"]
CMD ["sleep", "infinity"]
