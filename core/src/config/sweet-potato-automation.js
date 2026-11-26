const DEFAULT_SWEET_POTATO_EXCHANGE_PRIORITY = Object.freeze([1, 2, 6, 7, 8, 9, 5, 10, 4, 3]);

const DEFAULT_SWEET_POTATO_AUTOMATION = Object.freeze({
    enabled: true,
    commissionIntervalHours: 6,
    compareAt10: false,
    compareAtNight: false,
    sellTime: '23:00',
    minFriendPriceDiff: 1,
    keepCount: 0,
    exchangePriority: null,
});

function normalizeSweetPotatoAutomation(value, fallback = DEFAULT_SWEET_POTATO_AUTOMATION) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const base = { ...DEFAULT_SWEET_POTATO_AUTOMATION, ...fallback };
    const integer = (key, min, max) => {
        const raw = input[key] ?? base[key];
        const number = raw === '' || typeof raw === 'boolean' ? NaN : Number(raw);
        return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.trunc(number))) : base[key];
    };
    const time = input.sellTime ?? base.sellTime;
    const priority = input.exchangePriority === undefined ? base.exchangePriority : input.exchangePriority;
    return {
        enabled: input.enabled === undefined ? base.enabled === true : input.enabled === true,
        commissionIntervalHours: integer('commissionIntervalHours', 1, 168),
        compareAt10: input.compareAt10 === undefined ? base.compareAt10 === true : input.compareAt10 === true,
        compareAtNight: input.compareAtNight === undefined ? base.compareAtNight === true : input.compareAtNight === true,
        sellTime: typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : base.sellTime,
        minFriendPriceDiff: integer('minFriendPriceDiff', 1, 999999),
        keepCount: integer('keepCount', 0, Number.MAX_SAFE_INTEGER),
        // null means the default priority; [] is an explicit empty allowlist.
        exchangePriority: priority === null ? null : Array.isArray(priority)
            ? [...new Set(priority.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))]
            : base.exchangePriority === null ? null : [...base.exchangePriority],
    };
}

module.exports = { DEFAULT_SWEET_POTATO_AUTOMATION, DEFAULT_SWEET_POTATO_EXCHANGE_PRIORITY, normalizeSweetPotatoAutomation };
