# routerplus vendored copy

- Upstream: https://github.com/eccstartup/routerplus
- Commit: b4deefd2ad865e2d7e3270343e9e6d996cd06c77
- Imported: 2026-12-22
- Package: `typescript/src` (source only; bundled by electron-vite)

Update by replacing `typescript/src` with the upstream package source at the chosen
commit and updating this file. The app only imports the public API from
`typescript/src/index.ts` through the `routerplus` alias.

Local compile-only patch: removed the unused `ApiStyle` type import in
`typescript/src/call-protocols.ts`, because this app enables `noUnusedLocals`.
