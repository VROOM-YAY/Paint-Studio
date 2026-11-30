' Paint Studio launcher: opens the app with no console window.
' The first time (or if the app's Python packages are missing) it shows the setup window instead.
Option Explicit
Dim WshShell, FSO, AppDir, SrcDir, AppDataDir, Marker, LnkPath, IcoPath
Dim PyExe, PywExe, SitePkgs, PthFile, Check, Ready
Dim ArgStr, ArgI

' A project double-clicked in Explorer comes in as the first argument: pass it on to the app
ArgStr = ""
For ArgI = 0 To WScript.Arguments.Count - 1
    ArgStr = ArgStr & " """ & WScript.Arguments(ArgI) & """"
Next

Set WshShell = CreateObject("WScript.Shell")
Set FSO = CreateObject("Scripting.FileSystemObject")
AppDir = FSO.GetParentFolderName(WScript.ScriptFullName)
SrcDir = AppDir & "\src"
WshShell.CurrentDirectory = AppDir

' Always load the app code from THIS folder (works even if .venv was made somewhere else)
WshShell.Environment("Process")("PYTHONPATH") = SrcDir

' Desktop shortcut (with the app icon). Created on the first start, and fixed if the folder moved.
AppDataDir = AppDir & "\.app_data"
Marker = AppDataDir & "\.shortcut_sent_to_desktop"
LnkPath = WshShell.SpecialFolders("Desktop") & "\Paint Studio.lnk"
IcoPath = AppDir & "\src\paint_studio\web\icon.ico"
On Error Resume Next
If Not FSO.FolderExists(AppDataDir) Then FSO.CreateFolder AppDataDir
If (Not FSO.FileExists(Marker)) Or FSO.FileExists(LnkPath) Then
    Dim Shortcut, WantTarget, WantArgs, OldScript, NeedSave
    ' The start-up window itself when it is built (Windows then shows Paint Studio's icon and
    ' "Open file location" opens this folder), else this script through wscript.
    WantTarget = AppDir & "\launcher\PaintStudioLauncher.exe"
    WantArgs = ""
    If Not FSO.FileExists(WantTarget) Then
        WantTarget = WshShell.ExpandEnvironmentStrings("%WINDIR%") & "\System32\wscript.exe"
        WantArgs = """" & WScript.ScriptFullName & """"
    End If
    Set Shortcut = WshShell.CreateShortcut(LnkPath)
    NeedSave = Not FSO.FileExists(LnkPath)
    If (Not NeedSave) And (LCase(Shortcut.TargetPath) <> LCase(WantTarget) Or LCase(Shortcut.Arguments) <> LCase(WantArgs)) Then
        ' Only take over a shortcut whose Paint Studio is gone (folder moved or deleted).
        ' One that opens another working copy (e.g. the installed app) is left alone.
        OldScript = Trim(Replace(Shortcut.Arguments, """", ""))
        If OldScript = "" Then OldScript = Shortcut.TargetPath
        NeedSave = Not FSO.FileExists(OldScript)
    End If
    If NeedSave Then
        Shortcut.TargetPath = WantTarget
        Shortcut.Arguments = WantArgs
        Shortcut.WorkingDirectory = AppDir
        If FSO.FileExists(IcoPath) Then Shortcut.IconLocation = IcoPath & ",0"
        Shortcut.Description = "Paint Studio"
        Shortcut.Save
    End If
    If Not FSO.FileExists(Marker) Then
        Dim F
        Set F = FSO.CreateTextFile(Marker, True)
        F.WriteLine "Desktop shortcut created."
        F.Close
    End If
End If
Err.Clear
On Error GoTo 0

PyExe = AppDir & "\.venv\Scripts\python.exe"
PywExe = AppDir & "\.venv\Scripts\pythonw.exe"
SitePkgs = AppDir & "\.venv\Lib\site-packages"
PthFile = SitePkgs & "\paint_studio.pth"

' Repair the editable-install link if .venv was built in another folder
If FSO.FolderExists(SitePkgs) Then
    On Error Resume Next
    Dim Cur, T
    Cur = ""
    If FSO.FileExists(PthFile) Then
        Set T = FSO.OpenTextFile(PthFile, 1)
        If Not T.AtEndOfStream Then Cur = Trim(Replace(Replace(T.ReadAll, vbCr, ""), vbLf, ""))
        T.Close
    End If
    If LCase(Cur) <> LCase(SrcDir) Then
        If FSO.FileExists(PthFile) Then FSO.DeleteFile PthFile, True
        Set T = FSO.CreateTextFile(PthFile, True)
        T.WriteLine SrcDir
        T.Close
    End If
    Err.Clear
    On Error GoTo 0
End If

' Start-up window (like PowerPoint's): launcher\Splash.cs, built once into launcher\PaintStudioLauncher.exe.
' It checks the Python environment, shows the first-start setup and closes when Paint Studio is on screen.
Dim SplashExe
SplashExe = PrepareSplash()
If SplashExe <> "" Then
    WshShell.Run """" & SplashExe & """" & ArgStr, 1, False
    WScript.Quit 0
End If

' No start-up window (it could not be built): start the old way
Ready = False
If FSO.FileExists(PyExe) And FSO.FileExists(PywExe) Then
    Check = """" & PyExe & """ -c ""import webview, paint_studio, os, sys; sys.exit(0 if os.path.normcase(os.path.abspath(paint_studio.__file__)).startswith(os.path.normcase(r'" & SrcDir & "')) else 1)"""
    Ready = (WshShell.Run(Check, 0, True) = 0)
End If

If Ready Then
    WshShell.Run """" & PywExe & """ -m paint_studio" & ArgStr, 0, False
Else
    WshShell.Run "cmd /c """"" & AppDir & "\run.bat""" & ArgStr & """", 1, False
End If

' Builds launcher\PaintStudioLauncher.exe from launcher\Splash.cs with the C# compiler that comes with
' Windows (.NET Framework 4), the first time and whenever Splash.cs changes. Returns "" if there is none.
Function PrepareSplash()
    Dim LDir, Src, Exe, Tmp, BuildLog, Csc, Fw, FwCsc, NeedBuild, Cmd
    PrepareSplash = ""
    On Error Resume Next
    LDir = AppDir & "\launcher"
    Src = LDir & "\Splash.cs"
    Exe = LDir & "\PaintStudioLauncher.exe"
    NeedBuild = False
    If FSO.FileExists(Src) Then
        If Not FSO.FileExists(Exe) Then
            NeedBuild = True
        ElseIf FSO.GetFile(Src).DateLastModified > FSO.GetFile(Exe).DateLastModified Then
            NeedBuild = True
        End If
    End If
    If NeedBuild Then
        Csc = ""
        For Each Fw In Array("Framework64", "Framework")
            FwCsc = WshShell.ExpandEnvironmentStrings("%WINDIR%") & "\Microsoft.NET\" & Fw & "\v4.0.30319\csc.exe"
            If Csc = "" And FSO.FileExists(FwCsc) Then Csc = FwCsc
        Next
        If Csc <> "" Then
            Tmp = LDir & "\PaintStudioLauncher.new.exe"
            BuildLog = AppDataDir & "\launcher_build.log"
            If FSO.FileExists(Tmp) Then FSO.DeleteFile Tmp, True
            Cmd = """" & Csc & """ /nologo /target:winexe /optimize+ /platform:anycpu /codepage:65001 /warn:0" & _
                  " ""/out:" & Tmp & """ /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll"
            If FSO.FileExists(IcoPath) Then Cmd = Cmd & " ""/win32icon:" & IcoPath & """"
            Cmd = Cmd & " """ & Src & """"
            ' Compiler messages go to .app_data\launcher_build.log
            WshShell.Run "cmd /c """ & Cmd & " > """ & BuildLog & """ 2>&1""", 0, True
            If FSO.FileExists(Tmp) Then
                If FSO.FileExists(Exe) Then FSO.DeleteFile Exe, True
                If Not FSO.FileExists(Exe) Then FSO.MoveFile Tmp, Exe
                If FSO.FileExists(Tmp) Then FSO.DeleteFile Tmp, True
            End If
        End If
    End If
    If FSO.FileExists(Exe) Then PrepareSplash = Exe
    Err.Clear
End Function
