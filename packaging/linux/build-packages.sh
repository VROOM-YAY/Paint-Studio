#!/bin/sh
# Builds dist/paint-studio_<version>_all.deb and dist/paint-studio-<version>-1.noarch.rpm.
# Run on Linux from the project folder (needs uv, dpkg-deb and rpmbuild):
#   sh packaging/linux/build-packages.sh
#
# The packages hold Paint Studio's own code (a few MB). Its Python packages (numpy, Pillow,
# onnxruntime...) are set up on first start by /usr/bin/paint-studio, on top of the system's
# Python and its GTK / WebKitGTK bindings, which the packages depend on.
set -eu
cd "$(dirname "$0")/../.."
VERSION=$(sed -n 's/^version = "\(.*\)"/\1/p' pyproject.toml | head -1)
ROOT=build/linux/root
LIB="$ROOT/usr/lib/paint-studio"
rm -rf build/linux && mkdir -p "$LIB" "$ROOT/usr/bin" dist "$ROOT/usr/share/applications" \
    "$ROOT/usr/share/icons/hicolor/256x256/apps" "$ROOT/usr/share/mime/packages"

# App code (no Windows-only helpers, no caches)
cp -R src "$LIB/src"
find "$LIB/src" \( -name __pycache__ -o -name '*.pyc' -o -name '*.ico' \) -prune -exec rm -rf {} +
uv export --frozen --no-hashes --no-dev --no-emit-project --format requirements-txt -o "$LIB/requirements.txt" >/dev/null
echo "$VERSION" > "$LIB/version"
install -m 755 packaging/linux/paint-studio "$ROOT/usr/bin/paint-studio"
install -m 644 packaging/linux/paint-studio.desktop "$ROOT/usr/share/applications/paint-studio.desktop"
install -m 644 packaging/linux/paint-studio-mime.xml "$ROOT/usr/share/mime/packages/paint-studio.xml"
install -m 644 src/paint_studio/web/icon.png "$ROOT/usr/share/icons/hicolor/256x256/apps/paint-studio.png"
find "$ROOT" -type d -exec chmod 755 {} +
find "$LIB" -type f -exec chmod 644 {} +

# .deb
mkdir -p "$ROOT/DEBIAN"
cat > "$ROOT/DEBIAN/control" <<EOF
Package: paint-studio
Version: $VERSION
Architecture: all
Maintainer: Paint Studio <noreply@paintstudio.invalid>
Section: graphics
Priority: optional
Depends: python3 (>= 3.11), python3-venv, python3-gi, gir1.2-gtk-3.0, gir1.2-webkit2-4.1, zenity | kdialog
Description: Easy drawing and image editor
 Draw and edit thumbnails, game icons and decals: layers, text, shapes, effects and an
 offline background remover. No account, nothing uploaded.
EOF
dpkg-deb --root-owner-group --build "$ROOT" "dist/paint-studio_${VERSION}_all.deb" >/dev/null
rm -rf "$ROOT/DEBIAN"
echo "Built dist/paint-studio_${VERSION}_all.deb"

# .rpm (from the same files)
TOP="$(pwd)/build/linux/rpm"
mkdir -p "$TOP/SPECS" "$TOP/RPMS"
cat > "$TOP/SPECS/paint-studio.spec" <<EOF
Name: paint-studio
Version: $VERSION
Release: 1
Summary: Easy drawing and image editor
License: Proprietary
BuildArch: noarch
# No dependencies guessed from the build machine's Python version: any Python 3.11+ works.
AutoReqProv: no
Requires: python3 >= 3.11, python3-gobject, gtk3, webkit2gtk4.1
Recommends: zenity
%description
Draw and edit thumbnails, game icons and decals: layers, text, shapes, effects and an
offline background remover. No account, nothing uploaded.
%install
cp -a "$(pwd)/$ROOT/." %{buildroot}/
%files
/usr/bin/paint-studio
/usr/lib/paint-studio
/usr/share/applications/paint-studio.desktop
/usr/share/icons/hicolor/256x256/apps/paint-studio.png
/usr/share/mime/packages/paint-studio.xml
EOF
rpmbuild --quiet -bb --define "_topdir $TOP" --define "__os_install_post %{nil}" "$TOP/SPECS/paint-studio.spec"
cp "$TOP"/RPMS/noarch/*.rpm dist/
echo "Built dist/$(basename "$TOP"/RPMS/noarch/*.rpm)"
