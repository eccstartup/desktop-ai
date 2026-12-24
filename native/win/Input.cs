using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace ZhiliaoWinHelper
{
    internal static class Input
    {
        private sealed class KeySpec
        {
            public ushort Vk;
            public bool Extended;

            public KeySpec(ushort vk, bool extended)
            {
                Vk = vk;
                Extended = extended;
            }
        }

        private sealed class Chord
        {
            public List<KeySpec> Modifiers;
            public KeySpec Key;
        }

        private static readonly Dictionary<string, KeySpec> KeyMap = BuildKeyMap();
        private static readonly Dictionary<string, KeySpec> ModifierMap = BuildModifierMap();

        // ---------------------------------------------------------------------
        // input.mouse
        // ---------------------------------------------------------------------

        private static ushort ToAbsolute(int coordinate, int origin, int size)
        {
            double normalized = (double)(coordinate - origin) * 65535.0 / (double)Math.Max(1, size - 1);
            long rounded = (long)Math.Round(normalized);
            if (rounded < 0) rounded = 0;
            if (rounded > 65535) rounded = 65535;
            return (ushort)rounded;
        }

        private static void EnsureForegroundNotElevated()
        {
            IntPtr foreground = Native.GetForegroundWindow();
            if (foreground == IntPtr.Zero) return;
            uint processId;
            Native.GetWindowThreadProcessId(foreground, out processId);
            if (processId != 0) Elevation.ThrowIfBlocked(unchecked((int)processId));
        }

        // SetCursorPos takes physical screen pixels and is exact under fractional DPI.
        // SendInput's normalized absolute coordinates stay as a fallback for desktops
        // where SetCursorPos is refused (for example a locked workstation).
        private static bool MoveCursorExact(int x, int y)
        {
            try
            {
                if (!Native.SetCursorPos(x, y)) return false;
                Native.POINT actual;
                if (!Native.GetCursorPos(out actual)) return false;
                return Math.Abs(actual.X - x) <= 1 && Math.Abs(actual.Y - y) <= 1;
            }
            catch (EntryPointNotFoundException)
            {
                return false;
            }
            catch (DllNotFoundException)
            {
                return false;
            }
        }

        private static void MovePointerTo(
            int x,
            int y,
            int virtualLeft,
            int virtualTop,
            int virtualWidth,
            int virtualHeight
        )
        {
            if (MoveCursorExact(x, y)) return;
            int normalizedX = ToAbsolute(x, virtualLeft, virtualWidth);
            int normalizedY = ToAbsolute(y, virtualTop, virtualHeight);
            uint moveFlags =
                Native.MOUSEEVENTF_MOVE | Native.MOUSEEVENTF_ABSOLUTE | Native.MOUSEEVENTF_VIRTUALDESK;
            SendInputs(new Native.INPUT[] { MakeMouseInput(normalizedX, normalizedY, 0, moveFlags) });
        }

        private static Native.INPUT MakeMouseInput(int dx, int dy, uint mouseData, uint flags)
        {
            Native.INPUT input = new Native.INPUT();
            input.type = Native.INPUT_MOUSE;
            input.U.mi.dx = dx;
            input.U.mi.dy = dy;
            input.U.mi.mouseData = mouseData;
            input.U.mi.dwFlags = flags;
            input.U.mi.time = 0;
            input.U.mi.dwExtraInfo = IntPtr.Zero;
            return input;
        }

        public static Dictionary<string, object> MouseCommand(Dictionary<string, object> args)
        {
            double? xOption = JsonArgs.GetDoubleOption(args, "x");
            double? yOption = JsonArgs.GetDoubleOption(args, "y");
            if (!xOption.HasValue || !yOption.HasValue)
            {
                throw new HelperException("BAD_REQUEST", "input.mouse requires numeric 'x' and 'y'.");
            }
            double xRaw = xOption.Value;
            double yRaw = yOption.Value;
            if (double.IsNaN(xRaw) || double.IsInfinity(xRaw) || double.IsNaN(yRaw) || double.IsInfinity(yRaw))
            {
                throw new HelperException("BAD_REQUEST", "input.mouse 'x' and 'y' must be finite numbers.");
            }

            string button = "left";
            string buttonArg = JsonArgs.GetOptionalString(args, "button");
            if (buttonArg != null)
            {
                button = buttonArg.Trim().ToLowerInvariant();
                if (button != "left" && button != "right")
                {
                    throw new HelperException("BAD_REQUEST", "input.mouse 'button' must be 'left' or 'right'.");
                }
            }

            int clicks = 1;
            int? clicksOption = JsonArgs.GetIntOption(args, "clicks");
            if (clicksOption.HasValue) clicks = clicksOption.Value;
            if (clicks < 1) clicks = 1;
            if (clicks > 3) clicks = 3;

            EnsureForegroundNotElevated();

            int virtualLeft = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
            int virtualTop = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
            int virtualWidth = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
            int virtualHeight = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
            if (virtualWidth <= 0 || virtualHeight <= 0)
            {
                throw new HelperException("FAILED", "The virtual desktop size is not available.");
            }

            int minimumX = virtualLeft;
            int maximumX = virtualLeft + virtualWidth - 1;
            int minimumY = virtualTop;
            int maximumY = virtualTop + virtualHeight - 1;
            double roundedX = Math.Round(xRaw);
            double roundedY = Math.Round(yRaw);
            if (roundedX < minimumX) roundedX = minimumX;
            if (roundedX > maximumX) roundedX = maximumX;
            if (roundedY < minimumY) roundedY = minimumY;
            if (roundedY > maximumY) roundedY = maximumY;
            int x = (int)roundedX;
            int y = (int)roundedY;

            MovePointerTo(x, y, virtualLeft, virtualTop, virtualWidth, virtualHeight);
            Thread.Sleep(10);

            uint downFlag = button == "right" ? Native.MOUSEEVENTF_RIGHTDOWN : Native.MOUSEEVENTF_LEFTDOWN;
            uint upFlag = button == "right" ? Native.MOUSEEVENTF_RIGHTUP : Native.MOUSEEVENTF_LEFTUP;
            for (int i = 0; i < clicks; i++)
            {
                SendInputs(new Native.INPUT[] { MakeMouseInput(0, 0, 0, downFlag) });
                Thread.Sleep(20);
                SendInputs(new Native.INPUT[] { MakeMouseInput(0, 0, 0, upFlag) });
                if (i < clicks - 1) Thread.Sleep(20);
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["x"] = x;
            result["y"] = y;
            return result;
        }

        // ---------------------------------------------------------------------
        // input.drag
        // ---------------------------------------------------------------------

        public static Dictionary<string, object> DragCommand(Dictionary<string, object> args)
        {
            double? fromXOption = JsonArgs.GetDoubleOption(args, "fromX");
            double? fromYOption = JsonArgs.GetDoubleOption(args, "fromY");
            double? toXOption = JsonArgs.GetDoubleOption(args, "toX");
            double? toYOption = JsonArgs.GetDoubleOption(args, "toY");
            if (
                !fromXOption.HasValue
                || !fromYOption.HasValue
                || !toXOption.HasValue
                || !toYOption.HasValue
            )
            {
                throw new HelperException(
                    "BAD_REQUEST",
                    "input.drag requires numeric 'fromX', 'fromY', 'toX' and 'toY'."
                );
            }
            double fromXRaw = fromXOption.Value;
            double fromYRaw = fromYOption.Value;
            double toXRaw = toXOption.Value;
            double toYRaw = toYOption.Value;
            if (
                double.IsNaN(fromXRaw)
                || double.IsInfinity(fromXRaw)
                || double.IsNaN(fromYRaw)
                || double.IsInfinity(fromYRaw)
                || double.IsNaN(toXRaw)
                || double.IsInfinity(toXRaw)
                || double.IsNaN(toYRaw)
                || double.IsInfinity(toYRaw)
            )
            {
                throw new HelperException("BAD_REQUEST", "input.drag coordinates must be finite numbers.");
            }

            string button = "left";
            string buttonArg = JsonArgs.GetOptionalString(args, "button");
            if (buttonArg != null)
            {
                button = buttonArg.Trim().ToLowerInvariant();
                if (button != "left" && button != "right")
                {
                    throw new HelperException("BAD_REQUEST", "input.drag 'button' must be 'left' or 'right'.");
                }
            }

            int durationMs = JsonArgs.GetIntOption(args, "durationMs") ?? 350;
            if (durationMs < 80) durationMs = 80;
            if (durationMs > 3000) durationMs = 3000;

            EnsureForegroundNotElevated();

            int virtualLeft = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
            int virtualTop = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
            int virtualWidth = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
            int virtualHeight = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
            if (virtualWidth <= 0 || virtualHeight <= 0)
            {
                throw new HelperException("FAILED", "The virtual desktop size is not available.");
            }

            int minimumX = virtualLeft;
            int maximumX = virtualLeft + virtualWidth - 1;
            int minimumY = virtualTop;
            int maximumY = virtualTop + virtualHeight - 1;
            int x0 = Clamp((int)Math.Round(fromXRaw), minimumX, maximumX);
            int y0 = Clamp((int)Math.Round(fromYRaw), minimumY, maximumY);
            int x1 = Clamp((int)Math.Round(toXRaw), minimumX, maximumX);
            int y1 = Clamp((int)Math.Round(toYRaw), minimumY, maximumY);

            int steps = Math.Max(4, Math.Min(60, (int)Math.Round(durationMs / 12.0)));
            int pause = Math.Max(1, durationMs / steps);
            uint downFlag = button == "right" ? Native.MOUSEEVENTF_RIGHTDOWN : Native.MOUSEEVENTF_LEFTDOWN;
            uint upFlag = button == "right" ? Native.MOUSEEVENTF_RIGHTUP : Native.MOUSEEVENTF_LEFTUP;

            MovePointerTo(x0, y0, virtualLeft, virtualTop, virtualWidth, virtualHeight);
            Thread.Sleep(20);
            SendInputs(new Native.INPUT[] { MakeMouseInput(0, 0, 0, downFlag) });
            Thread.Sleep(20);
            try
            {
                for (int i = 1; i <= steps; i++)
                {
                    double t = (double)i / steps;
                    int x = Clamp((int)Math.Round(x0 + (x1 - x0) * t), minimumX, maximumX);
                    int y = Clamp((int)Math.Round(y0 + (y1 - y0) * t), minimumY, maximumY);
                    MovePointerTo(x, y, virtualLeft, virtualTop, virtualWidth, virtualHeight);
                    Thread.Sleep(pause);
                }
            }
            finally
            {
                // Never leave the button stuck down if a move fails halfway through.
                MovePointerTo(x1, y1, virtualLeft, virtualTop, virtualWidth, virtualHeight);
                SendInputs(new Native.INPUT[] { MakeMouseInput(0, 0, 0, upFlag) });
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["fromX"] = x0;
            result["fromY"] = y0;
            result["toX"] = x1;
            result["toY"] = y1;
            return result;
        }

        private static int Clamp(int value, int minimum, int maximum)
        {
            if (value < minimum) return minimum;
            if (value > maximum) return maximum;
            return value;
        }

        // ---------------------------------------------------------------------
        // input.scroll
        // ---------------------------------------------------------------------

        public static Dictionary<string, object> ScrollCommand(Dictionary<string, object> args)
        {
            double? dyOption = JsonArgs.GetDoubleOption(args, "dy");
            if (!dyOption.HasValue)
            {
                throw new HelperException("BAD_REQUEST", "input.scroll requires a numeric 'dy'.");
            }
            double dy = dyOption.Value;
            if (double.IsNaN(dy) || double.IsInfinity(dy))
            {
                throw new HelperException("BAD_REQUEST", "input.scroll 'dy' must be a finite number.");
            }

            EnsureForegroundNotElevated();

            // mac mouseScroll: amount = -dy, positive dy scrolls down. Windows wheel data has
            // the opposite sign, so negate as well. Magnitudes are in WHEEL_DELTA units
            // (120 == one notch); mac's dy is in pixels.
            double wheel = -dy;
            if (wheel > (double)int.MaxValue) wheel = (double)int.MaxValue;
            if (wheel < (double)int.MinValue) wheel = (double)int.MinValue;
            int delta = (int)Math.Round(wheel);
            if (delta != 0)
            {
                SendInputs(new Native.INPUT[] { MakeMouseInput(0, 0, unchecked((uint)delta), Native.MOUSEEVENTF_WHEEL) });
            }

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            return result;
        }

        // ---------------------------------------------------------------------
        // input.key
        // ---------------------------------------------------------------------

        private static void AddKey(Dictionary<string, KeySpec> map, ushort vk, bool extended, params string[] names)
        {
            KeySpec spec = new KeySpec(vk, extended);
            for (int i = 0; i < names.Length; i++)
            {
                map[names[i]] = spec;
            }
        }

        private static Dictionary<string, KeySpec> BuildKeyMap()
        {
            Dictionary<string, KeySpec> map = new Dictionary<string, KeySpec>(StringComparer.OrdinalIgnoreCase);

            AddKey(map, 0x0D, false, "enter", "return");
            AddKey(map, 0x09, false, "tab");
            AddKey(map, 0x1B, false, "esc", "escape");
            AddKey(map, 0x08, false, "backspace", "back");
            AddKey(map, 0x2E, true, "delete", "del");
            AddKey(map, 0x20, false, "space", "spacebar");
            AddKey(map, 0x26, true, "up", "arrowup", "arrow up");
            AddKey(map, 0x28, true, "down", "arrowdown", "arrow down");
            AddKey(map, 0x25, true, "left", "arrowleft", "arrow left");
            AddKey(map, 0x27, true, "right", "arrowright", "arrow right");
            AddKey(map, 0x24, true, "home");
            AddKey(map, 0x23, true, "end");
            AddKey(map, 0x21, true, "pageup", "pgup", "prior", "page up");
            AddKey(map, 0x22, true, "pagedown", "pgdn", "next", "page down");
            AddKey(map, 0x2D, true, "insert", "ins");
            AddKey(map, 0x14, false, "capslock", "caps lock", "caps");
            AddKey(map, 0x2C, true, "printscreen", "print screen", "prtsc", "print");
            AddKey(map, 0x5D, true, "apps", "contextmenu", "menu");
            AddKey(map, 0x11, false, "ctrl", "control", "cmd", "command");
            AddKey(map, 0x10, false, "shift");
            AddKey(map, 0x12, false, "alt", "option", "opt");
            AddKey(map, 0x5B, true, "win", "windows", "meta", "super", "lwin");

            AddKey(map, 0xBB, false, "plus", "=", "equals", "equal");
            AddKey(map, 0xBD, false, "minus", "-", "hyphen");
            AddKey(map, 0xBC, false, "comma", ",");
            AddKey(map, 0xBE, false, "period", "dot", ".");
            AddKey(map, 0xBF, false, "slash", "/");
            AddKey(map, 0xDC, false, "backslash", "\\");
            AddKey(map, 0xBA, false, "semicolon", ";");
            AddKey(map, 0xDE, false, "quote", "apostrophe", "singlequote", "'");
            AddKey(map, 0xC0, false, "backtick", "grave", "`");
            AddKey(map, 0xDB, false, "leftbracket", "lbracket", "bracketleft", "[");
            AddKey(map, 0xDD, false, "rightbracket", "rbracket", "bracketright", "]");

            for (int i = 1; i <= 24; i++)
            {
                map["f" + i.ToString()] = new KeySpec((ushort)(0x70 + i - 1), false);
            }
            for (char ch = 'a'; ch <= 'z'; ch++)
            {
                map[ch.ToString()] = new KeySpec((ushort)char.ToUpperInvariant(ch), false);
            }
            for (char ch = '0'; ch <= '9'; ch++)
            {
                map[ch.ToString()] = new KeySpec((ushort)ch, false);
            }
            return map;
        }

        private static Dictionary<string, KeySpec> BuildModifierMap()
        {
            Dictionary<string, KeySpec> map = new Dictionary<string, KeySpec>(StringComparer.OrdinalIgnoreCase);
            KeySpec ctrl = new KeySpec(0x11, false);
            KeySpec shift = new KeySpec(0x10, false);
            KeySpec alt = new KeySpec(0x12, false);
            KeySpec win = new KeySpec(0x5B, true);
            map["ctrl"] = ctrl;
            map["control"] = ctrl;
            map["cmd"] = ctrl;
            map["command"] = ctrl;
            map["shift"] = shift;
            map["alt"] = alt;
            map["option"] = alt;
            map["opt"] = alt;
            map["win"] = win;
            map["windows"] = win;
            map["meta"] = win;
            map["super"] = win;
            map["lwin"] = win;
            return map;
        }

        private static Chord ParseChord(string combo)
        {
            string text = combo.Trim();
            if (text.Length == 0)
            {
                throw new HelperException("BAD_REQUEST", "input.key requires a non-empty 'key'.");
            }

            List<string> modifierTokens = new List<string>();
            string keyToken;

            if (text.EndsWith("+", StringComparison.Ordinal))
            {
                // "Ctrl++" / "Ctrl+Shift++" / "+": the final character is the plus key.
                keyToken = "+";
                string prefix = text.Substring(0, text.Length - 1);
                string[] pieces = prefix.Split('+');
                for (int i = 0; i < pieces.Length; i++)
                {
                    string trimmed = pieces[i].Trim();
                    if (trimmed.Length > 0) modifierTokens.Add(trimmed);
                }
            }
            else
            {
                string[] pieces = text.Split('+');
                keyToken = pieces[pieces.Length - 1].Trim();
                for (int i = 0; i < pieces.Length - 1; i++)
                {
                    string trimmed = pieces[i].Trim();
                    if (trimmed.Length == 0)
                    {
                        throw new HelperException("BAD_REQUEST", "Invalid key chord (empty modifier): '" + combo + "'.");
                    }
                    modifierTokens.Add(trimmed);
                }
            }
            if (keyToken.Length == 0) keyToken = "+";

            KeySpec key;
            if (!KeyMap.TryGetValue(keyToken, out key))
            {
                throw new HelperException("BAD_REQUEST", "Unknown key: '" + keyToken + "'.");
            }

            Chord chord = new Chord();
            chord.Key = key;
            chord.Modifiers = new List<KeySpec>();
            for (int i = 0; i < modifierTokens.Count; i++)
            {
                KeySpec modifier;
                if (!ModifierMap.TryGetValue(modifierTokens[i], out modifier))
                {
                    throw new HelperException("BAD_REQUEST", "Unknown modifier: '" + modifierTokens[i] + "'.");
                }
                chord.Modifiers.Add(modifier);
            }
            return chord;
        }

        private static Native.INPUT MakeKeyInput(ushort vk, bool extended, bool keyUp)
        {
            Native.INPUT input = new Native.INPUT();
            input.type = Native.INPUT_KEYBOARD;
            input.U.ki.wVk = vk;
            input.U.ki.wScan = 0;
            uint flags = keyUp ? Native.KEYEVENTF_KEYUP : 0u;
            if (extended) flags |= Native.KEYEVENTF_EXTENDEDKEY;
            input.U.ki.dwFlags = flags;
            input.U.ki.time = 0;
            input.U.ki.dwExtraInfo = IntPtr.Zero;
            return input;
        }

        public static Dictionary<string, object> KeyCommand(Dictionary<string, object> args)
        {
            string keyArg = JsonArgs.GetOptionalString(args, "key");
            if (keyArg == null)
            {
                throw new HelperException("BAD_REQUEST", "input.key requires a string 'key'.");
            }
            string combo = keyArg.Trim();
            if (combo.Length == 0)
            {
                throw new HelperException("BAD_REQUEST", "input.key requires a non-empty 'key'.");
            }

            Chord chord = ParseChord(combo);
            EnsureForegroundNotElevated();

            List<Native.INPUT> inputs = new List<Native.INPUT>();
            for (int i = 0; i < chord.Modifiers.Count; i++)
            {
                inputs.Add(MakeKeyInput(chord.Modifiers[i].Vk, chord.Modifiers[i].Extended, false));
            }
            inputs.Add(MakeKeyInput(chord.Key.Vk, chord.Key.Extended, false));
            inputs.Add(MakeKeyInput(chord.Key.Vk, chord.Key.Extended, true));
            for (int i = chord.Modifiers.Count - 1; i >= 0; i--)
            {
                inputs.Add(MakeKeyInput(chord.Modifiers[i].Vk, chord.Modifiers[i].Extended, true));
            }
            SendInputs(inputs.ToArray());

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["key"] = combo;
            return result;
        }

        // ---------------------------------------------------------------------
        // input.type
        // ---------------------------------------------------------------------

        private static Native.INPUT MakeUnicodeInput(ushort codeUnit, bool keyUp)
        {
            Native.INPUT input = new Native.INPUT();
            input.type = Native.INPUT_KEYBOARD;
            input.U.ki.wVk = 0;
            input.U.ki.wScan = codeUnit;
            uint flags = Native.KEYEVENTF_UNICODE;
            if (keyUp) flags |= Native.KEYEVENTF_KEYUP;
            input.U.ki.dwFlags = flags;
            input.U.ki.time = 0;
            input.U.ki.dwExtraInfo = IntPtr.Zero;
            return input;
        }

        public static Dictionary<string, object> TypeCommand(Dictionary<string, object> args)
        {
            string text = JsonArgs.GetOptionalString(args, "text");
            if (text == null)
            {
                throw new HelperException("BAD_REQUEST", "input.type requires a string 'text'.");
            }

            EnsureForegroundNotElevated();
            if (text.Length == 0)
            {
                Dictionary<string, object> empty = new Dictionary<string, object>();
                empty["ok"] = true;
                return empty;
            }

            List<Native.INPUT> batch = new List<Native.INPUT>();
            int index = 0;
            while (index < text.Length)
            {
                // UTF-16 code units go out as down/up pairs. A surrogate pair stays together
                // in the same SendInput batch.
                int units = 1;
                if (char.IsHighSurrogate(text[index])
                    && index + 1 < text.Length
                    && char.IsLowSurrogate(text[index + 1]))
                {
                    units = 2;
                }
                int eventsForUnit = units * 2;
                if (batch.Count > 0 && batch.Count + eventsForUnit > 128)
                {
                    SendInputs(batch.ToArray());
                    batch.Clear();
                    Thread.Sleep(1);
                }
                for (int offset = 0; offset < units; offset++)
                {
                    ushort codeUnit = (ushort)text[index + offset];
                    batch.Add(MakeUnicodeInput(codeUnit, false));
                    batch.Add(MakeUnicodeInput(codeUnit, true));
                }
                index += units;
            }
            if (batch.Count > 0) SendInputs(batch.ToArray());

            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            return result;
        }

        // ---------------------------------------------------------------------
        // SendInput plumbing and the ALT helper used by app.activate
        // ---------------------------------------------------------------------

        private static void SendInputs(Native.INPUT[] inputs)
        {
            if (inputs == null || inputs.Length == 0) return;
            int size = Marshal.SizeOf(typeof(Native.INPUT));
            uint sent = Native.SendInput((uint)inputs.Length, inputs, size);
            if (sent != (uint)inputs.Length)
            {
                int error = Marshal.GetLastWin32Error();
                string suffix = error != 0 ? " (Win32 error " + error.ToString() + ")." : ".";
                throw new HelperException("FAILED", "SendInput injected " + sent.ToString() + " of " + inputs.Length.ToString() + " input events" + suffix);
            }
        }

        public static bool SendAltDown()
        {
            try
            {
                SendInputs(new Native.INPUT[] { MakeKeyInput(0x12, false, false) });
                return true;
            }
            catch (Exception)
            {
                return false;
            }
        }

        public static void SendAltUp()
        {
            try
            {
                SendInputs(new Native.INPUT[] { MakeKeyInput(0x12, false, true) });
            }
            catch (Exception ex)
            {
                Log.Write("could not release ALT after the foreground workaround: " + ex.Message);
            }
        }
    }
}
