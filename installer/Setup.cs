// Paint Studio Setup + Uninstaller
// ----------------------------------------------------------------------------
// Built by installer\build.ps1 (just run package.bat in the Paint Studio folder).
// It is compiled with the C# compiler that ships with every Windows 10/11 PC
// (.NET Framework 4), so nothing extra has to be installed.
//   * Compiled normally            -> "Paint Studio Setup.exe" (the app files are embedded inside)
//   * Compiled with /define:UNINSTALLER -> "Uninstall Paint Studio.exe" (copied into the install folder;
//     same dark window as Setup, no console window anywhere)
// Language level: C# 5 (no $"..." strings, no ?. operator, no nameof).

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PaintStudioSetup
{
    static class Theme
    {
        // Same colors as the app (src/paint_studio/web/base.css), dark only
        public static readonly Color Bg = Color.FromArgb(0x31, 0x33, 0x38);
        public static readonly Color PanelBg = Color.FromArgb(0x2B, 0x2D, 0x31);
        public static readonly Color Input = Color.FromArgb(0x38, 0x3A, 0x40);
        public static readonly Color Hover = Color.FromArgb(0x40, 0x42, 0x49);
        public static readonly Color Border = Color.FromArgb(0x3F, 0x41, 0x47);
        public static readonly Color Fg = Color.FromArgb(0xF2, 0xF3, 0xF5);
        public static readonly Color Muted = Color.FromArgb(0xB5, 0xBA, 0xC1);
        public static readonly Color Track = Color.FromArgb(0x1E, 0x1F, 0x22);
        public static readonly Color Accent = Color.FromArgb(0x8B, 0x5C, 0xF6);
        public static readonly Color AccentHover = Color.FromArgb(0x9D, 0x74, 0xF8);
        public static readonly Color AccentDown = Color.FromArgb(0x76, 0x48, 0xE0);
        public static readonly Color Good = Color.FromArgb(0x57, 0xD3, 0x8C);
        public static readonly Color Warn = Color.FromArgb(0xF0, 0xB2, 0x32);
        public static readonly Color Bad = Color.FromArgb(0xF2, 0x6D, 0x6D);
        public static readonly Color Danger = Color.FromArgb(0xDA, 0x37, 0x3C);
        public static readonly Color DangerHover = Color.FromArgb(0xE5, 0x4B, 0x50);
        public static readonly Color DangerDown = Color.FromArgb(0xB8, 0x2B, 0x30);
    }

    static class Shared
    {
        public const string AppName = "Paint Studio";
        public const string RegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\PaintStudio";
        public const string UninstallerName = "Uninstall Paint Studio.exe";
        // Every Paint Studio folder has this file (it starts Paint Studio from the source folder): how a folder is recognised.
        public const string LauncherName = "Paint Studio.vbs";
        // The start-up window (launcher\Splash.cs), installed as "Paint Studio.exe": what the shortcuts open, so
        // Windows shows Paint Studio's own icon and "Open file location" opens Paint Studio's folder.
        public const string AppExeName = "Paint Studio.exe";
        public const string ProgId = "PaintStudio.Project";

        public static string DesktopShortcut
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk"); }
        }

        public static string StartMenuShortcut
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName + ".lnk"); }
        }

        public static string IconPath(string dir)
        {
            return Path.Combine(dir, @"src\paint_studio\web\icon.ico");
        }

        public static string Clean(string dir)
        {
            return Path.GetFullPath(dir).TrimEnd('\\');
        }

        public static bool SamePath(string a, string b)
        {
            if (a == null || b == null) return false;
            try { return string.Equals(Clean(a), Clean(b), StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }

        public static string ReadReg(string key, string name)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(key))
                {
                    if (k == null) return null;
                    object v = k.GetValue(name);
                    return v == null ? null : v.ToString();
                }
            }
            catch { return null; }
        }

        // ---- shortcuts (through Windows' own WScript.Shell, same as Paint Studio.vbs does) ----
        public static void CreateShortcut(string lnk, string installDir)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(lnk));
            // Always recreate: drop any existing shortcut so a stale target or icon never survives
            if (File.Exists(lnk)) { File.SetAttributes(lnk, FileAttributes.Normal); File.Delete(lnk); }
            Type t = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(t);
            object sc = null;
            try
            {
                sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                SetProp(sc, "TargetPath", Path.Combine(installDir, AppExeName));
                SetProp(sc, "Arguments", "");
                SetProp(sc, "WorkingDirectory", installDir);
                string ico = IconPath(installDir);
                if (File.Exists(ico)) SetProp(sc, "IconLocation", ico + ",0");
                SetProp(sc, "Description", AppName);
                sc.GetType().InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
            }
            finally
            {
                if (sc != null) Marshal.FinalReleaseComObject(sc);
                Marshal.FinalReleaseComObject(shell);
            }
        }

        // What a shortcut opens: its target and arguments together (older versions pointed at
        // wscript.exe with the .vbs as the argument; now the target is "Paint Studio.exe" itself).
        public static string ShortcutArguments(string lnk)
        {
            if (!File.Exists(lnk)) return null;
            object shell = null, sc = null;
            try
            {
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                shell = Activator.CreateInstance(t);
                sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                object target = sc.GetType().InvokeMember("TargetPath", BindingFlags.GetProperty, null, sc, null);
                object v = sc.GetType().InvokeMember("Arguments", BindingFlags.GetProperty, null, sc, null);
                return (target == null ? "" : target.ToString()) + " " + (v == null ? "" : v.ToString());
            }
            catch { return null; }
            finally
            {
                if (sc != null) Marshal.FinalReleaseComObject(sc);
                if (shell != null) Marshal.FinalReleaseComObject(shell);
            }
        }

        static void SetProp(object o, string name, object val)
        {
            o.GetType().InvokeMember(name, BindingFlags.SetProperty, null, o, new object[] { val });
        }

        // ---- is Paint Studio (from this folder) running? ----
        public static int RunningCount(string installDir)
        {
            int count = 0;
            string root = Clean(installDir) + "\\";
            foreach (string name in new[] { "pythonw", "python", "uv", "PaintStudioLauncher", "Paint Studio" })
            {
                Process[] procs;
                try { procs = Process.GetProcessesByName(name); }
                catch { continue; }
                foreach (Process p in procs)
                {
                    try
                    {
                        string f = p.MainModule.FileName;
                        if (f.StartsWith(root, StringComparison.OrdinalIgnoreCase)) count++;
                    }
                    catch { }
                    p.Dispose();
                }
            }
            return count;
        }

        public static bool WaitUntilClosed(string installDir, IWin32Window owner)
        {
            while (RunningCount(installDir) > 0)
            {
                DialogResult r = MessageBox.Show(owner,
                    "Paint Studio is open right now.\n\nSave your work, close Paint Studio, then click Retry.",
                    AppName, MessageBoxButtons.RetryCancel, MessageBoxIcon.Information);
                if (r != DialogResult.Retry) return false;
            }
            return true;
        }

        public static long FolderSize(string dir)
        {
            long total = 0;
            try
            {
                foreach (string f in Directory.GetFiles(dir))
                {
                    try { total += new FileInfo(f).Length; } catch { }
                }
                foreach (string d in Directory.GetDirectories(dir))
                {
                    try
                    {
                        if ((File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0) continue;
                    }
                    catch { continue; }
                    total += FolderSize(d);
                }
            }
            catch { }
            return total;
        }

        // ---- Windows helpers ----
        [DllImport("shell32.dll")]
        static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        public static void RefreshShell()
        {
            try { SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero); } catch { }
        }

        public static void DarkTitleBar(IntPtr hwnd)
        {
            try
            {
                int on = 1;
                if (DwmSetWindowAttribute(hwnd, 20, ref on, 4) != 0) DwmSetWindowAttribute(hwnd, 19, ref on, 4);
            }
            catch { }
        }
    }

    // ========================================================================
    // Shared dark window look for Setup and the Uninstaller
    // ========================================================================
    class ThemedForm : Form
    {
        protected void InitWindow(string title, int w, int h)
        {
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(w, h);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Theme.Bg;
            ForeColor = Theme.Fg;
            Font = new Font("Segoe UI", 9.75F);
            Text = title;
            try { Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        }

        protected Label BuildHeader(string title, string sub, int w)
        {
            Panel header = new Panel();
            header.BackColor = Theme.PanelBg;
            header.Location = new Point(0, 0);
            header.Size = new Size(w, 96);
            Controls.Add(header);

            PictureBox pic = new PictureBox();
            pic.Location = new Point(24, 20);
            pic.Size = new Size(56, 56);
            pic.SizeMode = PictureBoxSizeMode.Zoom;
            try
            {
                Stream ps = Assembly.GetExecutingAssembly().GetManifestResourceStream("PaintStudio.icon.png");
                if (ps != null) pic.Image = Image.FromStream(ps);
            }
            catch { }
            header.Controls.Add(pic);

            MakeLabel(header, title, new Font("Segoe UI Semibold", 18F), Theme.Fg, 94, 18, w - 120, 38);
            return MakeLabel(header, sub, new Font("Segoe UI", 9.75F), Theme.Muted, 96, 56, w - 120, 22);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            Shared.DarkTitleBar(Handle);
        }

        // ---------------------------------------------------------------- UI helpers
        protected Label MakeLabel(Control parent, string text, Font f, Color c, int x, int y, int w, int h)
        {
            Label l = new Label();
            l.Text = text;
            l.Font = f;
            l.ForeColor = c;
            l.BackColor = Color.Transparent;
            l.Location = new Point(x, y);
            l.Size = new Size(w, h);
            l.UseMnemonic = false;
            l.AutoEllipsis = true;
            parent.Controls.Add(l);
            return l;
        }

        protected Button MakeButton(string text, bool primary, int x, int y, int w, int h)
        {
            Button b = new Button();
            b.Text = text;
            b.FlatStyle = FlatStyle.Flat;
            b.UseVisualStyleBackColor = false;
            b.Location = new Point(x, y);
            b.Size = new Size(w, h);
            b.Font = new Font("Segoe UI Semibold", 10F);
            b.Cursor = Cursors.Hand;
            if (primary)
            {
                b.BackColor = Theme.Accent;
                b.ForeColor = Color.White;
                b.FlatAppearance.BorderSize = 0;
                b.FlatAppearance.MouseOverBackColor = Theme.AccentHover;
                b.FlatAppearance.MouseDownBackColor = Theme.AccentDown;
            }
            else
            {
                b.BackColor = Theme.Input;
                b.ForeColor = Theme.Fg;
                b.FlatAppearance.BorderSize = 1;
                b.FlatAppearance.BorderColor = Theme.Border;
                b.FlatAppearance.MouseOverBackColor = Theme.Hover;
                b.FlatAppearance.MouseDownBackColor = Theme.Border;
            }
            Controls.Add(b);
            return b;
        }

        protected CheckBox MakeCheck(string text, int x, int y)
        {
            CheckBox c = new CheckBox();
            c.Text = text;
            c.Checked = true;
            c.FlatStyle = FlatStyle.Flat;
            c.FlatAppearance.BorderColor = Theme.Muted;
            c.FlatAppearance.CheckedBackColor = Theme.Accent;
            c.ForeColor = Theme.Fg;
            c.BackColor = Theme.Bg;
            c.Location = new Point(x, y);
            c.Size = new Size(500, 24);
            c.UseMnemonic = false;
            c.Cursor = Cursors.Hand;
            Controls.Add(c);
            return c;
        }

        protected Button MakeDangerButton(string text, int x, int y, int w, int h)
        {
            Button b = MakeButton(text, true, x, y, w, h);
            b.BackColor = Theme.Danger;
            b.FlatAppearance.MouseOverBackColor = Theme.DangerHover;
            b.FlatAppearance.MouseDownBackColor = Theme.DangerDown;
            return b;
        }

        protected void Ui(Action a)
        {
            try
            {
                if (IsHandleCreated && !IsDisposed) BeginInvoke(a);
            }
            catch (InvalidOperationException) { }
        }
    }

    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
#if UNINSTALLER
            Application.Run(new UninstallForm());
#else
            Application.Run(new SetupForm());
#endif
        }
    }

#if UNINSTALLER
    // ========================================================================
    // Uninstall Paint Studio.exe  (Settings > Apps, or double-click it)
    // Same look as Setup: header, progress bar, buttons. No console window.
    // ========================================================================
    class UninstallForm : ThemedForm
    {
        readonly string self, dir, key;
        readonly bool looksRight;
        readonly Panel track, fill;
        readonly Label status;
        readonly Button uninstBtn, cancelBtn;
        bool busy, done;
        int shownPct;

        public UninstallForm()
        {
            self = Path.GetFullPath(Application.ExecutablePath);
            dir = Path.GetDirectoryName(self);
            key = Shared.Clean(dir);
            looksRight = File.Exists(Path.Combine(dir, Shared.LauncherName)) ||
                         Directory.Exists(Path.Combine(dir, @"src\paint_studio"));

            SuspendLayout();
            InitWindow("Uninstall Paint Studio", 560, 360);
            BuildHeader("Uninstall Paint Studio", "Removes Paint Studio from this PC", 560);

            // ---- where it's installed ----
            MakeLabel(this, "Installed in", new Font("Segoe UI", 9F), Theme.Muted, 24, 114, 300, 20);

            Panel pathWrap = new Panel();
            pathWrap.BackColor = Theme.Input;
            pathWrap.Location = new Point(24, 136);
            pathWrap.Size = new Size(512, 32);
            Controls.Add(pathWrap);
            Label pathLbl = MakeLabel(pathWrap, dir, new Font("Segoe UI", 10F), Theme.Fg, 10, 6, 492, 20);
            pathLbl.AutoEllipsis = true;

            MakeLabel(this,
                "This removes the app, its shortcuts, its settings, fonts and recent list, and the .ctspaint file link." +
                " Your own .ctspaint project files are not touched.",
                new Font("Segoe UI", 9F), Theme.Muted, 24, 180, 512, 52);

            // ---- progress ----
            track = new Panel();
            track.BackColor = Theme.Track;
            track.Location = new Point(24, 246);
            track.Size = new Size(512, 8);
            Controls.Add(track);

            fill = new Panel();
            fill.BackColor = Theme.Danger;
            fill.Location = new Point(0, 0);
            fill.Size = new Size(0, 8);
            track.Controls.Add(fill);

            status = MakeLabel(this, "Ready to uninstall.", new Font("Segoe UI", 9F), Theme.Muted, 24, 260, 512, 36);

            // ---- buttons ----
            cancelBtn = MakeButton("Cancel", false, 318, 306, 100, 36);
            cancelBtn.Click += delegate { Close(); };
            uninstBtn = MakeDangerButton("Uninstall", 426, 306, 110, 36);
            uninstBtn.Click += OnUninstall;
            CancelButton = cancelBtn;

            if (!looksRight)
            {
                // Safety: never wipe a folder that isn't a Paint Studio install
                status.ForeColor = Theme.Warn;
                status.Text = "This folder doesn't look like a Paint Studio install, so nothing will be removed.";
                uninstBtn.Enabled = false;
            }

            ResumeLayout(false);
            PerformLayout();
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            cancelBtn.Focus();  // the safe choice has focus
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (busy)
            {
                e.Cancel = true;
                return;
            }
            base.OnFormClosing(e);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            base.OnFormClosed(e);
            if (done) RemoveLeftovers();
        }

        void SetProgress(int pct)
        {
            pct = Math.Max(0, Math.Min(100, pct));
            if (pct < shownPct) return;
            shownPct = pct;
            fill.Width = track.ClientSize.Width * pct / 100;
        }

        void Step(int pct, string text)
        {
            Ui(delegate
            {
                SetProgress(pct);
                status.ForeColor = Theme.Muted;
                status.Text = text;
            });
        }

        // ---------------------------------------------------------------- uninstall
        void OnUninstall(object sender, EventArgs e)
        {
            if (done)
            {
                Close();
                return;
            }

            if (Shared.RunningCount(dir) > 0)
            {
                status.ForeColor = Theme.Warn;
                status.Text = "Paint Studio is open right now. Save your work, close it, then click Uninstall again.";
                return;
            }

            busy = true;
            uninstBtn.Enabled = false;
            cancelBtn.Enabled = false;
            UseWaitCursor = true;
            Thread t = new Thread(Work);
            t.IsBackground = true;
            t.Start();
        }

        void Work()
        {
            try
            {
                // 1. Shortcuts that open THIS copy
                Step(5, "Removing shortcuts...");
                foreach (string lnk in new[] { Shared.DesktopShortcut, Shared.StartMenuShortcut })
                {
                    string a = Shared.ShortcutArguments(lnk);
                    if (a != null && a.IndexOf(key, StringComparison.OrdinalIgnoreCase) >= 0) TryDeleteFile(lnk);
                }

                // 2. Apps & features entry
                Step(12, "Removing it from Apps & features...");
                string loc = Shared.ReadReg(Shared.RegKey, "InstallLocation");
                if (loc == null || Shared.SamePath(loc, dir))
                {
                    try { Registry.CurrentUser.DeleteSubKeyTree(Shared.RegKey, false); } catch { }
                }

                // 3. ".ctspaint opens with Paint Studio" (only if it points at this copy)
                Step(18, "Removing the .ctspaint file link...");
                string cmd = Shared.ReadReg(@"Software\Classes\" + Shared.ProgId + @"\shell\open\command", "");
                if (cmd != null && cmd.IndexOf(key, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\" + Shared.ProgId, false); } catch { }
                    if (Shared.ReadReg(@"Software\Classes\.ctspaint", "") == Shared.ProgId)
                    {
                        try { Registry.CurrentUser.DeleteSubKeyTree(@"Software\Classes\.ctspaint", false); } catch { }
                    }
                }
                Shared.RefreshShell();

                // 4. The app files (everything but this running exe), with progress
                Step(22, "Finding Paint Studio files...");
                List<string> files = new List<string>();
                List<string> dirs = new List<string>();
                Collect(dir, files, dirs);

                int n = files.Count, i = 0;
                foreach (string f in files)
                {
                    i++;
                    if (!string.Equals(f, self, StringComparison.OrdinalIgnoreCase)) TryDeleteFile(f);
                    if (i % 25 == 0 || i == n)
                        Step(22 + 74 * i / Math.Max(1, n), "Deleting files... (" + i.ToString("N0") + " of " + n.ToString("N0") + ")");
                }

                // deepest folders first
                dirs.Sort(delegate (string a, string b) { return b.Length.CompareTo(a.Length); });
                foreach (string d in dirs)
                {
                    try
                    {
                        if ((File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0) Directory.Delete(d);  // just the link
                        else Directory.Delete(d, true);
                    }
                    catch { }
                }

                Ui(Finished);
            }
            catch (Exception ex)
            {
                string msg = ex.Message;
                Ui(delegate { Failed(msg); });
            }
        }

        static void Collect(string root, List<string> files, List<string> dirs)
        {
            foreach (string f in SafeList(Directory.GetFiles, root)) files.Add(f);
            foreach (string d in SafeList(Directory.GetDirectories, root))
            {
                dirs.Add(d);
                try
                {
                    if ((File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0) continue;  // never follow links
                }
                catch { continue; }
                Collect(d, files, dirs);
            }
        }

        void Finished()
        {
            busy = false;
            done = true;
            UseWaitCursor = false;
            SetProgress(100);
            fill.BackColor = Theme.Good;
            status.ForeColor = Theme.Good;
            status.Text = "Paint Studio was removed from this PC.";
            uninstBtn.Text = "Close";
            uninstBtn.BackColor = Theme.Accent;
            uninstBtn.FlatAppearance.MouseOverBackColor = Theme.AccentHover;
            uninstBtn.FlatAppearance.MouseDownBackColor = Theme.AccentDown;
            uninstBtn.Enabled = true;
            cancelBtn.Visible = false;
            AcceptButton = uninstBtn;
            uninstBtn.Focus();
        }

        void Failed(string message)
        {
            busy = false;
            UseWaitCursor = false;
            shownPct = 0;
            fill.Width = 0;
            uninstBtn.Enabled = true;
            cancelBtn.Enabled = true;
            status.ForeColor = Theme.Bad;
            status.Text = "Uninstall failed: " + message;
        }

        // 5. Remove this exe and the install folder once we have exited, so nothing is left behind.
        //    Retries every second for up to 30 s (this process may take a moment to let go of its own
        //    file) and stops as soon as the folder is gone. Runs completely hidden: no console window.
        void RemoveLeftovers()
        {
            try
            {
                Environment.CurrentDirectory = Path.GetTempPath();  // never hold the folder open ourselves
                string q = "\"" + key + "\"";
                ProcessStartInfo psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                    "/d /c for /l %i in (1,1,30) do @(ping 127.0.0.1 -n 2 >nul & rmdir /s /q " + q + " 2>nul & if not exist " + q + " exit)");
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.WorkingDirectory = Path.GetTempPath();
                Process.Start(psi);
            }
            catch { }
        }

        static string[] SafeList(Func<string, string[]> lister, string d)
        {
            try { return lister(d); } catch { return new string[0]; }
        }

        static void TryDeleteFile(string f)
        {
            try
            {
                File.SetAttributes(f, FileAttributes.Normal);
                File.Delete(f);
            }
            catch { }
        }
    }
#else
    // ========================================================================
    // Paint Studio Setup.exe  - one click: Install
    // ========================================================================
    class SetupForm : ThemedForm
    {
        readonly Panel pathWrap;
        readonly TextBox pathBox;
        readonly Button browseBtn, installBtn, cancelBtn;
        readonly CheckBox desktopChk, startChk;
        string installedDir;
        readonly Panel track, fill;
        readonly Label status, info;
        bool busy, done;
        int shownPct;

        public SetupForm()
        {
            string oldDir = Shared.ReadReg(Shared.RegKey, "InstallLocation");
            bool isReinstall = oldDir != null && File.Exists(Path.Combine(oldDir, Shared.LauncherName));
            string defaultDir = isReinstall ? oldDir : Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", Shared.AppName);

            SuspendLayout();
            InitWindow(isReinstall ? "Reinstall Paint Studio" : "Paint Studio Setup", 560, 394);
            BuildHeader(Shared.AppName, isReinstall
                ? "Reinstall your installed copy  \u00B7  drawing & image editor"
                : "Drawing & image editor", 560);

            // ---- install folder ----
            MakeLabel(this, "Install folder", new Font("Segoe UI", 9F), Theme.Muted, 24, 114, 300, 20);

            pathWrap = new Panel();
            pathWrap.BackColor = Theme.Input;
            pathWrap.Location = new Point(24, 136);
            pathWrap.Size = new Size(420, 32);
            Controls.Add(pathWrap);

            pathBox = new TextBox();
            pathBox.BorderStyle = BorderStyle.None;
            pathBox.BackColor = Theme.Input;
            pathBox.ForeColor = Theme.Fg;
            pathBox.Font = new Font("Segoe UI", 10F);
            pathBox.Location = new Point(10, 7);
            pathBox.Size = new Size(400, 20);
            pathBox.Text = defaultDir;
            pathWrap.Controls.Add(pathBox);

            browseBtn = MakeButton("Browse...", false, 452, 136, 84, 32);
            browseBtn.Click += OnBrowse;

            // ---- options ----
            desktopChk = MakeCheck("Put a Paint Studio shortcut on the Desktop", 24, 182);
            startChk = MakeCheck("Add Paint Studio to the Start menu", 24, 208);

            info = MakeLabel(this, isReinstall
                    ? "Reinstalling keeps your settings, fonts and recent projects."
                    : "Installs just for you (no admin needed). The first install downloads Python and the app's packages, so it needs the internet once.",
                new Font("Segoe UI", 9F), Theme.Muted, 24, 240, 512, 36);

            // ---- progress ----
            track = new Panel();
            track.BackColor = Theme.Track;
            track.Location = new Point(24, 286);
            track.Size = new Size(512, 8);
            Controls.Add(track);

            fill = new Panel();
            fill.BackColor = Theme.Accent;
            fill.Location = new Point(0, 0);
            fill.Size = new Size(0, 8);
            track.Controls.Add(fill);

            status = MakeLabel(this, "Ready to " + (isReinstall ? "reinstall." : "install."),
                new Font("Segoe UI", 9F), Theme.Muted, 24, 300, 512, 36);

            // ---- buttons ----
            cancelBtn = MakeButton("Cancel", false, 318, 342, 100, 36);
            cancelBtn.Click += delegate { Close(); };
            installBtn = MakeButton(isReinstall ? "Reinstall" : "Install", true, 426, 342, 110, 36);
            installBtn.Click += OnInstall;
            AcceptButton = installBtn;
            CancelButton = cancelBtn;

            ResumeLayout(false);
            PerformLayout();
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            installBtn.Focus();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (busy)
            {
                e.Cancel = true;
                return;
            }
            base.OnFormClosing(e);
        }

        void SetProgress(int pct)
        {
            pct = Math.Max(0, Math.Min(100, pct));
            if (pct < shownPct) return;  // never go backwards
            shownPct = pct;
            fill.Width = track.ClientSize.Width * pct / 100;
        }

        void Step(int pct, string text)
        {
            Ui(delegate
            {
                SetProgress(pct);
                status.ForeColor = Theme.Muted;
                status.Text = text;
            });
        }

        void SetInputsEnabled(bool on)
        {
            pathBox.Enabled = on;
            browseBtn.Enabled = on;
            desktopChk.Enabled = on;
            startChk.Enabled = on;
            installBtn.Enabled = on;
            cancelBtn.Enabled = on;
        }

        // ---------------------------------------------------------------- folder choice
        static string ChooseInstallDir(string picked)
        {
            string trimmed = picked.TrimEnd('\\');
            if (File.Exists(Path.Combine(picked, Shared.LauncherName))) return trimmed;
            if (string.Equals(Path.GetFileName(trimmed), Shared.AppName, StringComparison.OrdinalIgnoreCase)) return trimmed;
            return Path.Combine(picked, Shared.AppName);
        }

        void OnBrowse(object sender, EventArgs e)
        {
            using (FolderBrowserDialog d = new FolderBrowserDialog())
            {
                d.Description = "Choose where to install Paint Studio";
                d.ShowNewFolderButton = true;
                try
                {
                    string cur = pathBox.Text.Trim();
                    string start = Directory.Exists(cur) ? cur : Path.GetDirectoryName(cur);
                    if (!string.IsNullOrEmpty(start) && Directory.Exists(start)) d.SelectedPath = start;
                }
                catch { }
                if (d.ShowDialog(this) == DialogResult.OK) pathBox.Text = ChooseInstallDir(d.SelectedPath);
            }
        }

        // ---------------------------------------------------------------- install
        void OnInstall(object sender, EventArgs e)
        {
            if (done)
            {
                LaunchApp();
                Close();
                return;
            }

            string dir;
            try
            {
                dir = Shared.Clean(pathBox.Text.Trim().Trim('"'));
                string root = Path.GetPathRoot(dir);
                if (string.IsNullOrEmpty(root) || Shared.SamePath(root, dir)) throw new ArgumentException();
            }
            catch
            {
                MessageBox.Show(this, "Please choose a folder to install Paint Studio into (not a whole drive).",
                    Shared.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            // Never install over the Paint Studio source folder (the one with package.bat)
            if (File.Exists(Path.Combine(dir, "package.bat")) || File.Exists(Path.Combine(dir, @"installer\Setup.cs")))
            {
                MessageBox.Show(this, "That's your Paint Studio source folder (it has package.bat).\n\nPlease pick a different folder to install into.",
                    Shared.AppName, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            // A folder that already has other things in it gets its own "Paint Studio" subfolder
            try
            {
                if (Directory.Exists(dir) && !File.Exists(Path.Combine(dir, Shared.LauncherName)) &&
                    !string.Equals(Path.GetFileName(dir), Shared.AppName, StringComparison.OrdinalIgnoreCase) &&
                    Directory.GetFileSystemEntries(dir).Length > 0)
                {
                    dir = Path.Combine(dir, Shared.AppName);
                    pathBox.Text = dir;
                }
            }
            catch { }

            if (!Shared.WaitUntilClosed(dir, this)) return;

            bool desk = desktopChk.Checked, start = startChk.Checked;
            busy = true;
            shownPct = 0;
            SetProgress(0);
            SetInputsEnabled(false);
            Thread t = new Thread(delegate () { Work(dir, desk, start); });
            t.IsBackground = true;
            t.Start();
        }

        void Work(string dir, bool desk, bool start)
        {
            StringBuilder log = new StringBuilder();
            log.AppendLine("Paint Studio Setup (built " + BuildInfo.Built + ")");
            log.AppendLine("Started " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " -> " + dir);
            string warning = null;
            string appData = Path.Combine(dir, ".app_data");
            try
            {
                Step(1, "Copying Paint Studio files...");
                Directory.CreateDirectory(dir);

                // Reinstalling: replace the app's code but keep .venv (packages) and .app_data (settings, fonts, recent)
                if (File.Exists(Path.Combine(dir, Shared.LauncherName)))
                {
                    foreach (string sub in new[] { "src", "tools" })
                    {
                        string p = Path.Combine(dir, sub);
                        if (Directory.Exists(p)) Directory.Delete(p, true);
                    }
                }

                ExtractPayload(dir, log);

                Directory.CreateDirectory(appData);
                // The installer handles the Desktop shortcut, so Paint Studio.vbs doesn't add one by itself
                File.WriteAllText(Path.Combine(appData, ".shortcut_sent_to_desktop"), "Desktop shortcut handled by the installer.\r\n");

                Step(40, "Downloading Python and the app's packages (only slow the first time)...");
                int code;
                try { code = RunUv(dir, log); }
                catch (Exception ex)
                {
                    log.AppendLine("uv failed to start: " + ex.Message);
                    code = -1;
                }
                if (code != 0)
                {
                    warning = "Installed, but the app's packages couldn't be downloaded (no internet?). " +
                              "They'll finish downloading the first time you open Paint Studio.";
                }

                Step(94, "Adding shortcuts...");
                if (desk) Shared.CreateShortcut(Shared.DesktopShortcut, dir);
                if (start) Shared.CreateShortcut(Shared.StartMenuShortcut, dir);
                RegisterUninstall(dir);
                Shared.RefreshShell();

                log.AppendLine("Finished " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + (warning == null ? " OK" : " with warning"));
                SaveLog(appData, log);
                string w = warning;
                Ui(delegate { Finished(dir, w); });
            }
            catch (Exception ex)
            {
                log.AppendLine("FAILED: " + ex);
                SaveLog(appData, log);
                string msg = ex.Message;
                Ui(delegate { Failed(msg); });
            }
        }

        static void SaveLog(string appData, StringBuilder log)
        {
            try
            {
                Directory.CreateDirectory(appData);
                File.WriteAllText(Path.Combine(appData, "install.log"), log.ToString());
            }
            catch { }
        }

        void ExtractPayload(string dir, StringBuilder log)
        {
            string root = Shared.Clean(dir) + "\\";
            Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("PaintStudio.payload.zip");
            if (s == null) throw new InvalidDataException("This installer has no app files inside. Run package.bat again.");
            using (s)
            using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
            {
                int n = zip.Entries.Count, i = 0;
                foreach (ZipArchiveEntry entry in zip.Entries)
                {
                    i++;
                    if (string.IsNullOrEmpty(entry.Name)) continue;  // folder entry
                    string dest = Path.GetFullPath(Path.Combine(dir, entry.FullName.Replace('/', '\\')));
                    if (!dest.StartsWith(root, StringComparison.OrdinalIgnoreCase)) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    if (File.Exists(dest)) File.SetAttributes(dest, FileAttributes.Normal);
                    entry.ExtractToFile(dest, true);
                    if (i % 4 == 0 || i == n) Step(1 + 38 * i / n, "Copying Paint Studio files... (" + i + " of " + n + ")");
                }
                log.AppendLine("Copied " + n + " files.");
            }
        }

        int RunUv(string dir, StringBuilder log)
        {
            string uv = Path.Combine(dir, @"tools\uv.exe");
            ProcessStartInfo psi = new ProcessStartInfo(uv, "sync --no-progress --color never");
            psi.WorkingDirectory = dir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.EnvironmentVariables.Remove("VIRTUAL_ENV");
            psi.EnvironmentVariables.Remove("PYTHONPATH");
            psi.EnvironmentVariables.Remove("PYTHONHOME");

            object gate = new object();
            int lines = 0;
            DataReceivedEventHandler onLine = delegate (object sender, DataReceivedEventArgs e)
            {
                if (e.Data == null) return;
                string line = e.Data.Trim();
                if (line.Length == 0) return;
                int now;
                lock (gate)
                {
                    log.AppendLine("  uv: " + line);
                    lines++;
                    now = lines;
                }
                int pct = 40 + (int)(52.0 * (1.0 - 1.0 / (1.0 + now / 5.0)));
                Step(pct, "Setting up: " + line);
            };

            log.AppendLine("Running: \"" + uv + "\" sync");
            using (Process p = new Process())
            {
                p.StartInfo = psi;
                p.OutputDataReceived += onLine;
                p.ErrorDataReceived += onLine;
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                p.WaitForExit();
                log.AppendLine("uv exit code " + p.ExitCode);
                return p.ExitCode;
            }
        }

        static void RegisterUninstall(string dir)
        {
            string uninst = Path.Combine(dir, Shared.UninstallerName);
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(Shared.RegKey))
            {
                k.SetValue("DisplayName", Shared.AppName);
                k.DeleteValue("DisplayVersion", false);  // no version number shown in Apps & features
                k.SetValue("Publisher", BuildInfo.Publisher);
                k.SetValue("DisplayIcon", Shared.IconPath(dir));
                k.SetValue("InstallLocation", dir);
                k.SetValue("UninstallString", "\"" + uninst + "\"");
                k.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"));
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                long kb = Shared.FolderSize(dir) / 1024;
                k.SetValue("EstimatedSize", (int)Math.Min(kb, int.MaxValue), RegistryValueKind.DWord);
            }
        }

        void Finished(string dir, string warning)
        {
            busy = false;
            done = true;
            installedDir = dir;
            SetProgress(100);
            // Ask instead of opening the app on its own: primary = launch, secondary = just close.
            installBtn.Text = "Launch";
            installBtn.Enabled = true;
            cancelBtn.Text = "Not now";
            cancelBtn.Enabled = true;
            cancelBtn.Visible = true;
            installBtn.Focus();

            if (warning == null)
            {
                status.ForeColor = Theme.Good;
                status.Text = "Paint Studio is installed." + " Do you want to launch it now?";
            }
            else
            {
                status.ForeColor = Theme.Warn;
                status.Text = warning;
            }
        }

        void LaunchApp()
        {
            if (installedDir == null) return;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(Path.Combine(installedDir, Shared.AppExeName));
                psi.WorkingDirectory = installedDir;
                psi.UseShellExecute = false;
                // Lets Paint Studio skip the "WebView2 is missing" prompt during setup; it shows on the user's own launch.
                psi.EnvironmentVariables["PAINT_STUDIO_FROM_SETUP"] = "1";
                Process.Start(psi);
            }
            catch { }
        }

        void Failed(string message)
        {
            busy = false;
            shownPct = 0;
            fill.Width = 0;
            SetInputsEnabled(true);
            status.ForeColor = Theme.Bad;
            status.Text = "Install failed: " + message;
        }
    }
#endif
}
