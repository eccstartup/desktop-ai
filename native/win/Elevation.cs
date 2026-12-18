using System;
using System.Runtime.InteropServices;
using System.Security.Principal;

namespace ZhiliaoWinHelper
{
    /// <summary>
    /// Token-elevation checks. The helper is normally launched asInvoker (medium integrity);
    /// UIPI then silently drops SendInput events aimed at elevated windows and UIA can be
    /// unreliable, so callers get a structured ELEVATED_TARGET error instead of a no-op.
    /// </summary>
    internal static class Elevation
    {
        private static bool _selfChecked;
        private static bool _selfElevated;

        public static bool SelfElevated
        {
            get
            {
                if (!_selfChecked)
                {
                    _selfChecked = true;
                    _selfElevated = DetectSelf();
                }
                return _selfElevated;
            }
        }

        private static bool DetectSelf()
        {
            try
            {
                IntPtr token;
                if (Native.OpenProcessToken(Native.GetCurrentProcess(), Native.TOKEN_QUERY, out token))
                {
                    try
                    {
                        Native.TOKEN_ELEVATION info;
                        uint returned;
                        if (Native.GetTokenInformation(token, Native.TokenElevation, out info, (uint)Marshal.SizeOf(typeof(Native.TOKEN_ELEVATION)), out returned))
                        {
                            return info.TokenIsElevated != 0;
                        }
                    }
                    finally
                    {
                        Native.CloseHandle(token);
                    }
                }
            }
            catch (Exception)
            {
            }

            // Fallback for the (unlikely) case where the token API fails.
            try
            {
                WindowsIdentity identity = WindowsIdentity.GetCurrent();
                if (identity != null)
                {
                    WindowsPrincipal principal = new WindowsPrincipal(identity);
                    return principal.IsInRole(WindowsBuiltInRole.Administrator);
                }
            }
            catch (Exception)
            {
            }
            return false;
        }

        /// <summary>
        /// Best-effort elevation detection for another process. If the process cannot be opened
        /// or its token cannot be read because of access denied, it is treated as elevated; a
        /// medium-integrity helper could not drive it anyway because of UIPI.
        /// </summary>
        public static bool IsProcessElevated(int pid)
        {
            if (pid <= 0) return false;
            IntPtr process = IntPtr.Zero;
            try
            {
                process = Native.OpenProcess(Native.PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
                if (process == IntPtr.Zero)
                {
                    return Marshal.GetLastWin32Error() == Native.ERROR_ACCESS_DENIED;
                }

                IntPtr token;
                if (!Native.OpenProcessToken(process, Native.TOKEN_QUERY, out token))
                {
                    return Marshal.GetLastWin32Error() == Native.ERROR_ACCESS_DENIED;
                }

                try
                {
                    Native.TOKEN_ELEVATION info;
                    uint returned;
                    if (Native.GetTokenInformation(token, Native.TokenElevation, out info, (uint)Marshal.SizeOf(typeof(Native.TOKEN_ELEVATION)), out returned))
                    {
                        return info.TokenIsElevated != 0;
                    }
                    return Marshal.GetLastWin32Error() == Native.ERROR_ACCESS_DENIED;
                }
                finally
                {
                    Native.CloseHandle(token);
                }
            }
            catch (Exception)
            {
                return false;
            }
            finally
            {
                if (process != IntPtr.Zero) Native.CloseHandle(process);
            }
        }

        /// <summary>
        /// Throws ELEVATED_TARGET when this helper is not elevated and the process behind the
        /// target window is. When the helper is elevated, elevation is never reported.
        /// </summary>
        public static void ThrowIfBlocked(int pid)
        {
            if (SelfElevated) return;
            if (pid <= 0) return;
            if (IsProcessElevated(pid))
            {
                throw new HelperException(
                    "ELEVATED_TARGET",
                    "The target window belongs to an elevated process (pid " + pid.ToString() + "), while this helper is not elevated. Restart the application as administrator to interact with elevated windows.");
            }
        }
    }
}
