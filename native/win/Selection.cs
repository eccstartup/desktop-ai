using System;
using System.Collections.Generic;
using System.Text;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace ZhiliaoWinHelper
{
    internal static class Selection
    {
        /// <summary>
        /// Read the selected text of the UIA focused element in the foreground window.
        /// Missing TextPattern / empty selection are not errors: text is then "". Only a failed
        /// UIA initialization surfaces UIA_UNAVAILABLE, and an elevated foreground process
        /// surfaces ELEVATED_TARGET when the helper itself is not elevated.
        /// </summary>
        public static Dictionary<string, object> ReadCommand()
        {
            IntPtr hwnd = Native.GetForegroundWindow();
            if (hwnd != IntPtr.Zero && !Native.IsWindow(hwnd)) hwnd = IntPtr.Zero;

            int pid = 0;
            if (hwnd != IntPtr.Zero)
            {
                uint processId;
                Native.GetWindowThreadProcessId(hwnd, out processId);
                pid = unchecked((int)processId);
            }

            if (pid > 0) Elevation.ThrowIfBlocked(pid);
            Uia.Require();

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["text"] = string.Empty;
            if (hwnd == IntPtr.Zero)
            {
                result["hwnd"] = 0;
                result["pid"] = 0;
                result["app"] = string.Empty;
                result["title"] = string.Empty;
                return result;
            }

            WindowInfo info = Apps.Info(hwnd);
            result["hwnd"] = hwnd.ToInt64();
            result["pid"] = info.Pid;
            result["app"] = info.App;
            result["title"] = info.Title;

            try
            {
                AutomationElement focused = AutomationElement.FocusedElement;
                if (focused == null) return result;

                object rawPattern;
                if (!focused.TryGetCurrentPattern(TextPattern.Pattern, out rawPattern)) return result;
                TextPattern textPattern = rawPattern as TextPattern;
                if (textPattern == null) return result;

                TextPatternRange[] ranges = textPattern.GetSelection();
                if (ranges == null || ranges.Length == 0) return result;

                StringBuilder builder = new StringBuilder();
                for (int i = 0; i < ranges.Length; i++)
                {
                    TextPatternRange range = ranges[i];
                    if (range == null) continue;
                    string part = null;
                    try
                    {
                        part = range.GetText(-1);
                    }
                    catch (Exception)
                    {
                        part = null;
                    }
                    if (string.IsNullOrEmpty(part)) continue;
                    if (builder.Length > 0) builder.Append('\n');
                    builder.Append(part);
                }
                result["text"] = builder.ToString();
            }
            catch (Exception ex)
            {
                // Patterns commonly throw for controls that do not implement them; selection
                // reading is best-effort and the caller has a Ctrl+C fallback.
                Log.Write("selection.read could not read the focused element: " + ex.GetType().Name + ": " + ex.Message);
            }
            return result;
        }
    }
}
