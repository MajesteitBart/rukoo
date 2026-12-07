'use strict';
// os for the browser build: tmpdir() is a name in shims/vfs.js.
module.exports = { tmpdir: () => '/tmp', platform: () => 'browser', EOL: '\n' };
