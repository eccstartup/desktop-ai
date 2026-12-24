using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;

namespace ZhiliaoWinHelper
{
    internal sealed class HelperException : Exception
    {
        public string Code { get; private set; }

        public HelperException(string code, string message)
            : base(message)
        {
            Code = code;
        }
    }

    internal static class Log
    {
        private static readonly object Sync = new object();
        private static StreamWriter _writer;

        public static void Init(StreamWriter writer)
        {
            _writer = writer;
        }

        public static void Write(string message)
        {
            lock (Sync)
            {
                try
                {
                    if (_writer == null) return;
                    _writer.Write(DateTime.UtcNow.ToString("HH:mm:ss.fff"));
                    _writer.Write("Z [win-helper] ");
                    _writer.Write(message ?? string.Empty);
                    _writer.Write('\n');
                }
                catch (Exception)
                {
                }
            }
        }
    }

    internal static class Program
    {
        private static StreamReader _input;
        private static StreamWriter _output;

        [STAThread]
        private static int Main()
        {
            bool dpiAware = false;
            try
            {
                dpiAware = Dpi.Initialize();
            }
            catch (Exception)
            {
                dpiAware = false;
            }

            StreamWriter stderrWriter = null;
            try
            {
                stderrWriter = new StreamWriter(Console.OpenStandardError(), new UTF8Encoding(false), 4096);
                stderrWriter.AutoFlush = true;
            }
            catch (Exception)
            {
                stderrWriter = null;
            }
            Log.Init(stderrWriter);

            bool uiaAvailable = false;
            try
            {
                uiaAvailable = Uia.Initialize();
            }
            catch (Exception ex)
            {
                Log.Write("UIA initialization threw: " + ex.GetType().Name + ": " + ex.Message);
                uiaAvailable = false;
            }

            try
            {
                _input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false), true, 65536);
                _output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 4096);
                _output.AutoFlush = true;
            }
            catch (Exception ex)
            {
                Log.Write("could not open stdin/stdout: " + ex.GetType().Name + ": " + ex.Message);
                return 2;
            }

            Log.Write("started; dpiAware=" + dpiAware.ToString() + " uia=" + uiaAvailable.ToString() + " elevated=" + Elevation.SelfElevated.ToString());

            try
            {
                string line;
                while ((line = _input.ReadLine()) != null)
                {
                    if (line.Length == 0) continue;
                    if (line.Trim().Length == 0) continue;
                    bool stillOpen = ProcessLine(line);
                    if (!stillOpen) break;
                }
            }
            catch (Exception ex)
            {
                Log.Write("fatal: " + ex.GetType().Name + ": " + ex.Message);
            }
            finally
            {
                try
                {
                    if (_output != null) _output.Flush();
                }
                catch (Exception)
                {
                }
            }
            return 0;
        }

        private static bool ProcessLine(string line)
        {
            object rawId = null;
            Dictionary<string, object> request;

            try
            {
                object parsed = Json.Deserialize(line);
                request = parsed as Dictionary<string, object>;
                if (request == null)
                {
                    return WriteError(null, "BAD_REQUEST", "The request must be a JSON object.");
                }
                object idValue;
                if (!request.TryGetValue("id", out idValue) || !IsValidId(idValue))
                {
                    return WriteError(null, "BAD_REQUEST", "The request 'id' must be a number or a string.");
                }
                rawId = idValue;
            }
            catch (Exception ex)
            {
                return WriteError(null, "BAD_REQUEST", "Invalid JSON request: " + Shorten(ex.Message, 300));
            }

            object cmdValue;
            if (!request.TryGetValue("cmd", out cmdValue) || !(cmdValue is string) || ((string)cmdValue).Trim().Length == 0)
            {
                return WriteError(rawId, "BAD_REQUEST", "The request 'cmd' must be a non-empty string.");
            }
            string cmd = ((string)cmdValue).Trim();

            Dictionary<string, object> args = new Dictionary<string, object>();
            object argsValue;
            if (request.TryGetValue("args", out argsValue) && argsValue != null)
            {
                Dictionary<string, object> objectArgs = argsValue as Dictionary<string, object>;
                if (objectArgs == null)
                {
                    return WriteError(rawId, "BAD_REQUEST", "The request 'args' must be an object when present.");
                }
                args = objectArgs;
            }

            try
            {
                Dictionary<string, object> result = Dispatch(cmd, args);
                return WriteResult(rawId, result);
            }
            catch (HelperException ex)
            {
                return WriteError(rawId, ex.Code, ex.Message);
            }
            catch (Exception ex)
            {
                Log.Write("command " + cmd + " failed: " + ex.GetType().FullName + ": " + ex.Message);
                Log.Write(ex.StackTrace ?? string.Empty);
                return WriteError(rawId, "FAILED", Shorten(ex.GetType().Name + ": " + ex.Message, 500));
            }
        }

        private static bool IsValidId(object value)
        {
            return value is int || value is long || value is decimal || value is double || value is float || value is string;
        }

        private static Dictionary<string, object> Dispatch(string cmd, Dictionary<string, object> args)
        {
            switch (cmd)
            {
                case "ping":
                    return Ping();
                case "foreground":
                    return Apps.ForegroundCommand();
                case "windows":
                    return Apps.WindowsCommand();
                case "app.activate":
                    return Apps.ActivateCommand(args);
                case "app.launch":
                    return Apps.LaunchCommand(args);
                case "uia.snapshot":
                    return UiaSnapshot.SnapshotCommand(args);
                case "uia.act":
                    return UiaSnapshot.ActCommand(args);
                case "uia.fingerprint":
                    return UiaSnapshot.FingerprintCommand(args);
                case "input.mouse":
                    return Input.MouseCommand(args);
                case "input.drag":
                    return Input.DragCommand(args);
                case "input.scroll":
                    return Input.ScrollCommand(args);
                case "input.key":
                    return Input.KeyCommand(args);
                case "input.type":
                    return Input.TypeCommand(args);
                case "selection.read":
                    return Selection.ReadCommand();
                case "screen.grab":
                    return ScreenCapture.GrabCommand(args);
                default:
                    throw new HelperException("UNSUPPORTED", "Unsupported command: " + cmd);
            }
        }

        private static Dictionary<string, object> Ping()
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["version"] = 1;
            result["os"] = OsDescription();
            result["elevated"] = Elevation.SelfElevated;
            result["dpiAware"] = Dpi.Aware;
            result["uia"] = Uia.IsAvailable;
            result["helperPath"] = HelperPath();
            return result;
        }

        private static string OsDescription()
        {
            try
            {
                string text = Environment.OSVersion.VersionString;
                const string ntPrefix = "Microsoft Windows NT ";
                const string windowsPrefix = "Microsoft Windows ";
                if (text.StartsWith(ntPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    text = "Windows " + text.Substring(ntPrefix.Length);
                }
                else if (text.StartsWith(windowsPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    text = "Windows " + text.Substring(windowsPrefix.Length);
                }
                else if (!text.StartsWith("Windows", StringComparison.OrdinalIgnoreCase))
                {
                    text = "Windows " + text;
                }
                return text;
            }
            catch (Exception)
            {
                return "Windows";
            }
        }

        private static string HelperPath()
        {
            try
            {
                string location = Assembly.GetExecutingAssembly().Location;
                if (!string.IsNullOrEmpty(location)) return location;
            }
            catch (Exception)
            {
            }
            try
            {
                string module = Process.GetCurrentProcess().MainModule.FileName;
                if (!string.IsNullOrEmpty(module)) return module;
            }
            catch (Exception)
            {
            }
            try
            {
                string[] commandLine = Environment.GetCommandLineArgs();
                if (commandLine.Length > 0) return commandLine[0];
            }
            catch (Exception)
            {
            }
            return string.Empty;
        }

        private static bool WriteResult(object id, Dictionary<string, object> result)
        {
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["id"] = id;
            response["ok"] = true;
            response["result"] = result;
            try
            {
                return WriteRaw(Json.Serialize(response));
            }
            catch (Exception ex)
            {
                Log.Write("response serialization failed: " + ex.GetType().Name + ": " + ex.Message);
                return WriteError(id, "FAILED", "The response could not be serialized.");
            }
        }

        private static bool WriteError(object id, string code, string message)
        {
            Dictionary<string, object> error = new Dictionary<string, object>();
            error["code"] = code;
            error["message"] = SanitizeMessage(message);
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["id"] = id;
            response["ok"] = false;
            response["error"] = error;
            try
            {
                return WriteRaw(Json.Serialize(response));
            }
            catch (Exception)
            {
                return WriteRaw("{\"id\":null,\"ok\":false,\"error\":{\"code\":\"FAILED\",\"message\":\"Internal protocol serialization failure.\"}}");
            }
        }

        private static bool WriteRaw(string json)
        {
            if (_output == null) return false;
            try
            {
                _output.Write(json);
                _output.Write('\n');
                _output.Flush();
                return true;
            }
            catch (Exception ex)
            {
                Log.Write("stdout write failed: " + ex.GetType().Name + ": " + ex.Message);
                return false;
            }
        }

        private static string SanitizeMessage(string message)
        {
            if (string.IsNullOrEmpty(message)) return "Unknown error.";
            StringBuilder builder = new StringBuilder(message.Length);
            for (int i = 0; i < message.Length; i++)
            {
                char ch = message[i];
                if (ch == '\r' || ch == '\n' || ch == '\t') builder.Append(' ');
                else if (ch < ' ') builder.Append(' ');
                else builder.Append(ch);
            }
            string clean = builder.ToString().Trim();
            if (clean.Length == 0) clean = "Unknown error.";
            return Shorten(clean, 800);
        }

        private static string Shorten(string text, int max)
        {
            if (text == null) return string.Empty;
            string singleLine = text.Replace('\r', ' ').Replace('\n', ' ');
            if (singleLine.Length <= max) return singleLine;
            return singleLine.Substring(0, max) + "...";
        }
    }
}
