using System;

namespace ZhiliaoWinHelper
{
    internal static class Dpi
    {
        private static bool _initialized;
        private static bool _aware;

        public static bool Aware
        {
            get { return _aware; }
        }

        /// <summary>
        /// Opt the process into Per-Monitor V2 DPI awareness. The embedded manifest already
        /// declares it; the runtime call is kept as a fallback for hosts that strip the manifest.
        /// Returns true when the process ended up DPI aware (per-monitor, system, or v2).
        /// </summary>
        public static bool Initialize()
        {
            if (_initialized) return _aware;
            _initialized = true;

            bool requested = false;
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 == (DPI_AWARENESS_CONTEXT)-4
                requested = Native.SetProcessDpiAwarenessContext(new IntPtr(-4));
            }
            catch (EntryPointNotFoundException)
            {
                requested = false;
            }
            catch (DllNotFoundException)
            {
                requested = false;
            }
            catch (Exception)
            {
                requested = false;
            }

            if (!requested)
            {
                try
                {
                    requested = Native.SetProcessDPIAware();
                }
                catch (EntryPointNotFoundException)
                {
                }
                catch (DllNotFoundException)
                {
                }
                catch (Exception)
                {
                }
            }

            bool aware = requested;
            try
            {
                IntPtr context = Native.GetThreadDpiAwarenessContext();
                if (context != IntPtr.Zero)
                {
                    // DPI_AWARENESS_UNAWARE == 0, SYSTEM_AWARE == 1, PER_MONITOR_AWARE == 2
                    int level = Native.GetAwarenessFromDpiAwarenessContext(context);
                    aware = level != 0;
                }
            }
            catch (EntryPointNotFoundException)
            {
            }
            catch (DllNotFoundException)
            {
            }
            catch (Exception)
            {
            }

            _aware = aware;
            return _aware;
        }
    }
}
