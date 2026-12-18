using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;

namespace ZhiliaoWinHelper
{
    /// <summary>
    /// GDI desktop capture fallback for Electron's desktopCapturer. Coordinates are physical
    /// screen pixels (virtual-desktop origin may be negative). The Electron side passes the
    /// physical rect of the display it wants; omitting them captures the whole virtual desktop.
    /// </summary>
    internal static class ScreenCapture
    {
        public static Dictionary<string, object> GrabCommand(Dictionary<string, object> args)
        {
            int virtualLeft = Native.GetSystemMetrics(Native.SM_XVIRTUALSCREEN);
            int virtualTop = Native.GetSystemMetrics(Native.SM_YVIRTUALSCREEN);
            int virtualWidth = Native.GetSystemMetrics(Native.SM_CXVIRTUALSCREEN);
            int virtualHeight = Native.GetSystemMetrics(Native.SM_CYVIRTUALSCREEN);
            if (virtualWidth <= 0 || virtualHeight <= 0)
            {
                throw new HelperException("FAILED", "The virtual desktop size is not available.");
            }

            int x = JsonArgs.GetIntOption(args, "x") ?? virtualLeft;
            int y = JsonArgs.GetIntOption(args, "y") ?? virtualTop;
            int width = JsonArgs.GetIntOption(args, "width") ?? virtualWidth;
            int height = JsonArgs.GetIntOption(args, "height") ?? virtualHeight;
            if (width <= 0 || height <= 0)
            {
                throw new HelperException("BAD_REQUEST", "screen.grab 'width' and 'height' must be positive.");
            }
            if ((long)width * height > 100000000L)
            {
                throw new HelperException("BAD_REQUEST", "screen.grab region is too large.");
            }

            // Clamp to the virtual desktop so CopyFromScreen never reads outside it.
            int left = Math.Max(x, virtualLeft);
            int top = Math.Max(y, virtualTop);
            int right = Math.Min(x + width, virtualLeft + virtualWidth);
            int bottom = Math.Min(y + height, virtualTop + virtualHeight);
            if (right <= left || bottom <= top)
            {
                throw new HelperException("BAD_REQUEST", "screen.grab region is outside the virtual desktop.");
            }
            width = right - left;
            height = bottom - top;

            try
            {
                using (Bitmap bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb))
                {
                    using (Graphics graphics = Graphics.FromImage(bitmap))
                    {
                        graphics.CopyFromScreen(left, top, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
                    }
                    using (MemoryStream stream = new MemoryStream())
                    {
                        bitmap.Save(stream, ImageFormat.Png);
                        Dictionary<string, object> result = new Dictionary<string, object>();
                        result["dataUrl"] = "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
                        result["width"] = width;
                        result["height"] = height;
                        result["x"] = left;
                        result["y"] = top;
                        return result;
                    }
                }
            }
            catch (Exception ex)
            {
                throw new HelperException("FAILED", "screen.grab failed: " + ex.Message);
            }
        }
    }
}
