using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace ZhiliaoWinHelper
{
    internal sealed class WindowInfo
    {
        public IntPtr Hwnd;
        public int Pid;
        public string App;
        public string Title;
        public bool IsForeground;
    }

    internal static class Apps
    {
        private static readonly int OwnPid = Process.GetCurrentProcess().Id;

        // ---------------------------------------------------------------------
        // Process / app naming
        // ---------------------------------------------------------------------

        private static string StripExe(string name)
        {
            if (name == null) return string.Empty;
            string text = name.Trim();
            if (text.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                text = text.Substring(0, text.Length - 4);
            }
            return text;
        }

        /// <summary>
        /// Friendly label for a process: FileDescription when readable, otherwise the process
        /// name. Both are returned without a trailing ".exe".
        /// </summary>
        public static string AppLabel(int pid)
        {
            if (pid <= 0) return string.Empty;
            try
            {
                Process process = Process.GetProcessById(pid);
                string description = string.Empty;
                try
                {
                    string file = process.MainModule.FileName;
                    if (!string.IsNullOrEmpty(file))
                    {
                        FileVersionInfo version = FileVersionInfo.GetVersionInfo(file);
                        description = (version.FileDescription ?? string.Empty).Trim();
                    }
                }
                catch (Exception)
                {
                    description = string.Empty;
                }
                if (description.Length > 0) return StripExe(description);
                return StripExe(process.ProcessName ?? string.Empty);
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }

        /// <summary>
        /// Normalize an app name for matching: trim quotes, drop a directory part, drop ".exe".
        /// </summary>
        public static string NormalizeAppName(string name)
        {
            if (name == null) return string.Empty;
            string text = name.Trim().Trim('"').Trim();
            int slash = text.LastIndexOfAny(new char[] { '\\', '/' });
            if (slash >= 0 && slash + 1 < text.Length)
            {
                text = text.Substring(slash + 1);
            }
            return StripExe(text);
        }

        private static bool MatchesAppName(int pid, string target)
        {
            string wanted = NormalizeAppName(target);
            if (wanted.Length == 0) return false;
            try
            {
                Process process = Process.GetProcessById(pid);
                if (string.Equals(NormalizeAppName(process.ProcessName), wanted, StringComparison.OrdinalIgnoreCase)) return true;

                string file = string.Empty;
                try
                {
                    file = process.MainModule.FileName;
                }
                catch (Exception)
                {
                    file = string.Empty;
                }
                if (!string.IsNullOrEmpty(file))
                {
                    if (string.Equals(NormalizeAppName(Path.GetFileName(file)), wanted, StringComparison.OrdinalIgnoreCase)) return true;
                    try
                    {
                        FileVersionInfo version = FileVersionInfo.GetVersionInfo(file);
                        if (string.Equals(NormalizeAppName(version.FileDescription), wanted, StringComparison.OrdinalIgnoreCase)) return true;
                        if (string.Equals(NormalizeAppName(version.OriginalFilename), wanted, StringComparison.OrdinalIgnoreCase)) return true;
                    }
                    catch (Exception)
                    {
                    }
                }
            }
            catch (Exception)
            {
                return false;
            }
            return false;
        }

        // ---------------------------------------------------------------------
        // Window enumeration / metadata
        // ---------------------------------------------------------------------

        public static string GetTitle(IntPtr hwnd)
        {
            try
            {
                int length = Native.GetWindowTextLength(hwnd);
                int capacity = length > 0 ? length + 1 : 2048;
                if (capacity < 2048) capacity = 2048;
                if (capacity > 65536) capacity = 65536;
                StringBuilder builder = new StringBuilder(capacity);
                int copied = Native.GetWindowText(hwnd, builder, builder.Capacity);
                if (copied <= 0) return string.Empty;
                if (copied > builder.Length) copied = builder.Length;
                return builder.ToString(0, copied);
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }

        private static bool IsCloaked(IntPtr hwnd)
        {
            try
            {
                int cloaked;
                int result = Native.DwmGetWindowAttribute(hwnd, Native.DWMWA_CLOAKED, out cloaked, 4);
                if (result == 0) return cloaked != 0;
            }
            catch (Exception)
            {
            }
            return false;
        }

        private static WindowInfo BuildInfo(IntPtr hwnd)
        {
            WindowInfo info = new WindowInfo();
            info.Hwnd = hwnd;
            uint processId;
            Native.GetWindowThreadProcessId(hwnd, out processId);
            info.Pid = unchecked((int)processId);
            info.Title = GetTitle(hwnd);
            info.App = AppLabel(info.Pid);
            return info;
        }

        public static WindowInfo Info(IntPtr hwnd)
        {
            return BuildInfo(hwnd);
        }

        public static WindowInfo Foreground()
        {
            IntPtr hwnd = Native.GetForegroundWindow();
            if (hwnd == IntPtr.Zero) return null;
            WindowInfo info = BuildInfo(hwnd);
            info.IsForeground = true;
            return info;
        }

        /// <summary>
        /// Visible, non-cloaked top-level windows in Z order, excluding the helper itself.
        /// </summary>
        public static List<WindowInfo> ListVisibleWindows(bool titledOnly)
        {
            List<IntPtr> handles = new List<IntPtr>();
            Native.EnumWindowsProc callback = delegate(IntPtr hwnd, IntPtr lParam)
            {
                try
                {
                    if (hwnd == IntPtr.Zero) return true;
                    if (!Native.IsWindowVisible(hwnd)) return true;
                    if (IsCloaked(hwnd)) return true;
                    uint processId;
                    Native.GetWindowThreadProcessId(hwnd, out processId);
                    if (unchecked((int)processId) == OwnPid) return true;
                    if (titledOnly && GetTitle(hwnd).Length == 0) return true;
                    handles.Add(hwnd);
                }
                catch (Exception)
                {
                }
                return true;
            };
            Native.EnumWindows(callback, IntPtr.Zero);

            List<WindowInfo> result = new List<WindowInfo>();
            IntPtr foreground = Native.GetForegroundWindow();
            for (int i = 0; i < handles.Count; i++)
            {
                WindowInfo info = BuildInfo(handles[i]);
                info.IsForeground = handles[i] == foreground;
                result.Add(info);
            }
            return result;
        }

        public static Dictionary<string, object> WindowToJson(WindowInfo info, bool includeForeground)
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["hwnd"] = info.Hwnd.ToInt64();
            result["pid"] = info.Pid;
            result["app"] = info.App;
            result["title"] = info.Title;
            if (includeForeground) result["foreground"] = info.IsForeground;
            return result;
        }

        // ---------------------------------------------------------------------
        // foreground / windows commands
        // ---------------------------------------------------------------------

        public static Dictionary<string, object> ForegroundCommand()
        {
            WindowInfo info = Foreground();
            if (info == null)
            {
                throw new HelperException("FOREGROUND_DENIED", "No foreground window is available.");
            }
            return WindowToJson(info, false);
        }

        public static Dictionary<string, object> WindowsCommand()
        {
            List<WindowInfo> windows = ListVisibleWindows(true);
            List<object> items = new List<object>();
            for (int i = 0; i < windows.Count; i++)
            {
                items.Add(WindowToJson(windows[i], true));
            }
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["windows"] = items;
            return result;
        }

        // ---------------------------------------------------------------------
        // activation
        // ---------------------------------------------------------------------

        private static int WindowScore(WindowInfo info)
        {
            int score = string.IsNullOrEmpty(info.Title) ? 4 : 0;
            try
            {
                if (Native.GetWindow(info.Hwnd, Native.GW_OWNER) != IntPtr.Zero) score += 2;
            }
            catch (Exception)
            {
            }
            return score;
        }

        private static WindowInfo FindWindowForPid(int pid)
        {
            List<WindowInfo> windows = ListVisibleWindows(false);
            WindowInfo best = null;
            int bestScore = int.MaxValue;
            for (int i = 0; i < windows.Count; i++)
            {
                WindowInfo info = windows[i];
                if (info.Pid != pid) continue;
                int score = WindowScore(info);
                if (score < bestScore)
                {
                    best = info;
                    bestScore = score;
                }
            }
            return best;
        }

        private static WindowInfo FindWindowForApp(string app)
        {
            List<WindowInfo> windows = ListVisibleWindows(false);
            WindowInfo best = null;
            int bestScore = int.MaxValue;

            for (int i = 0; i < windows.Count; i++)
            {
                WindowInfo info = windows[i];
                if (!MatchesAppName(info.Pid, app)) continue;
                int score = WindowScore(info);
                if (score < bestScore)
                {
                    best = info;
                    bestScore = score;
                }
            }
            if (best != null) return best;

            string needle = app.Trim();
            if (needle.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                needle = needle.Substring(0, needle.Length - 4);
            }
            if (needle.Length == 0) return null;

            // Last resort: a window whose title contains the app string.
            for (int i = 0; i < windows.Count; i++)
            {
                WindowInfo info = windows[i];
                if (string.IsNullOrEmpty(info.Title)) continue;
                if (info.Title.IndexOf(needle, StringComparison.OrdinalIgnoreCase) < 0) continue;
                int score = WindowScore(info);
                if (score < bestScore)
                {
                    best = info;
                    bestScore = score;
                }
            }
            return best;
        }

        private static bool WaitForForeground(IntPtr hwnd, int timeoutMs)
        {
            Stopwatch stopwatch = Stopwatch.StartNew();
            while (true)
            {
                if (!Native.IsWindow(hwnd)) return false;
                if (Native.GetForegroundWindow() == hwnd) return true;
                if (stopwatch.ElapsedMilliseconds >= timeoutMs) return false;
                Thread.Sleep(25);
            }
        }

        /// <summary>
        /// Classic foreground-lock workaround: attach to the input queues of the current
        /// foreground thread and the target thread, bring the window to the top, then call
        /// SetForegroundWindow and SetFocus. Success is never assumed; callers verify with
        /// GetForegroundWindow.
        /// </summary>
        private static void ForceForeground(IntPtr hwnd)
        {
            uint currentThread = Native.GetCurrentThreadId();
            uint foregroundThread = 0;
            IntPtr foreground = Native.GetForegroundWindow();
            if (foreground != IntPtr.Zero)
            {
                uint foregroundPid;
                foregroundThread = Native.GetWindowThreadProcessId(foreground, out foregroundPid);
            }
            uint targetPid;
            uint targetThread = Native.GetWindowThreadProcessId(hwnd, out targetPid);

            bool attachedForeground = false;
            bool attachedTarget = false;
            try
            {
                if (foregroundThread != 0 && foregroundThread != currentThread)
                {
                    attachedForeground = Native.AttachThreadInput(currentThread, foregroundThread, true);
                }
                if (targetThread != 0 && targetThread != currentThread && targetThread != foregroundThread)
                {
                    attachedTarget = Native.AttachThreadInput(currentThread, targetThread, true);
                }
                Native.BringWindowToTop(hwnd);
                Native.SetForegroundWindow(hwnd);
                Native.SetFocus(hwnd);
            }
            catch (Exception)
            {
            }
            finally
            {
                if (attachedTarget) Native.AttachThreadInput(currentThread, targetThread, false);
                if (attachedForeground) Native.AttachThreadInput(currentThread, foregroundThread, false);
            }
        }

        /// <summary>
        /// Restore/show the window and try to make it foreground. Verification is done with
        /// GetForegroundWindow; a failed final check returns false and the caller reports
        /// FOREGROUND_DENIED. Uses the documented Alt-key trick as a second attempt.
        /// </summary>
        public static bool ActivateWindow(IntPtr hwnd)
        {
            if (!Native.IsWindow(hwnd)) return false;
            try
            {
                if (Native.IsIconic(hwnd)) Native.ShowWindow(hwnd, Native.SW_RESTORE);
                else Native.ShowWindow(hwnd, Native.SW_SHOW);
            }
            catch (Exception)
            {
            }
            if (!Native.IsWindow(hwnd)) return false;
            if (Native.GetForegroundWindow() == hwnd) return true;

            ForceForeground(hwnd);
            if (WaitForForeground(hwnd, 250)) return true;

            // The system allows SetForegroundWindow after the user pressed ALT. Sending an
            // ALT down/up taps the foreground-lock heuristic. If this is blocked (e.g. the
            // foreground window is elevated and we are not), SendInput simply reports failure.
            bool altDown = Input.SendAltDown();
            try
            {
                if (altDown)
                {
                    ForceForeground(hwnd);
                    if (WaitForForeground(hwnd, 750)) return true;
                }
            }
            finally
            {
                if (altDown) Input.SendAltUp();
            }

            if (!altDown)
            {
                ForceForeground(hwnd);
                if (WaitForForeground(hwnd, 300)) return true;
            }
            return Native.GetForegroundWindow() == hwnd;
        }

        public static Dictionary<string, object> ActivateCommand(Dictionary<string, object> args)
        {
            long? hwndValue = JsonArgs.GetLongOption(args, "hwnd");
            int? pidValue = JsonArgs.GetIntOption(args, "pid");
            string appValue = JsonArgs.GetOptionalString(args, "app");

            WindowInfo target = null;

            if (hwndValue.HasValue)
            {
                if (hwndValue.Value <= 0)
                {
                    throw new HelperException("BAD_REQUEST", "Argument 'hwnd' must be a positive integer.");
                }
                IntPtr hwnd;
                try
                {
                    hwnd = new IntPtr(hwndValue.Value);
                }
                catch (Exception)
                {
                    throw new HelperException("BAD_REQUEST", "Argument 'hwnd' is out of range.");
                }
                if (!Native.IsWindow(hwnd))
                {
                    throw new HelperException("WINDOW_GONE", "The specified window no longer exists.");
                }
                IntPtr root = Native.GetAncestor(hwnd, Native.GA_ROOT);
                if (root != IntPtr.Zero) hwnd = root;
                if (!Native.IsWindow(hwnd))
                {
                    throw new HelperException("WINDOW_GONE", "The specified window no longer exists.");
                }
                target = BuildInfo(hwnd);
            }
            else if (pidValue.HasValue)
            {
                if (pidValue.Value <= 0)
                {
                    throw new HelperException("BAD_REQUEST", "Argument 'pid' must be a positive integer.");
                }
                target = FindWindowForPid(pidValue.Value);
                if (target == null)
                {
                    throw new HelperException("APP_NOT_FOUND", "No visible window was found for pid " + pidValue.Value.ToString() + ".");
                }
            }
            else if (appValue != null && appValue.Trim().Length > 0)
            {
                target = FindWindowForApp(appValue);
                if (target == null)
                {
                    throw new HelperException("APP_NOT_FOUND", "No visible window was found for app '" + appValue.Trim() + "'.");
                }
            }
            else
            {
                throw new HelperException("BAD_REQUEST", "app.activate requires one of 'hwnd', 'pid' or 'app'.");
            }

            IntPtr handle = target.Hwnd;
            if (!Native.IsWindow(handle))
            {
                throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
            }
            bool activated = ActivateWindow(handle);
            if (!Native.IsWindow(handle))
            {
                throw new HelperException("WINDOW_GONE", "The target window closed while it was being activated.");
            }
            if (!activated)
            {
                throw new HelperException("FOREGROUND_DENIED", "Could not bring the target window to the foreground; the Windows foreground lock denied the switch.");
            }
            WindowInfo finalInfo = BuildInfo(handle);
            return WindowToJson(finalInfo, false);
        }

        // ---------------------------------------------------------------------
        // app.launch
        // ---------------------------------------------------------------------

        private static string CleanTarget(string target)
        {
            string text = target.Trim();
            if (text.Length >= 2 && text[0] == '"' && text[text.Length - 1] == '"')
            {
                text = text.Substring(1, text.Length - 2).Trim();
            }
            return text;
        }

        private static string ShortcutName(string target)
        {
            string text = target.Trim();
            int slash = text.LastIndexOfAny(new char[] { '\\', '/' });
            if (slash >= 0 && slash + 1 < text.Length)
            {
                text = text.Substring(slash + 1);
            }
            if (text.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase))
            {
                text = text.Substring(0, text.Length - 4);
            }
            else if (text.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                text = text.Substring(0, text.Length - 4);
            }
            return text.Trim();
        }

        /// <summary>
        /// Depth-first search of Start Menu Programs for a .lnk whose base name matches,
        /// ignoring case. Access errors and reparse points are skipped.
        /// </summary>
        private static string SearchShortcut(string root, string wanted)
        {
            if (!Directory.Exists(root)) return null;
            Stack<string> pending = new Stack<string>();
            HashSet<string> visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            pending.Push(root);
            int directories = 0;
            while (pending.Count > 0)
            {
                string directory = pending.Pop();
                if (!visited.Add(directory)) continue;
                directories++;
                if (directories > 4000) break;

                string[] files = null;
                try
                {
                    files = Directory.GetFiles(directory, "*.lnk");
                }
                catch (Exception)
                {
                    files = null;
                }
                if (files != null)
                {
                    for (int i = 0; i < files.Length; i++)
                    {
                        string name;
                        try
                        {
                            name = Path.GetFileNameWithoutExtension(files[i]);
                        }
                        catch (Exception)
                        {
                            continue;
                        }
                        if (string.Equals(name, wanted, StringComparison.OrdinalIgnoreCase)) return files[i];
                    }
                }

                string[] children = null;
                try
                {
                    children = Directory.GetDirectories(directory);
                }
                catch (Exception)
                {
                    children = null;
                }
                if (children == null) continue;
                for (int i = 0; i < children.Length; i++)
                {
                    try
                    {
                        FileAttributes attributes = File.GetAttributes(children[i]);
                        if ((attributes & FileAttributes.ReparsePoint) != 0) continue;
                    }
                    catch (Exception)
                    {
                        continue;
                    }
                    pending.Push(children[i]);
                }
            }
            return null;
        }

        private static string FindStartMenuShortcut(string target)
        {
            string wanted = ShortcutName(target);
            if (wanted.Length == 0) return null;

            List<string> roots = new List<string>();
            try
            {
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                if (!string.IsNullOrEmpty(programs)) roots.Add(programs);
            }
            catch (Exception)
            {
            }
            try
            {
                string common = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
                if (!string.IsNullOrEmpty(common)) roots.Add(common);
            }
            catch (Exception)
            {
            }
            try
            {
                string appData = Environment.GetEnvironmentVariable("APPDATA");
                if (!string.IsNullOrEmpty(appData)) roots.Add(Path.Combine(appData, "Microsoft\\Windows\\Start Menu\\Programs"));
            }
            catch (Exception)
            {
            }
            try
            {
                string programData = Environment.GetEnvironmentVariable("ProgramData");
                if (!string.IsNullOrEmpty(programData)) roots.Add(Path.Combine(programData, "Microsoft\\Windows\\Start Menu\\Programs"));
            }
            catch (Exception)
            {
            }

            HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < roots.Count; i++)
            {
                if (!seen.Add(roots[i])) continue;
                string found = SearchShortcut(roots[i], wanted);
                if (found != null) return found;
            }
            return null;
        }

        private static string TryAppPath(RegistryHive hive, RegistryView view, string name)
        {
            try
            {
                using (RegistryKey baseKey = RegistryKey.OpenBaseKey(hive, view))
                {
                    if (baseKey == null) return null;
                    using (RegistryKey key = baseKey.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + name))
                    {
                        if (key == null) return null;
                        object raw = key.GetValue(string.Empty);
                        string value = raw as string;
                        if (string.IsNullOrEmpty(value)) return null;
                        value = Environment.ExpandEnvironmentVariables(value).Trim();
                        if (value.Length >= 2 && value[0] == '"' && value[value.Length - 1] == '"')
                        {
                            value = value.Substring(1, value.Length - 2);
                        }
                        if (value.Length > 0 && File.Exists(value)) return value;
                        return null;
                    }
                }
            }
            catch (Exception)
            {
                return null;
            }
        }

        private static string FindAppPath(string target)
        {
            string name = target.Trim();
            int slash = name.LastIndexOfAny(new char[] { '\\', '/' });
            if (slash >= 0 && slash + 1 < name.Length)
            {
                name = name.Substring(slash + 1);
            }
            if (name.Length == 0) return null;

            List<string> candidates = new List<string>();
            candidates.Add(name);
            if (!name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) candidates.Add(name + ".exe");

            for (int i = 0; i < candidates.Count; i++)
            {
                string found = TryAppPath(RegistryHive.CurrentUser, RegistryView.Default, candidates[i]);
                if (found != null) return found;
                found = TryAppPath(RegistryHive.LocalMachine, RegistryView.Registry64, candidates[i]);
                if (found != null) return found;
                found = TryAppPath(RegistryHive.LocalMachine, RegistryView.Registry32, candidates[i]);
                if (found != null) return found;
            }
            return null;
        }

        private static bool IsNotFoundWin32(int code)
        {
            // ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_DIRECTORY, ERROR_NO_ASSOCIATION
            return code == 2 || code == 3 || code == 267 || code == 1155;
        }

        private static void LaunchShell(string fileName)
        {
            try
            {
                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = fileName;
                startInfo.UseShellExecute = true;
                Process.Start(startInfo);
            }
            catch (Win32Exception ex)
            {
                if (IsNotFoundWin32(ex.NativeErrorCode))
                {
                    throw new HelperException("NOT_FOUND", "No application or file was found for '" + fileName + "': " + ex.Message);
                }
                throw new HelperException("FAILED", "Could not launch '" + fileName + "': " + ex.Message);
            }
            catch (FileNotFoundException ex)
            {
                throw new HelperException("NOT_FOUND", "'" + fileName + "' was not found: " + ex.Message);
            }
            catch (DirectoryNotFoundException ex)
            {
                throw new HelperException("NOT_FOUND", "'" + fileName + "' was not found: " + ex.Message);
            }
            catch (Exception ex)
            {
                throw new HelperException("FAILED", "Could not launch '" + fileName + "': " + ex.Message);
            }
        }

        private static Dictionary<string, object> OkResult()
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            return result;
        }

        public static Dictionary<string, object> LaunchCommand(Dictionary<string, object> args)
        {
            string target = JsonArgs.GetOptionalString(args, "target");
            if (target == null)
            {
                throw new HelperException("BAD_REQUEST", "app.launch requires a string 'target'.");
            }
            target = CleanTarget(target);
            if (target.Length == 0)
            {
                throw new HelperException("BAD_REQUEST", "app.launch requires a non-empty 'target'.");
            }

            bool isHttp = target.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || target.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
            if (isHttp)
            {
                Uri uri;
                if (!Uri.TryCreate(target, UriKind.Absolute, out uri))
                {
                    throw new HelperException("BAD_REQUEST", "'target' is not a valid http/https URL.");
                }
                LaunchShell(target);
                return OkResult();
            }

            if (File.Exists(target) || Directory.Exists(target))
            {
                LaunchShell(target);
                return OkResult();
            }

            string shortcut = FindStartMenuShortcut(target);
            if (shortcut != null)
            {
                LaunchShell(shortcut);
                return OkResult();
            }

            string appPath = FindAppPath(target);
            if (appPath != null)
            {
                LaunchShell(appPath);
                return OkResult();
            }

            // ShellExecute resolves PATH and App Paths too; give it the final chance.
            LaunchShell(target);
            return OkResult();
        }
    }
}
