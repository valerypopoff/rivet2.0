#!/usr/bin/env bash
set -euo pipefail
version=1.7.12
directory="$RUNNER_TEMP/actionlint"
mkdir -p "$directory"
cd "$directory"
base="https://github.com/rhysd/actionlint/releases/download/v${version}"
curl --fail --location --silent --show-error "$base/actionlint_${version}_linux_amd64.tar.gz" -o actionlint.tar.gz
curl --fail --location --silent --show-error "$base/actionlint_${version}_checksums.txt" -o checksums.txt
grep " actionlint_${version}_linux_amd64.tar.gz$" checksums.txt | sed 's/actionlint_[^ ]*tar.gz/actionlint.tar.gz/' | sha256sum --check --strict
tar -xzf actionlint.tar.gz actionlint
echo "$directory" >> "$GITHUB_PATH"
