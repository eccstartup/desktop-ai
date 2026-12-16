# Vendored Node-API headers

These are the Node-API headers from Node.js v26.15.0, vendored so
`native/space-window.mm` can be built without requiring Node headers to be
installed separately.

The addon is compiled with `-DNAPI_VERSION=8` and only uses the stable N-API
surface supported by Electron's bundled Node.js.

Node.js is licensed under the MIT License; see `LICENSE` in this directory.
