#!/bin/sh
here=$(cd "$(dirname "$0")" && pwd)
exec "$here/app/runtime/node" "$here/app/lib/cli.js" start --config "$here/config.yaml" "$@"
