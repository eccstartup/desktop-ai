# zhiliao-win-helper protocol (v1)

**This file is the contract the Electron client targets.** It documents exactly what
`native/win/zhiliao-win-helper.exe` accepts and returns. The C# source under `native/win/` is the
reference implementation; if the two ever disagree, fix both in the same change.

The helper is a long-lived Windows-only process spawned by the Electron main process. It owns
Windows UI Automation (UIA), `SendInput`, foreground/window management, app launching and
selection reading. It is not a server: it listens on no port and only reads its inherited stdin.

## Transport

- **stdin** carries requests, **stdout** carries responses. Both are UTF-8 **without a BOM**.
- One JSON value per line, terminated by `\n` (`\r\n` is tolerated on input). A request line may
  be empty and ignored. A response is never pretty-printed and always ends with `\n`.
- **stderr** is the only log stream. Protocol output never appears on stderr and logs never
  appear on stdout.
- Requests are processed **one at a time, in arrival order**. A slow command (`uia.snapshot`,
  `uia.act`, `app.activate`, `input.type`) delays later requests; the client enforces per-request
  timeouts (and maps its own timeout to `TIMEOUT`).
- The helper runs on a single `[STAThread]` main thread, as UIA/COM require.
- The helper exits with code `0` when stdin reaches EOF (the Electron parent normally closes the
  pipe on quit). A broken stdout pipe is treated as the parent disappearing.
- JSON is parsed/serialized with `System.Web.Script.Serialization.JavaScriptSerializer`. A
  single request or response JSON value is capped at 64 MiB. Huge UIA `value` strings are not
  truncated by the helper, so the cap is a hard failure, not a silent truncation.

### Request

```json
{"id": 12, "cmd": "foreground", "args": {}}
```

- `id`: required, JSON number or string. Echoed verbatim in the response.
- `cmd`: required, non-empty string.
- `args`: optional object; absent or `null` is treated as `{}`. A non-object is `BAD_REQUEST`.
- Unknown `args` keys are ignored. A malformed line, a non-object request, or a missing/invalid
  `id` produces an error response with `"id": null` (the client will normally ignore it), and the
  helper keeps running. A request with a valid `id` but a bad `cmd` is answered with that `id`.

### Response

Success:

```json
{"id": 12, "ok": true, "result": { ... }}
```

Failure:

```json
{"id": 12, "ok": false, "error": {"code": "WINDOW_GONE", "message": "The target window no longer exists."}}
```

`error.message` is human-readable, never contains raw newlines, and is capped at 800 characters.

### Error codes

| Code | Meaning / when the helper emits it |
| --- | --- |
| `BAD_REQUEST` | Malformed request envelope, unknown/ill-typed/invalid argument, missing required argument, or an unknown key/modifier in `input.key`. |
| `UNSUPPORTED` | `cmd` is a well-formed string but not one of the 14 commands below. |
| `NOT_FOUND` | `app.launch` could not find/open the target (Win32 errors 2, 3, 267, 1155, or .NET file-not-found). |
| `ELEMENT_NOT_FOUND` | `uia.act` could not resolve the supplied ControlView path; the UI changed since the snapshot. |
| `ELEVATED_TARGET` | Helper is **not** elevated and the relevant process is elevated. Used by `uia.snapshot`, `uia.act`, `uia.fingerprint`, `selection.read`, and all `input.*`. Not used by `app.activate`. |
| `FOREGROUND_DENIED` | `foreground` found no foreground window, or `app.activate` could not verify `GetForegroundWindow()` after its attempts. |
| `UIA_UNAVAILABLE` | Windows UI Automation could not be initialized (`ping.uia == false`). |
| `WINDOW_GONE` | The supplied/target `hwnd` is no longer a window, the window closed mid-command, no foreground window exists where one is required, or the `hwnd` passed to `app.activate` no longer exists. |
| `TIMEOUT` | Reserved in v1: the helper does **not** emit it. Tree traversal uses limits plus `truncated`/partial results instead; the Electron client enforces request timeouts and synthesizes `TIMEOUT`. |
| `FAILED` | Internal failure: a UIA operation threw, `SendInput` injected fewer events than requested, the response could not be serialized, or the launch failed for a reason other than not-found. |

Client-only helper codes (`HELPER_MISSING`, `HELPER_ERROR`, `HELPER_EXITED`, `HELPER_STOPPED`)
are produced by the Electron client and are not part of this wire protocol.

## Common conventions

- **`hwnd`** is a JSON integer (`IntPtr.ToInt64()`). **`pid`** is a JSON integer. Values fit
  JavaScript numbers.
- **`app`** is a friendly label: the process's `FileVersionInfo.FileDescription` when it can be
  read (e.g. `Notepad`, `Google Chrome`), otherwise the process name. A trailing `.exe` is
  stripped from both. The label is localized on localized Windows installs. Clients that compare
  app names should compare case-insensitively and through `app.activate`'s matching rules.
- **Coordinates and frames are physical screen pixels** with the virtual-desktop origin (which can
  be negative). The helper declares Per-Monitor V2 DPI awareness in its manifest and also calls
  `SetProcessDpiAwarenessContext(-4)` at startup, falling back to `SetProcessDPIAware()`.
- Window titles come from `GetWindowText` (up to 65 535 UTF-16 units).
- The helper skips its own process when enumerating windows. It has no visible window of its own.
- Integer arguments accept any JSON number with an integral value; a fractional number is
  `BAD_REQUEST`. `number` arguments accept integer or fractional JSON numbers. `NaN`/infinity are
  not representable in JSON and are rejected if somehow present.
- UIA tree navigation always uses `TreeWalker.ControlViewWalker`. A node's `path` is the
  sequence of **ControlView child indices** (zero-based, all siblings counted, whether or not they
  are kept/filtered/offscreen) from the window root. Path `[]` is the window root itself.
- `uia.snapshot` and `uia.act` verify the window still exists before doing work; both also check
  again after the operation if it failed. `uia.snapshot`/`uia.fingerprint` verify it exists at the
  end too, and return `WINDOW_GONE` if it closed mid-walk. `uia.act` deliberately does **not** turn
  a successful action that closed the window into an error.

### Elevation rule (`ELEVATED_TARGET`)

- The helper records whether **itself** is elevated using
  `OpenProcessToken(GetCurrentProcess())` + `GetTokenInformation(TokenElevation)`
  (`ping.elevated`), falling back to `WindowsPrincipal.IsInRole(Administrator)` only if the token
  call fails.
- For another process it uses `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)`, then
  `OpenProcessToken(TOKEN_QUERY)` + `GetTokenInformation(TokenElevation)`. If access is denied at
  either step, the target is treated as elevated (a medium-integrity helper could not drive it
  through UIPI anyway).
- `ELEVATED_TARGET` is returned only when **the helper is not elevated** and the relevant process
  **is** elevated. It is checked before UIA is used and before any input is sent:
  - `uia.snapshot` / `uia.act` / `uia.fingerprint`: the target window's process (the window from
    `hwnd`, or the foreground window when `hwnd` is omitted).
  - `selection.read`: the foreground window's process.
  - `input.mouse`, `input.scroll`, `input.key`, `input.type`: the foreground window's process at
    the time of the request (no foreground window means no elevation error).
- When the helper itself is elevated, this guard never fires. UIPI can still block input to a
  process with an even higher integrity level; v1 does not detect that.
- `app.activate` intentionally does **not** fail for elevation and does not return
  `ELEVATED_TARGET`: `SetForegroundWindow` is not blocked by UIPI, so activation is allowed and
  the following `uia.*`/`input.*` call reports `ELEVATED_TARGET` if interaction is impossible.

## Commands

Implementations: `ping` in `Program.cs`; `foreground`/`windows`/`app.*` in `Apps.cs`;
`uia.*` in `UiaSnapshot.cs`; `input.*` in `Input.cs`; `selection.read` in `Selection.cs`.

---

### `ping`

Args: none (ignored).

Result:

```json
{
  "version": 1,
  "os": "Windows 10.0.26100.0",
  "elevated": false,
  "dpiAware": true,
  "uia": true,
  "helperPath": "C:\\Program Files\\Zhiliao\\resources\\zhiliao-win-helper.exe"
}
```

| Field | Meaning |
| --- | --- |
| `version` | Protocol/helper version, currently `1`. |
| `os` | `Windows <version string>` derived from `Environment.OSVersion` (the manifest opts into real OS version reporting). |
| `elevated` | Whether this helper process runs elevated (TokenElevation, see above). Not whether the target is elevated. |
| `dpiAware` | True when the process ended up DPI aware (Per-Monitor V2 preferred, then per-monitor/system). |
| `uia` | Whether UIA could be initialized at startup. If false, `uia.*` and `selection.read` return `UIA_UNAVAILABLE`. |
| `helperPath` | Full path of the running helper executable. |

Errors: none in normal operation.

---

### `foreground`

Args: none (ignored).

Result:

```json
{"hwnd": 132456, "pid": 4242, "app": "Notepad", "title": "Untitled - Notepad"}
```

No `foreground` field. If there is no usable foreground window, fails with `FOREGROUND_DENIED`.
A window with an empty title is still returned here (unlike `windows`).

---

### `windows`

Args: none (ignored).

Result:

```json
{"windows": [
  {"hwnd": 132456, "pid": 4242, "app": "Notepad", "title": "Untitled - Notepad", "foreground": true},
  {"hwnd": 789012, "pid": 5151, "app": "Google Chrome", "title": "Example - Google Chrome", "foreground": false}
]}
```

- Enumerates via `EnumWindows` in Z order (topmost first), excluding the helper's own process.
- Includes only **visible, non-empty-title** top-level windows. Windows cloaked by DWM
  (`DWMWA_CLOAKED`, typically windows on other virtual desktops or suspended UWP windows) are
  excluded. Minimized windows are still `IsWindowVisible`, so they are included.
- `foreground` is true for the window returned by `GetForegroundWindow()`.
- `app` follows the common app-label rule above; for some UWP apps it will be
  `ApplicationFrameHost`.
- Errors: none in normal operation (`FAILED` only for unexpected internal failures).

---

### `app.activate`

Args: one of `hwnd`, `pid`, `app` is required. Precedence when several are supplied:
**`hwnd` > `pid` > `app`**. `app` is the string name; `pid` is a positive integer; `hwnd` is a
positive integer (typically a top-level window handle from a snapshot, `foreground`, or
`windows`).

```json
{"hwnd": 132456, "pid": 4242, "app": "Notepad", "title": "Untitled - Notepad"}
```

Behavior:

- **`hwnd`**: verify it is a window; if it is a child, use `GetAncestor(hwnd, GA_ROOT)`; verify
  again. This exact window is activated even if its title is empty or it is hidden (it is shown).
  A missing/destroyed window is `WINDOW_GONE` (not `APP_NOT_FOUND`).
- **`pid`**: choose the best visible top-level window whose process id equals `pid`. Selection
  prefers titled windows over untitled, then unowned windows (`GetWindow(hwnd, GW_OWNER) == 0`)
  over owned ones, preserving Z order among equals. No window → `APP_NOT_FOUND`.
- **`app`**: choose the best visible top-level window whose process matches, case-insensitively,
  ignoring a trailing `.exe`: process name, main-module file name, `FileDescription`, or
  `OriginalFilename`. If no process matches, a last-resort pass accepts a window whose **title
  contains** the app string (with a trailing `.exe` removed); titling/ownership scoring applies.
  No window → `APP_NOT_FOUND`.
- Activation: if minimized, `ShowWindow(SW_RESTORE)`; otherwise `ShowWindow(SW_SHOW)`. If the
  window is not already foreground, the workaround is applied in two attempts:
  1. attach the helper thread to the foreground and target input queues
     (`AttachThreadInput`), `BringWindowToTop`, `SetForegroundWindow`, `SetFocus`, detach;
  2. if that did not take, send an ALT key down, repeat the call, then ALT key up.
  After each attempt the helper polls `GetForegroundWindow()` (about 250 ms, then 750 ms) and only
  succeeds if it equals the target. Failure → `FOREGROUND_DENIED`. The helper never blindly
  reports success.
- The successful result is the window's metadata **after** activation
  (`{hwnd,pid,app,title}`; no `foreground` field). If the window disappears while activating,
  `WINDOW_GONE`.
- Unlike the other interaction commands, **an elevated target is allowed**. Only a failed
  foreground verification is an error. The next `uia.*`/`input.*` call may return
  `ELEVATED_TARGET`.
- The helper has no visible window of its own to show/hide; the "show your own window" step from
  the mac approach is not applicable.

Errors: `BAD_REQUEST`, `APP_NOT_FOUND`, `FOREGROUND_DENIED`, `WINDOW_GONE`, `FAILED`.

---

### `app.launch`

Args: `{"target": string}` — required, non-empty after trimming and removing surrounding double
quotes. No command-line arguments are split or appended.

Result: `{"ok": true}`. The launched application is not waited on.

Resolution order:

1. **URL**: a target beginning with `http://` or `https://` (case-insensitive) must parse as an
   absolute URI, then is opened with `Process.Start` + `UseShellExecute = true` (default
   browser). An invalid `http(s)` string → `BAD_REQUEST`.
2. **Existing file or directory** (`File.Exists` / `Directory.Exists`, checked from the helper's
   working directory for relative paths) → ShellExecute it. This includes `.exe`, `.lnk`,
   documents and folders.
3. **Start Menu Programs**: recursively search `%APPDATA%\Microsoft\Windows\Start Menu\Programs`
   (per-user, first) and `%ProgramData%\Microsoft\Windows\Start Menu\Programs` (common), plus the
   `SpecialFolder.Programs` / `SpecialFolder.CommonPrograms` locations when they differ, for
   `*.lnk` files whose base name equals the target **ignoring case**, ignoring a trailing `.lnk`
   or `.exe` on the target and on the shortcut name (so `notepad`, `notepad.exe` and
   `notepad.lnk` all match `Notepad.lnk`). The first match is ShellExecuted. Access errors,
   directory loops via reparse points and more than 4000 directories are skipped/aborted.
4. **App Paths registry**: look up the target (as given, then with `.exe` appended if it does not
   already end in `.exe`) under `HKCU` and under `HKLM` (64-bit and 32-bit views) at
   `Software\Microsoft\Windows\CurrentVersion\App Paths\<name>`; expand environment variables in
   the default value and ShellExecute it if the executable exists.
5. **Fallback**: ShellExecute the target string unchanged. `ShellExecute` itself resolves `PATH`,
   registered App Paths and file associations.

Errors: `BAD_REQUEST` (missing/empty target or malformed `http(s)` URL), `NOT_FOUND` (not found /
no association: Win32 2, 3, 267, 1155, or missing file/directory), `FAILED` (any other launch
failure). A successful ShellExecute means the shell accepted the launch; errors that occur
asynchronously inside the launched app are not visible to the helper.

Limitations: no UWP/AUMID (`shell:AppsFolder\...`) resolution, no arguments, no elevation, no way
to discover arbitrary installed applications besides Start Menu `.lnk` files, App Paths and
ShellExecute's own resolution.

---

### `uia.snapshot`

Args:

| Arg | Default | Allowed / clamping |
| --- | --- | --- |
| `hwnd` | foreground window | positive integer; omitted means `GetForegroundWindow()`. A missing/invalid window is `WINDOW_GONE`. |
| `maxNodes` | `240` | clamped to `1..2000`; counts **kept and emitted** nodes only. |
| `maxDepth` | `6` | clamped to `0..32`; the root is depth `0`, nodes through depth `maxDepth` may be emitted. |
| `timeoutMs` | `1500` | clamped to `1..60000`; traversal budget from the start of the command. |

Result:

```json
{
  "hwnd": 132456,
  "pid": 4242,
  "app": "Notepad",
  "title": "Untitled - Notepad",
  "nodes": [
    {
      "id": 0,
      "path": [0, 1],
      "role": "Edit",
      "title": "文本编辑器",
      "value": "hello",
      "actions": ["AXSetValue"],
      "frame": {"x": 420.0, "y": 300.0, "width": 900.0, "height": 500.0},
      "enabled": true
    }
  ],
  "truncated": false,
  "elapsedMs": 87
}
```

Semantics (mirrors the macOS `ax.ts` snapshot, translated to UIA):

- Root is obtained with `AutomationElement.FromHandle(hwnd)` (or
  `AutomationElement.FromHandle(GetForegroundWindow())`), then walked with
  `TreeWalker.ControlViewWalker`. A UIA cache request caches `Name`, `ControlType`,
  `BoundingRectangle`, `IsEnabled`, `IsOffscreen`, `ValuePattern` and the
  `Invoke`/`Toggle`/`SelectionItem`/`ExpandCollapse` patterns; if the cache cannot be created or
  activated, the same walk falls back to `Current` property/pattern reads.
- **Keep filter** (mirrors `keep()` in `src/main/ax.ts`): a node is emitted only when
  - it has at least one action (`AXPress` or `AXSetValue`), **or**
  - its `role` is one of the standard control roles below **and** it has a non-empty `title`
    (UIA `Name`) or `value` (ValuePattern value).
    The keep-role set is exactly: `Button`, `CheckBox`, `RadioButton`, `ComboBox`, `Edit`,
    `Text`, `Hyperlink`, `ListItem`, `MenuItem`, `TabItem`, `Tab`, `TreeItem`, `DataItem`,
    `Slider`, `Spinner`, `Document`, `HeaderItem`.
    `Window`, `Pane`, `Group`, `Custom`, etc. are **not** keep roles; the root/Window is not
    forced into `nodes`. A snapshot of a Chrome window therefore does not return a root `Window`
    node unless it happens to carry an action/kept role.
- `id` is assigned only to kept nodes, in traversal order starting at `0`
  (`0..n-1`). Filtered/offscreen nodes do not consume ids.
- `path` is always the **full ControlView child-index path**, independent of the keep filter.
  Siblings that are filtered out, offscreen, or beyond the limits still increment the index used
  by later siblings. This is what allows `uia.act` to replay the path. `[]` is the window root
  (only emitted if the root itself passes the keep filter and is onscreen).
- **Offscreen**: a non-root node whose `IsOffscreen` is true is not emitted and its subtree is
  not traversed, but its index still counts for its siblings. The root is always traversed even
  if it is offscreen (so controls may still be found); the root itself is not emitted when
  offscreen. The keep filter itself does not count as truncation.
- Node fields:
  - `role`: `ControlType.ProgrammaticName` with the `"ControlType."` prefix stripped
    (`Button`, `Edit`, `Text`, `Window`, …), or `""` on failure.
  - `title`: UIA `Name` (never `null`).
  - `value`: `ValuePattern.Current.Value` if a ValuePattern is available, else `""`. It is not
    truncated, so a document-sized value can be large.
  - `actions`: `"AXPress"` is present when the element is enabled and at least one of
    `InvokePattern`, `TogglePattern`, `SelectionItemPattern`, `ExpandCollapsePattern` is
    available; `"AXSetValue"` is present when a ValuePattern exists and is not read-only. These
    mac-style action names are intentional (they preserve the existing `AxNode`/`describeNodes`
    contract).
  - `frame`: `{x,y,width,height}` from `BoundingRectangle` in **physical** pixels, included only
    when the rectangle is finite and non-negative; otherwise the key is omitted. It may be
    zero-sized.
  - `enabled`: UIA `IsEnabled` (false if unreadable).
- **Limits**: `maxNodes` counts kept nodes. When another kept node would exceed the budget,
  `truncated` is set and traversal stops. `maxDepth` excludes descendants below the allowed
  depth; if a node at the depth boundary has any ControlView child, the result is marked
  `truncated` (this is conservative: that child might have been filtered out). Traversal checks
  the time budget before each node and stops with `truncated: true` when it is exceeded. A single
  UIA call cannot be interrupted by `timeoutMs`; the budget is cooperative between nodes.
  `elapsedMs` reports wall time from just before the window/UIA work to after the walk (includes
  cache setup, root acquisition, walking and the final window-existence check).
- The window is checked with `IsWindow` before root acquisition and after the walk. If it closed
  mid-walk, the response is `WINDOW_GONE`. Exceptions from individual UIA property/pattern reads
  are swallowed per node (empty strings/false, missing frame) so an exotic control cannot abort
  the snapshot; failure to obtain the root itself is `FAILED` (or `WINDOW_GONE` if the window
  is gone). UIA initialization failure is `UIA_UNAVAILABLE`.
- The helper does not read `ValuePattern` for text selection here and does not invoke anything.

Errors: `BAD_REQUEST`, `WINDOW_GONE`, `ELEVATED_TARGET`, `UIA_UNAVAILABLE`, `FAILED`.

---

### `uia.act`

Args:

| Arg | Required | Meaning |
| --- | --- | --- |
| `hwnd` | yes | Target top-level window; must still exist. |
| `path` | yes | Array of non-negative integers: the ControlView child-index path from the window root. `[]` means the root itself. |
| `op` | yes | `"press"`, `"set_value"`, `"focus"`, or `"read"` (case-insensitive, trimmed). |
| `text` | only for `set_value` | String to set; missing/`null` means `""`. |

Result: `{"ok": true, "value"?: string, "title": string, "role": string}`.

- The helper verifies `IsWindow(hwnd)` (and again after resolving the element), checks the
  elevation rule, requires UIA, then re-resolves the element by walking
  `TreeWalker.ControlViewWalker` child indices **exactly as in the snapshot**, without applying
  the keep filter. Each index counts all ControlView children, including offscreen/filtered/
  non-kept ones. A path that does not resolve is `ELEMENT_NOT_FOUND`; a window that vanished is
  `WINDOW_GONE`. No persistent element references are kept between commands.
- The helper does **not** check or change which window is foreground. The Electron side is
  expected to activate the target (`app.activate`, ideally with the same `hwnd`) before acting.
  (Only the target window's existence and the elevation rule are checked.)
- Operations:
  - `press`: try patterns in this order and use the **first available**: `InvokePattern.Invoke`,
    `TogglePattern.Toggle`, `SelectionItemPattern.Select`, `ExpandCollapsePattern.Expand`.
    If the chosen pattern throws (e.g. disabled element), the command fails with `FAILED`; it
    does not fall through to the next pattern. No pattern at all → `FAILED`.
  - `set_value`: needs a `ValuePattern`; if absent → `FAILED`. If `IsReadOnly` → `FAILED`. Calls
    `SetValue(text)`; text is sent exactly as supplied (no trimming).
  - `focus`: calls `AutomationElement.SetFocus()`.
  - `read`: performs no mutation and returns the current fields.
- Result fields are collected **after** the action, best-effort. `title` is the element's UIA
  `Name`; `role` is the stripped `ControlType` name. `value` is included only when a
  ValuePattern exists on the element at that moment (it may be `""`); for `set_value` this is the
  value read back after the set, which is what the Electron client verifies against its input.
  If the read fails because the element disappeared, the command still returns `ok: true` with
  empty/missing fields; the caller's subsequent `read`/snapshot reports the disappearance.
- If the action succeeds but closes or replaces the window, the action itself is not turned into
  `WINDOW_GONE`; exceptions during the action are only translated to `WINDOW_GONE` if
  `IsWindow(hwnd)` is already false at that point. A later `uia.act`/`uia.snapshot` will report
  the gone window/element.

Errors: `BAD_REQUEST`, `WINDOW_GONE`, `ELEVATED_TARGET`, `UIA_UNAVAILABLE`,
`ELEMENT_NOT_FOUND`, `FAILED`.

---

### `uia.fingerprint`

Args:

| Arg | Default | Allowed / clamping |
| --- | --- | --- |
| `hwnd` | foreground window | positive integer; omitted means `GetForegroundWindow()`. |
| `maxNodes` | `220` | clamped to `1..2000`. |
| `maxDepth` | `4` | clamped to `0..32`; root depth `0`, nodes through depth `maxDepth` counted. |
| `timeoutMs` | `1500` | clamped to `1..60000`. |

Result:

```json
{"ok": true, "fp": "782341:57", "title": "Untitled - Notepad", "count": 57, "app": "Notepad", "hwnd": 132456}
```

This reproduces `uiFingerprint()` from `src/main/ax.ts` on the Windows ControlView tree:

- Walks **every** ControlView node (root included) up to `maxDepth`; unlike the snapshot it does
  **not** apply the keep filter and does **not** skip offscreen nodes.
- For each node it reads `role` (stripped ControlType), `name` (Name) and `value` (ValuePattern
  value or `""`). It computes exactly:
  `v = len(role)*7 + (len(name)+len(value))*3 + firstCharCode(name + value)`;
  `acc = (acc*31 + v) % 1000003`; `count++`.
- The root is always counted (depth `0`); for descendants, nodes beyond `maxNodes` or past the
  time budget are not visited. There is no `truncated` field: a partial fingerprint simply
  reflects the nodes counted. `count` is the number of visited nodes. `fp` is `"<acc>:<count>"`
  as a string (same format as macOS), so callers should compare the whole string plus title if
  they want stability.
- The window title comes from `GetWindowText` (captured before the walk), `app` follows the
  common label rule, `hwnd` is the target. `IsWindow` is checked before and after; a window that
  closed mid-walk yields `WINDOW_GONE`.
- Uses a UIA cache request for `Name`, `ControlType`, `ValuePattern` with the same fallback to
  `Current` as the snapshot. UIA property/pattern exceptions are per-node best-effort as in the
  snapshot.

Errors: `BAD_REQUEST`, `WINDOW_GONE`, `ELEVATED_TARGET`, `UIA_UNAVAILABLE`, `FAILED`.

---

### `input.mouse`

Args:

| Arg | Required | Meaning |
| --- | --- | --- |
| `x`, `y` | yes | Physical screen pixels; JSON numbers (rounded). |
| `button` | no | `"left"` (default) or `"right"`; other values → `BAD_REQUEST`. |
| `clicks` | no | Default `1`; clamped to `1..3`. |

Result: `{"ok": true, "x": 1234, "y": 567}` — the integer physical coordinates actually used
after rounding and clamping to the virtual desktop.

- Checks the elevation rule against the foreground window's process **before** moving/clicking.
- Reads the virtual desktop with `GetSystemMetrics(SM_XVIRTUALSCREEN/SM_YVIRTUALSCREEN/
  SM_CXVIRTUALSCREEN/SM_CYVIRTUALSCREEN)`. `x`/`y` are rounded and clamped to
  `[virtualLeft, virtualLeft+width-1]` / `[virtualTop, virtualTop+height-1]` (negative origins
  are fine). If the virtual desktop metrics are unusable → `FAILED`.
- Moves the pointer with `SetCursorPos(x, y)` (physical pixels, exact under fractional DPI) and
  verifies `GetCursorPos()`; if that is refused it falls back to a `SendInput` move with
  `MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK`, using
  `dx = round((x - virtualLeft) * 65535 / (virtualWidth - 1))` (and likewise for `y`). It waits
  ~10 ms, then for each click sends the button-down event, waits ~20 ms, sends the button-up
  event; consecutive clicks are separated by ~20 ms. Button down/up events carry only the button
  flags (the cursor was already moved). This is one physical mouse click per requested click.
- A `SendInput` call that injects fewer events than requested → `FAILED` (with the Win32 error
  when available).

Errors: `BAD_REQUEST`, `ELEVATED_TARGET`, `FAILED`.

---

### `input.drag`

Args:

| Arg | Required | Meaning |
| --- | --- | --- |
| `fromX`, `fromY` | yes | Mouse-down physical screen pixels (virtual-desktop origin allowed to be negative). |
| `toX`, `toY` | yes | Mouse-up physical screen pixels. |
| `button` | no | `"left"` (default) or `"right"`. |
| `durationMs` | no | Total drag duration; default `350`, clamped to `80..3000`. |

Result: `{"ok": true, "fromX": 100, "fromY": 200, "toX": 600, "toY": 200}` — the rounded,
clamped physical coordinates used.

- Same elevation check as `input.mouse` before pressing anything.
- Presses the button at the start, moves the pointer through a linear interpolation
  (4–60 steps) with the button held, and releases it at the end. Each move prefers the exact
  `SetCursorPos` + `GetCursorPos` path and falls back to normalized `SendInput` moves.
- The button is released in a `finally` block even if a move fails partway through, so a drag
  error never leaves the mouse stuck down.
- A `SendInput` failure → `FAILED`.

Errors: `BAD_REQUEST`, `ELEVATED_TARGET`, `FAILED`.

---

### `input.scroll`

Args: `{"dy": number}` — required. `dy > 0` scrolls down; `dy < 0` scrolls up.

Result: `{"ok": true}` (no other fields).

- Same direction convention as mac `mouseScroll`: the Windows wheel delta is `round(-dy)`, so a
  positive `dy` produces a negative `MOUSEEVENTF_WHEEL` delta (scroll down).
- **Magnitude units:** `dy` is used directly as Windows wheel delta units
  (`WHEEL_DELTA = 120` is one notch). Mac's `dy` is pixels; the direction matches, but the
  physical scroll distance per unit is not identical between platforms. Values are rounded;
  a delta of zero sends no event.
- One `MOUSEEVENTF_WHEEL` event goes to the foreground; the cursor is not moved and no
  coordinates are used.
- Checks the elevation rule against the foreground window's process before sending.

Errors: `BAD_REQUEST`, `ELEVATED_TARGET`, `FAILED`.

---

### `input.key`

Args: `{"key": string}` — required, e.g. `"Ctrl+C"`, `"Alt+Tab"`, `"Shift+Enter"`, `"F5"`,
`"Esc"`, `"Tab"`, `"space"`, `"Ctrl+Plus"`, `"Ctrl++"`.

Result: `{"ok": true, "key": "Ctrl+C"}` — `key` echoes the requested chord, trimmed.

Chord grammar:

- Tokens are separated by `+`; surrounding whitespace on tokens is ignored. The **last** token is
  the key, all preceding tokens are modifiers.
- Modifier tokens (case-insensitive): `Ctrl`/`Control`, `Shift`, `Alt`/`Option`/`Opt`,
  `Win`/`Windows`/`Meta`/`Super`/`LWin`. **`Cmd`/`Command` are treated as `Ctrl`** for
  compatibility with the macOS tool names.
- A trailing `+` makes the plus key the key token: `"Ctrl++"`, `"Ctrl+Shift++"`, `"+"` all mean
  the plus key with the preceding modifiers. An empty token elsewhere (e.g. `"Ctrl++Shift"`) is
  `BAD_REQUEST`. The key token may itself be a modifier name (so `"Ctrl"` presses and releases
  Ctrl).
- Keys are **physical, unshifted** keys, like the mac implementation: letter tokens are
  case-insensitive and do not imply Shift (`"Ctrl+A"` is Ctrl+A, not Ctrl+Shift+A; use
  `"Shift+A"` for a capital A). Symbol tokens likewise do not add Shift: `"plus"`/`"+"` maps to
  `VK_OEM_PLUS` (the `=`/`+` key on a US layout), so `"Ctrl+Plus"` sends Ctrl+VK_OEM_PLUS; send
  `"Ctrl+Shift+Plus"` if an app needs the shifted plus. Use `input.type` for literal characters.
- Named keys (all case-insensitive): `Enter`/`Return`, `Tab`, `Esc`/`Escape`,
  `Backspace`/`Back`, `Delete`/`Del`, `Insert`/`Ins`, `Space`/`Spacebar`, `Up`/`Down`/`Left`/
  `Right` (also `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight`), `Home`, `End`,
  `PageUp`/`PgUp`/`Prior`, `PageDown`/`PgDn`/`Next`, `F1`..`F24`, `CapsLock`, `PrintScreen`/
  `PrtSc`/`Print`, `Apps`/`ContextMenu`/`Menu`, `Ctrl`/`Control`/`Cmd`/`Command`, `Shift`,
  `Alt`/`Option`/`Opt`, `Win`/`Windows`/`Meta`/`Super`/`LWin`, letters `a`..`z`, digits `0`..`9`.
  Punctuation keys: `;`, `=`, `,`, `-`, `.`, `/`, `\`, `` ` ``, `[`, `]`, `'` and the aliases
  `plus`, `equals`/`equal`, `minus`/`hyphen`, `comma`, `period`/`dot`, `slash`, `backslash`,
  `semicolon`, `quote`/`apostrophe`/`singlequote`, `backtick`/`grave`, `leftbracket`/`lbracket`/
  `bracketleft`, `rightbracket`/`rbracket`/`bracketright`. Unknown key tokens and unknown
  modifier tokens → `BAD_REQUEST` with the offending token in the message.
- Implementation: one `SendInput` batch with modifiers down in the listed order, key down, key
  up, then modifiers up in reverse order. Extended-key flags are set for the arrow/navigation
  keys, Delete/Insert/Home/End/PageUp/PageDown, PrintScreen, Apps, and LWin. Letters/digits use
  their virtual-key codes; punctuation uses the US-layout `VK_OEM_*` codes. Non-US keyboard
  layouts can therefore map punctuation/letters differently; use `input.type` for text.
- Checks the elevation rule against the foreground window's process before sending. A partial
  `SendInput` → `FAILED` (the batch is submitted as one call, so the helper does not intentionally
  leave modifiers held).

Errors: `BAD_REQUEST`, `ELEVATED_TARGET`, `FAILED`.

---

### `input.type`

Args: `{"text": string}` — required. An empty string is allowed and returns `ok: true` without
sending anything.

Result: `{"ok": true}`.

- Checks the elevation rule first, then sends keyboard events with
  `KEYEVENTF_UNICODE`: for every UTF-16 code unit, a key-down event followed by a key-up event
  (`wVk = 0`, `wScan = code unit`). Surrogate pairs are therefore sent as the high-surrogate
  down/up followed by the low-surrogate down/up, which Windows composes into the supplementary
  character. Text is chunked (up to 128 events, normally 64 UTF-16 code units, per `SendInput`
  batch with a ~1 ms pause between batches; a surrogate pair is never split across batches) to
  avoid oversized batches. Events go to whatever currently has keyboard focus; the helper does
  not activate a window.
- No clipboard is touched. Newlines are sent as Unicode `U+000A` code units, not as a Return
  virtual key; if an application needs a real Enter, send `input.key` with `Enter`.
- Partial `SendInput` → `FAILED`; text already injected before the failure is not undone.

Errors: `BAD_REQUEST`, `ELEVATED_TARGET`, `FAILED`.

---

### `selection.read`

Args: `{}` (ignored).

Result:

```json
{"text": "selected text", "hwnd": 132456, "pid": 4242, "app": "Notepad", "title": "Untitled - Notepad"}
```

- Uses the foreground window (`GetForegroundWindow`). If there is no foreground window, returns
  `{"text":"","hwnd":0,"pid":0,"app":"","title":""}` (after UIA availability and elevation
  checks). No foreground window is not an error.
- Checks the elevation rule against the foreground window's process, then requires UIA.
  UIA-initialization failure is `UIA_UNAVAILABLE` — the only error this command normally
  produces. Missing TextPattern, unsupported patterns, empty selection and per-pattern exceptions
  are **not** errors: the result simply has `text: ""`. The helper never sends Ctrl+C and never
  touches the clipboard. The Electron client has its own Ctrl+C/clipboard fallback.
- Uses `AutomationElement.FocusedElement` (the globally focused UIA element, which belongs to the
  foreground window in normal use), then `TextPattern.GetSelection()`. Each returned range's
  `GetText(-1)` is collected; multiple ranges are joined with `\n`. Bars/controls without a
  TextPattern return empty text.
- Window metadata (`hwnd`, `pid`, `app`, `title`) is for the foreground window, regardless of
  which element supplied the text. `app` follows the common label rule. For a window with no
  UIA element, the fields are still returned and only `text` is empty.

Errors: `ELEVATED_TARGET`, `UIA_UNAVAILABLE` (plus `FAILED` only for unexpected internal
failures).

---

### `screen.grab`

Args: `{x?:number, y?:number, width?:number, height?:number}` — physical screen pixels. If omitted,
they default to the virtual desktop. The helper clamps the rectangle to the virtual desktop;
`width`/`height` must be positive.

Result:

```json
{"dataUrl": "data:image/png;base64,...", "width": 1280, "height": 720, "x": 0, "y": 0}
```

- GDI desktop capture (`Graphics.CopyFromScreen`), used as the Electron side's fallback when
  `desktopCapturer` fails. The image is PNG-encoded and base64-wrapped as a data URL.
- Coordinates are physical pixels; negative coordinates are valid for monitors left/above the
  primary display. The helper does not hide application windows — the Electron side does that
  before calling.
- `x`/`y` in the result are the clamped top-left actually captured.

Errors: `BAD_REQUEST`, `FAILED`.

## Build and packaging notes

- Target: .NET Framework 4.8 (included in Windows 11), compiled with the in-box
  `csc.exe` (C# 5 syntax; no NuGet, no Visual Studio required):
  `%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`, falling back to `Framework`.
- References: `System.dll`, `System.Core.dll`, `System.Drawing.dll`, `System.Web.Extensions.dll`
  (for `JavaScriptSerializer`), `UIAutomationClient.dll`, `UIAutomationTypes.dll`, `WindowsBase.dll`.
- Build from a PowerShell prompt on Windows:

  ```powershell
  powershell.exe -ExecutionPolicy Bypass -File scripts\build-win-helper.ps1
  ```

  Optional `-Clean` removes the previous output first. The script creates `native/bin`, finds
  `csc.exe`, searches the framework and WPF folders and then .NET Framework reference-assembly
  directories for the UIA assemblies, compiles every `native/win/*.cs` with
  `/target:exe /platform:anycpu /optimize+ /win32manifest:native/win/app.manifest`, and writes
  `native/bin/zhiliao-win-helper.exe` atomically (temporary `.build.exe` then replace). All paths
  are passed as separate arguments, so spaces/parentheses in the checkout path are fine. It fails
  clearly if csc or any UIA assembly is missing. It refuses to run off Windows.
- The manifest requests `asInvoker` (no auto-elevation), declares Per-Monitor V2 DPI awareness
  (`dpiAwareness`), and opts into Windows 10/11 OS version reporting.
- Packaging: copy `native/bin/zhiliao-win-helper.exe` into the Electron app's `resources/`
  directory (the client looks for `resourcesPath/zhiliao-win-helper.exe`,
  `<appPath>/native/bin/zhiliao-win-helper.exe`, and `ZHILIAO_WIN_HELPER`). The helper is
  unsigned, like the rest of the Windows build.
- The helper writes only its protocol to stdout. Any troubleshooting output goes to stderr,
  which the Electron client forwards to its console.

## Known limitations and risk notes

- **UIPI / elevated targets**: a non-elevated helper cannot send input to, or reliably automate,
  an elevated window. The helper reports `ELEVATED_TARGET` up front instead of pretending to
  succeed, and `ping.elevated` lets the UI suggest restarting as administrator. The helper never
  tries to bypass UIPI. If the helper is elevated, the guard is disabled; interactions with
  processes of still higher integrity (SYSTEM/protected processes) can still be silently blocked
  by Windows.
- **Foreground lock**: `SetForegroundWindow` may be refused by Windows. The helper uses the
  documented attach-to-input-queue and ALT-key workarounds, then verifies with
  `GetForegroundWindow`; failure is `FOREGROUND_DENIED`. A locked workstation, a secure desktop,
  a system dialog, another virtual desktop or a target with a hung UI can still make activation
  fail. The helper does not switch virtual desktops and excludes DWM-cloaked windows from
  `windows`/`app.activate` candidate lists. It never clicks blindly after a failed activation.
- **Windows on the secure desktop / UAC prompts**: these are not reachable from the normal
  desktop; elevation checks may detect access denied and report `ELEVATED_TARGET`, but the helper
  does not attempt secure-desktop automation.
- **UIA coverage**: games, canvas apps, some Electron/Chromium apps until accessibility is
  activated, many UWP surfaces, owner-drawn controls and custom controls may expose little or no
  UIA tree. `uia.snapshot`/`uia.fingerprint` are best-effort. Cross-process UIA calls can be
  slow; `timeoutMs` is checked between nodes and cannot interrupt a single blocked UIA call.
  Snapshot `value` strings are not truncated, so a huge edit/document value can make the
  response large (and hit the 64 MiB JSON cap).
- **Snapshot shape differs from a raw tree**: the mac-style keep filter deliberately drops
  containers and unnamed controls; a window with only such controls returns `nodes: []`. The root
  window is not guaranteed to be present. Offscreen subtrees are skipped. Paths, however, always
  index the complete ControlView tree.
- **UWP / Store apps**: `app.launch` does not resolve AUMIDs; Start Menu `.lnk` entries for some
  apps point at launch stubs, and UWP host windows may report `ApplicationFrameHost` as their
  process/app label. Window enumeration is process-based, not package-based.
- **Text selection**: only UIA TextPattern on the focused element is read. Apps without
  TextPattern (many browsers, terminals, PDF viewers, custom editors) return empty text; the
  Electron side's Ctrl+C/clipboard fallback handles those. Selection can also be unavailable when
  the foreground window has changed between the client's read and focus.
- **Input**: `SendInput` is blocked for elevated windows and for processes on a higher-integrity
  desktop; partial injection is reported as `FAILED`. The helper does not block or wait for input
  processing. Mouse coordinates rely on the virtual-desktop metrics being physical pixels, which
  is the case under Per-Monitor V2 awareness.
- **Typing**: `input.type` injects Unicode code units; IME composition, key-repeat and apps that
  only listen to virtual-key messages may not behave as with a physical keyboard. The client's
  clipboard paste path is preferred for literal text. `input.key` uses physical US-layout
  virtual keys and does not synthesize Shift for shifted symbols/uppercase letters.
- **app.launch**: no support for arguments, UWP AUMIDs, elevation, or applications that are not
  reachable via Start Menu `.lnk`, App Paths, ShellExecute/PATH or an existing file. A launch that
  ShellExecute accepts can still fail asynchronously inside the target app.
- **Protocol**: requests are sequential; a hung UIA/COM call blocks the helper and the client must
  restart it after its own timeout. The helper is not sandboxed beyond running with the user's
  token; it trusts the JSON requests from its parent process. It has no network listener.
- **No OCR or TTS** in this helper; the Electron side implements both with PowerShell
  (`Windows.Media.Ocr` and `System.Speech`). This helper implements the 14 commands above.
