const { getServerTimeSec } = require('../utils/utils');

const SWEET_POTATO_SEED_ID = 20307;
const SWEET_POTATO_AUTOMATION_KEYS = [
    'sweet_potato_seed_claim', 'sweet_potato_commission_claim', 'sweet_potato_plant_priority',
    'sweet_potato_auto_sell', 'sweet_potato_auto_exchange', 'sweet_potato_auto_share',
];
const SWEET_POTATO_WINDOW = Object.freeze({ startTime: 1795572000, endTime: 1796831999 });

function isSweetPotatoActive(now = getServerTimeSec()) {
    return now >= SWEET_POTATO_WINDOW.startTime && now <= SWEET_POTATO_WINDOW.endTime;
}

module.exports = { SWEET_POTATO_WINDOW, SWEET_POTATO_SEED_ID, SWEET_POTATO_AUTOMATION_KEYS, isSweetPotatoActive };
