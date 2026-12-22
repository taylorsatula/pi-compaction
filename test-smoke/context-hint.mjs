// Smoke test for the context-full checkpoint hints.
// Run: node --experimental-strip-types test-smoke/context-hint.mjs
// Imports the extension source directly (node 24 strips types natively for
// type-only syntax; the sources use no runtime-requiring TS features).

import assert from "node:assert/strict";

const { installContextHint, buildCheckpointHint, buildUrgentHint } = await import(
	new URL("../extensions/compaction/context-hint.ts", import.meta.url).href
);

const captured = {};
const flagState = {};
const handlers = {};
const pi = {
	registerFlag(name, opts) { captured.flags ??= {}; captured.flags[name] = opts; },
	getFlag: (name) => flagState[name],
	on(event, handler) { handlers[event] = handler; },
	sendMessage(msg, opts) { captured.sent ??= []; captured.sent.push({ msg, opts }); },
};
installContextHint(pi);
assert.equal(captured.flags["mirastyle-compaction-hint-threshold"].default, "70");
assert.equal(captured.flags["mirastyle-compaction-hint-repeat-threshold"].default, "85");
assert.equal(captured.flags["mirastyle-compaction-no-hint"].default, false);

const turnEndEvent = {};
const contextEvent = { messages: [{ role: "user", content: "hi", timestamp: 1 }] };
const ctxAt = (percent) => ({
	getContextUsage: () => ({ tokens: Math.round(percent * 2000), contextWindow: 200_000, percent }),
});
const setAutocontinue = (on) => {
	flagState["mirastyle-compaction-autocontinue"] = on;
	flagState["mirastyle-compaction-no-autocontinue"] = !on;
};
const resetFlags = () => {
	flagState["mirastyle-compaction-hint-threshold"] = "70";
	flagState["mirastyle-compaction-hint-repeat-threshold"] = "85";
	flagState["mirastyle-compaction-no-hint"] = false;
	setAutocontinue(true);
};

resetFlags();

// 1. below 70%: turn_end returns nothing, context returns nothing
let r = await handlers.turn_end(turnEndEvent, ctxAt(50));
assert.equal(r, undefined);
r = await handlers.context(contextEvent, ctxAt(50));
assert.equal(r, undefined);

// 2. at 75%: one-time persisted hint sent via sendMessage, exactly once
captured.sent = [];
await handlers.turn_end(turnEndEvent, ctxAt(75));
assert.equal(captured.sent.length, 1);
const { msg, opts } = captured.sent[0];
assert.equal(msg.customType, "mirastyle-compaction-hint");
assert.equal(msg.display, false);
assert.match(msg.content, /~75%/);
assert.match(msg.content, /request_compaction/);
assert.match(msg.content, /handoff/);
assert.equal(opts.deliverAs, "steer");
await handlers.turn_end(turnEndEvent, ctxAt(75));
assert.equal(captured.sent.length, 1, "one-time hint fires once per epoch");

// 3. between 70% and 85%: no ephemeral repeat
r = await handlers.context(contextEvent, ctxAt(80));
assert.equal(r, undefined);

// 4. at 90%: ephemeral urgent hint on every context call, nothing persisted
r = await handlers.context(contextEvent, ctxAt(90));
assert.equal(r.messages.length, 2);
const ephemeral = r.messages[1];
assert.equal(ephemeral.role, "custom");
assert.equal(ephemeral.customType, "mirastyle-compaction-hint");
assert.equal(ephemeral.display, false);
assert.match(ephemeral.content, /~90%/);
assert.match(ephemeral.content, /NOW/);
assert.match(ephemeral.content, /unfinished across the compaction boundary/);
assert.match(ephemeral.content, /detailed handoff/);
r = await handlers.context(contextEvent, ctxAt(90));
assert.equal(r.messages.length, 2, "repeat hint fires on every call");

// 5. session_before_compact re-arms the one-time hint
captured.sent = [];
await handlers.session_before_compact({}, ctxAt(90));
await handlers.turn_end(turnEndEvent, ctxAt(75));
assert.equal(captured.sent.length, 1, "one-time hint re-arms after compaction");

// 6. auto-continue disabled: neither hint fires
resetFlags();
await handlers.session_before_compact({}, ctxAt(0));
setAutocontinue(false);
captured.sent = [];
await handlers.turn_end(turnEndEvent, ctxAt(75));
assert.equal(captured.sent.length, 0, "auto-continue off suppresses the one-time hint");
r = await handlers.context(contextEvent, ctxAt(90));
assert.equal(r, undefined, "auto-continue off suppresses the repeat hint");

// 7. no-hint flag: neither hint fires even with auto-continue on
resetFlags();
await handlers.session_before_compact({}, ctxAt(0));
flagState["mirastyle-compaction-no-hint"] = true;
captured.sent = [];
await handlers.turn_end(turnEndEvent, ctxAt(75));
assert.equal(captured.sent.length, 0, "no-hint suppresses the one-time hint");
r = await handlers.context(contextEvent, ctxAt(90));
assert.equal(r, undefined, "no-hint suppresses the repeat hint");

// 8. invalid threshold flags fall back to defaults
resetFlags();
await handlers.session_before_compact({}, ctxAt(0));
flagState["mirastyle-compaction-hint-threshold"] = "banana";
flagState["mirastyle-compaction-hint-repeat-threshold"] = "9999";
captured.sent = [];
await handlers.turn_end(turnEndEvent, ctxAt(69));
assert.equal(captured.sent.length, 0, "invalid threshold falls back to 70");
await handlers.turn_end(turnEndEvent, ctxAt(71));
assert.equal(captured.sent.length, 1);
r = await handlers.context(contextEvent, ctxAt(84));
assert.equal(r, undefined, "invalid repeat threshold falls back to 85");
r = await handlers.context(contextEvent, ctxAt(86));
assert.equal(r.messages.length, 2);

// 9. null usage (right after compaction): no crash, no injection
resetFlags();
await handlers.session_before_compact({}, ctxAt(0));
const nullCtx = { getContextUsage: () => ({ tokens: null, contextWindow: 200_000, percent: null }) };
r = await handlers.turn_end(turnEndEvent, nullCtx);
assert.equal(r, undefined);
r = await handlers.context(contextEvent, nullCtx);
assert.equal(r, undefined);

// 10. message builders carry the percent and the required content
assert.match(buildCheckpointHint(71.4), /~71%/);
assert.match(buildUrgentHint(88.2), /~88%/);
assert.match(buildUrgentHint(88.2), /resumption mid-task is successful/);

console.log("context-hint smoke: all 10 groups passed");
