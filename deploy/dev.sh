#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bin="$PWD/target/release/site-assistant"
data="$HOME/.local/share/site-assistant"
mkdir -p "$data"
release=$(mktemp -d "$data/widget.XXXXXXXX")
(cd "$release" && "$bin" --export-widget)
ln -s "$release" "$release.next"
mv -Tf "$release.next" "$data/dev"
