# Paint Studio

An easy drawing and image editor for Roblox thumbnails, game icons and decals — as its own desktop
app, not a website.

## What it looks like

Paint Studio is a dark, single-window editor with a PowerPoint-style start screen.

- **Start screen:** recent projects with a thumbnail, name, folder and date, plus a **Favorites** tab
  and a search box. Projects can be opened, shown in the folder or removed from the list.
- **Top bar:** file actions, undo/redo, canvas size and the Settings gear.
- **Left tool rail:** Draw (pencil, pen, marker, airbrush, soft shade, crayon, spray, pixel), Erase,
  Fill, Erase colour, Gradient, Pick, Select, Move, Crop, Text, Shapes, Line, Curve, Clone stamp,
  Lighten/Darken, Smudge, Blur/Sharpen and Hand.
- **Canvas:** the drawing itself, with optional ruler, symmetry, grid, pixel grid and a rotatable
  view.
- **Right panel:** layers and layer folders, blend modes, masks, colour picker with HSB/RGB sliders,
  colour harmony, and the Brush Studio when a brush is selected.
- **Slides bar:** PowerPoint-style slides that double as animation frames, with onion skin,
  transitions and playback.

The whole app is dark-only. Everything, including the background remover and the bundled fonts,
works offline.

## Features

- Canvas presets: Thumbnail (1920×1080), Game Icon (512×512, rounded-corner preview), Decal/Texture
  (1024×1024, transparent) or a custom size
- Layers with opacity, blend modes, "keep inside lines", reference layers and clipping masks
- Layer folders and non-destructive layer masks
- 26 blend modes grouped like a painting app
- **Brush Studio:** size/opacity/colour jitter, scatter, spacing, wet mix, pen pressure and brush
  blend modes
- **QuickShape:** draw a line, circle, oval, rectangle, triangle or arc and hold still to snap it
  into a clean shape
- **Liquify:** push, twirl, pinch, bloat and restore
- Adjustments including Curves, Levels, Tint, Posterize and Threshold
- 20 one-click effects, gradients and a gradient map with presets
- Offline **Remove background**
- Text with bundled thumbnail fonts, system fonts or your own font files
- **Slides & animation:** slides as animation frames, onion skin, transitions, playback and
  full-screen present
- Export GIF, WebM/MP4 video or a sprite sheet PNG for Roblox flipbook animations
- Export PNG/JPG, or save a `.ctspaint` project that keeps layers, folders, masks and slides
- Automatic drawing backup and "Continue your last drawing"
- Nine languages, switchable in Settings

## Install

### Windows

The quickest way is to run the app from the folder. The first start sets up Python 3.11 and the
app's packages (it needs the internet once and shows a setup window), then adds a **Paint Studio**
shortcut to your Desktop.

```powershell
git clone https://github.com/VROOM-YAY/Paint-Studio.git
cd Paint-Studio
.\"Paint Studio.vbs"
```

To build a real installer, run the installer build and then the setup it produces:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\installer\build.ps1
.\"dist\Paint Studio Setup.exe"
```

The installer copies Paint Studio to `%LOCALAPPDATA%\Programs\Paint Studio` (no admin needed),
downloads Python and the packages, adds shortcuts and adds Paint Studio to *Installed apps*.

If something goes wrong, `run.bat` repairs the environment and starts the app with a console open.

### macOS

Requires the Xcode command line tools (`xcode-select --install`) and `curl`.

```bash
git clone https://github.com/VROOM-YAY/Paint-Studio.git
cd Paint-Studio
sh packaging/macos/build-dmg.sh
open dist/Paint-Studio-*-macos.dmg
```

Drag **Paint Studio** onto **Applications**. The build is not notarised, so the first launch is
blocked by Gatekeeper. Right-click the app and choose **Open**, or clear the quarantine flag:

```bash
xattr -dr com.apple.quarantine "/Applications/Paint Studio.app"
```

The first start sets up Python and the packages with the bundled `uv`; it needs the internet once.
Settings and the drawing backup live in `~/Library/Application Support/PaintStudio`.

### Linux

Requires `curl`, `rpm` and a Python 3.11+ runtime on the target machine.

```bash
git clone https://github.com/VROOM-YAY/Paint-Studio.git
cd Paint-Studio
sh packaging/linux/build-packages.sh
sudo apt install ./dist/paint-studio_*_all.deb
# or
sudo dnf install ./dist/paint-studio-*.noarch.rpm
```

The first start sets up the packages on top of the system Python. The window is WebKitGTK; if it is
missing, Paint Studio says so at start and offers its download page. Settings live in
`~/.local/share/PaintStudio`.

## Run from source

Requires Python 3.11+ and [uv](https://docs.astral.sh/uv/).

```bash
git clone https://github.com/VROOM-YAY/Paint-Studio.git
cd Paint-Studio
uv sync
uv run python -m paint_studio
```

On Windows, `Paint Studio.vbs` and `run.bat` do this setup for you.

## Project layout

| Path | What it is |
| --- | --- |
| `src/paint_studio/web/` | The editor (HTML / CSS / JS, icons) |
| `src/paint_studio/engine/` | Offline background remover |
| `src/paint_studio/fonts.py` | Font library |
| `launcher/Splash.cs` | The start-up window |
| `installer/` | `Setup.cs` and `build.ps1` for the Windows installer |
| `packaging/` | Linux and macOS packaging scripts |

## Test

The build workflow installs the Linux package and runs the first-start setup headlessly
(`PAINT_STUDIO_SETUP_ONLY=1`) to prove the packages install and import.

## Licence

Paint Studio is not yet licensed. Choose a licence before distributing it.
