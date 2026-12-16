#!/usr/bin/env bash
set -euo pipefail
# Bundle immutable upstream artifacts, never edit the copies here.
cd "$(dirname "$0")/.."
mkdir -p vendor
rev=2a0bbde0b7591c42e098d034944ea1eaa956877e
copy() { git -C "${BEZBROWSER:-../bezbrowser}" show "$rev:$1" >"vendor/${1##*/}"; }
copy packages/browser-core/v1/bezbrowser.js
copy packages/browser-core/src/contract.d.ts
copy LICENSE
sha256sum --check <<'SUM'
8146b6c303923ac9f5e4f00793bc1373665f8515c6d4ab305ed99b712bfe884a  vendor/bezbrowser.js
55ea078adab4ea2d500a6b87755fa50ebf52e6a82b70fd2704c80f6550bad14c  vendor/contract.d.ts
b56cef35b71292a42d0250745b4e8e0e3f862f76a8c426af6ab25fa377063d24  vendor/LICENSE
SUM
