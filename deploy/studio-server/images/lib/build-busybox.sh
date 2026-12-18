#!/bin/sh
set -eu

# Alpine 3.24's aarch64 builder is behind its security branch. Prefer the
# official packages as soon as they are published. Never mix Alpine branches.
mkdir -p /patched/keys
if [ "$(apk --print-arch)" != aarch64 ] || apk add --no-cache --simulate 'busybox>=1.37.0-r35'; then
  exit 0
fi

grep -q '^3\.24\.' /etc/alpine-release
apk add --no-cache alpine-sdk linux-headers openssl-dev utmps-dev utmps-static perl
adduser -D -G abuild builder
cd /home/builder
su builder -c '
  set -eu
  rev=6886ccb041fe43c9cf0f1a76ad3d9a1f2a24785c
  wget -qO aports.tgz "https://codeload.github.com/alpinelinux/aports/tar.gz/$rev"
  echo "d8cef8fcaf10ce4c3f1138b020a4bd9de9ef8dc8adcefceff1f98f9edda28e65  aports.tgz" | sha256sum -c -
  tar -xzf aports.tgz "aports-$rev/main/busybox"
  cd "aports-$rev/main/busybox"
  abuild-keygen -anq
  abuild fetch unpack prepare build rootpkg
'

# Only the three runtime APKs and their one-build public key leave this stage.
cp .abuild/*.pub /patched/keys/
for package in busybox busybox-binsh ssl_client; do
  cp "packages/main/aarch64/$package-1.37.0-r35.apk" /patched/
done
cd /
rm -rf /home/builder
