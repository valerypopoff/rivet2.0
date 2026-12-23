# syntax=docker/dockerfile:1.7
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine@sha256:cf40e1b34de12ac6ed54971f02603801f1ae6071e4cf469d34af8b5f7ac5be3b AS esbuild-security
ARG TARGETARCH
COPY deploy/studio-server/images/lib/rebuild-esbuild.sh /rebuild-esbuild.sh
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build sh /rebuild-esbuild.sh "$TARGETARCH" runtime

FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS dependencies

ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG ALL_PROXY
ARG NO_PROXY
ARG http_proxy
ARG https_proxy
ARG all_proxy
ARG no_proxy

ENV HTTP_PROXY=$HTTP_PROXY
ENV HTTPS_PROXY=$HTTPS_PROXY
ENV ALL_PROXY=$ALL_PROXY
ENV NO_PROXY=$NO_PROXY
ENV http_proxy=$http_proxy
ENV https_proxy=$https_proxy
ENV all_proxy=$all_proxy
ENV no_proxy=$no_proxy

RUN corepack enable

WORKDIR /app
# Dependency inputs are stable across source-only changes. Keep every workspace
# manifest so Yarn resolves the same lockfile and workspace links as a full checkout.
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn ./.yarn
COPY scripts/checks/check-package-manager.mjs ./scripts/checks/check-package-manager.mjs
COPY packages/app/package.json ./packages/app/package.json
COPY packages/app-executor/package.json ./packages/app-executor/package.json
COPY packages/cli/package.json ./packages/cli/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/docs/package.json ./packages/docs/package.json
COPY packages/evaluations/package.json ./packages/evaluations/package.json
COPY packages/node/package.json ./packages/node/package.json
COPY packages/studio-server-api/package.json ./packages/studio-server-api/package.json
COPY packages/studio-server-bootstrap/package.json ./packages/studio-server-bootstrap/package.json
COPY packages/studio-server-executor/package.json ./packages/studio-server-executor/package.json
COPY packages/studio-server-shared/package.json ./packages/studio-server-shared/package.json
COPY packages/studio-server-web/package.json ./packages/studio-server-web/package.json

COPY deploy/studio-server/images/lib/remove-dependency-test-fixtures.mjs deploy/studio-server/images/lib/normalize-runtime-dependencies.mjs /opt/rivet-dependencies/
COPY --from=esbuild-security /out /opt/rivet-esbuild/
# Bind the vendored CLI for this RUN and nested scripts before Corepack can fetch Yarn.
RUN --mount=type=cache,target=/root/.cache/yarn \
    cp .yarn/releases/yarn-4.17.1.cjs /usr/local/lib/rivet-yarn.cjs && \
    chmod 0755 /usr/local/lib/rivet-yarn.cjs && \
    ln -sf /usr/local/lib/rivet-yarn.cjs /usr/local/bin/yarn && \
    ln -sf /usr/local/lib/rivet-yarn.cjs /usr/local/bin/yarnpkg && \
    yarn config set supportedArchitectures --json '{"os":["current"],"cpu":["current"],"libc":["current"]}' && \
    YARN_NODE_LINKER=node-modules YARN_CHECKSUM_BEHAVIOR=ignore yarn install --immutable && \
    node /opt/rivet-dependencies/remove-dependency-test-fixtures.mjs /app/node_modules && \
    cp -a /opt/rivet-esbuild/@esbuild/. /app/node_modules/@esbuild/ && \
    cp /opt/rivet-esbuild/esbuild /app/node_modules/esbuild/bin/esbuild && \
    node /opt/rivet-dependencies/normalize-runtime-dependencies.mjs /app/node_modules && \
    mkdir -p /runtime-dependencies/app && \
    cp -al /app/node_modules /runtime-dependencies/app/ && \
    node -e "require('node:fs').utimesSync('/runtime-dependencies/app', 0, 0)"

FROM dependencies AS runtime-dependency-copy
RUN --mount=type=bind,source=deploy/studio-server/images/lib/remove-runtime-build-globs.mjs,target=/tmp/remove-runtime-build-globs.mjs,readonly \
    node /tmp/remove-runtime-build-globs.mjs /runtime-dependencies/app/node_modules

FROM scratch AS runtime-dependencies
# Include the normalized parent: --link otherwise creates it with the build time.
COPY --link --from=runtime-dependency-copy --chown=10001:10001 /runtime-dependencies/ /

FROM dependencies AS runtime-build
COPY packages/core ./packages/core
COPY packages/node ./packages/node
COPY scripts/build-wrapper-target.mjs scripts/ci-timing.mjs ./scripts/
COPY tsconfig.base.json LICENSE README.md ./
RUN YARN_NODE_LINKER=node-modules yarn build:runtime

FROM runtime-build AS builder
COPY packages ./packages
COPY scripts ./scripts
COPY tsconfig.base.json LICENSE README.md ./
RUN YARN_NODE_LINKER=node-modules yarn workspace @valerypopoff/rivet2-evaluations run build && \
    YARN_NODE_LINKER=node-modules yarn workspace @valerypopoff/rivet-studio-server-shared run build && \
    YARN_NODE_LINKER=node-modules yarn workspace @valerypopoff/rivet-studio-server-bootstrap run build && \
    YARN_NODE_LINKER=node-modules yarn workspace @valerypopoff/rivet-studio-server-executor run build
COPY deploy ./deploy
RUN mkdir /runtime && node deploy/studio-server/images/lib/prepare-runtime-packages.mjs /runtime/packages executor

FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53
COPY deploy/studio-server/images/lib/harden-package-manager-caches.mjs /opt/rivet/harden-package-manager-caches.mjs
COPY deploy/studio-server/images/lib/remove-package-manager-windows-globs.mjs /opt/rivet/remove-package-manager-windows-globs.mjs
COPY deploy/studio-server/images/lib/remove-npm-init-template.mjs /opt/rivet/remove-npm-init-template.mjs
COPY deploy/studio-server/images/lib/pin-package-manager-tar.mjs /opt/rivet/pin-package-manager-tar.mjs
COPY deploy/studio-server/images/lib/package-manager-tar-consumers.mjs /opt/rivet/package-manager-tar-consumers.mjs

ARG HTTP_PROXY
ARG HTTPS_PROXY
ARG ALL_PROXY
ARG NO_PROXY
ARG http_proxy
ARG https_proxy
ARG all_proxy
ARG no_proxy

ENV HTTP_PROXY=$HTTP_PROXY
ENV HTTPS_PROXY=$HTTPS_PROXY
ENV ALL_PROXY=$ALL_PROXY
ENV NO_PROXY=$NO_PROXY
ENV http_proxy=$http_proxy
ENV https_proxy=$https_proxy
ENV all_proxy=$all_proxy
ENV no_proxy=$no_proxy

RUN apk add --no-cache 'busybox>=1.37.0-r35' 'busybox-binsh>=1.37.0-r35' 'ssl_client>=1.37.0-r35' 'libcrypto3>=3.5.9-r2' 'libssl3>=3.5.9-r2' && \
    npm install -g npm@11.21.1 && \
    npm install --prefix /tmp/rivet-npm-security --ignore-scripts --no-audit --no-fund --package-lock=false --save-exact tar@8.0.4 undici@6.29.1 && \
    node /opt/rivet/pin-package-manager-tar.mjs npm && \
    rm -rf /usr/local/lib/node_modules/npm/node_modules/undici && \
    mv /tmp/rivet-npm-security/node_modules/undici /usr/local/lib/node_modules/npm/node_modules/undici && \
    rm -rf /tmp/rivet-npm-security /root/.npm && \
    node /opt/rivet/harden-package-manager-caches.mjs npm && \
    node /opt/rivet/remove-npm-init-template.mjs && \
    node /opt/rivet/remove-package-manager-windows-globs.mjs npm && \
    addgroup -g 10001 -S rivet && \
    adduser -u 10001 -S -D -h /home/rivet -G rivet rivet && \
    mkdir -p /home/rivet/.local/share/com.valerypopoff.rivet2/plugins /data/runtime-libraries /opt/rivet/lib /app && \
    chown -R 10001:10001 /home/rivet /data /opt/rivet /app

WORKDIR /app

COPY --link --from=runtime-dependencies --chown=10001:10001 / /
COPY --from=builder --chown=10001:10001 /runtime/packages /app/packages
COPY --from=builder --chown=10001:10001 /app/packages/studio-server-executor/dist/executor-bundle.cjs /app/executor-bundle.cjs
COPY --chown=10001:10001 deploy/studio-server/images/lib/load-env.sh /opt/rivet/lib/load-env.sh
COPY --chown=10001:10001 deploy/studio-server/images/executor/entrypoint.sh /opt/rivet/executor-entrypoint.sh

RUN chmod +x /opt/rivet/lib/load-env.sh /opt/rivet/executor-entrypoint.sh

ENV HOME=/home/rivet
ENV RIVET_EXECUTOR_PORT=21889
ENV RIVET_EXECUTOR_HOST=0.0.0.0
ENV RIVET_RUNTIME_LIBRARIES_ROOT=/data/runtime-libraries
ENV RIVET_CODE_RUNNER_REQUIRE_ROOT=/data/runtime-libraries/current/node_modules
ENV RIVET_RUNTIME_PROCESS_ROLE=executor
ENV RIVET_RUNTIME_CONFIG_PROTOCOL=1

EXPOSE 21889
USER 10001:10001
RUN --mount=type=bind,source=deploy/studio-server/images/lib/verify-runtime-dependencies.mjs,target=/tmp/verify-runtime-dependencies.mjs,readonly \
    --mount=type=bind,source=deploy/studio-server/images/lib/verify-package-manager-tar.mjs,target=/tmp/verify-package-manager-tar.mjs,readonly \
    node /tmp/verify-runtime-dependencies.mjs npm --native-only

ENTRYPOINT ["/opt/rivet/executor-entrypoint.sh"]
