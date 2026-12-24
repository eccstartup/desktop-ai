# native/win — Windows desktop helper

`zhiliao-win-helper.exe` is a long-lived C# process that gives the Electron main process the
Windows equivalents of the macOS `ax.ts` / `input.ts` / `selection.ts` / app-activation helpers:
UI Automation snapshots and actions, `SendInput` mouse/keyboard/text, foreground/window
enumeration, app activation/launching, and selected-text reading.

The wire contract is [PROTOCOL.md](PROTOCOL.md). **That file is the contract the Electron client
targets**; this README is only architecture and maintenance notes.

## Why a helper process

- UIA/COM initialization and ProxyFactory round-trips are too expensive to pay on every action
  from a fresh PowerShell process; a persistent STA process keeps a warm UIA connection and
  handles one JSON line at a time.
- A plain .NET Framework 4.8 executable is present on every Windows 11 machine. It compiles with
  the in-box `csc.exe`; nothing has to be installed on the user's machine and no NuGet packages
  or native Node addons are needed.
- The helper has no network listener and no window. It reads inherited stdin, writes inherited
  stdout, and logs to stderr only. Electron owns its lifetime; EOF on stdin ends it.

## Source layout

| File | Responsibility |
| --- | --- |
| `Program.cs` | `[STAThread]` entry point, stdin/stdout loop, request validation, response envelope, command dispatch, `ping`, logging, exception-to-error mapping. |
| `JsonLine.cs` | `JavaScriptSerializer` wrapper and typed argument accessors (`JsonArgs`) with `BAD_REQUEST` on bad types/ranges. |
| `Native.cs` | All `user32`/`kernel32`/`advapi32`/`dwmapi` P/Invoke declarations, the `INPUT` union, constants. |
| `Dpi.cs` | One-time DPI awareness setup: manifest plus `SetProcessDpiAwarenessContext(-4)`, fallback `SetProcessDPIAware()`, result query. |
| `Elevation.cs` | Token-elevation detection for the helper and target processes; `ELEVATED_TARGET` gate. |
| `Apps.cs` | App labels (`FileDescription`/process name), visible-window enumeration, `foreground`, `windows`, app matching and activation (`app.activate`), Start Menu/App Paths/ShellExecute launcher (`app.launch`). |
| `Input.cs` | `input.mouse`, `input.drag`, `input.scroll`, `input.key` chord parser and key map, `input.type`, `SendInput` batching, helper used by the activation ALT-key attempt. |
| `Uia.cs` | UIA availability check and guarded property/pattern accessors (cached-first, then `Current`), frame conversion from `System.Windows.Rect` to plain numbers. |
| `UiaSnapshot.cs` | ControlView walker for `uia.snapshot` (keep filter, paths, limits), path re-resolution and operations for `uia.act`, the mac-compatible hash walk for `uia.fingerprint`. |
| `Selection.cs` | `selection.read` via the UIA focused element and `TextPattern.GetSelection()`. |
| `ScreenCapture.cs` | `screen.grab`: GDI desktop capture fallback (physical-pixel rect, PNG data URL). |
| `app.manifest` | `asInvoker`, supported-OS list (Windows 10/11), Per-Monitor V2 DPI awareness. |
| `PROTOCOL.md` | Wire contract: every command, arg, result, error code, semantics, limits and build notes. |

All `.cs` files are compiled together into a single executable; there are no generated files or
third-party dependencies.

## Request lifecycle

1. `Main` sets up DPI awareness, stderr logging and UIA initialization, then opens UTF-8 (no BOM)
   readers/writers over the inherited stdio handles. It records `elevated`, `dpiAware`, `uia`
   for `ping`.
2. Each non-empty stdin line is deserialized, validated (`id`, `cmd`, `args`), dispatched to one
   handler, and answered with exactly one line on stdout. A malformed line or a bad argument
   produces a structured error; the loop continues. Unexpected exceptions are logged with a
   stack trace to stderr and converted to `FAILED`.
3. Handlers are synchronous and sequential. A `SendInput` or UIA call that blocks will therefore
   block later requests; the client has its own per-request timeout and can restart the helper.
   `timeoutMs` in UIA commands is cooperative (checked between nodes), not a cancellation token.
4. When stdin hits EOF, `Main` flushes and exits 0.

No element references survive a request. `uia.act` re-resolves the element from the window root
using the ControlView child-index `path` captured in the snapshot; this is the same design as the
macOS JXA helper, which cannot keep `AXUIElement` references across its short-lived processes.

## UIA tree semantics (the part to be careful with)

- Traversal always uses `TreeWalker.ControlViewWalker`. The complete ControlView tree determines
  sibling indices for `path`, regardless of what the snapshot emits.
- `uia.snapshot` applies a mac-style `keep()` filter (ported from `src/main/ax.ts`):
  actionable nodes and named/valued standard controls. Containers are dropped, IDs belong only
  to emitted nodes, and the root window is not special-cased. This keeps the model-facing tree
  small. Closely related: `AxNode`/`describeNodes` still expects mac action names, so the helper
  emits `AXPress`/`AXSetValue` even though UIA pattern names differ.
- Offscreen nodes are not emitted and their subtrees are not traversed, but their sibling index
  still counts. The root is traversed even if offscreen so that an offscreen/minimized root can
  still expose visible controls; the root is emitted only if it passes the filter.
- `uia.act` never applies the keep filter. Its path walk is intentionally the same walker and
  indexing as the snapshot.
- `uia.fingerprint` intentionally uses different semantics (like the mac version): no keep
  filter, no offscreen skipping, every ControlView node counted, root always counted. It hashes
  role/name/value the same way as `ax.ts` and returns `"acc:count"`. Changes to one gate must not
  be copied blindly to the other.
- A UIA cache request supplies `Name`, `ControlType`, `BoundingRectangle`, `IsEnabled`,
  `IsOffscreen` and the value/action patterns for the snapshot and a smaller set for the
  fingerprint. Every accessor has a `Cached` → `Current` fallback, and cache setup failure simply
  degrades to uncached reads. Per-node property/pattern exceptions are swallowed so one exotic
  control cannot abort the walk; the window itself is rechecked with `IsWindow` after the walk.

## Elevation and UIPI

The helper is launched `asInvoker`. It detects whether it is itself elevated with
`TokenElevation`, and detects the target process's elevation with the same token API. When the
helper is not elevated and the target is, UIA snapshot/act/fingerprint, selection reading and all
`input.*` commands fail fast with `ELEVATED_TARGET` before touching the UI. Access-denied while
querying another process's token is treated as elevated. `app.activate` is exempt because
`SetForegroundWindow` itself is not blocked by UIPI; its follow-up commands surface the error.
When the helper is elevated, the guard is disabled (it cannot distinguish higher-integrity
targets such as SYSTEM/protected processes without more work).

`ping` reports the helper's elevation so the UI can offer "restart as administrator". The
helper never auto-elevates and never tries to circumvent UIPI.

## Foreground activation

`app.activate` handles three selectors with precedence `hwnd` > `pid` > `app` (the `hwnd` form
was added so UIA actions run against the exact window that was snapshotted). For `pid`/`app` it
enumerates visible, non-cloaked top-level windows and chooses the best by title presence and
ownership while preserving Z order.

The activation sequence restores/shows the window, then tries `AttachThreadInput` (to the
foreground and target threads) + `BringWindowToTop` + `SetForegroundWindow` + `SetFocus`. If
that fails it presses ALT, retries, and releases ALT. Success is *only* accepted when
`GetForegroundWindow()` equals the target, polled for roughly a second. Failure is
`FOREGROUND_DENIED`; the helper never clicks after a failed switch. The helper has no window of
its own, so the mac approach of hiding/showing its own stage window first is not applicable.

## Coordinates and DPI

The process is Per-Monitor V2 aware through the manifest and a runtime
`SetProcessDpiAwarenessContext(-4)` call (with fallback). UIA `BoundingRectangle` frames and
pointer coordinates are therefore physical pixels against the virtual-desktop origin, which
may be negative on multi-monitor setups. `input.mouse` / `input.drag` move through
`SetCursorPos(x, y)` and verify `GetCursorPos()` so fractional DPI does not lose a pixel to
normalization. If that is refused they fall back to the standard `SendInput` absolute formula
`(x - virtualLeft) * 65535 / (virtualWidth - 1)` and clamp to the virtual desktop. Electron is
responsible for converting its DIP coordinates at the platform boundary; the helper does not
know about DIPs.

## Building

Use `scripts/build-win-helper.ps1` on Windows (PowerShell 5.1+; no external modules):

```powershell
powershell.exe -ExecutionPolicy Bypass -File scripts\build-win-helper.ps1
```

It creates `native/bin`, locates the framework `csc.exe`, resolves
`UIAutomationClient.dll` / `UIAutomationTypes.dll` / `WindowsBase.dll` from the framework/WPF
folders or reference-assembly folders, compiles every `native/win/*.cs` with the manifest, and
replaces `native/bin/zhiliao-win-helper.exe` through a temporary file. The script fails with a
clear message if the compiler or UIA assemblies are missing and refuses to run on non-Windows
hosts. See PROTOCOL.md for the exact compiler switches and packaging path.

No helper binary is produced on this repository's macOS development host: the build script is
the authoritative way to produce the exe on Windows.

## Manual smoke checklist (on a Windows 11 machine)

The helper can be exercised without Electron by piping JSON lines into it. UTF-8 is required;
in PowerShell use `chcp 65001` or write a small Node script that spawns the exe. Send one request
per line and read one response per line.

Suggested order:

1. `{"id":1,"cmd":"ping"}` — expect `version:1`, `uia:true`, `dpiAware:true`, `elevated:false`.
2. `foreground` / `windows` — check app labels and Z order; start/close Notepad and check the
   list updates.
3. `app.activate` by `pid` and by newly added `hwnd`; minimize Notepad and confirm it restores
   and the returned window is the foreground one. Try from a background helper with the
   foreground lock active.
4. `{"id":4,"cmd":"app.launch","args":{"target":"notepad"}}` — should find the Start Menu
   shortcut or App Paths entry. Also try a URL and an existing file.
5. `uia.snapshot` on Notepad: `Edit` should appear with `AXSetValue`, and its path must contain
   only ControlView indices. Add a button/pane scenario to confirm filtered siblings still
   advance paths. Check `frame` values at 100% and 150% scaling and on a monitor to the left of
   the primary (negative coordinates).
6. `uia.act` with a snapshot path: `set_value`, then `read` to verify the value; `press` a
   button and check window/element-gone handling; `focus`. Try a stale path to get
   `ELEMENT_NOT_FOUND` and close the window to get `WINDOW_GONE`.
7. `uia.fingerprint` twice while typing/animating — `fp` should change, then settle. Compare
   the hash computation against `src/main/ax.ts` as a sanity check.
8. `input.mouse` left/right and double click on a known control; `input.drag` a slider or text
   selection at 100% and 150%; `input.scroll` both signs to
   confirm direction; `input.key` with Ctrl+C, Alt+Tab, Shift+Enter, F5, Esc, Tab, space,
   arrows, Ctrl++ ; `input.type` with ASCII, CJK and an emoji (surrogate pair).
9. `selection.read` in Notepad, WordPad and Chrome with a text selection; expect either the
   text or `""` (never a hard failure except UIA init). Run against an elevated Notepad and
   expect `ELEVATED_TARGET`; after starting an elevated helper, `ping.elevated` is true.
10. Leave an idle session running for a while; stderr should contain only startup/error logs and
    stdout must contain exactly one line per request.

## Known gaps / follow-ups

- No OCR, TTS, screen capture or input-blocking primitives in this helper (planned separately;
  see `docs/windows-plan.md`).
- UWP/AUMID app launching and package-aware process/app names are not implemented.
- `ping` does not report OCR language packs or TTS voices; those belong to the OCR/TTS commands
  when they land.
- The helper is unsigned, so SmartScreen may warn on first launch of a distributed build.
- `TIMEOUT` is a client-side code in v1; the helper uses partial results plus `truncated` for
  snapshot limits and never interrupts a blocking UIA call.
