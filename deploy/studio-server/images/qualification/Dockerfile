# syntax=docker/dockerfile:1.7
FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS esbuild-security
ARG TARGETARCH
COPY source/deploy/studio-server/images/lib/rebuild-esbuild.sh /rebuild-esbuild.sh
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build sh /rebuild-esbuild.sh "$TARGETARCH"

FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS helm-security
ARG TARGETARCH
COPY source/deploy/studio-server/images/qualification/helm /helm-policy
COPY source/deploy/studio-server/images/qualification/rebuild-helm.sh /rebuild-helm.sh
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build sh /rebuild-helm.sh "$TARGETARCH"

FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS kubectl-security
ARG TARGETARCH
COPY source/deploy/studio-server/images/qualification/kubectl /kubectl-policy
COPY source/deploy/studio-server/images/qualification/rebuild-kubectl.sh /rebuild-kubectl.sh
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build sh /rebuild-kubectl.sh "$TARGETARCH"

FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS qualification-toolchain
ARG TARGETARCH=amd64
COPY source/deploy/studio-server/images/lib/harden-package-manager-caches.mjs /opt/rivet/harden-package-manager-caches.mjs
COPY source/deploy/studio-server/images/lib/remove-package-manager-windows-globs.mjs /opt/rivet/remove-package-manager-windows-globs.mjs
COPY source/deploy/studio-server/images/lib/pin-package-manager-tar.mjs /opt/rivet/pin-package-manager-tar.mjs
COPY source/deploy/studio-server/images/lib/package-manager-tar-consumers.mjs /opt/rivet/package-manager-tar-consumers.mjs
# Require patched packages even when the pinned base or cached layer is older.
RUN apk add --no-cache 'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' 'libcrypto3>=3.5.9-r2' 'libssl3>=3.5.9-r2' 'git>=2.54.1-r0' 'git-init-template>=2.54.1-r0' chromium ffmpeg openssl util-linux curl ca-certificates bash 'libxslt>=1.1.43-r4' 'libxml2>=2.13.9-r5' 'libfontenc>=1.1.10-r0' && corepack enable && \
    npm install -g npm@11.21.1 && \
    npm install --prefix /tmp/rivet-npm-security --ignore-scripts --no-audit --no-fund --package-lock=false --save-exact tar@8.0.4 undici@6.29.1 && \
    node /opt/rivet/pin-package-manager-tar.mjs npm && \
    rm -rf /usr/local/lib/node_modules/npm/node_modules/undici && \
    mv /tmp/rivet-npm-security/node_modules/undici /usr/local/lib/node_modules/npm/node_modules/undici && \
    rm -rf /tmp/rivet-npm-security /root/.npm && \
    node /opt/rivet/harden-package-manager-caches.mjs npm && \
    node /opt/rivet/remove-package-manager-windows-globs.mjs npm
COPY --from=helm-security /out/helm /usr/local/bin/helm
COPY --from=helm-security /out/helm-build.txt /out/helm-LICENSE /opt/rivet/toolchain/
COPY --from=kubectl-security /out/kubectl /usr/local/bin/kubectl
COPY --from=kubectl-security /out/kubectl-build.txt /out/kubectl-LICENSE /opt/rivet/toolchain/
# Only a fresh single-commit source clone enters the context, never the user's
# Git config, old history, working files or private operation artifacts.
RUN addgroup -g 10001 qualification && adduser -D -u 10001 -G qualification qualification && \
    mkdir -p /app /qualification/private /home/qualification && chown 10001:10001 /app /qualification /qualification/private /home/qualification
COPY source/deploy/studio-server/images/qualification/verify-toolchain.mjs /opt/rivet/verify-toolchain.mjs
USER 10001:10001
RUN node /opt/rivet/verify-toolchain.mjs

FROM qualification-toolchain
COPY --chown=10001:10001 source /app
WORKDIR /app
ARG SOURCE_SHA
RUN node deploy/studio-server/images/qualification/install-dependencies.mjs "$SOURCE_SHA" && \
    node deploy/studio-server/images/qualification/prepare-browser-tools.mjs && \
    YARN_NODE_LINKER=node-modules yarn build:runtime && \
    YARN_NODE_LINKER=node-modules yarn workspace @valerypopoff/rivet2-evaluations run build && \
    YARN_NODE_LINKER=node-modules yarn workspace @valerypopoff/rivet-studio-server-shared run build && \
    YARN_NODE_LINKER=node-modules yarn workspace @valerypopoff/rivet-studio-server-web run build
# Compilation is finished. The actor runs prepared probes and Playwright, not
# Vite/ESLint, so omit their unused glob packages from its installed runtime.
RUN --mount=type=bind,source=source/deploy/studio-server/images/lib/remove-runtime-build-globs.mjs,target=/tmp/remove-runtime-build-globs.mjs,readonly \
    node /tmp/remove-runtime-build-globs.mjs /app/node_modules && \
    for modules in /app/packages/*/node_modules; do \
      if [ -d "$modules" ]; then node /tmp/remove-runtime-build-globs.mjs "$modules" || exit 1; fi; \
    done
COPY --from=esbuild-security --chown=10001:10001 /out/@esbuild /app/node_modules/@esbuild
COPY --from=esbuild-security --chown=10001:10001 /out/esbuild /app/node_modules/esbuild/bin/esbuild
RUN --mount=type=bind,source=source/deploy/studio-server/images/lib/verify-runtime-dependencies.mjs,target=/tmp/verify-runtime-dependencies.mjs,readonly \
    --mount=type=bind,source=source/deploy/studio-server/images/lib/verify-package-manager-tar.mjs,target=/tmp/verify-package-manager-tar.mjs,readonly \
    node /tmp/verify-runtime-dependencies.mjs npm
# npm is a build dependency only. Runtime qualification uses the prepared Yarn
# workspace and probes; do not ship npm's independent archive dependency tree.
USER root
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
USER 10001:10001
RUN test ! -e /usr/local/lib/node_modules/npm && \
    test "$(yarn --version)" = 4.17.1
# The shipped user and final dependency tree must support command settlement
# and descriptor locks; an Ubuntu source lane cannot establish this boundary.
RUN node --test deploy/studio-server/scripts/fast-rollout-failure.test.mjs \
    deploy/studio-server/images/api/maintenance-lock.test.mjs \
    deploy/studio-server/images/api/housekeeping-supervisor.test.mjs \
    deploy/studio-server/scripts/ci-retained-recovery.test.mjs
ENV YARN_NODE_LINKER=node-modules PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/chromium PLAYWRIGHT_HEADLESS=1 PLAYWRIGHT_SLOW_MO=0
CMD ["node", "-e", "setInterval(()=>{},1000)"]
