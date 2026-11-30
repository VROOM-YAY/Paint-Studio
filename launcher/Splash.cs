// Paint Studio start-up window (like PowerPoint's "Starting Microsoft PowerPoint..." window).
//
// "Paint Studio.vbs" builds this file into launcher\PaintStudioLauncher.exe by itself (with the C#
// compiler that comes with Windows, .NET Framework 4), and rebuilds it whenever this file changes.
// That compiler only knows C# 5: no $"..." strings, no ?. , no => members.
//
// What it does:
//   * Shows right away, then checks the app's Python environment (what the .vbs used to do invisibly).
//   * Normal start: starts pythonw -m paint_studio and closes as soon as the window has loaded
//     (Paint Studio writes the file named in PAINT_STUDIO_SPLASH when it is on screen).
//   * First start / repair: runs run.bat hidden (PAINT_STUDIO_SETUP_ONLY=1) and shows its progress
//     here instead of in a console window. The full output goes to .app_data\launcher\startup.log.
//   * If something fails it says so, with "View details", "Try again" and "Open setup window".

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Paint Studio")]
[assembly: AssemblyDescription("Starts Paint Studio")]
[assembly: AssemblyProduct("Paint Studio")]

namespace PaintStudioLauncher
{
    static class Program
    {
        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [DllImport("shell32.dll")]
        static extern int SetCurrentProcessExplicitAppUserModelID([MarshalAs(UnmanagedType.LPWStr)] string appId);

        [STAThread]
        static void Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }
            // Same id as the app itself, so the splash and the Paint Studio window share one taskbar button
            try { SetCurrentProcessExplicitAppUserModelID("PaintStudio.DesktopApp.1"); } catch { }

            // Installed copies start this as "Paint Studio.exe" in the app folder (what the shortcuts and
            // .ctspaint files open, so Windows shows Paint Studio's icon and "Open file location" opens the
            // app folder); "Paint Studio.vbs" starts the copy in launcher\.
            string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
            string appDir = File.Exists(Path.Combine(exeDir, "run.bat")) ? exeDir : Path.GetFullPath(Path.Combine(exeDir, ".."));

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SplashForm(appDir, args));
        }
    }

    enum Phase { Checking, Setup, Launching, Failed }

    class SplashForm : Form
    {
        // ---- look (dark only, matches the app) ----
        static readonly Color Bg = Color.FromArgb(0x2b, 0x2d, 0x31);
        static readonly Color BorderCol = Color.FromArgb(0x3f, 0x41, 0x47);
        static readonly Color TitleCol = Color.FromArgb(0xf2, 0xf3, 0xf5);
        static readonly Color StatusCol = Color.FromArgb(0xb5, 0xba, 0xc1);
        static readonly Color DetailCol = Color.FromArgb(0x80, 0x84, 0x8e);
        static readonly Color Accent = Color.FromArgb(0x8b, 0x5c, 0xf6);
        static readonly Color BadgeBg = Color.FromArgb(0x3e, 0x35, 0x5a);
        static readonly Color BadgeText = Color.FromArgb(0xc4, 0xb5, 0xfd);
        static readonly Color HoverBg = Color.FromArgb(0x3a, 0x3c, 0x42);
        static readonly Color CloseHover = Color.FromArgb(0xc4, 0x2b, 0x1c);
        static readonly Color ErrorCol = Color.FromArgb(0xfa, 0x77, 0x7c);
        static readonly Color LinkCol = Color.FromArgb(0xa7, 0x8b, 0xfa);

        static readonly Regex AnsiCodes = new Regex(@"\x1B\[[0-9;?]*[ -/]*[@-~]");

        // ---- paths ----
        readonly string appDir, srcDir, dataDir, logPath, signalPath, py, pyw;
        readonly string[] fileArgs;

        // ---- state ----
        readonly float scale = 1f;
        readonly Image logo;
        readonly Font badgeFont, titleFont, statusFont, detailFont, linkFont, linkFontHot;
        volatile Phase phase = Phase.Checking;
        volatile bool cancelled;
        string status = "Starting Paint Studio...";
        string detail = "";
        string errorText = "";
        string detailsFile = "";
        string lastError;
        bool showProgress;
        float progressPos = -0.35f;
        bool dwmRounded;
        bool finished, fadingOut;
        int hot = -1; // 0 = minimize, 1 = close, 10 + n = link n
        Rectangle minRect, closeRect;
        readonly List<Rectangle> linkRects = new List<Rectangle>();
        static readonly string[] LinkNames = { "View details", "Try again", "Open setup window" };
        System.Windows.Forms.Timer anim;
        Process child;
        readonly object childLock = new object();
        StreamWriter log;
        readonly object logLock = new object();

        public SplashForm(string appDir, string[] fileArgs)
        {
            this.appDir = appDir;
            this.fileArgs = fileArgs ?? new string[0];
            srcDir = Path.Combine(appDir, "src");
            dataDir = Path.Combine(appDir, ".app_data");
            string launcherData = Path.Combine(dataDir, "launcher");
            try { Directory.CreateDirectory(launcherData); } catch { }
            logPath = Path.Combine(launcherData, "startup.log");
            signalPath = Path.Combine(launcherData, "ready-" + Process.GetCurrentProcess().Id + ".txt");
            py = Path.Combine(appDir, @".venv\Scripts\python.exe");
            pyw = Path.Combine(appDir, @".venv\Scripts\pythonw.exe");

            try
            {
                using (Graphics g = Graphics.FromHwnd(IntPtr.Zero)) scale = Math.Max(1f, g.DpiX / 96f);
            }
            catch { }

            badgeFont = MakeFont(new[] { "Segoe UI Semibold", "Segoe UI" }, 9.5f, FontStyle.Regular);
            titleFont = MakeFont(new[] { "Segoe UI Semibold", "Segoe UI" }, 16f, FontStyle.Regular);
            statusFont = MakeFont(new[] { "Segoe UI" }, 9.5f, FontStyle.Regular);
            detailFont = MakeFont(new[] { "Segoe UI" }, 8.5f, FontStyle.Regular);
            linkFont = MakeFont(new[] { "Segoe UI Semibold", "Segoe UI" }, 9.5f, FontStyle.Regular);
            linkFontHot = new Font(linkFont, FontStyle.Underline);

            Text = "Starting Paint Studio"; // NOT "Paint Studio": the app looks for its own window by that title
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ShowInTaskbar = true;
            BackColor = Bg;
            ClientSize = new Size(S(520), S(300));
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer |
                     ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            DoubleBuffered = true;
            Opacity = 0; // fades in

            try
            {
                string ico = Path.Combine(srcDir, @"paint_studio\web\icon.ico");
                if (File.Exists(ico)) Icon = new Icon(ico);
            }
            catch { }
            try { logo = LoadImage(Path.Combine(srcDir, @"paint_studio\web\icon.png")); } catch { logo = null; }
        }

        int S(int v) { return (int)Math.Round(v * scale); }

        // ------------------------------------------------------------------ window chrome
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= 0x20000; // CS_DROPSHADOW
                return cp;
            }
        }

        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        [DllImport("user32.dll")]
        static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindowW(string className, string title);

        [DllImport("user32.dll")]
        static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

        [DllImport("user32.dll")]
        static extern bool IsWindowVisible(IntPtr hwnd);

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            dwmRounded = false;
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(Handle, 20, ref dark, 4);               // DWMWA_USE_IMMERSIVE_DARK_MODE
                int round = 2;
                dwmRounded = DwmSetWindowAttribute(Handle, 33, ref round, 4) == 0; // DWMWA_WINDOW_CORNER_PREFERENCE (Windows 11)
                if (dwmRounded)
                {
                    int c = BorderCol.R | (BorderCol.G << 8) | (BorderCol.B << 16);
                    DwmSetWindowAttribute(Handle, 34, ref c, 4);              // DWMWA_BORDER_COLOR
                }
            }
            catch { dwmRounded = false; }
            if (!dwmRounded)
            {
                // Windows 10: cut the corners ourselves
                using (GraphicsPath p = RoundRect(new Rectangle(0, 0, Width + 1, Height + 1), S(8)))
                    Region = new Region(p);
            }
        }

        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            anim = new System.Windows.Forms.Timer();
            anim.Interval = 15;
            anim.Tick += OnTick;
            anim.Start();
            StartWorker(false);
        }

        void OnTick(object sender, EventArgs e)
        {
            if (fadingOut)
            {
                double o = Opacity - 0.14;
                if (o <= 0.02)
                {
                    anim.Stop();
                    Opacity = 0;
                    Close();
                    return;
                }
                Opacity = o;
                return;
            }
            if (Opacity < 1.0) Opacity = Math.Min(1.0, Opacity + 0.12);
            if (showProgress)
            {
                progressPos += 0.011f;
                if (progressPos > 1.05f) progressPos = -0.35f;
                Invalidate(new Rectangle(0, ClientSize.Height - S(4), ClientSize.Width, S(4)));
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!finished)
            {
                // The user closed the start window: stop starting, like PowerPoint does
                cancelled = true;
                KillChild();
            }
            base.OnFormClosing(e);
        }

        // ------------------------------------------------------------------ drawing
        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            int W = ClientSize.Width, H = ClientSize.Height;
            g.Clear(Bg);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;

            TextFormatFlags one = TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix;

            // Minimize and close, top right
            minRect = new Rectangle(W - S(88), S(10), S(38), S(32));
            closeRect = new Rectangle(W - S(48), S(10), S(38), S(32));
            if (hot == 0 || hot == 1)
            {
                Rectangle hr = hot == 0 ? minRect : closeRect;
                using (GraphicsPath p = RoundRect(hr, S(6)))
                using (SolidBrush b = new SolidBrush(hot == 1 ? CloseHover : HoverBg))
                    g.FillPath(b, p);
            }
            using (Pen pen = new Pen(TitleCol, Math.Max(1f, scale)))
            {
                int r = S(5);
                Point mc = Center(minRect), cc = Center(closeRect);
                g.DrawLine(pen, mc.X - r, mc.Y, mc.X + r, mc.Y);
                g.DrawLine(pen, cc.X - r, cc.Y - r, cc.X + r, cc.Y + r);
                g.DrawLine(pen, cc.X - r, cc.Y + r, cc.X + r, cc.Y - r);
            }

            // Logo with a soft glow behind it
            int ls = S(104);
            Rectangle lr = new Rectangle((W - ls) / 2, S(52), ls, ls);
            Rectangle gr = Rectangle.Inflate(lr, S(34), S(26));
            using (GraphicsPath ep = new GraphicsPath())
            {
                ep.AddEllipse(gr);
                using (PathGradientBrush pg = new PathGradientBrush(ep))
                {
                    pg.CenterColor = Color.FromArgb(64, Accent);
                    pg.SurroundColors = new[] { Color.FromArgb(0, Accent) };
                    g.FillEllipse(pg, gr);
                }
            }
            if (logo != null)
            {
                g.DrawImage(logo, lr);
            }
            else
            {
                using (GraphicsPath p = RoundRect(lr, S(24)))
                using (SolidBrush b = new SolidBrush(Accent))
                    g.FillPath(b, p);
            }

            // Name (PowerPoint's "Microsoft" line)
            Rectangle tr = new Rectangle(0, lr.Bottom + S(16), W, S(34));
            TextRenderer.DrawText(g, "Paint Studio", titleFont, tr, TitleCol,
                one | TextFormatFlags.HorizontalCenter | TextFormatFlags.Top);

            // Bottom: detail line + status line (or the error and its links)
            Rectangle detailRow = new Rectangle(S(16), H - S(60), W - S(32), S(20));
            Rectangle statusRow = new Rectangle(S(16), H - S(36), W - S(32), S(22));
            linkRects.Clear();
            if (phase == Phase.Failed)
            {
                TextRenderer.DrawText(g, errorText, statusFont, detailRow, ErrorCol,
                    one | TextFormatFlags.EndEllipsis | TextFormatFlags.VerticalCenter);
                int x = statusRow.X;
                for (int i = 0; i < LinkNames.Length; i++)
                {
                    Font f = hot == 10 + i ? linkFontHot : linkFont;
                    Size sz = TextRenderer.MeasureText(g, LinkNames[i], f, Size.Empty, one);
                    Rectangle r = new Rectangle(x, statusRow.Y, sz.Width, statusRow.Height);
                    TextRenderer.DrawText(g, LinkNames[i], f, r, LinkCol, one | TextFormatFlags.VerticalCenter);
                    linkRects.Add(r);
                    x += sz.Width + S(20);
                }
            }
            else
            {
                if (detail.Length > 0)
                    TextRenderer.DrawText(g, detail, detailFont, detailRow, DetailCol,
                        one | TextFormatFlags.EndEllipsis | TextFormatFlags.VerticalCenter);
                TextRenderer.DrawText(g, status, statusFont, statusRow, StatusCol,
                    one | TextFormatFlags.EndEllipsis | TextFormatFlags.VerticalCenter);
            }

            // Thin moving bar along the bottom while setting up (it can take a few minutes)
            if (showProgress)
            {
                int bw = W * 30 / 100;
                int bx = (int)(progressPos * W);
                using (SolidBrush b = new SolidBrush(Accent))
                    g.FillRectangle(b, new Rectangle(bx, H - S(3), bw, S(3)));
            }

            if (!dwmRounded)
            {
                using (GraphicsPath p = RoundRect(new Rectangle(0, 0, W - 1, H - 1), S(8)))
                using (Pen pen = new Pen(BorderCol))
                    g.DrawPath(pen, p);
            }
        }

        static Point Center(Rectangle r) { return new Point(r.X + r.Width / 2, r.Y + r.Height / 2); }

        static GraphicsPath RoundRect(Rectangle r, int radius)
        {
            GraphicsPath p = new GraphicsPath();
            int d = radius * 2;
            if (d <= 0) { p.AddRectangle(r); return p; }
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        // ------------------------------------------------------------------ mouse
        int HitTest(Point pt)
        {
            if (minRect.Contains(pt)) return 0;
            if (closeRect.Contains(pt)) return 1;
            if (phase == Phase.Failed)
                for (int i = 0; i < linkRects.Count; i++)
                    if (linkRects[i].Contains(pt)) return 10 + i;
            return -1;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            int h = HitTest(e.Location);
            if (h != hot)
            {
                hot = h;
                Cursor = h >= 10 ? Cursors.Hand : Cursors.Default;
                Invalidate();
            }
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            if (hot != -1) { hot = -1; Cursor = Cursors.Default; Invalidate(); }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button == MouseButtons.Left && HitTest(e.Location) < 0)
            {
                // Drag the window from anywhere
                ReleaseCapture();
                SendMessage(Handle, 0xA1, (IntPtr)2, IntPtr.Zero); // WM_NCLBUTTONDOWN, HTCAPTION
            }
        }

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            if (e.Button != MouseButtons.Left) return;
            switch (HitTest(e.Location))
            {
                case 0:
                    WindowState = FormWindowState.Minimized;
                    break;
                case 1:
                    Close();
                    break;
                case 10:
                    OpenDetails();
                    break;
                case 11:
                    errorText = "";
                    hot = -1;
                    Cursor = Cursors.Default;
                    phase = Phase.Setup;
                    Invalidate();
                    StartWorker(true);
                    break;
                case 12:
                    OpenSetupWindow();
                    break;
            }
        }

        void OpenDetails()
        {
            string f = detailsFile.Length > 0 && File.Exists(detailsFile) ? detailsFile : logPath;
            if (!File.Exists(f)) return;
            try { Process.Start("notepad.exe", "\"" + f + "\""); } catch { }
        }

        void OpenSetupWindow()
        {
            // The old way: run.bat in a console window. It repairs what it can and starts the app.
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(Path.Combine(appDir, "run.bat"), JoinArgs(fileArgs).TrimStart());
                psi.UseShellExecute = true;
                psi.WorkingDirectory = appDir;
                Process.Start(psi);
                finished = true;
                Close();
            }
            catch (Exception ex)
            {
                errorText = "Could not open run.bat: " + ex.Message;
                Invalidate();
            }
        }

        // ------------------------------------------------------------------ the work (background thread)
        void StartWorker(bool forceSetup)
        {
            Thread t = new Thread(delegate() { Work(forceSetup); });
            t.IsBackground = true;
            t.Start();
        }

        void Work(bool forceSetup)
        {
            try
            {
                if (!forceSetup)
                {
                    phase = Phase.Checking;
                    if (IsReady()) { Launch(); return; }
                    if (cancelled) return;
                }
                RunSetup();
            }
            catch (Exception ex)
            {
                Fail("Paint Studio couldn't start: " + ex.Message, "");
            }
        }

        ProcessStartInfo NewPsi(string file, string args)
        {
            ProcessStartInfo psi = new ProcessStartInfo(file, args);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WorkingDirectory = appDir;
            psi.EnvironmentVariables["PYTHONPATH"] = srcDir; // always this folder's app code
            psi.EnvironmentVariables.Remove("PAINT_STUDIO_SPLASH");
            psi.EnvironmentVariables.Remove("PAINT_STUDIO_SETUP_ONLY");
            return psi;
        }

        // Same check "Paint Studio.vbs" used to do: the packages are there and paint_studio comes from this folder
        bool IsReady()
        {
            if (!File.Exists(py) || !File.Exists(pyw)) return false;
            string check = "import webview, paint_studio, os, sys; sys.exit(0 if os.path.normcase(os.path.abspath(paint_studio.__file__))" +
                           ".startswith(os.path.normcase(r'" + srcDir + "')) else 1)";
            using (Process p = Process.Start(NewPsi(py, "-c \"" + check + "\"")))
            {
                Track(p);
                bool done = p.WaitForExit(60000);
                Track(null);
                if (!done) { KillTree(p); return false; }
                return p.ExitCode == 0;
            }
        }

        void Launch()
        {
            if (cancelled) return;
            phase = Phase.Launching;
            Ui(delegate
            {
                status = "Starting Paint Studio...";
                detail = "";
                showProgress = false;
                if (WindowState != FormWindowState.Minimized) TopMost = true; // stay over the app window until it has loaded
                Invalidate();
            });

            TryDelete(signalPath);
            ProcessStartInfo psi = NewPsi(pyw, "-m paint_studio" + JoinArgs(fileArgs));
            psi.EnvironmentVariables["PAINT_STUDIO_SPLASH"] = signalPath;
            Process p = Process.Start(psi);
            Track(p);

            DateTime start = DateTime.UtcNow;
            DateTime? exitedAt = null, shownAt = null;
            while (!cancelled)
            {
                string state = ReadSignal();
                if (state != null)
                {
                    Done(state != "error");
                    return;
                }
                if (exitedAt == null)
                {
                    if (p.HasExited) exitedAt = DateTime.UtcNow;
                }
                else if ((DateTime.UtcNow - exitedAt.Value).TotalMilliseconds > 500)
                {
                    int code = 0;
                    try { code = p.ExitCode; } catch { }
                    if (code == 0) { Done(false); return; }
                    Log("Paint Studio stopped while starting (exit code " + code + ").");
                    Fail("Paint Studio stopped while starting (error " + code + ").", Path.Combine(dataDir, "error.log"));
                    return;
                }
                // Fallback for an app that doesn't send the signal: close a moment after its window shows
                if (shownAt == null)
                {
                    if (AppWindowVisible(p)) shownAt = DateTime.UtcNow;
                }
                else if ((DateTime.UtcNow - shownAt.Value).TotalSeconds > 6)
                {
                    Done(true);
                    return;
                }
                if ((DateTime.UtcNow - start).TotalSeconds > 120) { Done(true); return; }
                Thread.Sleep(80);
            }
        }

        static bool AppWindowVisible(Process p)
        {
            try
            {
                IntPtr h = FindWindowW(null, "Paint Studio");
                if (h == IntPtr.Zero || !IsWindowVisible(h)) return false;
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                return pid == (uint)p.Id;
            }
            catch { return false; }
        }

        string ReadSignal()
        {
            try
            {
                if (!File.Exists(signalPath)) return null;
                string s = File.ReadAllText(signalPath).Trim();
                TryDelete(signalPath);
                return s.Length > 0 ? s : "ready";
            }
            catch { return null; } // still being written, try again
        }

        void RunSetup()
        {
            if (cancelled) return;
            phase = Phase.Setup;
            lastError = null;
            Ui(delegate
            {
                status = "Getting Paint Studio ready...";
                detail = "";
                errorText = "";
                showProgress = true;
                TopMost = false; // this can take a while: don't sit on top of everything
                Invalidate();
            });

            string bat = Path.Combine(appDir, "run.bat");
            if (!File.Exists(bat)) { Fail("run.bat is missing from the Paint Studio folder.", ""); return; }

            OpenLog();
            Log("Paint Studio setup  " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  (" + appDir + ")");

            ProcessStartInfo psi = NewPsi(Path.Combine(Environment.SystemDirectory, "cmd.exe"), "/d /c \"\"" + bat + "\"\"");
            psi.EnvironmentVariables["PAINT_STUDIO_SETUP_ONLY"] = "1"; // run.bat sets up but doesn't start the app
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.RedirectStandardInput = true; // closed right away, so a "pause" in run.bat never waits
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;

            int code;
            using (Process p = new Process())
            {
                p.StartInfo = psi;
                p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) OnSetupLine(e.Data); };
                p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) OnSetupLine(e.Data); };
                p.Start();
                Track(p);
                try { p.StandardInput.Close(); } catch { }
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                while (!p.HasExited)
                {
                    if (cancelled) return;
                    Thread.Sleep(100);
                }
                Thread.Sleep(300); // let the last lines arrive
                code = p.ExitCode;
                Track(null);
            }
            Log("run.bat finished with exit code " + code);
            CloseLog();

            if (cancelled) return;
            if (code == 0 && File.Exists(pyw)) { Launch(); return; }
            Fail(lastError ?? ("Setting up Paint Studio failed (error " + code + ")."), logPath);
        }

        void OnSetupLine(string raw)
        {
            string line = AnsiCodes.Replace(raw, "").Trim();
            Log(line);
            if (line.Length == 0 || line.StartsWith("=") || line.StartsWith("Press any key") ||
                line.IndexOf("(Desktop Application)", StringComparison.OrdinalIgnoreCase) >= 0)
                return;

            string s = null, d = null;
            if (line.StartsWith("[1/3]"))
                s = line.IndexOf("not found", StringComparison.OrdinalIgnoreCase) >= 0
                    ? "Downloading the package engine (needs internet)..."
                    : "Checking Paint Studio's files...";
            else if (line.StartsWith("[!]"))
                s = line.IndexOf("moved", StringComparison.OrdinalIgnoreCase) >= 0
                    ? "The folder was moved - rebuilding Paint Studio's environment..."
                    : "Repairing Paint Studio's packages...";
            else if (line.StartsWith("[2/3] Setting up"))
                s = "Setting up Paint Studio (first start only, needs internet)...";
            else if (line.StartsWith("[2/3]") || line.StartsWith("Environment ready"))
                s = "Almost ready...";
            else if (line.StartsWith("[3/3]"))
                s = "Starting Paint Studio...";
            else if (line.StartsWith("ERROR:"))
            {
                lastError = line.Substring(6).Trim();
                return;
            }
            else
                d = line.StartsWith("+ ") ? "Installed " + line.Substring(2) : line;

            Ui(delegate
            {
                if (s != null) { status = s; detail = ""; }
                if (d != null) detail = d;
                Invalidate();
            });
        }

        void Fail(string message, string details)
        {
            if (cancelled) return;
            phase = Phase.Failed;
            Ui(delegate
            {
                errorText = message;
                detailsFile = details ?? "";
                status = "";
                detail = "";
                showProgress = false;
                TopMost = false;
                if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                Activate();
                Invalidate();
            });
        }

        void Done(bool fade)
        {
            Ui(delegate
            {
                finished = true;
                if (fade && WindowState != FormWindowState.Minimized) fadingOut = true;
                else Close();
            });
        }

        void Ui(MethodInvoker a)
        {
            try
            {
                if (!IsDisposed && IsHandleCreated) BeginInvoke(a);
            }
            catch { }
        }

        // ------------------------------------------------------------------ child process
        void Track(Process p)
        {
            lock (childLock) child = p;
        }

        void KillChild()
        {
            Process p;
            lock (childLock) p = child;
            if (p != null) KillTree(p);
        }

        static void KillTree(Process p)
        {
            try
            {
                if (p.HasExited) return;
                ProcessStartInfo psi = new ProcessStartInfo("taskkill.exe", "/T /F /PID " + p.Id);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process k = Process.Start(psi)) k.WaitForExit(4000);
            }
            catch { }
        }

        // ------------------------------------------------------------------ log
        void OpenLog()
        {
            lock (logLock)
            {
                try { log = new StreamWriter(logPath, false, new UTF8Encoding(false)); log.AutoFlush = true; }
                catch { log = null; }
            }
        }

        void Log(string line)
        {
            lock (logLock)
            {
                if (log == null) return;
                try { log.WriteLine(line); } catch { }
            }
        }

        void CloseLog()
        {
            lock (logLock)
            {
                if (log != null) { try { log.Dispose(); } catch { } log = null; }
            }
        }

        // ------------------------------------------------------------------ helpers
        static string JoinArgs(string[] args)
        {
            StringBuilder sb = new StringBuilder();
            foreach (string a in args) sb.Append(" \"").Append(a.Replace("\"", "")).Append('"');
            return sb.ToString();
        }

        static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        static Image LoadImage(string path)
        {
            if (!File.Exists(path)) return null;
            using (FileStream fs = File.OpenRead(path))
            using (Image img = Image.FromStream(fs))
                return new Bitmap(img); // copy, so the file isn't kept locked
        }

        static Font MakeFont(string[] names, float size, FontStyle style)
        {
            foreach (string n in names)
            {
                try
                {
                    Font f = new Font(n, size, style, GraphicsUnit.Point);
                    if (string.Equals(f.Name, n, StringComparison.OrdinalIgnoreCase)) return f;
                    f.Dispose();
                }
                catch { }
            }
            return new Font(FontFamily.GenericSansSerif, size, style, GraphicsUnit.Point);
        }
    }
}
