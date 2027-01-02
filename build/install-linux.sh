#!/bin/bash
# Installs this folder for your user (SteamOS's system partition is read-only, so nothing outside
# your home is touched). Run it from the unpacked download; run it again to update.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
name=@NAME@ title=@TITLE@
dest=$HOME/.local/opt/$name

[ "$(uname -m)" = aarch64 ] || { echo "This build is for ARM (Steam Frame); this is $(uname -m)." >&2; exit 1; }
if pgrep -x "$name" > /dev/null; then echo "Quit $title first." >&2; exit 1; fi

mkdir -p "$HOME/.local/opt" "$HOME/.local/bin" "$HOME/.local/share/applications"
rm -rf "$dest.new"
cp -a "$here" "$dest.new"
rm -rf "$dest"
mv "$dest.new" "$dest"

# One settings folder, whichever desktop starts it: Frametop gives its apps another one.
cat > "$HOME/.local/bin/$name" << END
#!/bin/bash
export XDG_CONFIG_HOME="\$HOME/.config"
exec "$dest/$name" "\$@"
END
chmod +x "$HOME/.local/bin/$name"

cat > "$HOME/.local/share/applications/$name.desktop" << END
[Desktop Entry]
Type=Application
Name=$title
Exec=$HOME/.local/bin/$name
Icon=$dest/icon.png
StartupWMClass=$name
Categories=Development;
END
echo "$title is installed. Start it from the launcher, or with ~/.local/bin/$name."
