#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
find src web tests tools deploy .github build.rs -type f -print0 | xargs -0 awk '
  function check() {
    if (lines > 400) print file ": " lines " lines (target 400, maximum 600)" > "/dev/stderr"
    if (lines > 600) failed = 1
  }
  FNR == 1 { check(); file = FILENAME }
  { lines = FNR }
  END { check(); exit failed }
'
