using System;
using System.Collections.Generic;
using System.Web.Script.Serialization;

namespace ZhiliaoWinHelper
{
    internal static class Json
    {
        private const int MaxJsonLength = 64 * 1024 * 1024;

        public static string Serialize(object value)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = MaxJsonLength;
            return serializer.Serialize(value);
        }

        public static object Deserialize(string json)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = MaxJsonLength;
            return serializer.DeserializeObject(json);
        }
    }

    internal static class JsonArgs
    {
        public static string GetOptionalString(Dictionary<string, object> args, string key)
        {
            object value;
            if (args == null || !args.TryGetValue(key, out value) || value == null) return null;
            string text = value as string;
            if (text == null)
            {
                throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be a string.");
            }
            return text;
        }

        public static string RequireString(Dictionary<string, object> args, string key)
        {
            string text = GetOptionalString(args, key);
            if (text == null)
            {
                throw new HelperException("BAD_REQUEST", "Missing string argument '" + key + "'.");
            }
            return text;
        }

        public static int? GetIntOption(Dictionary<string, object> args, string key)
        {
            long? value = GetLongOption(args, key);
            if (!value.HasValue) return null;
            if (value.Value < int.MinValue || value.Value > int.MaxValue)
            {
                throw new HelperException("BAD_REQUEST", "Argument '" + key + "' is out of range.");
            }
            return (int)value.Value;
        }

        public static long? GetLongOption(Dictionary<string, object> args, string key)
        {
            object value;
            if (args == null || !args.TryGetValue(key, out value) || value == null) return null;
            return ConvertToLong(value, key);
        }

        public static double? GetDoubleOption(Dictionary<string, object> args, string key)
        {
            object value;
            if (args == null || !args.TryGetValue(key, out value) || value == null) return null;
            if (value is int) return (double)(int)value;
            if (value is long) return (double)(long)value;
            if (value is decimal) return (double)(decimal)value;
            if (value is double)
            {
                double number = (double)value;
                if (double.IsNaN(number) || double.IsInfinity(number))
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be a finite number.");
                }
                return number;
            }
            if (value is float) return (double)(float)value;
            throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be a number.");
        }

        public static int[] GetIntArrayOption(Dictionary<string, object> args, string key)
        {
            object value;
            if (args == null || !args.TryGetValue(key, out value) || value == null) return null;
            object[] items = value as object[];
            if (items == null)
            {
                throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be an array of integers.");
            }
            int[] result = new int[items.Length];
            for (int i = 0; i < items.Length; i++)
            {
                if (items[i] == null)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must contain only integers.");
                }
                long number = ConvertToLong(items[i], key);
                if (number < int.MinValue || number > int.MaxValue)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' contains a value that is out of range.");
                }
                result[i] = (int)number;
            }
            return result;
        }

        private static long ConvertToLong(object value, string key)
        {
            if (value is int) return (int)value;
            if (value is long) return (long)value;
            if (value is short) return (short)value;
            if (value is byte) return (byte)value;
            if (value is sbyte) return (sbyte)value;
            if (value is ushort) return (ushort)value;
            if (value is uint) return (uint)value;
            if (value is decimal)
            {
                decimal number = (decimal)value;
                if (decimal.Truncate(number) != number)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be an integer.");
                }
                if (number < long.MinValue || number > long.MaxValue)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' is out of range.");
                }
                return (long)number;
            }
            if (value is double)
            {
                double number = (double)value;
                if (double.IsNaN(number) || double.IsInfinity(number) || Math.Floor(number) != number)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be an integer.");
                }
                if (number < -9223372036854775808.0 || number >= 9223372036854775808.0)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' is out of range.");
                }
                return (long)number;
            }
            if (value is float)
            {
                float number = (float)value;
                if (float.IsNaN(number) || float.IsInfinity(number) || Math.Floor((double)number) != (double)number)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be an integer.");
                }
                if ((double)number < -9223372036854775808.0 || (double)number >= 9223372036854775808.0)
                {
                    throw new HelperException("BAD_REQUEST", "Argument '" + key + "' is out of range.");
                }
                return (long)number;
            }
            throw new HelperException("BAD_REQUEST", "Argument '" + key + "' must be an integer.");
        }
    }
}
