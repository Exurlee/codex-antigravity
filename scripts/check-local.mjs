// Run every suite in this one Node process. The default parallel runner would create
// an extra Windows console-capable process per file when started from a GUI.
import '../tests/catalog.test.mjs'
import '../tests/flow.test.mjs'
import '../tests/safety.test.mjs'
import '../tests/regressions.test.mjs'
import '../tests/transport.test.mjs'
import '../tests/windows.test.mjs'
