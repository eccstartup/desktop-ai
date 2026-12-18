using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Windows.Automation;

namespace ZhiliaoWinHelper
{
    internal static class UiaSnapshot
    {
        private sealed class WalkState
        {
            public List<Dictionary<string, object>> Nodes = new List<Dictionary<string, object>>();
            public bool Truncated;
            public bool Aborted;
            public Stopwatch Clock;
            public int MaxNodes;
            public int MaxDepth;
            public int TimeoutMs;
        }

        private sealed class FingerprintState
        {
            public int Acc;
            public int Count;
            public bool Stop;
            public Stopwatch Clock;
            public int MaxNodes;
            public int MaxDepth;
            public int TimeoutMs;
        }

        // Mirrors src/main/ax.ts keep(): the mac role names have these UIA ControlType analogs.
        // Window/Pane/Group/Custom are intentionally absent so the root window is not forced in.
        private static readonly HashSet<string> KeepRoles = BuildKeepRoles();

        private static HashSet<string> BuildKeepRoles()
        {
            HashSet<string> roles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            roles.Add("Button");
            roles.Add("CheckBox");
            roles.Add("RadioButton");
            roles.Add("ComboBox");
            roles.Add("Edit");
            roles.Add("Text");
            roles.Add("Hyperlink");
            roles.Add("ListItem");
            roles.Add("MenuItem");
            roles.Add("TabItem");
            roles.Add("Tab");
            roles.Add("TreeItem");
            roles.Add("DataItem");
            roles.Add("Slider");
            roles.Add("Spinner");
            roles.Add("Document");
            roles.Add("HeaderItem");
            return roles;
        }

        private static int GetIntArg(Dictionary<string, object> args, string key, int defaultValue, int minimum, int maximum)
        {
            int? value = JsonArgs.GetIntOption(args, key);
            int result = value.HasValue ? value.Value : defaultValue;
            if (result < minimum) result = minimum;
            if (result > maximum) result = maximum;
            return result;
        }

        private static IntPtr ResolveOptionalTarget(Dictionary<string, object> args)
        {
            long? hwndValue = JsonArgs.GetLongOption(args, "hwnd");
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
                    throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
                }
                return hwnd;
            }
            IntPtr foreground = Native.GetForegroundWindow();
            if (foreground == IntPtr.Zero || !Native.IsWindow(foreground))
            {
                throw new HelperException("WINDOW_GONE", "There is no foreground window.");
            }
            return foreground;
        }

        private static AutomationElement GetRoot(IntPtr hwnd)
        {
            try
            {
                AutomationElement root = AutomationElement.FromHandle(hwnd);
                if (root != null) return root;
            }
            catch (Exception ex)
            {
                if (!Native.IsWindow(hwnd))
                {
                    throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
                }
                throw new HelperException("FAILED", "UI Automation could not read the target window: " + ex.Message);
            }
            if (!Native.IsWindow(hwnd))
            {
                throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
            }
            throw new HelperException("FAILED", "UI Automation could not read the target window.");
        }

        private static CacheRequest TryCreateCache(bool includeGeometryAndActions)
        {
            try
            {
                CacheRequest cache = new CacheRequest();
                cache.Add(AutomationElement.NameProperty);
                cache.Add(AutomationElement.ControlTypeProperty);
                cache.Add(ValuePattern.Pattern);
                if (includeGeometryAndActions)
                {
                    cache.Add(AutomationElement.BoundingRectangleProperty);
                    cache.Add(AutomationElement.IsEnabledProperty);
                    cache.Add(AutomationElement.IsOffscreenProperty);
                    cache.Add(InvokePattern.Pattern);
                    cache.Add(TogglePattern.Pattern);
                    cache.Add(SelectionItemPattern.Pattern);
                    cache.Add(ExpandCollapsePattern.Pattern);
                }
                cache.AutomationElementMode = AutomationElementMode.Full;
                return cache;
            }
            catch (Exception ex)
            {
                Log.Write("could not build a UI Automation cache request: " + ex.GetType().Name + ": " + ex.Message);
                return null;
            }
        }

        // ---------------------------------------------------------------------
        // uia.snapshot
        // ---------------------------------------------------------------------

        public static Dictionary<string, object> SnapshotCommand(Dictionary<string, object> args)
        {
            int maxNodes = GetIntArg(args, "maxNodes", 240, 1, 2000);
            int maxDepth = GetIntArg(args, "maxDepth", 6, 0, 32);
            int timeoutMs = GetIntArg(args, "timeoutMs", 1500, 1, 60000);

            Stopwatch clock = Stopwatch.StartNew();
            IntPtr hwnd = ResolveOptionalTarget(args);
            WindowInfo info = Apps.Info(hwnd);
            Elevation.ThrowIfBlocked(info.Pid);
            Uia.Require();

            CacheRequest cache = TryCreateCache(true);
            IDisposable activation = null;
            bool useCache = false;
            if (cache != null)
            {
                try
                {
                    activation = cache.Activate();
                    useCache = true;
                }
                catch (Exception ex)
                {
                    Log.Write("could not activate the UI Automation cache request: " + ex.Message);
                    activation = null;
                    useCache = false;
                }
            }

            try
            {
                AutomationElement root = GetRoot(hwnd);
                WalkState state = new WalkState();
                state.Clock = clock;
                state.MaxNodes = maxNodes;
                state.MaxDepth = maxDepth;
                state.TimeoutMs = timeoutMs;
                Walk(root, new int[0], 0, true, state, useCache, TreeWalker.ControlViewWalker);

                if (!Native.IsWindow(hwnd))
                {
                    throw new HelperException("WINDOW_GONE", "The target window closed during the snapshot.");
                }

                Dictionary<string, object> result = new Dictionary<string, object>();
                result["hwnd"] = hwnd.ToInt64();
                result["pid"] = info.Pid;
                result["app"] = info.App;
                result["title"] = info.Title;
                result["nodes"] = state.Nodes;
                result["truncated"] = state.Truncated;
                result["elapsedMs"] = clock.ElapsedMilliseconds;
                return result;
            }
            finally
            {
                if (activation != null)
                {
                    try
                    {
                        activation.Dispose();
                    }
                    catch (Exception)
                    {
                    }
                }
            }
        }

        private static bool IsKeepRole(string role)
        {
            return role.Length > 0 && KeepRoles.Contains(role);
        }

        /// <summary>
        /// Walks the complete ControlView tree. Only kept nodes get an id and a slot; every node
        /// (kept or not, on- or offscreen) still advances its ControlView sibling index so paths
        /// can be replayed by uia.act. Offscreen nodes are not emitted and their subtrees are not
        /// traversed; the root is still traversed so an offscreen root can expose controls.
        /// </summary>
        private static void Walk(AutomationElement element, int[] path, int depth, bool isRoot, WalkState state, bool cached, TreeWalker walker)
        {
            if (state.Aborted || element == null) return;
            if (state.Clock.ElapsedMilliseconds > state.TimeoutMs)
            {
                state.Truncated = true;
                state.Aborted = true;
                return;
            }

            bool offscreen = Uia.GetOffscreen(element, cached);
            if (!isRoot && offscreen) return;

            string role = Uia.GetRole(element, cached);
            string name = Uia.GetName(element, cached);
            string value = string.Empty;
            bool readOnly = false;
            bool hasValuePattern = Uia.TryGetValue(element, cached, out value, out readOnly);
            bool enabled = Uia.GetEnabled(element, cached);

            List<string> actions = new List<string>();
            if (enabled)
            {
                if (Uia.HasPattern(element, InvokePattern.Pattern, cached)
                    || Uia.HasPattern(element, TogglePattern.Pattern, cached)
                    || Uia.HasPattern(element, SelectionItemPattern.Pattern, cached)
                    || Uia.HasPattern(element, ExpandCollapsePattern.Pattern, cached))
                {
                    actions.Add("AXPress");
                }
            }
            if (hasValuePattern && !readOnly) actions.Add("AXSetValue");

            bool keep = actions.Count > 0 || (IsKeepRole(role) && (name.Length > 0 || value.Length > 0));

            if (!offscreen && keep)
            {
                if (state.Nodes.Count >= state.MaxNodes)
                {
                    state.Truncated = true;
                    state.Aborted = true;
                    return;
                }

                Dictionary<string, object> node = new Dictionary<string, object>();
                node["id"] = state.Nodes.Count;
                node["path"] = path;
                node["role"] = role;
                node["title"] = name;
                node["value"] = value;
                node["actions"] = actions;

                double x;
                double y;
                double width;
                double height;
                if (Uia.TryGetFrame(element, cached, out x, out y, out width, out height))
                {
                    Dictionary<string, object> frame = new Dictionary<string, object>();
                    frame["x"] = x;
                    frame["y"] = y;
                    frame["width"] = width;
                    frame["height"] = height;
                    node["frame"] = frame;
                }
                node["enabled"] = enabled;
                state.Nodes.Add(node);
            }

            if (depth >= state.MaxDepth)
            {
                // We did not traverse children because of the depth limit. Report truncation if
                // there was anything below this node at all.
                AutomationElement probe = null;
                try
                {
                    probe = walker.GetFirstChild(element);
                }
                catch (Exception)
                {
                    probe = null;
                }
                if (probe != null) state.Truncated = true;
                return;
            }

            AutomationElement child = null;
            try
            {
                child = walker.GetFirstChild(element);
            }
            catch (Exception)
            {
                child = null;
            }
            int index = 0;
            while (child != null)
            {
                if (state.Aborted) break;
                int[] childPath = new int[path.Length + 1];
                Array.Copy(path, childPath, path.Length);
                childPath[path.Length] = index;
                Walk(child, childPath, depth + 1, false, state, cached, walker);
                index++;
                if (state.Aborted) break;
                AutomationElement next = null;
                try
                {
                    next = walker.GetNextSibling(child);
                }
                catch (Exception)
                {
                    next = null;
                }
                child = next;
            }
        }

        // ---------------------------------------------------------------------
        // uia.act
        // ---------------------------------------------------------------------

        private static AutomationElement ResolveElement(AutomationElement root, int[] path, IntPtr hwnd)
        {
            TreeWalker walker = TreeWalker.ControlViewWalker;
            AutomationElement current = root;
            for (int depth = 0; depth < path.Length; depth++)
            {
                AutomationElement child = null;
                try
                {
                    child = walker.GetFirstChild(current);
                }
                catch (Exception)
                {
                    if (!Native.IsWindow(hwnd))
                    {
                        throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
                    }
                    throw new HelperException("ELEMENT_NOT_FOUND", "The element path could not be resolved; the UI may have changed.");
                }
                int targetIndex = path[depth];
                for (int i = 0; i < targetIndex && child != null; i++)
                {
                    try
                    {
                        child = walker.GetNextSibling(child);
                    }
                    catch (Exception)
                    {
                        if (!Native.IsWindow(hwnd))
                        {
                            throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
                        }
                        throw new HelperException("ELEMENT_NOT_FOUND", "The element path could not be resolved; the UI may have changed.");
                    }
                }
                if (child == null)
                {
                    throw new HelperException("ELEMENT_NOT_FOUND", "The element path was not found; the UI may have changed since the snapshot.");
                }
                current = child;
            }
            if (current == null)
            {
                throw new HelperException("ELEMENT_NOT_FOUND", "The element path was not found; the UI may have changed since the snapshot.");
            }
            return current;
        }

        private static void PerformAction(AutomationElement element, string op, string text)
        {
            if (op == "read") return;

            if (op == "press")
            {
                object pattern;
                if (Uia.TryGetPattern(element, InvokePattern.Pattern, false, out pattern))
                {
                    ((InvokePattern)pattern).Invoke();
                    return;
                }
                if (Uia.TryGetPattern(element, TogglePattern.Pattern, false, out pattern))
                {
                    ((TogglePattern)pattern).Toggle();
                    return;
                }
                if (Uia.TryGetPattern(element, SelectionItemPattern.Pattern, false, out pattern))
                {
                    ((SelectionItemPattern)pattern).Select();
                    return;
                }
                if (Uia.TryGetPattern(element, ExpandCollapsePattern.Pattern, false, out pattern))
                {
                    ((ExpandCollapsePattern)pattern).Expand();
                    return;
                }
                throw new HelperException("FAILED", "The element does not support a press operation.");
            }

            if (op == "set_value")
            {
                ValuePattern pattern;
                if (!Uia.TryGetValuePattern(element, false, out pattern))
                {
                    throw new HelperException("FAILED", "The element does not support setting a value.");
                }
                bool readOnly;
                try
                {
                    readOnly = pattern.Current.IsReadOnly;
                }
                catch (Exception)
                {
                    throw new HelperException("FAILED", "Could not read the element's value pattern.");
                }
                if (readOnly)
                {
                    throw new HelperException("FAILED", "The element's value is read-only.");
                }
                pattern.SetValue(text);
                return;
            }

            if (op == "focus")
            {
                element.SetFocus();
                return;
            }

            throw new HelperException("BAD_REQUEST", "Unknown op: '" + op + "'.");
        }

        public static Dictionary<string, object> ActCommand(Dictionary<string, object> args)
        {
            long? hwndValue = JsonArgs.GetLongOption(args, "hwnd");
            if (!hwndValue.HasValue)
            {
                throw new HelperException("BAD_REQUEST", "uia.act requires 'hwnd'.");
            }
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

            int[] path = JsonArgs.GetIntArrayOption(args, "path");
            if (path == null)
            {
                throw new HelperException("BAD_REQUEST", "uia.act requires 'path' as an array of child indices.");
            }
            for (int i = 0; i < path.Length; i++)
            {
                if (path[i] < 0)
                {
                    throw new HelperException("BAD_REQUEST", "Every entry in 'path' must be a non-negative integer.");
                }
            }

            string opArg = JsonArgs.GetOptionalString(args, "op");
            if (opArg == null)
            {
                throw new HelperException("BAD_REQUEST", "uia.act requires 'op'.");
            }
            string op = opArg.Trim().ToLowerInvariant();
            if (op != "press" && op != "set_value" && op != "focus" && op != "read")
            {
                throw new HelperException("BAD_REQUEST", "Unknown uia.act op: '" + opArg + "'.");
            }

            string text = string.Empty;
            if (op == "set_value")
            {
                string textArg = JsonArgs.GetOptionalString(args, "text");
                text = textArg ?? string.Empty;
            }

            if (!Native.IsWindow(hwnd))
            {
                throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
            }
            WindowInfo info = Apps.Info(hwnd);
            Elevation.ThrowIfBlocked(info.Pid);
            Uia.Require();

            AutomationElement root = GetRoot(hwnd);
            AutomationElement element = ResolveElement(root, path, hwnd);
            if (!Native.IsWindow(hwnd))
            {
                throw new HelperException("WINDOW_GONE", "The target window no longer exists.");
            }

            try
            {
                PerformAction(element, op, text);
            }
            catch (HelperException)
            {
                if (!Native.IsWindow(hwnd))
                {
                    throw new HelperException("WINDOW_GONE", "The target window closed during the action.");
                }
                throw;
            }
            catch (Exception ex)
            {
                if (!Native.IsWindow(hwnd))
                {
                    throw new HelperException("WINDOW_GONE", "The target window closed during the action.");
                }
                throw new HelperException("FAILED", "UI Automation action '" + op + "' failed: " + ex.Message);
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            string value = string.Empty;
            bool readOnly = false;
            if (Uia.TryGetValue(element, false, out value, out readOnly))
            {
                result["value"] = value;
            }
            result["title"] = Uia.GetName(element, false);
            result["role"] = Uia.GetRole(element, false);
            return result;
        }

        // ---------------------------------------------------------------------
        // uia.fingerprint
        // ---------------------------------------------------------------------

        public static Dictionary<string, object> FingerprintCommand(Dictionary<string, object> args)
        {
            int maxNodes = GetIntArg(args, "maxNodes", 220, 1, 2000);
            int maxDepth = GetIntArg(args, "maxDepth", 4, 0, 32);
            int timeoutMs = GetIntArg(args, "timeoutMs", 1500, 1, 60000);

            Stopwatch clock = Stopwatch.StartNew();
            IntPtr hwnd = ResolveOptionalTarget(args);
            WindowInfo info = Apps.Info(hwnd);
            Elevation.ThrowIfBlocked(info.Pid);
            Uia.Require();

            CacheRequest cache = TryCreateCache(false);
            IDisposable activation = null;
            bool useCache = false;
            if (cache != null)
            {
                try
                {
                    activation = cache.Activate();
                    useCache = true;
                }
                catch (Exception ex)
                {
                    Log.Write("could not activate the UI Automation cache request: " + ex.Message);
                    activation = null;
                    useCache = false;
                }
            }

            try
            {
                AutomationElement root = GetRoot(hwnd);
                FingerprintState state = new FingerprintState();
                state.Clock = clock;
                state.MaxNodes = maxNodes;
                state.MaxDepth = maxDepth;
                state.TimeoutMs = timeoutMs;
                WalkFingerprint(root, 0, state, useCache, TreeWalker.ControlViewWalker);

                if (!Native.IsWindow(hwnd))
                {
                    throw new HelperException("WINDOW_GONE", "The target window closed during fingerprinting.");
                }

                Dictionary<string, object> result = new Dictionary<string, object>();
                result["ok"] = true;
                result["fp"] = state.Acc.ToString(CultureInfo.InvariantCulture) + ":" + state.Count.ToString(CultureInfo.InvariantCulture);
                result["title"] = info.Title;
                result["count"] = state.Count;
                result["app"] = info.App;
                result["hwnd"] = hwnd.ToInt64();
                return result;
            }
            finally
            {
                if (activation != null)
                {
                    try
                    {
                        activation.Dispose();
                    }
                    catch (Exception)
                    {
                    }
                }
            }
        }

        /// <summary>
        /// Mirrors ax.ts uiFingerprint: same acc update, same v derivation from the lengths and
        /// first character of role/name/value, and fp is "acc:count". Unlike snapshot this does
        /// not filter by keep(), does not check IsOffscreen, and counts every ControlView node.
        /// </summary>
        private static void WalkFingerprint(AutomationElement element, int depth, FingerprintState state, bool cached, TreeWalker walker)
        {
            if (element == null || state.Stop) return;

            // The root is always counted; limits apply to descendants.
            if (depth > 0)
            {
                if (state.Count >= state.MaxNodes || state.Clock.ElapsedMilliseconds > state.TimeoutMs)
                {
                    state.Stop = true;
                    return;
                }
            }

            string role = Uia.GetRole(element, cached);
            string name = Uia.GetName(element, cached);
            string value = string.Empty;
            bool readOnly = false;
            Uia.TryGetValue(element, cached, out value, out readOnly);

            long v = (long)role.Length * 7L + (long)(name.Length + value.Length) * 3L;
            if (name.Length > 0) v += (int)name[0];
            else if (value.Length > 0) v += (int)value[0];
            state.Acc = (int)(((long)state.Acc * 31L + v) % 1000003L);
            state.Count++;

            if (depth >= state.MaxDepth) return;

            AutomationElement child = null;
            try
            {
                child = walker.GetFirstChild(element);
            }
            catch (Exception)
            {
                child = null;
            }
            while (child != null)
            {
                if (state.Stop) break;
                WalkFingerprint(child, depth + 1, state, cached, walker);
                if (state.Stop) break;
                AutomationElement next = null;
                try
                {
                    next = walker.GetNextSibling(child);
                }
                catch (Exception)
                {
                    next = null;
                }
                child = next;
            }
        }
    }
}
