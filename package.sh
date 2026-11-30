#!/usr/bin/env bash
set -euo pipefail

candidate=67532acc17c51707ce4426d2f8246096752fd2bc
tree=a92dd50f61369deb1161a7b0d72ec34cd8b2cd95
test "$(git -C candidate rev-parse HEAD)" = "$candidate"
test "$(git -C candidate rev-parse HEAD^{tree})" = "$tree"
test -z "$(git -C candidate status --porcelain)"
base=$(mktemp -d /tmp/smartkpi-production-build.XXXXXX)
source="$base/source-verified.tar.gz"
git -C candidate -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz --output="$source" "$candidate"
source_digest=$(sha256sum "$source" | cut -d' ' -f1)
sed "s/^expected_archive=verified-by-git-archive$/expected_archive=$source_digest/" native-build.sh > "$base/native-build.sh"
bash "$base/native-build.sh" "$base" production
mkdir package-output
cp "$base"/build-output.tar.gz "$base"/build-output-inventory.json "$base"/native-build-output-verification.json "$base"/build-output.sha256 package-output/
python3 prepare-transport.py package-output
