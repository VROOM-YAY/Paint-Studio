# Paint Studio

An easy drawing & image editor for Roblox thumbnails, game icons and decals —
as its own Windows desktop app.

* **Desktop app, not a website.** It opens in its own window (Microsoft Edge WebView2).
  The editor page is loaded straight from this folder: no web server, no port,
  no browser tab.
* **No account, no sign-in.** Nothing to log in to.
* **Works offline.** Icons, fonts you already have and the background remover are all
  inside the app. Only the *first* use of a free thumbnail font that isn't downloaded
  yet needs the internet (after that it works offline).
* **Dark theme only.**

## Start it

Double-click **`Paint Studio.vbs`**.

The first start sets up Python 3.11 and the app's packages in a `.venv` folder
(this needs the internet once and shows a setup window). It also puts a
**Paint Studio** shortcut on your Desktop. After that the app opens straight away
with no console window.

### The start-up window

Like PowerPoint, Paint Studio shows a small start window ("Starting Paint Studio...") right away
and closes it as soon as the editor is on screen. On the first start (or when the app repairs
itself) the same window shows the setup progress instead of a console window. If setup fails it
says why, with **View details**, **Try again** and **Open setup window** (the old `run.bat` console).
The × on the start window stops the start; you can drag it anywhere.

* The code is `launcher/Splash.cs`. `Paint Studio.vbs` turns it into
  `launcher/PaintStudioLauncher.exe` by itself (with the C# compiler that comes with Windows),
  the first time and whenever `Splash.cs` changes. If that ever fails, the app still starts the
  old way, and the compiler's messages are in `.app_data/launcher_build.log`.
* Setup output is saved to `.app_data/launcher/startup.log`.

If something goes wrong (for example after moving the folder), run **`run.bat`** —
it repairs the environment and starts the app. If the app ever fails to start, it now
shows a message and writes the details to `.app_data/error.log`.

## Fullscreen

* Press **Alt + Enter** (or **F11**) at any time to switch fullscreen on or off.
* Or open **Settings** (gear button in the top bar, or on the start screen) and tick **Fullscreen**.
* Paint Studio remembers your choice for the next start.

## Language

* Open **Settings** and pick a **Language**: English, Español, Português (Brasil), Français, Deutsch,
  Bahasa Indonesia, Русский, 日本語 or 简体中文. Every menu, button, tip and message switches right away,
  and the choice is remembered (`language` in `.app_data/settings.json`).
* Your drawings, layer names and file names are never translated.
* How it works: `web/i18n.js` swaps the English text on screen for the chosen language. All English
  strings live in `web/i18n/keys.js` (by id), and each language is one file, e.g. `web/i18n/es.js`.
* Adding new English text to the app? Add it at the end of `keys.js` with a new id, then add that id to
  each language file. Anything without a translation simply stays in English.

## What it can do

* Canvas presets: Thumbnail (1920 × 1080), Game Icon (512 × 512, rounded-corner preview),
  Decal / Texture (1024 × 1024, transparent, tile preview) or a custom size.
* Tools: Draw (pencil, pen, marker, airbrush, soft shade, crayon, spray, pixel), Erase, Fill,
  Erase color, Gradient, Pick, Select, Move, Crop, Text, Shapes, Line, Curve, Clone stamp,
  Lighten / Darken, Smudge, Blur / Sharpen, Hand.
* **Erase color (bucket erase)** — the Fill tool's *Erase color* mode (Shift+E): click a color and
  it disappears from the layer, like Photoshop's Magic Eraser. *Touching* removes just that area,
  *Everywhere* removes that color from the whole layer. Smooth edges, Grow and Tolerance included.
* Fill extras: Lasso fill / lasso erase, Grow (color goes under your lines), fill *Everywhere*.
* Pen pressure for drawing tablets, kaleidoscope (spin) symmetry, grid & pixel grid,
  second color (X swaps, D = black & white), your own saved *My colors*.
* Layers with opacity, blend modes, "keep inside lines", reference layers and **clipping masks**
  ("Clip to layer below"), plus Copy / Cut to new layer (Ctrl+J), Merge visible, Flatten,
  Select layer pixels (Ctrl+click a layer) and Trim empty edges.
* Adjustments (now with Posterize & Threshold), 20 one-click effects and **Remove background**
  (finds the main object, offline). Gradients: straight, round, mirrored, spin and diamond.
* Text with free thumbnail fonts, every font on your PC, or your own font files.
* Undo / redo with a History list (More › History), smart guides, symmetry, rotate / flip / resize canvas.
* **Ruler for Draw & Eraser (like FlipaClip)** — turn on *Ruler* and pick *Line*, *Circle*, *Box* or *Triangle*.
  Your strokes follow it. Drag its dots to move, resize or turn it (Shift = 15° steps); the ⊕ button puts it back in the middle.
* **Move tool:** *Angle* box and ↺ / ↻ buttons, plus a *Step* menu (Free, 1°, 5°, 15°, 30°, 45°, 90°) so the
  rotate dot turns in steps (hold Shift for the opposite). *Smooth* / *Sharp* picks soft edges or crisp pixels (pixel art).
  Copy, Cut, Paste and Duplicate are right in the Move bar.
* Rotating is clean: straight turns (90° / 180°) and moves are pixel-exact, and turning the same thing again always starts
  from the original pixels, so it never gets blurrier or messier.
* A selection is dropped automatically when you switch to a tool other than Select or Move (Hand and Crop keep it).
* **Pro features (like Procreate, Krita, ibisPaint and Fresco):**
  * 26 layer blend modes, grouped like Procreate — now with Linear burn, Darker / Lighter color,
    Vivid / Linear / Pin light, Hard mix, Subtract and Divide.
  * **Brush Studio** (button under the canvas when drawing): size / opacity / color jitter, scatter,
    spacing, **wet mix** (the brush picks up and blends the paint under it), pen pressure → opacity,
    and a **brush blend mode** (paint with Multiply, Screen, Overlay, Add…). Quick recipes: Blender,
    Wet paint, Foliage, Chalk, Shading, Glow.
  * **QuickShape**: draw a line, circle, oval, rectangle, triangle or arc and hold still — it snaps
    into a clean shape. Keep holding and move to resize it.
  * **Liquify** (Q): push, twirl, pinch, bloat and restore.
  * **Rotate the view**: Shift+Space+drag, Alt+scroll, or 4 / 6 (5 straightens). Only the view turns.
  * **Curves** (with histogram, per channel), **Levels** (black / white point, midtones) and **Tint** in Adjust.
  * **Gradient map** effect with 10 presets (Sunset, Fire, Ocean, Neon, Heat vision…) or your own two colors.
  * Color picker with exact **H S B / R G B sliders** and **color harmony** (complementary, triadic…).
  * **Navigator & Reference window** (top bar): an overview you can click to jump around, or a
    reference picture to look at and pick colors from.
* **Layer folders** (Ctrl+G): nest folders inside folders, open / close them, drag layers in and out,
  give a folder its own opacity, blend mode (default *Pass through*) and mask, move a whole folder with
  the Move tool, duplicate, merge or ungroup it.
* **Layer masks** (non-destructive): hide parts of a layer or folder by painting black on its mask,
  bring them back with white. Every tool works on masks. Add from a selection, invert, turn off
  (Shift+click), apply or delete. The mask moves along when you move or resize the layer.
* **Slides & animation** (Slides button, Ctrl+M): PowerPoint-style slides that double as animation
  frames. Duplicate a slide to make the next frame, use **onion skin** (red = before, green = after),
  set each slide's time (or 4 / 8 / 12 / 24 fps for all), loop, **Play** (Shift+F5) or **Present**
  full screen like a slideshow (F5).
* **Transitions on every slide**, like PowerPoint's Transitions tab — 52 of them in the same three groups:
  * *Subtle:* None, Morph, Fade, Fade through black, Push, Wipe, Split, Reveal, Cut, Random bars, Circle,
    Diamond, Plus, Uncover, Cover, Flash.
  * *Exciting:* Fall over, Drape, Curtains, Wind, Prestige, Fracture, Crush, Peel off, Page curl, Airplane,
    Origami, Dissolve, Checkerboard, Blinds, Clock, Ripple, Honeycomb, Glitter, Vortex, Shred, Switch, Flip,
    Gallery, Cube, Doors, Box, Comb, Zoom and Random.
  * *Dynamic content:* Pan, Ferris wheel, Conveyor, Rotate, Window, Orbit and Fly through.
  * Effect options (direction, vertical / horizontal, corner…) and speed, with a live preview.
* **Export animation** as a looping **GIF**, a **WebM / MP4 video** (with transitions), or a
  **sprite sheet** PNG for Roblox flipbook animations (ImageRectOffset / ImageRectSize).
* Export PNG or JPG (the open slide), or save a `.ctspaint` project that keeps your layers, folders,
  masks and all slides. Projects saved in Create Tools Studio's old Paint Studio open here too.
* **Open projects like PowerPoint:**
  * The start screen lists your **Recent** projects (name, folder, date modified, a small picture) with
    **Search for a file** and a **Favorites** tab — click the star to keep a project there. Click a project to
    open it; the ⋯ menu (or right-click) has *Show in folder* and *Remove from list*. Moved or deleted files are
    marked so you can remove them or browse for them.
  * **Ctrl+O** (or *Open a project…* / *Browse…*) opens the Windows Open window.
  * **Double-click a `.ctspaint` file in Explorer** and it opens in Paint Studio (or in the Paint Studio window
    that is already open). The app sets this up by itself for your Windows user — no admin needed.
  * **Ctrl+S saves straight back into the same file**, like PowerPoint. The first save asks where;
    **Ctrl+Shift+S** is *Save as* (a new file, or a PNG / JPG picture).
* Your drawing is backed up automatically a few seconds after every change and when you
  close the window — "Continue your last drawing" brings it back.

## Folders

| Path | What it is |
| --- | --- |
| `launcher/Splash.cs` | The start-up window (built into `launcher/PaintStudioLauncher.exe`) |
| `src/paint_studio/web/` | The editor (HTML / CSS / JS, icons) |
| `src/paint_studio/engine/` | Offline background remover (+ `models/u2netp.onnx`) |
| `src/paint_studio/fonts.py` | Font library |
| `.app_data/fonts/` | Downloaded and added fonts |
| `.app_data/webview/` | Window storage (drawing backup, recent colors) |
| `.app_data/settings.json` | Window size / fullscreen (optional `"ui_scale": 1.0`) |
| `.app_data/recent.json` | The Recent / Favorites project list |
| `.app_data/error.log` | Only appears if the app failed to start |

To remove Paint Studio, delete this folder (and the Desktop shortcut).
If you installed it with **Paint Studio Setup.exe**, remove it from
**Settings › Apps › Installed apps** (or run `Uninstall Paint Studio.exe` in its folder). The uninstaller has the same
dark window as Setup and shows its progress; no console window opens.

## Make the installer

Double-click **`package.bat`**. It packs the app as it is right now into
**`dist\Paint Studio Setup.exe`**. Run it again
after every change to Paint Studio to get an updated installer.

The installer is one click (**Install**): it copies Paint Studio to
`%LOCALAPPDATA%\Programs\Paint Studio` (no admin needed), downloads Python and the app's
packages, adds Desktop and Start menu shortcuts, adds Paint Studio to *Installed apps*
and opens it. Running a newer installer on a PC that already has Paint Studio updates it
and keeps the settings, fonts and recent projects.

The installer's code is in `installer/` (`Setup.cs`, `build.ps1`). It is built with the
C# compiler that comes with Windows, so nothing extra has to be installed.

## macOS and Linux

`.github/workflows/build.yml` builds all three setups on GitHub and fails if any is over 100 MB.
Like the Windows installer, the macOS and Linux setups hold only Paint Studio's own code; Python
and the packages are set up on first start (needs internet once).

- **macOS:** `Paint-Studio-<version>-macos.dmg` (Apple Silicon and Intel), built by
  `packaging/macos/build-dmg.sh`. The window is WKWebView, which every Mac has. Settings and the
  drawing backup live in `~/Library/Application Support/PaintStudio`.
- **Linux:** `paint-studio_<version>_all.deb` and `paint-studio-<version>-1.noarch.rpm`, built by
  `packaging/linux/build-packages.sh`. Needs Python 3.11 or newer (Ubuntu 24.04, Debian 12,
  Fedora 39 and later). The window is WebKitGTK: if it is missing, Paint Studio says so at start
  and offers its download page, like the WebView2 prompt on Windows. `.ctspaint` projects open
  from the file manager. Settings live in `~/.local/share/PaintStudio`.
- On both, opening a second project while Paint Studio is open starts a second window (the
  "hand it to the open window" behaviour is Windows-only).
