// Only message names verified in the reference network router are accepted.
// Their bodies are deliberately not decoded: notification field numbers are unknown.
const RANCH_NOTIFY_TYPES = new Set([
    'gamepb.shoppb.RotationShopNotify',
    'gamepb.homesteadpb.FacilitiesNotify',
]);
function isRanchAutomationEvent(event) {
    return !!event && (RANCH_NOTIFY_TYPES.has(event.type)
        || (event.type === 'gamepb.itempb.ItemNotify'
            && (event.id === 7002 || event.id === 1008) && event.delta > 0));
}
function attachRanchAutomationEvents({ events, service, onWake = () => {} }) {
    const listener = event => {
        if (isRanchAutomationEvent(event) && service.noteAutomationEvent(event)) onWake();
    };
    events.on('ranchAutomationInvalidate', listener);
    return () => events.removeListener('ranchAutomationInvalidate', listener);
}
module.exports = { RANCH_NOTIFY_TYPES, isRanchAutomationEvent, attachRanchAutomationEvents };
