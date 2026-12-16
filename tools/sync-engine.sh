#!/usr/bin/env bash
set -euo pipefail
# Bundle immutable upstream artifacts, never edit the copies here.
cd "$(dirname "$0")/.."
mkdir -p vendor
rev=dc344c1e76823e859b5d2b3a78b211b697a3ac11
copy() { git -C "${BEZBROWSER:-../bezbrowser}" show "$rev:$1" >"vendor/${1##*/}"; }
copy packages/browser-core/v1/bezbrowser.js
copy packages/browser-core/src/contract.d.ts
copy src/embedded-mcp.ts
copy src/mcp-tasks-server.mjs
copy src/mcp-tasks-server.d.mts
copy LICENSE
sha256sum --check <<'SUM'
fb36bf678060ad6469977842361daf48f4345e4c6407e32f825e624d175b02b3  vendor/bezbrowser.js
e4bc25f0c2751bb9b97c7f26724b468b18b3a7e2c32b16d64fd233eb8aef75da  vendor/contract.d.ts
854f7057b6bb880acb8aa0213abb8ced68326aceaa33f49c6003a4d4ef41444f  vendor/embedded-mcp.ts
2c6f7f82045ba467d88f7beab45a61b0a8e2085bd64403c34509b6e33fd620a8  vendor/mcp-tasks-server.mjs
1b34a2550788a79ef375e0634e227aa14f2c6f75380b3573e2b63f46714f03e2  vendor/mcp-tasks-server.d.mts
b56cef35b71292a42d0250745b4e8e0e3f862f76a8c426af6ab25fa377063d24  vendor/LICENSE
SUM
