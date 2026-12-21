import { supabase } from './backend.js';
import { createResilientRealtimeChannel } from './messenger-realtime.js';

let active = null;
let stopSignalChannel = null;
let stopIncomingChannel = null;
let localStream = null;
let remoteStream = null;
let remotePlaybackAbortController = null;
let pendingIce = [];
let turnRefreshTimer = null;
let connectionTimer = null;
let iceRestartTimer = null;
const handledIncomingCalls = new Set();
const handledSignalIds = new Set();
let ringtoneContext = null;
let ringtoneTimer = null;
let ringtoneOscillators = [];

function stopCallTone() {
  if (ringtoneTimer) clearInterval(ringtoneTimer);
  ringtoneTimer = null;
  for (const oscillator of ringtoneOscillators) {
    try { oscillator.stop(); } catch {}
    try { oscillator.disconnect(); } catch {}
  }
  ringtoneOscillators = [];
  if (ringtoneContext && ringtoneContext.state !== 'closed') {
    ringtoneContext.close().catch(() => {});
  }
  ringtoneContext = null;
}

async function startCallTone(mode) {
  stopCallTone();
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return false;
  try {
    ringtoneContext = new AudioContextClass();
    await ringtoneContext.resume();
    const context = ringtoneContext;
    const frequencies = mode === 'incoming' ? [440, 480] : [440, 480];
    const burstMs = mode === 'incoming' ? 1800 : 2000;
    const pauseMs = mode === 'incoming' ? 1400 : 4000;
    const ring = () => {
      if (context !== ringtoneContext || context.state === 'closed') return;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.04);
      gain.gain.setValueAtTime(0.12, context.currentTime + burstMs / 1000 - 0.08);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + burstMs / 1000);
      gain.connect(context.destination);
      for (const frequency of frequencies) {
        const oscillator = context.createOscillator();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        oscillator.connect(gain);
        oscillator.start();
        oscillator.stop(context.currentTime + burstMs / 1000 + 0.02);
        ringtoneOscillators.push(oscillator);
      }
      setTimeout(() => {
        ringtoneOscillators = [];
        try { gain.disconnect(); } catch {}
      }, burstMs + 100);
    };
    ring();
    ringtoneTimer = setInterval(ring, burstMs + pauseMs);
    return true;
  } catch (error) {
    console.warn('[FaceHUB] Call audio could not start:', error);
    stopCallTone();
    return false;
  }
}
const stunIceServers = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];

async function loadRtcConfiguration() {
  const callId = active?.id;
  if (!callId) throw new Error('An active call is required for TURN credentials.');
  const { data, error } = await supabase.functions.invoke('messenger-turn-credentials', {
    body: { callId }
  });
  if (error) {
    // Keep calls usable where STUN works, but clearly report that relay fallback is unavailable.
    console.warn('[FaceHUB] TURN credentials unavailable; this call may fail on restrictive networks:', error.message);
    return { iceServers: stunIceServers };
  }
  const turnServers = Array.isArray(data?.iceServers)
    ? data.iceServers.filter(server =>
        server && server.urls &&
        (typeof server.urls === 'string' || Array.isArray(server.urls)) &&
        server.username && server.credential
      )
    : [];
  if (!turnServers.length) {
    console.warn('[FaceHUB] TURN service returned no relay servers; using STUN only.');
    return { iceServers: stunIceServers };
  }
  return { iceServers: [...stunIceServers, ...turnServers], iceCandidatePoolSize: 4, expiresAt: Number(data.expiresAt) || null };
}
const byId = id => document.getElementById(id);
const notify = message => window.showToast?.(message) || console.info('[FaceHUB call]', message);

function ensureCallUi() {
  if (byId('fh-call-overlay')) return;
  const root = document.createElement('div');
  root.id = 'fh-call-overlay';
  root.className = 'hidden fixed inset-0 z-[100] bg-slate-950 text-white flex flex-col items-center justify-center p-5';
  root.innerHTML = `
    <div class="w-full max-w-md flex flex-col items-center gap-4">
      <p id="fh-call-state" class="text-sm text-slate-300">Connecting…</p>
      <div class="relative w-full aspect-[3/4] max-h-[58vh] bg-slate-900 rounded-3xl overflow-hidden flex items-center justify-center">
        <video id="fh-call-remote" autoplay playsinline class="w-full h-full object-cover"></video>
        <video id="fh-call-local" autoplay muted playsinline class="absolute right-3 bottom-3 w-24 aspect-[3/4] object-cover rounded-xl border border-white/40 bg-slate-800"></video>
        <div id="fh-call-audio" class="text-6xl"><i class="fa-solid fa-phone"></i></div>
      </div>
      <div class="flex items-center gap-3">
        <button id="fh-call-mute" class="rounded-full bg-slate-700 w-12 h-12"><i class="fa-solid fa-microphone"></i></button>
        <button id="fh-call-camera" class="rounded-full bg-slate-700 w-12 h-12" title="Turn camera off" aria-label="Turn camera off"><i class="fa-solid fa-video"></i></button>
        <button id="fh-call-switch-camera" class="rounded-full bg-slate-700 w-12 h-12" title="Switch front/back camera" aria-label="Switch front/back camera"><i class="fa-solid fa-camera-rotate"></i></button>
        <button id="fh-call-end" class="rounded-full bg-red-600 w-14 h-14"><i class="fa-solid fa-phone-slash"></i></button>
      </div>
    </div>`;
  document.body.append(root);
  byId('fh-call-end').onclick = () => finishCall('ended');
  byId('fh-call-mute').onclick = () => {
    const track = localStream?.getAudioTracks()[0]; if (track) track.enabled = !track.enabled;
    byId('fh-call-mute').innerHTML = track?.enabled ? '<i class="fa-solid fa-microphone"></i>' : '<i class="fa-solid fa-microphone-slash"></i>';
  };
  byId('fh-call-camera').onclick = () => {
    const track = localStream?.getVideoTracks()[0]; if (track) track.enabled = !track.enabled;
    byId('fh-call-camera').innerHTML = track?.enabled ? '<i class="fa-solid fa-video"></i>' : '<i class="fa-solid fa-video-slash"></i>';
    byId('fh-call-camera').title = track?.enabled ? 'Turn camera off' : 'Turn camera on';
    byId('fh-call-camera').setAttribute('aria-label', byId('fh-call-camera').title);
  };
  byId('fh-call-switch-camera').onclick = () => {
    switchCallCamera().catch(error => {
      console.error('[FaceHUB] Could not switch camera:', error);
      notify(error.message || 'Could not switch camera. Check camera permissions.');
    });
  };
}
function showCall(state) {
  ensureCallUi();
  byId('fh-call-state').textContent = state;
  const videoMode = active?.type === 'video';
  byId('fh-call-remote').classList.toggle('hidden', !videoMode);
  byId('fh-call-local').classList.toggle('hidden', !videoMode);
  byId('fh-call-audio').classList.toggle('hidden', videoMode);
  byId('fh-call-camera').classList.toggle('hidden', !videoMode);
  byId('fh-call-switch-camera').classList.toggle('hidden', !videoMode);
  byId('fh-call-overlay').classList.remove('hidden');
}
function hideCall() { byId('fh-call-overlay')?.classList.add('hidden'); }
async function publish(type, payload = {}, expectedCallId = active?.id) {
  // ICE/SDP callbacks can arrive after a call has ended. Never let a stale
  // peer connection publish into a later call that reused this module state.
  if (!active || !expectedCallId || active.id !== expectedCallId) return false;
  const { error } = await supabase.from('call_signals').insert({
    call_id: expectedCallId, sender_id: active.userId, signal_type: type, payload
  });
  if (error) throw error;
  return true;
}
async function handleSignal(signal) {
  if (!active || signal.sender_id === active.userId) return;
  // A signal can arrive from Realtime and the post-subscription history replay.
  // Process each persisted signal once to avoid duplicate SDP state transitions.
  if (signal.id != null && handledSignalIds.has(signal.id)) return;
  if (signal.id != null) handledSignalIds.add(signal.id);
  if (signal.signal_type === 'offer') {
    if (!active.pc) return;
    const collision = active.pc.signalingState !== 'stable';
    // Caller is the impolite peer; callee rolls back on a simultaneous ICE-restart offer.
    if (collision && active.role === 'caller') return;
    if (collision) await active.pc.setLocalDescription({ type: 'rollback' });
    await active.pc.setRemoteDescription(signal.payload);
    const answer = await active.pc.createAnswer();
    await active.pc.setLocalDescription(answer);
    await publish('answer', answer);
    showCall('Connecting…');
    for (const candidate of pendingIce) await active.pc.addIceCandidate(candidate);
    pendingIce = [];
  } else if (signal.signal_type === 'answer') {
    if (!active.pc || active.pc.signalingState !== 'have-local-offer') return;
    await active.pc.setRemoteDescription(signal.payload);
    showCall('Connecting…');
    for (const candidate of pendingIce) await active.pc.addIceCandidate(candidate);
    pendingIce = [];
  } else if (signal.signal_type === 'ice' && signal.payload?.candidate) {
    const candidate = new RTCIceCandidate(signal.payload);
    if (active.pc?.remoteDescription) await active.pc.addIceCandidate(candidate); else pendingIce.push(candidate);
  } else if (signal.signal_type === 'decline') {
    notify('Call declined.'); await cleanup();
  } else if (signal.signal_type === 'end') {
    notify('Call ended.'); await cleanup();
  }
}
async function attachSignalListener() {
  if (stopSignalChannel) { stopSignalChannel(); stopSignalChannel = null; }
  const callId = active?.id;
  if (!callId) throw new Error('The call is no longer active.');
  let firstSubscriptionSettled = false;
  let timeout = null;
  let resolveFirst;
  let rejectFirst;
  const firstSubscription = new Promise((resolve, reject) => {
    resolveFirst = resolve;
    rejectFirst = reject;
  });
  const fail = error => {
    if (!firstSubscriptionSettled) {
      firstSubscriptionSettled = true;
      if (timeout) clearTimeout(timeout);
      rejectFirst(error);
    } else if (active?.id === callId) {
      console.error('[FaceHUB] Call signaling recovery failed:', error);
      notify('Call signaling is unavailable. Check your connection.');
      finishCall('failed').catch(console.error);
    }
  };
  timeout = setTimeout(() => fail(new Error('Call signaling timed out. Check your connection.')), 20000);
  stopSignalChannel = createResilientRealtimeChannel({
    supabase,
    channelName: 'fh-call-signals-' + callId,
    configure: channel => channel.on('postgres_changes', {
      event: 'INSERT', schema: 'public', table: 'call_signals', filter: 'call_id=eq.' + callId
    }, ({ new: signal }) => {
      if (active?.id !== callId) return;
      handleSignal(signal).catch(error => {
        console.error('[FaceHUB] Call signaling error:', error);
        fail(error);
      });
    }),
    onSubscribed: async () => {
      // Replay durable signals after every reconnect; handledSignalIds prevents
      // duplicate SDP transitions when an event was also delivered live.
      try {
        if (active?.id !== callId) return;
        const { data: existing, error } = await supabase.from('call_signals')
          .select('*').eq('call_id', callId).order('id', { ascending: true });
        if (error) throw error;
        for (const signal of existing || []) {
          if (active?.id !== callId) return;
          await handleSignal(signal);
        }
        if (!firstSubscriptionSettled) {
          firstSubscriptionSettled = true;
          if (timeout) clearTimeout(timeout);
          resolveFirst();
        }
      } catch (error) {
        // Initial setup must reject the call-start promise. On later reconnects,
        // propagate the failure to the shared channel controller so it retries
        // instead of terminating an otherwise active call.
        if (!firstSubscriptionSettled) {
          firstSubscriptionSettled = true;
          if (timeout) clearTimeout(timeout);
          rejectFirst(error);
        }
        throw error;
      }
    },
    onStatusError: status => console.warn('[FaceHUB] Call signaling channel status:', status)
  });
  try {
    await firstSubscription;
  } catch (error) {
    stopSignalChannel?.();
    stopSignalChannel = null;
    throw error;
  }
}
async function refreshTurnCredentials() {
  if (!active?.pc) return;
  try {
    const config = await loadRtcConfiguration();
    if (!config.expiresAt || !config.iceServers.some(server => server.username && server.credential)) {
      throw new Error('TURN credentials could not be renewed.');
    }
    active.pc.setConfiguration({ ...active.pc.getConfiguration(), iceServers: config.iceServers });
    if (active.pc.signalingState === 'stable') {
      const offer = await active.pc.createOffer({ iceRestart: true });
      await active.pc.setLocalDescription(offer);
      await publish('offer', offer);
    }
    scheduleTurnRefresh(config.expiresAt);
  } catch (error) {
    console.error('[FaceHUB] TURN credential refresh failed:', error);
    if (active) turnRefreshTimer = setTimeout(() => refreshTurnCredentials(), 15000);
  }
}
function scheduleTurnRefresh(expiresAt) {
  if (turnRefreshTimer) clearTimeout(turnRefreshTimer);
  if (!expiresAt) return;
  const delay = Math.max(15000, expiresAt * 1000 - Date.now() - 90000);
  turnRefreshTimer = setTimeout(() => refreshTurnCredentials(), delay);
}
let cameraSwitchInProgress = false;
async function switchCallCamera() {
  if (!active || active.type !== 'video' || !localStream || !active.pc) {
    throw new Error('Camera switching is available during video calls only.');
  }
  if (cameraSwitchInProgress) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera switching is not supported on this device.');
  }
  const currentTrack = localStream.getVideoTracks()[0];
  if (!currentTrack) throw new Error('The current camera is not available.');
  cameraSwitchInProgress = true;
  const wasEnabled = currentTrack.enabled;
  const currentFacing = active.cameraFacingMode || currentTrack.getSettings?.().facingMode || 'user';
  const nextFacing = currentFacing === 'environment' ? 'user' : 'environment';
  let nextStream = null;
  try {
    nextStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: nextFacing } }
    });
    const nextTrack = nextStream.getVideoTracks()[0];
    if (!nextTrack) throw new Error('The selected camera did not provide a video track.');
    const actualFacing = nextTrack.getSettings?.().facingMode;
    if (actualFacing && currentFacing && actualFacing === currentFacing) {
      throw new Error('Android did not switch to the other camera. Check that both cameras are available.');
    }
    nextTrack.enabled = wasEnabled;
    const sender = active.pc.getSenders().find(item => item.track?.kind === 'video');
    if (!sender) throw new Error('The video call has no active camera sender.');
    await sender.replaceTrack(nextTrack);
    localStream.removeTrack(currentTrack);
    localStream.addTrack(nextTrack);
    currentTrack.stop();
    byId('fh-call-local').srcObject = localStream;
    active.cameraFacingMode = actualFacing || nextFacing;
    const control = byId('fh-call-switch-camera');
    if (control) {
      control.title = nextFacing === 'environment' ? 'Switch to front camera' : 'Switch to back camera';
      control.setAttribute('aria-label', control.title);
    }
    nextStream.getTracks().filter(track => track !== nextTrack).forEach(track => track.stop());
    notify(nextFacing === 'environment' ? 'Back camera selected.' : 'Front camera selected.');
  } catch (error) {
    nextStream?.getTracks().forEach(track => track.stop());
    throw error;
  } finally {
    cameraSwitchInProgress = false;
  }
}
async function createPeerConnection() {
  const callId = active?.id;
  const callType = active?.type;
  if (!callId || !callType) throw new Error('The call is no longer active.');
  const config = await loadRtcConfiguration();
  if (active?.id !== callId) throw new Error('The call ended before connection setup completed.');
  const pc = new RTCPeerConnection(config);
  scheduleTurnRefresh(config.expiresAt);
  active.pc = pc;
  remoteStream = new MediaStream();
  const remoteVideo = byId('fh-call-remote');
  remotePlaybackAbortController?.abort();
  remotePlaybackAbortController = new AbortController();
  const playbackSignal = remotePlaybackAbortController.signal;
  remoteVideo.autoplay = true;
  remoteVideo.playsInline = true;
  remoteVideo.muted = false;
  remoteVideo.srcObject = remoteStream;
  const playRemoteVideo = () => {
    if (active?.id !== callId || active.pc !== pc || !remoteVideo.srcObject) return;
    const playback = remoteVideo.play();
    if (playback && typeof playback.catch === 'function') {
      playback.catch(error => {
        console.warn('[FaceHUB] Remote video autoplay was blocked; waiting for user interaction:', error);
        const resume = () => {
          if (active?.id !== callId || active.pc !== pc) return;
          remoteVideo.play().catch(playError => {
            console.warn('[FaceHUB] Remote video playback could not start:', playError);
          });
        };
        document.addEventListener('pointerdown', resume, { once: true, signal: playbackSignal });
        document.addEventListener('touchstart', resume, { once: true, signal: playbackSignal });
      });
    }
  };
  remoteVideo.addEventListener('loadedmetadata', playRemoteVideo, { signal: playbackSignal });
  remoteVideo.addEventListener('canplay', playRemoteVideo, { signal: playbackSignal });
  pc.ontrack = event => {
    if (active?.id !== callId || active.pc !== pc || !event.track) return;
    const incomingTrack = event.track;
    // Some WebRTC implementations deliver streamless tracks. Always attach the
    // track itself; copy any associated stream tracks as well without duplicates.
    const incomingTracks = event.streams?.flatMap(stream => stream.getTracks()) || [];
    if (!incomingTracks.some(track => track.id === incomingTrack.id)) {
      incomingTracks.push(incomingTrack);
    }
    for (const track of incomingTracks) {
      if (!remoteStream.getTracks().some(existing => existing.id === track.id)) {
        remoteStream.addTrack(track);
      }
    }
    if (incomingTrack.kind === 'video') {
      incomingTrack.onunmute = playRemoteVideo;
      if (incomingTrack.readyState === 'live' && !incomingTrack.muted) playRemoteVideo();
      console.info('[FaceHUB] Remote video track received:', incomingTrack.id, incomingTrack.readyState);
    }
    playRemoteVideo();
  };
  pc.onicecandidate = event => {
    if (event.candidate && active?.id === callId && active.pc === pc) {
      publish('ice', event.candidate.toJSON(), callId).catch(error => {
        if (active?.id === callId) console.warn('[FaceHUB] ICE signal could not be sent:', error.message || error);
      });
    }
  };
  pc.onconnectionstatechange = () => {
    if (active?.id !== callId || active.pc !== pc) return;
    if (pc.connectionState === 'connected') {
      if (connectionTimer) clearTimeout(connectionTimer);
      if (iceRestartTimer) clearTimeout(iceRestartTimer);
      connectionTimer = null;
      iceRestartTimer = null;
      active.iceRestartAttempts = 0;
      stopCallTone();
      showCall('Connected');
    } else if (pc.connectionState === 'failed') {
      attemptIceRestart(callId, pc).catch(error => {
        console.error('[FaceHUB] Could not recover failed ICE connection:', error);
        finishCall('failed').catch(console.error);
      });
    } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'connecting') {
      showCall('Connecting…');
    }
  };
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: callType === 'video' });
  } catch (error) {
    const reason = error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError'
      ? 'Allow microphone' + (active.type === 'video' ? ' and camera' : '') + ' access to make this call.'
      : error?.name === 'NotFoundError'
        ? 'A required microphone or camera was not found on this device.'
        : 'Could not start the microphone' + (active.type === 'video' ? ' or camera' : '') + '.';
    throw new Error(reason);
  }
  if (active?.id !== callId || active.pc !== pc) {
    localStream?.getTracks().forEach(track => track.stop());
    localStream = null;
    pc.close();
    throw new Error('The call ended before media setup completed.');
  }
  byId('fh-call-local').srcObject = localStream;
  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  if (connectionTimer) clearTimeout(connectionTimer);
  connectionTimer = setTimeout(() => {
    if (active?.id === callId && active.pc === pc && pc.connectionState !== 'connected') {
      notify('Call could not connect. Check your network and TURN relay configuration, then try again.');
      finishCall('failed').catch(error => console.error('[FaceHUB] Call timeout cleanup failed:', error));
    }
  }, 45000);
  return pc;
}
async function cleanup() {
  stopCallTone();
  if (turnRefreshTimer) clearTimeout(turnRefreshTimer);
  if (connectionTimer) clearTimeout(connectionTimer);
  if (iceRestartTimer) clearTimeout(iceRestartTimer);
  connectionTimer = null;
  iceRestartTimer = null;
  turnRefreshTimer = null;
  if (stopSignalChannel) stopSignalChannel();
  stopSignalChannel = null;
  remotePlaybackAbortController?.abort();
  remotePlaybackAbortController = null;
  const remoteVideo = byId('fh-call-remote');
  if (remoteVideo) {
    remoteVideo.pause();
    remoteVideo.srcObject = null;
  }
  const localVideo = byId('fh-call-local');
  if (localVideo) {
    localVideo.pause();
    localVideo.srcObject = null;
  }
  if (active?.pc) active.pc.close();
  localStream?.getTracks().forEach(track => track.stop());
  localStream = null; remoteStream = null; pendingIce = [];
  active = null; handledSignalIds.clear(); hideCall();
}
export async function startCall(conversationId, calleeId, type = 'audio') {
  if (active) throw new Error('A call is already active.');
  if (!conversationId || !calleeId) throw new Error('Choose a valid one-to-one conversation first.');
  if (!['audio', 'video'].includes(type)) throw new Error('Choose a voice or video call.');
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) throw new Error('This device does not support WebRTC calling.');
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!user) throw new Error('Sign in before calling.');
  const { data: call, error: callError } = await supabase.from('call_sessions').insert({
    conversation_id: conversationId, caller_id: user.id, callee_id: calleeId, call_type: type
  }).select().single();
  if (callError) throw callError;
  active = { id: call.id, userId: user.id, role: 'caller', type };
  await startCallTone('outgoing');
  try {
    showCall('Calling…');
    await attachSignalListener();
    const pc = await createPeerConnection();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await publish('offer', offer);
  } catch (error) {
    await finishCall('failed').catch(cleanupError => console.error('[FaceHUB] Failed call cleanup:', cleanupError));
    throw error;
  }
}
export async function answerCall(callId, type) {
  if (active) throw new Error('A call is already active.');
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error) throw error;
  if (!user) throw new Error('Sign in before answering.');
  const { data: call, error: callError } = await supabase.from('call_sessions').select('*').eq('id', callId).eq('callee_id', user.id).eq('status','ringing').single();
  if (callError) throw callError;
  const { data: accepted, error: updateError } = await supabase.from('call_sessions')
    .update({ status: 'accepted', answered_at: new Date().toISOString() })
    .eq('id', callId).eq('callee_id', user.id).eq('status', 'ringing')
    .select('id').maybeSingle();
  if (updateError) throw updateError;
  if (!accepted) throw new Error('This call was already answered, cancelled, or expired.');
  active = { id: call.id, userId: user.id, role: 'callee', type: call.call_type };
  try {
    showCall('Joining…');
    await createPeerConnection();
    await attachSignalListener();
  } catch (error) {
    await finishCall('failed').catch(cleanupError => console.error('[FaceHUB] Call cleanup failed:', cleanupError));
    throw error;
  }
}
export async function finishCall(status = 'ended') {
  if (!active) return;
  if (!['ended', 'failed'].includes(status)) throw new Error('Invalid call end state.');
  const call = active;
  let signalError = null;
  let updateError = null;
  try {
    // The database state transition is authoritative. A transient signaling
    // failure must never leave a cancelled/failed call stuck as "ringing".
    try { await publish('end'); } catch (error) { signalError = error; }
    const result = await supabase.from('call_sessions')
      .update({ status, ended_at: new Date().toISOString() })
      .eq('id', call.id).in('status', ['ringing', 'accepted']);
    updateError = result.error;
  } finally {
    await cleanup();
  }
  if (updateError) throw updateError;
  if (signalError) console.warn('[FaceHUB] Call state ended, but the end signal could not be delivered:', signalError);
}
async function attemptIceRestart(callId, pc) {
  if (active?.id !== callId || active.pc !== pc) return;
  if (pc.signalingState !== 'stable') {
    if (iceRestartTimer) clearTimeout(iceRestartTimer);
    iceRestartTimer = setTimeout(() => attemptIceRestart(callId, pc), 3000);
    return;
  }
  active.iceRestartAttempts = (active.iceRestartAttempts || 0) + 1;
  if (active.iceRestartAttempts > 2) {
    notify('The call could not recover its network connection.');
    await finishCall('failed');
    return;
  }
  showCall('Reconnecting…');
  try {
    const config = await loadRtcConfiguration();
    if (active?.id !== callId || active.pc !== pc) return;
    pc.setConfiguration({ ...pc.getConfiguration(), iceServers: config.iceServers });
    const offer = await pc.createOffer({ iceRestart: true });
    await pc.setLocalDescription(offer);
    await publish('offer', offer, callId);
    if (iceRestartTimer) clearTimeout(iceRestartTimer);
    iceRestartTimer = setTimeout(() => {
      if (active?.id === callId && active.pc === pc && pc.connectionState !== 'connected') {
        attemptIceRestart(callId, pc).catch(error => {
          console.error('[FaceHUB] ICE restart retry failed:', error);
          finishCall('failed').catch(console.error);
        });
      }
    }, 12000);
  } catch (error) {
    console.error('[FaceHUB] ICE restart failed:', error);
    if (active?.id !== callId || active.pc !== pc) return;
    if (active.iceRestartAttempts >= 2) {
      await finishCall('failed');
      return;
    }
    if (iceRestartTimer) clearTimeout(iceRestartTimer);
    iceRestartTimer = setTimeout(() => attemptIceRestart(callId, pc), 3000);
  }
}

function requestIncomingCallAnswer(callId, caller, type) {
  return new Promise(resolve => {
    const existing = byId('fh-incoming-call');
    existing?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'fh-incoming-call';
    overlay.className = 'fixed inset-0 z-[110] bg-slate-950/85 flex items-center justify-center p-5';
    const safeCaller = String(caller || 'Someone').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    overlay.innerHTML = `
      <div class="w-full max-w-sm rounded-3xl bg-white dark:bg-slate-900 text-slate-900 dark:text-white p-6 text-center shadow-2xl">
        <div class="mx-auto mb-4 w-20 h-20 rounded-full bg-indigo-100 dark:bg-indigo-900 flex items-center justify-center text-indigo-600 dark:text-indigo-200 text-3xl">
          <i class="fa-solid ${type === 'video' ? 'fa-video' : 'fa-phone'}"></i>
        </div>
        <p class="text-xs uppercase tracking-widest text-slate-500 mb-2">Incoming ${type === 'video' ? 'video' : 'voice'} call</p>
        <h2 class="text-xl font-bold mb-6">${safeCaller}</h2>
        <div class="grid grid-cols-2 gap-3">
          <button id="fh-incoming-decline" class="rounded-2xl bg-red-600 text-white font-semibold py-3">Decline</button>
          <button id="fh-incoming-answer" class="rounded-2xl bg-green-600 text-white font-semibold py-3">Answer</button>
        </div>
      </div>`;
    document.body.append(overlay);
    let settled = false;
    let channel = null;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(expiry);
      if (channel) supabase.removeChannel(channel);
      overlay.remove();
      resolve(result);
    };
    const expiry = setTimeout(() => finish('missed'), 45000);
    overlay.querySelector('#fh-incoming-answer').addEventListener('click', () => finish('answer'), { once: true });
    overlay.querySelector('#fh-incoming-decline').addEventListener('click', () => finish('decline'), { once: true });
    channel = supabase.channel('fh-incoming-state-' + callId)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'call_sessions', filter: 'id=eq.' + callId }, ({ new: updated }) => {
        if (updated.status !== 'ringing') finish('cancelled');
      }).subscribe();
  });
}

async function handleIncomingCall(call, uid) {
  if (!uid || call.callee_id !== uid || call.status !== 'ringing' || handledIncomingCalls.has(call.id)) return;
  handledIncomingCalls.add(call.id);
  if (active) {
    const { error: signalError } = await supabase.from('call_signals').insert({ call_id: call.id, sender_id: uid, signal_type: 'decline', payload: {} });
    if (signalError) {
      handledIncomingCalls.delete(call.id);
      console.error('[FaceHUB] Could not signal busy incoming call:', signalError);
      return;
    }
    const { error } = await supabase.from('call_sessions').update({ status: 'declined', ended_at: new Date().toISOString() }).eq('id', call.id).eq('callee_id', uid).eq('status','ringing');
    if (error) {
      handledIncomingCalls.delete(call.id);
      console.error('[FaceHUB] Could not decline busy incoming call:', error);
    }
    return;
  }
  const caller = (window.FaceHUB?.state?.chats || []).find(chat => chat.id === call.conversation_id)?.name || 'FaceHUB member';
  const prompt = requestIncomingCallAnswer(call.id, caller, call.call_type);
  // A custom, non-blocking prompt lets the WebView keep playing the ringtone
  // and receiving call-state updates while the user decides.
  await startCallTone('incoming');
  const accept = await prompt;
  stopCallTone();
  try {
    if (accept === 'answer') await answerCall(call.id, call.call_type);
    else if (accept === 'missed' || accept === 'decline') {
      const { error: signalError } = await supabase.from('call_signals').insert({ call_id: call.id, sender_id: uid, signal_type: 'decline', payload: {} });
      if (signalError) throw signalError;
      const { error: updateError } = await supabase.from('call_sessions').update({ status: accept === 'missed' ? 'missed' : 'declined', ended_at: new Date().toISOString() }).eq('id', call.id).eq('callee_id', uid).eq('status','ringing');
      if (updateError) throw updateError;
    }
  } catch (error) {
    handledIncomingCalls.delete(call.id);
    notify(error.message || 'Could not answer call.');
  }
}
export function watchIncomingCalls() {
  if (stopIncomingChannel) { stopIncomingChannel(); stopIncomingChannel = null; }
  const uid = window.FaceHUB?.runtime?.session?.user?.id;
  if (!uid) return;
  const recoverPendingCalls = async () => {
    try {
      if (window.FaceHUB?.runtime?.session?.user?.id !== uid) return;
      // Reconcile calls that arrived while the app was offline or reconnecting.
      const { data, error } = await supabase.from('call_sessions').select('*')
        .eq('callee_id', uid).eq('status', 'ringing').order('created_at', { ascending: true });
      if (error) throw error;
      for (const call of data || []) {
        if (window.FaceHUB?.runtime?.session?.user?.id !== uid) return;
        await handleIncomingCall(call, uid);
      }
    } catch (error) {
      console.error('[FaceHUB] Could not recover pending calls:', error);
    }
  };
  stopIncomingChannel = createResilientRealtimeChannel({
    supabase,
    channelName: 'fh-incoming-calls-' + uid,
    configure: channel => channel.on('postgres_changes', {
      event: 'INSERT', schema: 'public', table: 'call_sessions'
    }, ({ new: call }) => {
      if (window.FaceHUB?.runtime?.session?.user?.id !== uid) return;
      handleIncomingCall(call, uid).catch(error => console.error('[FaceHUB] Incoming call handling failed:', error));
    }),
    onSubscribed: recoverPendingCalls,
    onStatusError: status => console.warn('[FaceHUB] Incoming-call channel status:', status)
  });
}
export function stopWatchingIncomingCalls() {
  if (stopIncomingChannel) stopIncomingChannel();
  stopIncomingChannel = null;
}
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.calls = { startCall, answerCall, finishCall, watchIncomingCalls, stopWatchingIncomingCalls };
