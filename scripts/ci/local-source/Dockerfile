FROM ubuntu:26.04@sha256:59ece4bf6b7ecc5850550e13c2703fd252715fa4b0108bddb402651f68274c4c
RUN apt-get update && apt-get install -y --no-install-recommends \
    bash ca-certificates curl git gzip tar xz-utils procps util-linux openssl coreutils findutils sed unzip python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL --connect-timeout 10 --max-time 120 \
      https://nodejs.org/dist/v24.22.1/node-v24.22.1-linux-x64.tar.xz -o /tmp/node.tar.xz \
    && echo '6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6  /tmp/node.tar.xz' | sha256sum -c - \
    && mkdir /opt/node && tar -C /opt/node --strip-components=1 -xf /tmp/node.tar.xz \
    && rm /tmp/node.tar.xz \
    && useradd --uid 1001 --create-home runner \
    && mkdir /work && chown runner:runner /work
COPY scripts/ /tool/scripts/
COPY deploy/ /tool/deploy/
ENV PATH=/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
USER 1001:1001
WORKDIR /work
ENTRYPOINT ["node", "/tool/scripts/ci/rehearse-source-contracts.mjs", "--container"]
