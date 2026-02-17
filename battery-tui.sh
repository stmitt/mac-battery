#!/bin/zsh
set -euo pipefail

script_path="${0:A}"
project_dir="$(cd "$(dirname "$script_path")" && pwd)"
cd "$project_dir"

if [[ ! -d node_modules ]]; then
  npm install
fi

npm run build >/dev/null

node dist/index.js "$@"
