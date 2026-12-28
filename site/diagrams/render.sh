#!/bin/sh
# Renders the PlantUML sources of this folder to ../src/assets/diagrams (SVG).
# usage: sh diagrams/render.sh [svg|png] [output folder]
set -eu
cd "$(dirname "$0")"
fmt=${1:-svg}
out=${2:-../src/assets/diagrams}
api=${PLANTUML_API_BASE:-https://plantuml.joor.net}
mkdir -p "$out"
for f in *.puml; do
  [ "$f" = puml-theme-oriolrius.puml ] && continue
  node -e '
    const fs = require("fs");
    const theme = fs.readFileSync("puml-theme-oriolrius.puml", "utf8");
    const source = fs.readFileSync(process.argv[1], "utf8").replace("!include puml-theme-oriolrius.puml", () => theme);
    process.stdout.write(JSON.stringify({ source, format: process.argv[2] }));
  ' "$f" "$fmt" | curl -fsS -X POST "$api/api/v1/render" -H 'content-type: application/json' --data-binary @- -o "$out/${f%.puml}.$fmt"
  echo "${f%.puml}.$fmt"
done
