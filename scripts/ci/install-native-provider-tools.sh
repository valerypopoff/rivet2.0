#!/usr/bin/env bash
set -euo pipefail
KUBECTL_VERSION="${KUBECTL_VERSION:-v1.36.6}"
HELM_VERSION="${HELM_VERSION:-v3.22.1}"
tools="$RUNNER_TEMP/rivet-provider-tools"
mkdir -p "$tools"
cd "$tools"
curl -fsSL --connect-timeout 10 --max-time 45 "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/linux/amd64/kubectl" -o kubectl
curl -fsSL --connect-timeout 10 --max-time 15 "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/linux/amd64/kubectl.sha256" -o kubectl.sha256
printf '%s  kubectl\n' "$(cat kubectl.sha256)" | sha256sum -c -
archive="helm-$HELM_VERSION-linux-amd64.tar.gz"
curl -fsSL --connect-timeout 10 --max-time 45 "https://get.helm.sh/$archive" -o "$archive"
curl -fsSL --connect-timeout 10 --max-time 15 "https://get.helm.sh/$archive.sha256sum" -o helm.sha256
printf '%s  %s\n' "$(cut -d ' ' -f 1 helm.sha256)" "$archive" | sha256sum -c -
tar -xzf "$archive" linux-amd64/helm
mv linux-amd64/helm helm
chmod +x kubectl helm

if [[ "${1:-}" == --github-env ]]; then
  echo "$tools" >> "$GITHUB_PATH"
  echo "RIVET_K8S_HELM_BIN=$tools/helm" >> "$GITHUB_ENV"
fi
