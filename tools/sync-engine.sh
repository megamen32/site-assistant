#!/usr/bin/env bash
set -euo pipefail
# Bundle immutable upstream artifacts, never edit the copies here.
cd "$(dirname "$0")/.."
mkdir -p vendor
git -C "${DOMBROWSER:-../dombrowser}" show d445e2b382d964d0fa64be3c456a5edcdb69416b:engine/vendor/bezbrowser-webmcp.js >vendor/page.js
git -C "${BEZBROWSER:-../bezbrowser}" show 552e8bc:extension/cursor.js >vendor/cursor.js
git -C "${BEZBROWSER:-../bezbrowser}" show 552e8bc:LICENSE >vendor/LICENSE
sha256sum --check <<'SUM'
bc6f44add49295cc4e94a1c64b892bf05f65a14c0336b144b3cc55b318290df5  vendor/page.js
3c941bf45fa832aa9e9bfcebe370eb96b9c7f773285b1632c447f87ec64bd11f  vendor/cursor.js
SUM
