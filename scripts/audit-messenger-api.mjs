import { readFileSync } from 'node:fs';

const main = readFileSync('www/src/main.js', 'utf8');
const backend = readFileSync('www/src/backend.js', 'utf8');
const html = readFileSync('www/index.html', 'utf8');
const realtime = readFileSync('www/src/messenger-realtime.js', 'utf8');
const required = [
  'getConversation',
  'getConversationCallTarget',
  'markMessengerConversationRead',
  'loadCallHistory',
  'watchConversationCalls',
  'loadMessages',
  'watchConversationMessages'
];

const importBlock = main.match(/import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\/backend\.js['"]/);
const apiBlock = main.match(/window\.FaceHUB\.api\s*=\s*\{([\s\S]*?)\};/);
if (!importBlock || !apiBlock) throw new Error('Could not locate Messenger backend import or public API registration');

for (const name of required) {
  if (!new RegExp('\\b' + name + '\\b').test(importBlock[1])) {
    throw new Error(name + ' is missing from main.js backend imports');
  }
  if (!new RegExp('\\b' + name + '\\b').test(apiBlock[1])) {
    throw new Error(name + ' is missing from window.FaceHUB.api');
  }
  if (!backend.includes('function ' + name + '(') && !backend.includes('function ' + name + ' (') &&
      !backend.includes('const ' + name + ' =') && !backend.includes('async function ' + name + '(')) {
    throw new Error(name + ' has no implementation in backend.js');
  }
  if (html.includes('window.FaceHUB.api.' + name) && !apiBlock[1].includes(name)) {
    throw new Error('HTML calls unregistered Messenger API: ' + name);
  }
}
const lifecycle = [
  ['foreground app resume', /syncMessengerPresence\(userId,\s*isActive\)/],
  ['background app pause', /desiredMessengerPresence\s*=\s*userId\s*&&\s*shouldBeActive\s*&&\s*navigator\.onLine\s*\?\s*userId\s*:\s*null/],
  ['browser visibility lifecycle', /document\.addEventListener\('visibilitychange'/],
  ['network recovery retry', /window\.addEventListener\('online'/],
  ['push registration retry', /syncPushRegistration\(userId\)/]
];
for (const [label, pattern] of lifecycle) {
  if (!pattern.test(main)) throw new Error('Missing presence/push lifecycle handling: ' + label);
}

const push = readFileSync('supabase/functions/send-push-notification/index.ts', 'utf8');
if (!/notification:\s*\{\s*title,\s*body\s*\}/.test(push)) {
  throw new Error('FCM notification payload must include an OS-visible notification for background delivery');
}
if (!/channel_id:\s*notification\.kind\s*===\s*["']call["']\s*\?\s*["']facehub_calls["']/.test(push)) {
  throw new Error('Incoming calls are not routed to the dedicated Android call notification channel');
}
const backendResilience = [
  ['optional profile metadata cannot hide content', /async function loadOptionalProfiles\([\s\S]*?return new Map\(\);[\s\S]*?\}/],
  ['optional repost query preserves regular Feed', /const persistedReposts = optionalData\(persistedRepostsResult,\s*['"]reposts['"]\)/]
];
for (const [label, pattern] of backendResilience) {
  if (!pattern.test(backend)) throw new Error('Missing cloud-content resilience: ' + label);
}
const cloudRecovery = [
  ['network recovery reloads cloud content', /window\.addEventListener\('online',[\s\S]*?faceHubRefreshCloudData\(\)/],
  ['foreground recovery reloads cloud content', /document\.addEventListener\('visibilitychange',[\s\S]*?faceHubRefreshCloudData\(\)/],
  ['inbox refreshes are generation guarded', /messengerInboxLoadGeneration/],
  ['Messenger load failures show an explicit retry instead of an empty inbox', /Your conversations could not be loaded[\s\S]*?retryMessengerInbox\(\)/]
];
for (const [label, pattern] of cloudRecovery) {
  if (!pattern.test(html)) throw new Error('Missing cloud recovery behavior: ' + label);
}
const realtimeLifecycle = [
  ['terminal statuses trigger channel recreation', /CHANNEL_ERROR[\s\S]*TIMED_OUT[\s\S]*CLOSED[\s\S]*scheduleRetry/],
  ['retry delay is bounded exponential backoff', /Math\.min\(30000,\s*1000\s*\*\s*\(2\s*\*\*\s*retryAttempt\)\)/],
  ['backoff resets only after a stable subscription', /stableTimer\s*=\s*setTimer\([\s\S]*?retryAttempt\s*=\s*0[\s\S]*?30000/],
  ['teardown clears timers and removes the channel', /clearStableTimer\(\)[\s\S]*?removeChannel\(current\)/],
];
for (const [label, pattern] of realtimeLifecycle) {
  if (!pattern.test(realtime)) throw new Error('Missing Messenger Realtime lifecycle behavior: ' + label);
}
const realtimeBackendLifecycle = [
  ['call history uses the resilient channel controller', /export function watchConversationCalls\([\s\S]*?createResilientRealtimeChannel\(/],
  ['conversation messages use the resilient channel controller', /export function watchConversationMessages\([\s\S]*?createResilientRealtimeChannel\(/],
  ['inbox watcher uses the resilient channel controller', /export function watchMessengerInbox\([\s\S]*?createResilientRealtimeChannel\(/]
];
for (const [label, pattern] of realtimeBackendLifecycle) {
  if (!pattern.test(backend)) throw new Error('Missing Messenger backend lifecycle behavior: ' + label);
}
const calls = readFileSync('www/src/calls.js', 'utf8');
const remoteMedia = readFileSync('www/src/remote-media.mjs', 'utf8');
const callRecovery = [
  ['call signaling reconnects through the shared resilient channel', /createResilientRealtimeChannel\([\s\S]*?channelName:\s*'fh-call-signals-'[\s\S]*?onSubscribed:/],
  ['call signaling replays durable signals after reconnect', /onSubscribed:\s*async\s*\(\)\s*=>\s*\{[\s\S]*?from\('call_signals'\)[\s\S]*?handleSignal\(signal\)/],
  ['incoming-call watcher reconnects through the shared controller', /createResilientRealtimeChannel\([\s\S]*?channelName:\s*'fh-incoming-calls-'[\s\S]*?onSubscribed:\s*recoverPendingCalls/],
  ['incoming-call recovery checks the active account', /recoverPendingCalls[\s\S]*?runtime\?\.session\?\.user\?\.id !== uid/],
  ['call cleanup stops the signaling subscription', /async function cleanup\(\)[\s\S]*?stopSignalChannel\(\)/],
  ['sign-out stops incoming-call subscription', /export function stopWatchingIncomingCalls\(\)[\s\S]*?stopIncomingChannel\(\)/]
];
for (const [label, pattern] of callRecovery) {
  if (!pattern.test(calls)) throw new Error('Missing call recovery behavior: ' + label);
}

if (!/if \(active\) \{[\s\S]*?if \(signalError\) \{[\s\S]*?handledIncomingCalls\.delete\(call\.id\)[\s\S]*?if \(error\) \{[\s\S]*?handledIncomingCalls\.delete\(call\.id\)/.test(calls)) {
  throw new Error('Transient busy-call decline failures must release the incoming-call deduplication lock');
}

const turnEndpoint = readFileSync('supabase/functions/messenger-turn-credentials/index.ts', 'utf8');
if (!/request\.text\(\)/.test(turnEndpoint) ||
    !/verifyFaceHUBIdentity\(admin, bearer\[1\]\)/.test(turnEndpoint) ||
    !/admin\.auth\.getUser\(token\)/.test(turnEndpoint) ||
    !/verifyFaceHubFirebaseToken\(token\)/.test(turnEndpoint) ||
    !/authorizeDirectCall\(admin, identity\.uid, callId, identity\.provider\)/.test(turnEndpoint) ||
    !/provider === "supabase"[\s\S]*?profileQuery\.eq\("id", uid\)/.test(turnEndpoint) ||
    !/profileQuery\.eq\("firebase_uid", uid\)/.test(turnEndpoint) ||
    !/\.eq\("id", callId\)/.test(turnEndpoint) ||
    !/call\.caller_id !== profileId && call\.callee_id !== profileId/.test(turnEndpoint) ||
    !/call\.status !== "ringing" && call\.status !== "accepted"/.test(turnEndpoint) ||
    !/currentMembers\.size !== 2/.test(turnEndpoint)) {
  throw new Error('TURN credentials must verify the active FaceHUB Supabase session (or verified Firebase compatibility token), linked profile, active call participation, and current direct-conversation membership');
}
if (!/functions\.invoke\('messenger-turn-credentials',[\s\S]*?body:\s*\{\s*callId\s*\}/.test(calls)) {
  throw new Error('The call client must pass its active call ID when requesting TURN credentials');
}

const androidWorkflow = readFileSync('.github/workflows/android-pr-validation.yml', 'utf8');
if (!/pull_request:[\s\S]*?feat\/messenger-chat-personalization/.test(androidWorkflow)) {
  throw new Error('Android PR validation must run for the Messenger PR target branch');
}
for (const permission of [
  'android.permission.RECORD_AUDIO',
  'android.permission.CAMERA',
  'android.permission.MODIFY_AUDIO_SETTINGS'
]) {
  if (!androidWorkflow.includes(permission)) {
    throw new Error('Android build workflow is missing required call permission: ' + permission);
  }
}
if (!/class MainActivity extends BridgeActivity/.test(androidWorkflow)) {
  throw new Error('Generated Android host must retain Capacitor BridgeActivity permission handling');
}


const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
if (packageJson.version !== '1.0.30' || packageJson.androidVersionCode !== 852) {
  throw new Error('Messenger debug work must preserve FaceHUB v1.0.30 / versionCode 852');
}

const membershipPolicy = readFileSync(
  'supabase/migrations/20261221100000_require_membership_for_message_mutations.sql',
  'utf8'
);
for (const policy of ['messages_update_sender', 'messages_delete_sender']) {
  const drop = new RegExp('drop\\s+policy\\s+if\\s+exists\\s+' + policy + '\\s+on\\s+public\\.messages', 'i');
  if (!drop.test(membershipPolicy)) {
    throw new Error('Membership hardening must replace permissive policy: ' + policy);
  }
}
if (!/create\s+policy\s+messages_update_sender[\s\S]*?using\s*\([\s\S]*?sender_id\s*=\s*\(select\s+auth\.uid\(\)\)[\s\S]*?private\.is_conversation_member\(conversation_id\)/i.test(membershipPolicy)) {
  throw new Error('Message edits must require sender identity and current conversation membership');
}
if (!/create\s+policy\s+messages_delete_sender[\s\S]*?using\s*\([\s\S]*?sender_id\s*=\s*\(select\s+auth\.uid\(\)\)[\s\S]*?private\.is_conversation_member\(conversation_id\)/i.test(membershipPolicy)) {
  throw new Error('Message deletes must require sender identity and current conversation membership');
}

const remoteVideoRecovery = [
  ['remote WebRTC handler delegates streamless track attachment', /pc\.ontrack\s*=\s*event\s*=>[\s\S]*?event\.track[\s\S]*?addRemoteTracks\(remoteStream,\s*event\)/, calls],
  ['remote video copies associated stream tracks without duplicates', /event\.streams\?\.flatMap\([\s\S]*?existingIds\s*=\s*new Set\(remoteStream\.getTracks\(\)\.map\(track\s*=>\s*track\.id\)\)[\s\S]*?existingIds\.has\(track\.id\)[\s\S]*?remoteStream\.addTrack\(track\)/, remoteMedia],
  ['remote video attempts playback when media is ready', /loadedmetadata',[\s\S]*?playRemoteVideo[\s\S]*?canplay',[\s\S]*?playRemoteVideo/, calls],
  ['remote video retries playback after a user gesture', /const resume = \(\) => \{[\s\S]*?remoteVideo\.play\(\)[\s\S]*?document\.addEventListener\('pointerdown', resume/, calls],
];
for (const [label, pattern, source] of remoteVideoRecovery) {
  if (!pattern.test(source)) throw new Error('Missing remote video rendering behavior: ' + label);
}

const iceRecovery = [
  ['failed peer connections attempt bounded ICE restart', /connectionState === 'failed'[\s\S]*?attemptIceRestart\(callId, pc\)/],
  ['ICE restart refreshes relay configuration and renegotiates', /async function attemptIceRestart\([\s\S]*?loadRtcConfiguration\(\)[\s\S]*?createOffer\(\{ iceRestart: true \}\)[\s\S]*?publish\('offer', offer, callId\)/],
  ['successful reconnection resets ICE restart attempts', /connectionState === 'connected'[\s\S]*?iceRestartAttempts = 0/],
  ['call cleanup cancels pending ICE restart timers', /async function cleanup\(\)[\s\S]*?clearTimeout\(iceRestartTimer\)[\s\S]*?iceRestartTimer = null/]
];
for (const [label, pattern] of iceRecovery) {
  if (!pattern.test(calls)) throw new Error('Missing Messenger ICE recovery behavior: ' + label);
}

console.log('Messenger API audit passed: ' + required.join(', '));
