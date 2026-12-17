#!/bin/sh
set -eu

# Alpine 3.24's aarch64 builder is behind its security branch. Prefer the
# official packages as soon as they are published. Never mix Alpine branches.
mkdir -p /patched/keys
if [ "$(apk --print-arch)" != aarch64 ] || apk add --no-cache --simulate 'busybox>=1.37.0-r34'; then
  exit 0
fi

grep -q '^3\.24\.' /etc/alpine-release
apk add --no-cache alpine-sdk linux-headers openssl-dev utmps-dev utmps-static perl
adduser -D -G abuild builder
cd /home/builder
su builder -c '
  set -eu
  rev=e46a92982a211e1b2266ec55590419b7d032dbc7
  wget -qO aports.tgz "https://codeload.github.com/alpinelinux/aports/tar.gz/$rev"
  echo "7e3958c013c9013a99a91a1439878f03f74a50da126b5bba16370a9c4b2b20cb  aports.tgz" | sha256sum -c -
  tar -xzf aports.tgz "aports-$rev/main/busybox"
  cd "aports-$rev/main/busybox"
  abuild-keygen -anq
  abuild fetch unpack prepare build rootpkg
'

# Only the three runtime APKs and their one-build public key leave this stage.
cp .abuild/*.pub /patched/keys/
for package in busybox busybox-binsh ssl_client; do
  cp "packages/main/aarch64/$package-1.37.0-r34.apk" /patched/
done
cd /
rm -rf /home/builder
