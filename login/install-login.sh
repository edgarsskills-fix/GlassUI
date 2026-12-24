#!/usr/bin/env bash
# Ставит оформление окна входа GDM. Нужны права администратора, потому что окно входа общее для всей системы.
#   ./install-login.sh            поставить (обои берутся из настроек рабочего стола)
#   ./install-login.sh --remove   вернуть обычное окно входа
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
uuid=glassui-login@edgarsskills
target=/usr/share/gnome-shell/extensions/$uuid
profile=/etc/dconf/profile/gdm
keys=/etc/dconf/db/gdm.d/50-glassui-login
mark='# GlassUI'

if [[ ${1:-} == --remove ]]; then
    sudo rm -f "$keys"
    sudo rm -rf "$target"
    if [[ -f $profile ]] && head -1 "$profile" | grep -qF "$mark"; then
        sudo rm -f "$profile" /etc/dconf/db/gdm
    fi
    [[ -d /etc/dconf/db ]] && sudo dconf update
    echo 'Окно входа снова обычное. Изменение видно после выхода из системы.'
    exit
fi

# Чужой профиль не трогаем, если в нём нет места для наших настроек.
if [[ -f $profile ]] && ! grep -qx 'system-db:gdm' "$profile"; then
    echo "Уже есть свой $profile без строки system-db:gdm, поэтому ничего не меняю." >&2
    exit 1
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp metadata.json extension.js stylesheet.css "$stage/"
picture=$(gsettings get org.gnome.desktop.background picture-uri | tr -d "'")
file=$(python3 -I -c 'import sys, urllib.parse as u; print(u.unquote(u.urlparse(sys.argv[1]).path))' "$picture")
if [[ -f $file ]] && command -v ffmpeg >/dev/null; then
    ffmpeg -v error -y -i "$file" -vf 'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,gblur=sigma=38,eq=brightness=-0.06' \
        -frames:v 1 -update 1 -q:v 3 "$stage/background.jpg" || rm -f "$stage/background.jpg"
fi

sudo install -d -m755 "$target" /etc/dconf/profile /etc/dconf/db/gdm.d
sudo install -m644 "$stage"/* "$target/"
[[ -f $profile ]] || printf '%s\n' "$mark" 'user-db:user' 'system-db:gdm' 'file-db:/usr/share/gdm/greeter-dconf-defaults' | sudo tee "$profile" >/dev/null
printf '%s\n' '[org/gnome/shell]' "enabled-extensions=['$uuid']" | sudo tee "$keys" >/dev/null
sudo dconf update
echo 'Готово. Новое окно входа появится после выхода из системы.'
