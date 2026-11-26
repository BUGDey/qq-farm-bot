const fs = require('node:fs');
const path = require('node:path');
const { getDataFile } = require('../config/runtime-paths');
const { writeJsonFileAtomic } = require('../services/json-db');

const RUNTIME_DIR = getDataFile('sweet_potato_automation_runtime');

function getRuntimeFile(accountId) {
    const id = String(accountId ?? '').trim();
    if (!id) throw new Error('Sweet potato runtime requires an account ID');
    // Encode the complete ID, avoiding path traversal and replacement collisions.
    return path.join(RUNTIME_DIR, `${Buffer.from(id).toString('hex')}.json`);
}

function nonNegativeInteger(value, name) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid sweet potato runtime ${name}`);
    return value;
}

function normalizeRuntime(value = {}) {
    const input = value && typeof value === 'object' ? value : {};
    let exchangeAwaiting = null;
    if (input.exchangeAwaiting != null) {
        const pending = input.exchangeAwaiting;
        exchangeAwaiting = {
            goodsId: nonNegativeInteger(pending.goodsId, 'goodsId'),
            coins: nonNegativeInteger(pending.coins, 'coins'),
            remaining: pending.remaining === null ? null : nonNegativeInteger(pending.remaining, 'remaining'),
            count: nonNegativeInteger(pending.count, 'count'),
            cost: nonNegativeInteger(pending.cost, 'cost'),
        };
        if (!exchangeAwaiting.goodsId || !exchangeAwaiting.count) throw new Error('Invalid sweet potato runtime pending exchange');
    }
    return {
        day: /^\d{4}-\d{2}-\d{2}$/.test(input.day || '') ? input.day : '',
        saleAttempted: input.saleAttempted === true,
        sold: input.sold === true,
        exchangeDone: input.exchangeDone === true,
        commissionAt: nonNegativeInteger(input.commissionAt ?? 0, 'commissionAt'),
        exchangeAwaiting,
    };
}

function getSweetPotatoAutomationRuntime(accountId) {
    const file = getRuntimeFile(accountId);
    try {
        return normalizeRuntime(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
        if (error.code === 'ENOENT') return normalizeRuntime();
        // Corrupt/denied state must stop automation rather than erase a pre-submit marker.
        throw error;
    }
}

function setSweetPotatoAutomationRuntime(value, accountId) {
    const file = getRuntimeFile(accountId);
    const normalized = normalizeRuntime(value);
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    // Do not swallow failures: the caller must persist before sending a game request.
    writeJsonFileAtomic(file, normalized);
    return normalizeRuntime(normalized);
}

function deleteSweetPotatoAutomationRuntime(accountId) {
    try {
        fs.unlinkSync(getRuntimeFile(accountId));
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
}

module.exports = { getSweetPotatoAutomationRuntime, setSweetPotatoAutomationRuntime, deleteSweetPotatoAutomationRuntime };
