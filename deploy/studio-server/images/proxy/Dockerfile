# syntax=docker/dockerfile:1.7
FROM nginx:1.30.7-alpine@sha256:bef154735288bc38d99fac41ae63730684bcc661503673a04a0f9bc526ba8598 AS base

FROM base AS busybox
RUN --mount=type=bind,source=deploy/studio-server/images/lib/build-busybox.sh,target=/build-busybox.sh sh /build-busybox.sh

FROM base
RUN --mount=from=busybox,source=/patched,target=/patched \
    if [ -f /patched/busybox-1.37.0-r34.apk ]; then \
        apk add --no-cache utmps-libs && \
        apk add --no-network --repositories-file /dev/null --keys-dir /patched/keys /patched/*.apk; \
    fi

# Raising security floors invalidates cached APK layers and refuses vulnerable packages.
RUN apk add --no-cache 'busybox>=1.37.0-r34' 'busybox-binsh>=1.37.0-r34' 'ssl_client>=1.37.0-r34' 'libcrypto3>=3.5.9-r2' 'libssl3>=3.5.9-r2' 'curl>=8.23.0-r0' 'libcurl>=8.23.0-r0' 'brotli-libs>=1.2.1-r0' 'libexpat>=2.10.0-r0' 'libxslt>=1.1.43-r4' 'libxml2>=2.13.9-r5' && \
    addgroup -g 10001 -S rivet && \
    adduser -u 10001 -S -D -h /home/rivet -G rivet rivet && \
    mkdir -p /opt/rivet/lib /opt/rivet/proxy /tmp/nginx/conf.d /tmp/nginx/client_temp /tmp/nginx/proxy_temp /tmp/nginx/fastcgi_temp /tmp/nginx/uwsgi_temp /tmp/nginx/scgi_temp && \
    chown -R 10001:10001 /opt/rivet /tmp/nginx /usr/share/nginx/html

COPY --chown=10001:10001 deploy/studio-server/images/lib/load-env.sh /opt/rivet/lib/load-env.sh
COPY --chown=10001:10001 deploy/studio-server/images/proxy/entrypoint.sh /opt/rivet/proxy/entrypoint.sh
COPY --chown=10001:10001 deploy/studio-server/images/proxy/nginx.conf /etc/nginx/nginx.conf
COPY --chown=10001:10001 deploy/studio-server/images/proxy/default.conf.template /etc/nginx/templates/default.conf.template
COPY --chown=10001:10001 deploy/studio-server/images/proxy/vm-edge-proxy.conf /etc/nginx/vm-edge-proxy.conf
COPY --chown=10001:10001 deploy/studio-server/images/proxy/normalize-workflow-paths.sh /opt/rivet/proxy/normalize-workflow-paths.sh
COPY --chown=10001:10001 deploy/studio-server/images/proxy/client-address.sh /opt/rivet/proxy/client-address.sh

RUN chmod +x /opt/rivet/lib/load-env.sh /opt/rivet/proxy/entrypoint.sh /opt/rivet/proxy/normalize-workflow-paths.sh

ENV NGINX_ENVSUBST_TEMPLATE_DIR=/etc/nginx/templates
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp/nginx/conf.d
ENV RIVET_WEB_UPSTREAM_HOST=web
ENV RIVET_WEB_UPSTREAM_PORT=3000
ENV RIVET_API_UPSTREAM_HOST=api
ENV RIVET_API_UPSTREAM_PORT=8080
ENV RIVET_EXECUTION_UPSTREAM_HOST=api
ENV RIVET_EXECUTION_UPSTREAM_PORT=8080
ENV RIVET_EXECUTOR_UPSTREAM_HOST=executor
ENV RIVET_EXECUTOR_UPSTREAM_PORT=21889
ENV RIVET_PROXY_RESOLVER=127.0.0.11
ENV RIVET_PROXY_READ_TIMEOUT=180s
ENV RIVET_PROXY_INTERNAL_LISTEN=8080

EXPOSE 8080 8443
USER 10001:10001

# Keep graceful Nginx shutdown explicit rather than relying on the base image.
STOPSIGNAL SIGQUIT

ENTRYPOINT ["/opt/rivet/proxy/entrypoint.sh"]
