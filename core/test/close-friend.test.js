const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const protobuf = require('protobufjs');
const { createCloseFriendService, getCloseFriendOptions, CLOSE_FRIEND_PROTO_TYPES, CACHE_TTL_MS, MAX_ACCOUNT_SCOPES, MAX_CACHE_VARIANTS } = require('../src/services/close-friend');

const root = new protobuf.Root().loadSync(path.join(__dirname, '../src/proto/close-friend.proto'), { keepCase: true });
const types = Object.fromEntries(CLOSE_FRIEND_PROTO_TYPES.map(name => [name, root.lookupType(`gamepb.closefriendpb.${name}`)]));
// Public reference fixtures at ec3f48136faba62659f7ddb8733ad2cba3c238c7/core/tests/close-friend.test.js.
// Bodies omit gate/TSDK headers; requests below are compared with its decrypted bytes.
const FRIENDS = '0a8c0108f5effbc70410031a06e99d9ee4bb99224e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f38413039343134343430383042413433413936414434333436453436413142452f3130303001386440900350015a09080110acb50818d0316092016a0708ed10100120116a0808ebbc18100220047a001801';
const FRIENDS_NO_LEVEL = '0a8d0108f5effbc70410031a06e99d9ee4bb99224e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f38413039343134343430383042413433413936414434333436453436413142452f313030300138e601408e025a0b080110acb50818d031200a6092016a0708ed10100120116a0808ebbc18100220047a001801';
const APPLICATIONS = '0a800108f9d6ffc5041206e6b290e69c881a4e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f33333541384131303434433335313044323139444538383436364135453833462f3130302001280330f0f0cdd8063801409e014a0808eabc18100220034a0708ed1010012011';
const CANDIDATES = '0a7608f9d6ffc5041206e6b290e69c881a4e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f33333541384131303434433335313044323139444538383436364135453833462f3130302064389e01420808eabc1810022003420708ed1010012011';
const INTERACTIONS = '0a86010a7c08f9d6ffc5041206e6b290e69c881a4e68747470733a2f2f746869726471712e716c6f676f2e636e2f71716170702f313131323338363032392f33333541384131303434433531303544323139444538383436364135453833462f313030209e012a0808eabc18100220032a0708ed10100120113a060803100118641801208ef1cdd8062001';
const WEEKLY = '08d3a381d70410ea03188098b1d80620808dd6d8063001';
function encoded(name, object) {
    const type = root.lookupType(`gamepb.closefriendpb.${name}`);
    return Buffer.from(type.encode(type.fromObject(object)).finish());
}
function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}
function harness(handler) {
    const h = { account: 'account-a', gid: '100', time: 0, calls: [], replies: new Map(), failures: new Map() };
    h.service = createCloseFriendService({ types, getAccountId: () => h.account, getUserGid: () => h.gid, now: () => h.time,
        send: async (service, method, body) => {
            const call = { service, method, body: Buffer.from(body), account: h.account, gid: h.gid };
            h.calls.push(call);
            if (handler) { const custom = await handler(call, h); if (custom !== undefined) return custom; }
            if (h.failures.has(method)) throw h.failures.get(method);
            return Buffer.from(h.replies.get(method) || []);
        },
    });
    return h;
}
function sample(h) {
    h.replies.set('GetCloseFriends', Buffer.from(FRIENDS, 'hex'));
    h.replies.set('GetCloseFriendApplications', Buffer.from(APPLICATIONS, 'hex'));
    h.replies.set('GetCloseFriendCandidates', Buffer.from(CANDIDATES, 'hex'));
    h.replies.set('GetCloseFriendInteractions', Buffer.from(INTERACTIONS, 'hex'));
    h.replies.set('CheckIntimacyWeeklyLimit', Buffer.from(WEEKLY, 'hex'));
}

test('all integration type names resolve with the local avatar-frame import', () => {
    assert.equal(CLOSE_FRIEND_PROTO_TYPES.length, 27);
    assert.equal(Object.keys(types).length, 27);
});

test('client evidence fixes relation IDs 2=sisters and 4=farm friends, capacities and remarks', () => {
    const options = getCloseFriendOptions();
    assert.deepEqual(options.relations.map(row => row.name), ['恋人', '姐妹', '兄弟', '农友']);
    assert.deepEqual(options.relations.map(row => row.maxCount), [1, 5, 5, 5]);
    assert.deepEqual(options.relations.map(row => row.minIntimacy), [100, 100, 100, 100]);
    assert.equal(options.remarks.flatMap(row => row.options).length, 32);
    assert.equal(options.dissolveCost.known, false);
    options.relations[0].name = 'tampered';
    assert.equal(getCloseFriendOptions().relations[0].name, '恋人');
});

test('captured replies map the four independent panels and target-specific weekly quota', async () => {
    const h = harness(); sample(h);
    const data = await h.service.getCloseFriends();
    const friend = data.friends.friends[0];
    assert.equal(friend.gid, '1224669173');
    assert.equal(friend.name, '非仙');
    assert.equal(friend.relationType, 3);
    assert.equal(friend.relationTypeName, '兄弟');
    assert.equal(friend.relationLevel, 1);
    assert.deepEqual(friend.stats, { days: 1, stolenCrops: 137900, farmTended: 6352, itemInteractions: 0 });
    assert.equal(data.applications.applications[0].gid, '1220537209');
    assert.equal(data.applications.unreadCount, 1);
    assert.equal(data.candidates.candidates[0].intimacy, 100);
    assert.equal(data.interactions.interactions[0].createdAt, 1796438158);
    assert.equal(data.interactions.interactions[0].eventLabel, '亲密度等级提升');
    assert.equal(data.weeklies[0].gid, friend.gid);
    assert.equal(data.weeklies[0].itemId, '6011');
    assert.equal(data.weeklies[0].uid, '1256214995');
    assert.equal(data.weeklies[0].remaining, 490);
    assert.equal(data.weeklies[0].gained, 10);
    assert.equal(data.weeklies[0].limitSource, 'client-display');
    assert.equal(data.partial, false);
    assert.equal(data.capabilities.cancel, false);
    assert.equal(h.calls.length, 5);
    assert.equal(h.calls.at(-1).body.toString('hex'), '08f5effbc70410fb2e');
    assert.equal(h.calls.slice(0, 4).every(call => call.body.length === 0), true);
    assert.equal(h.calls.some(call => /Viewed|Claim|Apply/.test(call.method)), false, 'read must have no write side effects');
});

test('omitted captured relation level retains established level 1', async () => {
    const h = harness();
    h.replies.set('GetCloseFriends', Buffer.from(FRIENDS_NO_LEVEL, 'hex'));
    const data = await h.service.getCloseFriends();
    assert.equal(data.friends.friends[0].relationLevel, 1);
    assert.equal(data.friends.friends[0].intimacy, 230);
    assert.equal(data.friends.friends[0].intimacyNext, 270);
});

test('every supported write matches TSDK-decrypted packet bytes exactly', async () => {
    const h = harness();
    const cases = [
        ['apply', { gid: '1224669173', relationType: 3 }, 'ApplyCloseFriend', '08f5effbc7041003'],
        ['accept', { gid: '1220537209' }, 'AcceptCloseFriend', '08f9d6ffc504'],
        ['reject', { gid: '1220537209' }, 'RejectCloseFriend', '08f9d6ffc504'],
        ['dissolve', { gid: '1224669173' }, 'DissolveCloseFriend', '08f5effbc704'],
        ['remark', { gid: '1220537209', remark: '义父' }, 'SetCloseFriendRemark', '08f9d6ffc5041206e4b989e788b6'],
        ['claim-reward', { gid: '1224669173', eventType: 1 }, 'ClaimCloseFriendReward', '08f5effbc70410001801'],
        ['interactions-viewed', { page: 1 }, 'MarkCloseFriendInteractionsViewed', '0801'],
        ['applications-viewed', { gids: ['1220537209'] }, 'MarkCloseFriendApplicationsViewed', '0a05f9d6ffc504'],
    ];
    h.replies.set('DissolveCloseFriend', Buffer.from('12021001', 'hex'));
    for (const [action, input, method, hex] of cases) {
        const result = await h.service.operateCloseFriend(action, input);
        const call = h.calls.at(-1);
        assert.equal(call.service, 'gamepb.closefriendpb.CloseFriendService');
        assert.equal(call.method, method);
        assert.equal(call.body.toString('hex'), hex);
        assert.equal(result.confirmed, true);
        assert.equal(result.refreshRequired, true);
    }
    for (const relationType of [1, 2, 4]) {
        await h.service.operateCloseFriend('apply', { gid: '1224669173', relationType });
        assert.equal(h.calls.at(-1).body.toString('hex'), `08f5effbc704100${relationType}`);
    }
});

test('all int64 IDs and quantities retain exact precision beyond Number.MAX_SAFE_INTEGER', async () => {
    const huge = '9007199254740993', max = '9223372036854775807';
    const h = harness();
    h.replies.set('GetCloseFriends', encoded('GetCloseFriendsReply', { friends: [{ gid: huge, relation_type: 4, intimacy: max, stats: { stolen_crops: huge } }] }));
    h.replies.set('CheckIntimacyWeeklyLimit', encoded('CheckIntimacyWeeklyLimitReply', { uid: huge, remaining: huge, limit: max, period_start: huge }));
    const data = await h.service.getCloseFriends();
    assert.equal(data.friends.friends[0].gid, huge);
    assert.equal(data.friends.friends[0].intimacy, max);
    assert.equal(data.friends.friends[0].stats.stolenCrops, huge);
    assert.equal(data.weeklies[0].uid, huge);
    assert.equal(data.weeklies[0].remaining, huge);
    assert.equal(data.weeklies[0].gained, '9214364837600034814');
    assert.equal(data.weeklies[0].periodStart, huge);
    const result = await h.service.operateCloseFriend('apply', { gid: max, relationType: 4 });
    assert.equal(result.gid, max);
    assert.equal(String(types.ApplyCloseFriendRequest.decode(h.calls.at(-1).body).gid), max);
});

test('bad GIDs, unsafe numeric values, unsupported cancel and unconfirmed event types send nothing', async () => {
    const h = harness();
    for (const gid of ['', 'abc', '0', '-1', '9223372036854775808', 9007199254740992]) {
        await assert.rejects(h.service.operateCloseFriend('accept', { gid }), error => error.code === 'INVALID_ARGUMENT');
    }
    for (const relationType of [0, 5, NaN]) await assert.rejects(h.service.operateCloseFriend('apply', { gid: '1', relationType }), /关系类型/);
    await assert.rejects(h.service.operateCloseFriend('claim-reward', { gid: '1', eventType: 2 }), /仅核实/);
    await assert.rejects(h.service.operateCloseFriend('cancel', { gid: '1' }), error => error.code === 'CLOSE_FRIEND_UNSUPPORTED_ACTION');
    await assert.rejects(h.service.operateCloseFriend('toString', { gid: '1' }), error => error.code === 'CLOSE_FRIEND_UNSUPPORTED_ACTION');
    await assert.rejects(h.service.operateCloseFriend('applications-viewed', { gids: [] }), /申请 GID/);
    assert.equal(h.calls.length, 0);
});

test('partial failures keep good panels and failed quota errors visible per target', async () => {
    const h = harness(); sample(h);
    h.failures.set('GetCloseFriendApplications', new Error('application failure token=secret'));
    h.failures.set('CheckIntimacyWeeklyLimit', Object.assign(new Error('weekly failure'), { code: 'REQUEST_TIMEOUT' }));
    const data = await h.service.getCloseFriends();
    assert.equal(data.partial, true);
    assert.equal(data.applications, null);
    assert.match(data.applicationsError, /application failure/);
    assert.equal(JSON.stringify(data).includes('secret'), false);
    assert.equal(data.friends.count, 1);
    assert.equal(data.interactions.count, 1);
    assert.equal(data.weeklies.length, 0);
    assert.equal(data.weeklyErrors[0].gid, '1224669173');
    assert.equal(data.partialErrors.find(row => row.section === 'weekly').code, 'REQUEST_TIMEOUT');
});

test('one failing friend quota is not hidden when another target succeeds', async () => {
    const h = harness(call => {
        if (call.method === 'CheckIntimacyWeeklyLimit' && String(types.CheckIntimacyWeeklyLimitRequest.decode(call.body).gid) === '2') throw new Error('friend two failed');
    });
    h.replies.set('GetCloseFriends', encoded('GetCloseFriendsReply', { friends: [{ gid: '1' }, { gid: '2' }] }));
    const data = await h.service.getCloseFriends();
    assert.equal(data.weeklies.length, 1);
    assert.equal(data.weeklies[0].gid, '1');
    assert.equal(data.weeklyErrors[0].gid, '2');
    assert.equal(data.partialErrors.length, 1);
    assert.match(data.weeklyError, /friend two/);
});

test('all four failed panels stay null rather than reporting a successful empty list', async () => {
    const h = harness();
    for (const method of ['GetCloseFriends', 'GetCloseFriendApplications', 'GetCloseFriendCandidates', 'GetCloseFriendInteractions']) h.failures.set(method, new Error('offline'));
    const data = await h.service.getCloseFriends();
    assert.equal(data.friends, null);
    assert.equal(data.candidates, null);
    assert.equal(data.partialErrors.length, 4);
    assert.equal(data.partial, true);
    assert.equal(h.calls.length, 4, 'no weekly request without a valid friend target');
});

test('cache respects TTL, force refresh and defensive copies', async () => {
    const h = harness(); sample(h);
    const first = await h.service.getCloseFriends();
    first.friends.friends[0].name = 'tampered';
    const hit = await h.service.getCloseFriends();
    assert.equal(hit.cached, true);
    assert.equal(hit.friends.friends[0].name, '非仙');
    assert.equal(h.calls.length, 5);
    await h.service.getCloseFriends({ force: true });
    assert.equal(h.calls.length, 10);
    h.time += CACHE_TTL_MS;
    const expired = await h.service.getCloseFriends();
    assert.equal(expired.cached, false);
    assert.equal(h.calls.length, 15);
});

test('cache scopes isolate account IDs and changing session GIDs', async () => {
    const h = harness();
    await h.service.getCloseFriends();
    h.account = 'account-b';
    await h.service.getCloseFriends();
    assert.equal(h.calls.length, 8);
    h.account = 'account-a';
    assert.equal((await h.service.getCloseFriends()).cached, true);
    h.gid = 'different-session-gid';
    assert.equal((await h.service.getCloseFriends()).cached, false);
    assert.equal(h.calls.length, 12);
    h.service.resetCloseFriendCache();
    assert.equal((await h.service.getCloseFriends()).cached, false);
});

test('singleflight joins only the same account and item variant', async () => {
    const blocked = deferred(), started = deferred();
    const h = harness(async call => {
        if (call.method === 'GetCloseFriends') { started.resolve(); await blocked.promise; }
    });
    const a1 = h.service.getCloseFriends(), a2 = h.service.getCloseFriends();
    await started.promise;
    h.account = 'account-b';
    const b = h.service.getCloseFriends();
    blocked.resolve();
    await Promise.all([a1, a2, b]);
    assert.equal(h.calls.filter(call => call.method === 'GetCloseFriends').length, 2);
    assert.equal(h.calls.length, 8);
});

test('write invalidation prevents an old in-flight read from refilling cache', async () => {
    const blocked = deferred(), started = deferred();
    let first = true;
    const h = harness(async call => {
        if (first && call.method === 'GetCloseFriends') { first = false; started.resolve(); await blocked.promise; }
    });
    const oldRead = h.service.getCloseFriends();
    await started.promise;
    await h.service.operateCloseFriend('reject', { gid: '1220537209' });
    blocked.resolve();
    await oldRead;
    await h.service.getCloseFriends();
    assert.equal(h.calls.filter(call => call.method === 'GetCloseFriends').length, 2);
    assert.equal((await h.service.getCloseFriends()).cached, true);
});

test('write success invalidates its own account cache without flushing other accounts', async () => {
    const h = harness();
    await h.service.getCloseFriends();
    h.account = 'account-b';
    await h.service.getCloseFriends();
    h.account = 'account-a';
    await h.service.operateCloseFriend('accept', { gid: '1' });
    assert.equal((await h.service.getCloseFriends()).cached, false);
    h.account = 'account-b';
    assert.equal((await h.service.getCloseFriends()).cached, true);
});

test('timeout and malformed reply are unknown once, never retried or reported successful', async () => {
    for (const mode of ['timeout', 'decode']) {
        const h = harness();
        await h.service.getCloseFriends();
        if (mode === 'timeout') h.failures.set('ClaimCloseFriendReward', Object.assign(new Error('network timeout'), { code: 'REQUEST_TIMEOUT' }));
        else h.replies.set('ClaimCloseFriendReward', Buffer.from('0a', 'hex'));
        await assert.rejects(h.service.operateCloseFriend('claim-reward', { gid: '1' }), error => {
            assert.equal(error.code, 'CLOSE_FRIEND_RESULT_UNKNOWN');
            assert.equal(error.outcomeUnknown, true);
            assert.equal(error.retryable, false);
            return true;
        });
        assert.equal(h.calls.filter(call => call.method === 'ClaimCloseFriendReward').length, 1);
        assert.equal(h.calls.length, 5, 'unknown outcome does not trigger extra read/write requests');
        assert.equal((await h.service.getCloseFriends()).cached, false);
    }
});

test('only exact gateway rejection of this method is classified as confirmed refusal', async () => {
    const h = harness();
    h.failures.set('ApplyCloseFriend', new Error('gamepb.closefriendpb.CloseFriendService.ApplyCloseFriend 错误: code=1002 亲密度不足'));
    await assert.rejects(h.service.operateCloseFriend('apply', { gid: '1', relationType: 4 }), error => {
        assert.equal(error.code, 'CLOSE_FRIEND_REJECTED');
        assert.equal(error.serverCode, '1002');
        assert.equal(error.outcomeUnknown, false);
        return true;
    });
    h.failures.set('ApplyCloseFriend', new Error('some unrelated code=1002 error'));
    await assert.rejects(h.service.operateCloseFriend('apply', { gid: '1', relationType: 4 }), error => error.code === 'CLOSE_FRIEND_RESULT_UNKNOWN');
});

test('unrecognized dissolve result code remains unknown', async () => {
    const h = harness();
    h.replies.set('DissolveCloseFriend', encoded('DissolveCloseFriendReply', { result: { code: 7 } }));
    await assert.rejects(h.service.operateCloseFriend('dissolve', { gid: '1' }), error => error.code === 'CLOSE_FRIEND_RESULT_UNKNOWN');
});

test('cache scope and item variant counts stay bounded by evicting old entries', async () => {
    const h = harness();
    for (let i = 0; i <= MAX_ACCOUNT_SCOPES; i++) { h.account = `account-${i}`; await h.service.getCloseFriends(); }
    h.account = 'account-0';
    assert.equal((await h.service.getCloseFriends()).cached, false);
    for (let i = 1; i <= MAX_CACHE_VARIANTS + 1; i++) await h.service.getCloseFriends({ weeklyItemId: String(i) });
    assert.equal((await h.service.getCloseFriends({ weeklyItemId: '1' })).cached, false);
});

test('Uint8Array and envelope response shapes preserve real fixtures', async () => {
    for (const envelope of [false, true]) {
        const h = harness((call, context) => {
            const body = new Uint8Array(context.replies.get(call.method) || []);
            return envelope ? { body, meta: { error_code: 0 } } : body;
        });
        sample(h);
        assert.equal((await h.service.getCloseFriends()).friends.friends[0].gid, '1224669173');
        const write = await h.service.operateCloseFriend('accept', { gid: '1' });
        assert.equal(write.confirmed, true);
    }
});

test('nonzero envelope error_code is a refusal even when protobuf body is valid', async () => {
    const h = harness(call => call.method === 'AcceptCloseFriend'
        ? { body: Buffer.alloc(0), meta: { error_code: 1002, error_message: '亲密度不足' } } : undefined);
    await assert.rejects(h.service.operateCloseFriend('accept', { gid: '1' }), error => {
        assert.equal(error.code, 'CLOSE_FRIEND_REJECTED');
        assert.equal(error.serverCode, '1002');
        assert.equal(error.outcomeUnknown, false);
        assert.match(error.message, /亲密度不足/);
        return true;
    });
    assert.equal(h.calls.length, 1);
});

test('read envelope rejection remains a partial error and malformed metadata is never write success', async () => {
    const h = harness(call => call.method === 'GetCloseFriends'
        ? { body: Buffer.from(FRIENDS, 'hex'), meta: { error_code: '1002', error_message: '读取被拒绝' } }
        : call.method === 'AcceptCloseFriend' ? { body: Buffer.alloc(0), meta: { error_code: 'invalid' } } : undefined);
    const data = await h.service.getCloseFriends();
    assert.equal(data.friends, null);
    assert.equal(data.partial, true);
    assert.equal(data.partialErrors[0].code, 'CLOSE_FRIEND_REJECTED');
    assert.equal(h.calls.some(call => call.method === 'CheckIntimacyWeeklyLimit'), false);
    await assert.rejects(h.service.operateCloseFriend('accept', { gid: '1' }), error => error.code === 'CLOSE_FRIEND_RESULT_UNKNOWN');
});

test('hosted numeric gateway errors keep confirmed refusal and canonical serverCode', async () => {
    const shapes = [
        { name: 'GatewayError', code: 1002 },
        { code: 1002, serviceName: 'gamepb.closefriendpb.CloseFriendService', methodName: 'AcceptCloseFriend' },
        { code: 1002, errorMessage: '服务端拒绝', outcomeUnknown: false },
    ];
    for (const shape of shapes) {
        const h = harness();
        h.failures.set('AcceptCloseFriend', Object.assign(new Error('服务端拒绝'), shape));
        await assert.rejects(h.service.operateCloseFriend('accept', { gid: '1' }), error => {
            assert.equal(error.code, 'CLOSE_FRIEND_REJECTED');
            assert.equal(error.serverCode, '1002');
            assert.equal(error.outcomeUnknown, false);
            return true;
        });
        assert.equal(h.calls.length, 1);
    }
});

test('IPC approved=false and local preparation errors remain known unsent', async () => {
    const h = harness();
    h.failures.set('AcceptCloseFriend', Object.assign(new Error('会话宿主请求超时'), { outcomeUnknown: false }));
    await assert.rejects(h.service.operateCloseFriend('accept', { gid: '1' }), error => {
        assert.equal(error.code, 'CLOSE_FRIEND_NOT_SENT');
        assert.equal(error.outcomeUnknown, false);
        return true;
    });
    await assert.rejects(h.service.operateCloseFriend('apply', { gid: '1', relationType: 99 }), error => {
        assert.equal(error.code, 'INVALID_ARGUMENT');
        assert.equal(error.outcomeUnknown, false);
        return true;
    });
    let sent = 0;
    const unprepared = createCloseFriendService({ types, getAccountId: () => 'unprepared', send: async () => { sent++; },
        waitForReady: async () => { throw new Error('协议初始化失败'); } });
    await assert.rejects(unprepared.operateCloseFriend('accept', { gid: '1' }), error => {
        assert.equal(error.code, 'CLOSE_FRIEND_PREPARE_FAILED');
        assert.equal(error.outcomeUnknown, false);
        return true;
    });
    assert.equal(sent, 0);
    assert.equal(h.calls.length, 1);
});

test('missing account context fails locally and legacy body envelopes still decode', async () => {
    const h = harness(); h.account = ''; h.gid = '';
    await assert.rejects(h.service.getCloseFriends(), error => error.code === 'CLOSE_FRIEND_ACCOUNT_REQUIRED');
    assert.equal(h.calls.length, 0);
    const wrapped = createCloseFriendService({ types, getAccountId: () => 'wrapped', send: async () => ({ body: Buffer.alloc(0) }) });
    assert.equal((await wrapped.getCloseFriends()).partial, false);
});
