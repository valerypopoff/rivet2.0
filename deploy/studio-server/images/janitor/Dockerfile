# syntax=docker/dockerfile:1.7
FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS helm-security
ARG TARGETARCH
COPY deploy/studio-server/images/qualification/helm /helm-policy
COPY deploy/studio-server/images/qualification/rebuild-helm.sh /rebuild-helm.sh
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build sh /rebuild-helm.sh "$TARGETARCH"

FROM --platform=$BUILDPLATFORM golang:1.27.4-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS kubectl-security
ARG TARGETARCH
COPY deploy/studio-server/images/qualification/kubectl /kubectl-policy
COPY deploy/studio-server/images/qualification/rebuild-kubectl.sh /rebuild-kubectl.sh
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build sh /rebuild-kubectl.sh "$TARGETARCH"

FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS dependencies
# JavaScript dependencies of the mounted bundle. Match yarn.lock.
RUN npm install --prefix /runtime --ignore-scripts --no-audit --no-fund --package-lock=false --save-exact ws@8.23.1

FROM node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53
RUN apk add --no-cache 'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' 'libcrypto3>=3.5.9-r2' 'libssl3>=3.5.9-r2' ca-certificates && \
    rm -rf /usr/local/lib/node_modules /opt/yarn-* && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/corepack && \
    addgroup -g 10001 -S rivet && adduser -u 10001 -S -D -G rivet rivet && \
    mkdir -p /app/packages/studio-server-api && \
    printf '{"private":true,"type":"module"}\n' > /app/packages/studio-server-api/package.json
COPY --from=dependencies /runtime/node_modules /app/node_modules
COPY --from=helm-security /out/helm /usr/local/bin/helm
COPY --from=helm-security /out/helm-build.txt /out/helm-LICENSE /opt/rivet/toolchain/
COPY --from=kubectl-security /out/kubectl /usr/local/bin/kubectl
COPY --from=kubectl-security /out/kubectl-build.txt /out/kubectl-LICENSE /opt/rivet/toolchain/
COPY deploy/studio-server/helm /app/deploy/studio-server/helm
ENV RIVET_QUALIFICATION_SOURCE_ROOT=/app
WORKDIR /app/packages/studio-server-api
USER 10001:10001
CMD ["node", "--preserve-symlinks-main", "/qualification/janitor.mjs"]
