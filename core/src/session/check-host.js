'use strict';

// Run from the candidate image before replacing the backend. The handshake uses
// that image's contract and talks to the live host, never a mounted version file.
const { SessionClient } = require('./ipc');
const { getContract } = require('./contract');

async function checkHost() {
    const client = await SessionClient.open('control', 4000);
    try {
        const status = await client.call('status', {}, 4000);
        if (!status.ready || status.ipcVersion !== getContract().SESSION_IPC_VERSION || !status.hostInstanceId) {
            throw new Error('在线会话宿主未就绪或协议不兼容，已取消后端切换');
        }
        return { ok: true, ...status };
    } finally {
        client.close();
    }
}

if (require.main === module) {
    checkHost().then(result => console.log(JSON.stringify(result)), error => {
        console.error(JSON.stringify({ ok: false, reason: error.message }));
        process.exitCode = 1;
    });
}
module.exports = { checkHost };
