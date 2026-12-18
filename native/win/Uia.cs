using System;
using System.Windows;
using System.Windows.Automation;

namespace ZhiliaoWinHelper
{
    /// <summary>
    /// Safe wrappers around UI Automation. Every property/pattern read is guarded: a stale or
    /// partial element must never crash the protocol loop. Accessors try the cached value first
    /// when a CacheRequest is active, then fall back to Current.
    /// </summary>
    internal static class Uia
    {
        private static bool _initTried;
        private static bool _available;

        public static bool Initialize()
        {
            if (_initTried) return _available;
            _initTried = true;
            try
            {
                AutomationElement root = AutomationElement.RootElement;
                _available = root != null;
            }
            catch (Exception ex)
            {
                _available = false;
                Log.Write("UI Automation initialization failed: " + ex.GetType().Name + ": " + ex.Message);
            }
            return _available;
        }

        public static bool IsAvailable
        {
            get { return Initialize(); }
        }

        public static void Require()
        {
            if (!Initialize())
            {
                throw new HelperException("UIA_UNAVAILABLE", "Windows UI Automation is not available in this session.");
            }
        }

        public static string GetName(AutomationElement element, bool preferCached)
        {
            if (element == null) return string.Empty;
            if (preferCached)
            {
                try
                {
                    string name = element.Cached.Name;
                    return name ?? string.Empty;
                }
                catch (Exception)
                {
                }
            }
            try
            {
                string name = element.Current.Name;
                return name ?? string.Empty;
            }
            catch (Exception)
            {
                return string.Empty;
            }
        }

        public static string GetRole(AutomationElement element, bool preferCached)
        {
            if (element == null) return string.Empty;
            ControlType type = null;
            if (preferCached)
            {
                try
                {
                    type = element.Cached.ControlType;
                }
                catch (Exception)
                {
                    type = null;
                }
            }
            if (type == null)
            {
                try
                {
                    type = element.Current.ControlType;
                }
                catch (Exception)
                {
                    type = null;
                }
            }
            if (type == null) return string.Empty;
            string programmatic = type.ProgrammaticName;
            if (programmatic == null) return string.Empty;
            const string prefix = "ControlType.";
            if (programmatic.StartsWith(prefix, StringComparison.Ordinal))
            {
                return programmatic.Substring(prefix.Length);
            }
            return programmatic;
        }

        public static bool GetEnabled(AutomationElement element, bool preferCached)
        {
            if (element == null) return false;
            if (preferCached)
            {
                try
                {
                    return element.Cached.IsEnabled;
                }
                catch (Exception)
                {
                }
            }
            try
            {
                return element.Current.IsEnabled;
            }
            catch (Exception)
            {
                return false;
            }
        }

        public static bool GetOffscreen(AutomationElement element, bool preferCached)
        {
            if (element == null) return false;
            if (preferCached)
            {
                try
                {
                    return element.Cached.IsOffscreen;
                }
                catch (Exception)
                {
                }
            }
            try
            {
                return element.Current.IsOffscreen;
            }
            catch (Exception)
            {
                return false;
            }
        }

        public static bool TryGetFrame(AutomationElement element, bool preferCached, out double x, out double y, out double width, out double height)
        {
            x = 0;
            y = 0;
            width = 0;
            height = 0;
            if (element == null) return false;

            Rect rect = Rect.Empty;
            bool haveRect = false;
            if (preferCached)
            {
                try
                {
                    rect = element.Cached.BoundingRectangle;
                    haveRect = true;
                }
                catch (Exception)
                {
                    haveRect = false;
                }
            }
            if (!haveRect)
            {
                try
                {
                    rect = element.Current.BoundingRectangle;
                    haveRect = true;
                }
                catch (Exception)
                {
                    haveRect = false;
                }
            }
            if (!haveRect) return false;
            if (double.IsNaN(rect.X) || double.IsNaN(rect.Y) || double.IsNaN(rect.Width) || double.IsNaN(rect.Height)) return false;
            if (double.IsInfinity(rect.X) || double.IsInfinity(rect.Y) || double.IsInfinity(rect.Width) || double.IsInfinity(rect.Height)) return false;
            if (rect.Width < 0 || rect.Height < 0) return false;

            x = rect.X;
            y = rect.Y;
            width = rect.Width;
            height = rect.Height;
            return true;
        }

        public static bool TryGetPattern(AutomationElement element, AutomationPattern pattern, bool preferCached, out object value)
        {
            value = null;
            if (element == null) return false;
            if (preferCached)
            {
                try
                {
                    object cached;
                    if (element.TryGetCachedPattern(pattern, out cached) && cached != null)
                    {
                        value = cached;
                        return true;
                    }
                }
                catch (Exception)
                {
                    value = null;
                }
            }
            try
            {
                object current;
                if (element.TryGetCurrentPattern(pattern, out current) && current != null)
                {
                    value = current;
                    return true;
                }
            }
            catch (Exception)
            {
                value = null;
            }
            return false;
        }

        public static bool HasPattern(AutomationElement element, AutomationPattern pattern, bool preferCached)
        {
            object ignored;
            return TryGetPattern(element, pattern, preferCached, out ignored);
        }

        public static bool TryGetValuePattern(AutomationElement element, bool preferCached, out ValuePattern pattern)
        {
            pattern = null;
            if (element == null) return false;
            object raw;
            if (TryGetPattern(element, ValuePattern.Pattern, preferCached, out raw))
            {
                pattern = raw as ValuePattern;
                return pattern != null;
            }
            return false;
        }

        public static bool TryGetValue(AutomationElement element, bool preferCached, out string value, out bool readOnly)
        {
            value = string.Empty;
            readOnly = false;
            ValuePattern pattern;
            if (!TryGetValuePattern(element, preferCached, out pattern)) return false;

            bool haveValue = false;
            bool haveReadOnly = false;
            if (preferCached)
            {
                try
                {
                    value = pattern.Cached.Value ?? string.Empty;
                    haveValue = true;
                }
                catch (Exception)
                {
                }
                try
                {
                    readOnly = pattern.Cached.IsReadOnly;
                    haveReadOnly = true;
                }
                catch (Exception)
                {
                }
            }
            if (!haveValue)
            {
                try
                {
                    value = pattern.Current.Value ?? string.Empty;
                    haveValue = true;
                }
                catch (Exception)
                {
                }
            }
            if (!haveReadOnly)
            {
                try
                {
                    readOnly = pattern.Current.IsReadOnly;
                    haveReadOnly = true;
                }
                catch (Exception)
                {
                }
            }
            return true;
        }
    }
}
