#!/usr/bin/env bash
# Установка для текущего пользователя, без sudo. Удаление: ./install.sh --remove
set -euo pipefail
uuid=glassui@edgarsskills
src=$(cd "$(dirname "$0")" && pwd)/extension
dst=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$uuid

if [[ ${1:-} == --remove ]]; then
    gnome-extensions disable "$uuid" 2>/dev/null || true
    rm -rf -- "$dst"
    rm -f -- "${XDG_DATA_HOME:-$HOME/.local/share}/applications/io.github.edgarsskills_fix.GlassUI.desktop"
    echo "Расширение удалено."
    exit
fi
# Помощник слушает звук для волны. Без Rust всё работает, но волна рисуется по формуле.
helper=$src/../spectrum
if command -v cargo >/dev/null && cargo build --release --quiet --manifest-path "$helper/Cargo.toml"; then
    built=$helper/target/release/spectrum
else
    built=
    echo "Помощник для звука не собран: нужны rust и libpulse." >&2
fi
mkdir -p "$dst/schemas"
[[ -n $built ]] && install -m755 "$built" "$dst/spectrum"
cp "$src"/*.js "$src"/stylesheet.css "$src"/metadata.json "$src"/icon.svg "$dst/"
cp "$src"/schemas/*.xml "$dst/schemas/"
glib-compile-schemas --strict "$dst/schemas"
echo "Готово. Выйдите из системы и войдите снова, затем:"
echo "  gnome-extensions enable $uuid"
echo "Настройки откроет значок GlassUI в меню приложений."
