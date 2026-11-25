'use strict';
// Test process preload only. Keep real gateway/network/IPC/WebSocket code, replace
// the official security boundary so tests send readable protobuf to localhost.
const Module = require('node:module');
const load = Module._load;
class TsdkRuntime {
    async init() { this.ready = true; }
    encrypt(bytes) { return bytes; }
    generateToken() { return 'local-test-token'; }
    getEncryptedInitInfo() { return 'local-test-init'; }
    bindUser() {}
    destroy() {}
}
class AceService { start() {} stop() {} }
Module._load = function(id, parent, isMain) {
    if (id.endsWith('/tsdk-runtime') || id === './tsdk-runtime') return { TsdkRuntime };
    if (id.endsWith('/ace-service') || id === './ace-service') return { AceService };
    return load.call(this, id, parent, isMain);
};
