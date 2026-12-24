#!/usr/bin/env bash
# Собирает dist/dynamic-island.tar.gz: этот файл прикладывают к выпуску на GitHub,
# и остров на других компьютерах сам предложит обновиться.
#   ./release.sh                    только собрать
#   ./release.sh --publish "Текст"  собрать и выпустить версию из metadata.json
set -euo pipefail
cd "$(dirname "$0")"
version=$(python3 -c 'import json; print(json.load(open("extension/metadata.json"))["version-name"])')
cargo build --release --quiet --manifest-path spectrum/Cargo.toml
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
chmod 755 "$stage"
mkdir "$stage/schemas"
cp extension/*.js extension/stylesheet.css extension/metadata.json "$stage/"
cp extension/schemas/*.xml "$stage/schemas/"
glib-compile-schemas --strict "$stage/schemas"
install -m755 spectrum/target/release/spectrum "$stage/spectrum"
mkdir -p dist
tar -C "$stage" --sort=name --owner=0 --group=0 --numeric-owner -czf dist/dynamic-island.tar.gz .
echo "dist/dynamic-island.tar.gz, версия $version"
if [[ ${1:-} == --publish ]]; then
    [[ -z $(git status --porcelain) ]] || { echo "Сначала сохрани изменения в git." >&2; exit 1; }
    git fetch -q origin
    [[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || { echo "Сначала отправь main на GitHub." >&2; exit 1; }
    gh release create "v$version" dist/dynamic-island.tar.gz --target "$(git rev-parse HEAD)" --title "Dynamic Island $version" --notes "${2:?нужен текст: что нового}"
fi
