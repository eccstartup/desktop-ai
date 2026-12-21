# routerplus vendored copy

- Upstream: https://github.com/eccstartup/routerplus
- Commit: cb9463e0dd1dda62cb4157235387a7acebeff248
- Imported: 2026-12-21
- Package: `typescript/src` (source only; bundled by electron-vite)

Update by replacing `typescript/src` with the upstream package source at the chosen
commit and updating this file. The app only imports the public API from
`typescript/src/index.ts` through the `routerplus` alias.

Local compile-only patch: removed the unused `ApiStyle` type import in
`typescript/src/call-protocols.ts`, because this app enables `noUnusedLocals`.
