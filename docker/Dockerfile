# oIDE web server image (ADR 0025, docs/wiki/pages/web-mode.md). Built by docker-compose.yml from the
# repository root:  docker compose up -d --build
#
# Stage 1 installs the workspace and builds the renderer, the React preview runtime and the Node web
# server. Stage 2 is a slim Node image with git, the built app, the native runtime modules and the
# bundled language servers. The Claude Code CLI is installed from Anthropic's npm package, unmodified,
# when you build the image (INSTALL_CLAUDE_CLI); sign in from an oIDE terminal with `claude`. Debian's
# `chromium` renders a design's Export › PNG / PDF (INSTALL_CHROMIUM; ADR 0025, amendment 2026-12-08).

ARG NODE_IMAGE=node:24-bookworm

# ---------------------------------------------------------------- build
FROM ${NODE_IMAGE} AS build
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    CI=1 \
    OIDE_UMAMI_HOST= \
    OIDE_UMAMI_WEBSITE_ID=
RUN corepack enable
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @oide/desktop run build:web
# The language servers oIDE ships (ADR 0020), copied with what they need at run time.
RUN node packages/language-servers/stage.mjs /app/language-servers
# Assemble /app in the repository layout the server expects (src/server/config.ts).
RUN set -eux; \
    mkdir -p /app/apps/desktop /app/tools/marketplace-index; \
    cp -r apps/desktop/out /app/apps/desktop/out; \
    rm -rf /app/apps/desktop/out/main /app/apps/desktop/out/preload; \
    cp apps/desktop/package.json /app/apps/desktop/package.json; \
    cp -r tools/marketplace-index/bundled /app/tools/marketplace-index/bundled; \
    cp LICENSE THIRD_PARTY_NOTICES.md /app/; \
    mkdir -p /app/extensions; \
    for d in extensions/*/; do \
      n=$(basename "$d"); mkdir -p "/app/extensions/$n"; \
      (cd "$d" && tar --exclude=node_modules --exclude='*.test.*' --exclude='tsconfig*.json' -cf - .) | tar -xf - -C "/app/extensions/$n"; \
    done; \
    # Only the native runtime modules stay outside the bundle, at the versions the lockfile pinned.
    node -e ' \
      const v = (n) => require("/src/node_modules/" + n + "/package.json").version; \
      const deps = { "@lydell/node-pty": v("@lydell/node-pty"), "@parcel/watcher": v("@parcel/watcher"), "sherpa-onnx-node": v("sherpa-onnx-node") }; \
      require("fs").writeFileSync("/app/package.json", JSON.stringify({ name: "oide-web", private: true, type: "module", dependencies: deps }, null, 2)); \
    '; \
    cd /app && npm install --omit=dev --no-audit --no-fund --no-package-lock
# The file watcher process must load @parcel/watcher from /app and report a change: without it oIDE starts, but no
# longer notices changed files. The runtime stage is the same Debian, so what loads here loads there.
RUN node tools/watcher-check/run.mjs /app/apps/desktop/out/server/watch-worker.js

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE}-slim AS runtime
ARG INSTALL_CLAUDE_CLI=true
ARG CLAUDE_CLI_VERSION=latest
ARG INSTALL_GH=false
ARG INSTALL_CHROMIUM=true
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl git openssh-client ripgrep tini procps less nano; \
    if [ "$INSTALL_CHROMIUM" = "true" ]; then \
      apt-get install -y --no-install-recommends chromium fonts-liberation fonts-dejavu-core fonts-noto-color-emoji; \
    fi; \
    if [ "$INSTALL_GH" = "true" ]; then \
      curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg; \
      echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list; \
      apt-get update; apt-get install -y --no-install-recommends gh; \
    fi; \
    rm -rf /var/lib/apt/lists/*
# The user's own Claude Code CLI, straight from Anthropic's npm package (never patched or bundled by oIDE).
RUN if [ "$INSTALL_CLAUDE_CLI" = "true" ]; then npm install -g "@anthropic-ai/claude-code@${CLAUDE_CLI_VERSION}" && npm cache clean --force; fi

COPY --from=build /app /app

ENV NODE_ENV=production \
    OIDE_WEB_HOST=0.0.0.0 \
    OIDE_WEB_PORT=8317 \
    OIDE_USER_DATA=/home/node/.oide-web \
    OIDE_WEB_START_PATH=/workspace \
    OIDE_WEB_LANGUAGE_SERVERS=/app/language-servers/node_modules \
    OIDE_WEB_CHROMIUM_SANDBOX=off

# `node` (uid 1000) owns its home (Claude Code sign-in, git config, oIDE's profile) and /workspace.
RUN mkdir -p /workspace /home/node/.oide-web && chown -R node:node /workspace /home/node
USER node
WORKDIR /workspace
EXPOSE 8317
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.OIDE_WEB_PORT || 8317) + '/_oide/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["tini", "--"]
CMD ["node", "--disable-warning=ExperimentalWarning", "/app/apps/desktop/out/server/index.js"]
