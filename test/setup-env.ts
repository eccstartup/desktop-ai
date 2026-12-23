import os from 'node:os'
import path from 'node:path'

// Tests must never pick up the developer's real ~/.config/routerplus/connection.json.
// Tests that exercise the shared connection set ROUTERPLUS_CONFIG_PATH themselves.
process.env['ROUTERPLUS_CONFIG_PATH'] = path.join(
  os.tmpdir(),
  `zhiliao-vitest-no-shared-routerplus-${process.pid}.json`
)
