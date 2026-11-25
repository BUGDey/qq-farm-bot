'use strict';
// Standalone backend fixture: exercises the production writer lock and IPC.
const path = require('node:path');
const { getContract } = require('../../src/session/contract');
const { SessionClient } = require('../../src/session/ipc');
let client;
const instanceId = process.env.FARM_BACKEND_INSTANCE_ID;
const lock = getContract().acquireExclusiveLock(path.join(process.env.FARM_RUNTIME_DIR, 'backend-writer.lock'), { role: 'backend', instanceId, nonce: instanceId });
process.on('message', async ({ id, op, params }) => {
    try {
        if (op === 'shutdown') {
            await client.call('detach');
            client.close();
            lock.release();
            process.send({ id, result: true }, () => process.exit(0));
            return;
        }
        const result = await client.call(op, params, 15000);
        process.send({ id, result });
    } catch (error) { process.send({ id, error: error.message }); }
});
SessionClient.open('backend').then(opened => { client = opened; process.send({ ready: true, pid: process.pid }); }, error => { console.error(error); lock.release(); process.exit(1); });
