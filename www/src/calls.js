import { addRemoteTracks, watchRemoteVideoUnmute } from './remote-media.mjs';
import { supabase } from './backend.js';

let active = null;
let callSetupReservation = null;
let signalChannel = null;
let incomingChannel = null;
let incomingCallWatcherGeneration = 0;
let cancelIncomingCallPrompt = null;
let localStream = null;
let remoteStream = null;
let playbackController = new AbortController();
let pendingIce = [];
let turnRefreshTimer = null;
let connectionTimer = null;
const handledIncomingCalls = new Set();
const handledSignalIds = new Set();
let ringtoneContext = null;
let ringtoneTimer = null;
let ringtoneOscillators = [];

function playRemoteVideo() {
  const video = byId('fh-call-remote');
  if (!video || !remoteStream) return;
  if (video.srcObject !== remoteStream) video.srcObject = remoteStream;
  video.play().catch(() => {
    const resume = () => video.play().catch(() => {});
    document.addEventListener('pointerdown', resume, { once: true, signal: playbackController.signal });
  });
}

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
    const context = ringtoneContext;
    await context.resume();
    if (ringtoneContext !== context || context.state === 'closed') return false;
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
  const { data, error } = await supabase.functions.invoke('messenger-turn-credentials');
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
  const peerName = String(active?.peerName || '').trim();
  byId('fh-call-state').textContent = peerName
    ? (state === 'Calling…' ? `Calling ${peerName}…` : state === 'Joining…' ? `Joining ${peerName}…` : `${state} · ${peerName}`)
    : state;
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
async function handleSignal(signal, expectedCallId = active?.id) {
  const call = active;
  if (!call || !expectedCallId || call.id !== expectedCallId || signal.sender_id === call.userId) return;
  const isCurrent = () => active === call && active?.id === expectedCallId;
  // A signal can arrive from Realtime and the post-subscription history replay.
  // Process each persisted signal once to avoid duplicate SDP state transitions.
  if (signal.id != null && handledSignalIds.has(signal.id)) return;
  if (signal.id != null) handledSignalIds.add(signal.id);
  if (signal.signal_type === 'offer') {
    const peer = call.pc;
    if (!peer) return;
    const collision = peer.signalingState !== 'stable';
    // Caller is the impolite peer; callee rolls back on a simultaneous ICE-restart offer.
    if (collision && call.role === 'caller') return;
    if (collision) await peer.setLocalDescription({ type: 'rollback' });
    if (!isCurrent() || call.pc !== peer) return;
    await peer.setRemoteDescription(signal.payload);
    if (!isCurrent() || call.pc !== peer) return;
    const answer = await peer.createAnswer();
    if (!isCurrent() || call.pc !== peer) return;
    await peer.setLocalDescription(answer);
    if (!isCurrent() || call.pc !== peer) return;
    await publish('answer', answer, expectedCallId);
    if (!isCurrent() || call.pc !== peer) return;
    showCall('Connecting…');
    for (const candidate of pendingIce) {
      if (!isCurrent() || call.pc !== peer) return;
      await peer.addIceCandidate(candidate);
    }
    if (isCurrent() && call.pc === peer) pendingIce = [];
  } else if (signal.signal_type === 'answer') {
    const peer = call.pc;
    if (!peer || peer.signalingState !== 'have-local-offer') return;
    await peer.setRemoteDescription(signal.payload);
    if (!isCurrent() || call.pc !== peer) return;
    showCall('Connecting…');
    for (const candidate of pendingIce) {
      if (!isCurrent() || call.pc !== peer) return;
      await peer.addIceCandidate(candidate);
    }
    if (isCurrent() && call.pc === peer) pendingIce = [];
  } else if (signal.signal_type === 'ice' && signal.payload?.candidate) {
    const peer = call.pc;
    const candidate = new RTCIceCandidate(signal.payload);
    if (peer?.remoteDescription) {
      await peer.addIceCandidate(candidate);
    } else if (isCurrent()) {
      pendingIce.push(candidate);
    }
  } else if (signal.signal_type === 'decline') {
    if (!isCurrent()) return;
    notify('Call declined.'); await cleanup(call);
  } else if (signal.signal_type === 'end') {
    if (!isCurrent()) return;
    notify('Call ended.'); await cleanup(call);
  }
}
async function attachSignalListener() {
  const call = active;
  if (!call) throw new Error('The call is no longer active.');
  const previousChannel = signalChannel;
  if (previousChannel) {
    await supabase.removeChannel(previousChannel);
    if (active !== call) throw new Error('The call ended while signaling was being prepared.');
  }

  const channel = supabase.channel('fh-call-signals-' + call.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'call_signals', filter: 'call_id=eq.' + call.id }, ({ new: signal }) => {
      handleSignal(signal, call.id).catch(error => {
        if (active !== call) return;
        console.error('[FaceHUB] Call signaling error:', error);
        notify('Call connection failed.');
        finishCall('failed').catch(console.error);
      });
    }).subscribe(status => {
      if (active !== call || signalChannel !== channel) return;
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        console.error('[FaceHUB] Call signaling subscription:', status);
      }
    });
  signalChannel = channel;

  await new Promise((resolve, reject) => {
    let check = null;
    const timeout = setTimeout(() => {
      if (check) clearInterval(check);
      reject(new Error('Call signaling timed out. Check your connection.'));
    }, 12000);
    const finish = error => {
      if (check) clearInterval(check);
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    if (channel.state === 'joined') { finish(); return; }
    check = setInterval(() => {
      if (channel.state === 'joined') finish();
      else if (channel.state === 'errored' || channel.state === 'closed') {
        finish(new Error('Could not connect to call signaling.'));
      }
    }, 100);
  });
  if (active !== call || signalChannel !== channel) {
    throw new Error('The call ended while signaling was connecting.');
  }

  // Reconcile signals that arrived before the WebSocket subscription joined.
  const { data: existing, error } = await supabase.from('call_signals').select('*')
    .eq('call_id', call.id).order('id', { ascending: true });
  if (error) throw error;
  if (active !== call || signalChannel !== channel) return;
  for (const signal of existing || []) {
    if (active !== call || signalChannel !== channel) return;
    await handleSignal(signal, call.id);
  }
}
async function refreshTurnCredentials() {
  const call = active;
  const peer = call?.pc;
  if (!call || !peer) return;
  const isCurrent = () => active === call && call.pc === peer;
  try {
    const config = await loadRtcConfiguration();
    if (!isCurrent()) return;
    if (!config.expiresAt || !config.iceServers.some(server => server.username && server.credential)) {
      throw new Error('TURN credentials could not be renewed.');
    }
    peer.setConfiguration({ ...peer.getConfiguration(), iceServers: config.iceServers });
    if (peer.signalingState === 'stable') {
      const offer = await peer.createOffer({ iceRestart: true });
      if (!isCurrent()) return;
      await peer.setLocalDescription(offer);
      if (!isCurrent()) return;
      await publish('offer', offer, call.id);
    }
    if (isCurrent()) scheduleTurnRefresh(config.expiresAt);
  } catch (error) {
    if (!isCurrent()) return;
    console.error('[FaceHUB] TURN credential refresh failed:', error);
    turnRefreshTimer = setTimeout(() => {
      if (isCurrent()) refreshTurnCredentials();
    }, 15000);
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
  const callAtStart = active;
  const callIdAtStart = active.id;
  const peerAtStart = active.pc;
  const streamAtStart = localStream;
  const currentTrack = streamAtStart.getVideoTracks()[0];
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
    if (active !== callAtStart || active?.id !== callIdAtStart || active?.pc !== peerAtStart || localStream !== streamAtStart) {
      throw new Error('The call ended or changed while switching cameras.');
    }
    const nextTrack = nextStream.getVideoTracks()[0];
    if (!nextTrack) throw new Error('The selected camera did not provide a video track.');
    const actualFacing = nextTrack.getSettings?.().facingMode;
    if (actualFacing && currentFacing && actualFacing === currentFacing) {
      throw new Error('Android did not switch to the other camera. Check that both cameras are available.');
    }
    nextTrack.enabled = wasEnabled;
    const sender = peerAtStart.getSenders().find(item => item.track?.kind === 'video');
    if (!sender) throw new Error('The video call has no active camera sender.');
    await sender.replaceTrack(nextTrack);
    if (active !== callAtStart || active?.id !== callIdAtStart || active?.pc !== peerAtStart || localStream !== streamAtStart) {
      try { await sender.replaceTrack(currentTrack); } catch {}
      throw new Error('The call ended or changed while switching cameras.');
    }
    streamAtStart.removeTrack(currentTrack);
    streamAtStart.addTrack(nextTrack);
    currentTrack.stop();
    byId('fh-call-local').srcObject = streamAtStart;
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
  byId('fh-call-remote').srcObject = remoteStream;
  pc.ontrack = event => {
    if (active?.id !== callId || active.pc !== pc || !event.track) return;
    const incomingTrack = event.track;
    addRemoteTracks(remoteStream, event);
    if (incomingTrack.kind === 'video') {
      watchRemoteVideoUnmute(incomingTrack, playRemoteVideo, playbackController.signal);
      if (incomingTrack.readyState === 'live' && !incomingTrack.muted) playRemoteVideo();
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
      connectionTimer = null;
      stopCallTone();
      showCall('Connected');
    } else if (pc.connectionState === 'failed') {
      showCall('Call connection failed');
      finishCall('failed').catch(error => console.error('[FaceHUB] Failed to close disconnected call:', error));
    } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'connecting') {
      showCall('Connecting…');
    }
  };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: callType === 'video' });
  } catch (error) {
    const reason = error?.name === 'NotAllowedError' || error?.name === 'PermissionDeniedError'
      ? 'Allow microphone' + (callType === 'video' ? ' and camera' : '') + ' access to make this call.'
      : error?.name === 'NotFoundError'
        ? 'A required microphone or camera was not found on this device.'
        : 'Could not start the microphone' + (callType === 'video' ? ' or camera' : '') + '.';
    throw new Error(reason);
  }
  if (active?.id !== callId || active.pc !== pc) {
    stream.getTracks().forEach(track => track.stop());
    pc.close();
    throw new Error('The call ended before media setup completed.');
  }
  localStream = stream;
  byId('fh-call-local').srcObject = stream;
  stream.getTracks().forEach(track => pc.addTrack(track, stream));
  if (connectionTimer) clearTimeout(connectionTimer);
  connectionTimer = setTimeout(() => {
    if (active?.id === callId && active.pc === pc && pc.connectionState !== 'connected') {
      notify('Call could not connect. Check your network and TURN relay configuration, then try again.');
      finishCall('failed').catch(error => console.error('[FaceHUB] Call timeout cleanup failed:', error));
    }
  }, 45000);
  return pc;
}
async function cleanup(expectedCall = active) {
  // Teardown is scoped to the call that requested it. A delayed finishCall()
  // must never close media or signaling belonging to a newer call.
  if (!expectedCall || active !== expectedCall) return;

  const call = expectedCall;
  const channel = signalChannel;
  const peer = call.pc;
  const streams = [localStream, remoteStream];

  // Release global ownership synchronously, before any await. A new call can
  // now start without the old teardown later touching its resources.
  active = null;
  if (signalChannel === channel) signalChannel = null;
  localStream = null;
  remoteStream = null;
  pendingIce = [];
  handledSignalIds.clear();
  cameraSwitchInProgress = false;

  stopCallTone();
  playbackController.abort();
  playbackController = new AbortController();
  if (turnRefreshTimer) clearTimeout(turnRefreshTimer);
  if (connectionTimer) clearTimeout(connectionTimer);
  connectionTimer = null;
  turnRefreshTimer = null;

  // Detach media elements before stopping tracks so WebView output cannot
  // survive teardown. This runs before yielding to channel removal.
  for (const id of ['fh-call-local', 'fh-call-remote']) {
    const element = byId(id);
    if (!element) continue;
    try {
      element.pause();
      element.srcObject = null;
      element.removeAttribute('src');
      element.load?.();
    } catch (error) {
      console.warn('[FaceHUB] Could not detach call media element:', error?.message || error);
    }
  }

  if (peer) {
    peer.ontrack = null;
    peer.onicecandidate = null;
    peer.onconnectionstatechange = null;
    peer.oniceconnectionstatechange = null;
    try { peer.close(); } catch (error) {
      console.warn('[FaceHUB] Could not close peer connection:', error?.message || error);
    }
  }
  for (const stream of streams) {
    stream?.getTracks().forEach(track => {
      try { track.stop(); } catch {}
    });
  }
  hideCall();

  if (channel) {
    try { await supabase.removeChannel(channel); }
    catch (error) { console.warn('[FaceHUB] Could not close call signaling channel:', error?.message || error); }
  }
}
function claimCallSetup() {
  if (active || callSetupReservation) throw new Error('A call is already active or being prepared.');
  const reservation = {};
  callSetupReservation = reservation;
  return reservation;
}
function releaseCallSetup(reservation) {
  if (callSetupReservation === reservation) callSetupReservation = null;
}
export async function startCall(conversationId, calleeId, type = 'audio') {
  const reservation = claimCallSetup();
  let callState = null;
  try {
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
    callState = { id: call.id, userId: user.id, role: 'caller', type };
    active = callState;
    releaseCallSetup(reservation);
    callState.peerName = await resolveUserDisplayName(calleeId, conversationId);
    if (active !== callState) throw new Error('The call ended during setup.');
    await startCallTone('outgoing');
    if (active !== callState) throw new Error('The call ended during setup.');
    showCall('Calling…');
    await attachSignalListener();
    if (active !== callState) throw new Error('The call ended during setup.');
    const pc = await createPeerConnection();
    if (active !== callState || callState.pc !== pc) throw new Error('The call ended during setup.');
    const offer = await pc.createOffer();
    if (active !== callState || callState.pc !== pc) throw new Error('The call ended during setup.');
    await pc.setLocalDescription(offer);
    if (active !== callState || callState.pc !== pc) throw new Error('The call ended during setup.');
    await publish('offer', offer, callState.id);
  } catch (error) {
    if (callState && active === callState) {
      await finishCall('failed').catch(cleanupError => console.error('[FaceHUB] Failed call cleanup:', cleanupError));
    }
    throw error;
  } finally {
    releaseCallSetup(reservation);
  }
}
export async function answerCall(callId, type) {
  const reservation = claimCallSetup();
  let callState = null;
  let acceptedCall = false;
  try {
    const { data: { user }, error } = await supabase.auth.getUser();
    if (error) throw error;
    if (!user) throw new Error('Sign in before answering.');
    const { data: call, error: callError } = await supabase.from('call_sessions').select('*').eq('id', callId).eq('callee_id', user.id).eq('status','ringing').single();
    if (callError) throw callError;
    // A user can switch accounts while the call-session read is pending.
    // Reconfirm the auth identity before accepting the call for the old account.
    const { data: latestAuthData, error: latestAuthError } = await supabase.auth.getUser();
    if (latestAuthError) throw latestAuthError;
    if (latestAuthData.user?.id !== user.id) {
      throw new Error('Your account changed. Reopen the call from the correct account.');
    }
    const { data: accepted, error: updateError } = await supabase.from('call_sessions')
      .update({ status: 'accepted', answered_at: new Date().toISOString() })
      .eq('id', callId).eq('callee_id', user.id).eq('status', 'ringing')
      .select('id').maybeSingle();
    if (updateError) throw updateError;
    if (!accepted) throw new Error('This call was already answered, cancelled, or expired.');
    acceptedCall = true;
    callState = { id: call.id, userId: user.id, role: 'callee', type: call.call_type };
    active = callState;
    releaseCallSetup(reservation);
    callState.peerName = await resolveUserDisplayName(call.caller_id, call.conversation_id);
    if (active !== callState) throw new Error('The call ended during setup.');
    showCall('Joining…');
    const pc = await createPeerConnection();
    if (active !== callState || callState.pc !== pc) throw new Error('The call ended during setup.');
    await attachSignalListener();
    if (active !== callState) throw new Error('The call ended during setup.');
  } catch (error) {
    if (callState && active === callState) {
      await finishCall('failed').catch(cleanupError => console.error('[FaceHUB] Call cleanup failed:', cleanupError));
    } else if (acceptedCall) {
      await supabase.from('call_sessions').update({ status: 'failed', ended_at: new Date().toISOString() })
        .eq('id', callId).eq('status', 'accepted').catch(cleanupError => console.error('[FaceHUB] Accepted call rollback failed:', cleanupError));
    }
    throw error;
  } finally {
    releaseCallSetup(reservation);
  }
}
export async function finishCall(status = 'ended') {
  if (!active) return;
  if (!['ended', 'failed'].includes(status)) throw new Error('Invalid call end state.');
  const call = active;
  // Multiple terminal events (button, peer state, remote signal) can race.
  // Share one terminal operation so only one DB transition and cleanup run.
  if (call.finishPromise) return call.finishPromise;
  call.finishPromise = (async () => {
    let signalError = null;
    let updateError = null;
    try {
      try { await publish('end', {}, call.id); } catch (error) { signalError = error; }
      const result = await supabase.from('call_sessions')
        .update({ status, ended_at: new Date().toISOString() })
        .eq('id', call.id).in('status', ['ringing', 'accepted']);
      updateError = result.error;
    } finally {
      await cleanup(call);
    }
    if (updateError) throw updateError;
    if (signalError) console.warn('[FaceHUB] Call state ended, but the end signal could not be delivered:', signalError);
  })();
  return call.finishPromise;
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
      if (cancelIncomingCallPrompt === cancelPrompt) cancelIncomingCallPrompt = null;
      overlay.remove();
      resolve(result);
    };
    const expiry = setTimeout(() => finish('missed'), 45000);
    const cancelPrompt = () => finish('cancelled');
    cancelIncomingCallPrompt = cancelPrompt;
    overlay.querySelector('#fh-incoming-answer').addEventListener('click', () => finish('answer'), { once: true });
    overlay.querySelector('#fh-incoming-decline').addEventListener('click', () => finish('decline'), { once: true });
    channel = supabase.channel('fh-incoming-state-' + callId)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'call_sessions', filter: 'id=eq.' + callId }, ({ new: updated }) => {
        if (updated.status !== 'ringing') finish('cancelled');
      }).subscribe();
  });
}

async function resolveUserDisplayName(userId, conversationId) {
  // Resolve the caller's current profile directly instead of relying only on
  // the inbox cache, which may be stale or not loaded when a call arrives.
  let profile = null;
  try {
    const { data, error } = await supabase.from('profiles')
      .select('display_name, username')
      .eq('id', userId)
      .maybeSingle();
    if (!error) profile = data;
  } catch (error) {
    console.warn('[FaceHUB] Could not resolve call participant profile:', error?.message || error);
  }
  const profileName = String(profile?.display_name || '').trim();
  if (profileName) return profileName;
  const username = String(profile?.username || '').trim();
  if (username) return username;

  // Cached conversation identity is a fallback for temporary profile-read failures.
  const chat = (window.FaceHUB?.state?.chats || [])
    .find(item => item.id === conversationId);
  const cachedName = String(chat?.name || chat?.members?.find(member => member.id === userId)?.display_name || '').trim();
  return cachedName || 'Unknown caller';
}

async function declineIncomingCall(call, uid, watcherGeneration, status = 'declined') {
  const { error: signalError } = await supabase.from('call_signals').insert({
    call_id: call.id, sender_id: uid, signal_type: 'decline', payload: {}
  });
  if (signalError) throw signalError;
  // Do not continue a database mutation after sign-out or watcher replacement.
  if (watcherGeneration !== incomingCallWatcherGeneration ||
      window.FaceHUB?.runtime?.session?.user?.id !== uid) return false;
  const { data, error } = await supabase.from('call_sessions').update({
    status, ended_at: new Date().toISOString()
  }).eq('id', call.id).eq('callee_id', uid).eq('status', 'ringing')
    .select('id').maybeSingle();
  if (error) throw error;
  return !!data;
}

async function handleIncomingCall(call, uid, watcherGeneration = incomingCallWatcherGeneration) {
  if (!uid || watcherGeneration !== incomingCallWatcherGeneration ||
      window.FaceHUB?.runtime?.session?.user?.id !== uid ||
      call.callee_id !== uid || call.status !== 'ringing' || handledIncomingCalls.has(call.id)) return;
  handledIncomingCalls.add(call.id);

  // Only one incoming prompt can own the ringtone/cancellation handle. A
  // second caller is declined as busy instead of orphaning the first prompt.
  if (active || callSetupReservation || cancelIncomingCallPrompt) {
    try {
      const declined = await declineIncomingCall(call, uid, watcherGeneration);
      if (!declined && watcherGeneration === incomingCallWatcherGeneration) {
        handledIncomingCalls.delete(call.id);
      }
    } catch (error) {
      handledIncomingCalls.delete(call.id);
      console.error('[FaceHUB] Could not decline busy incoming call:', error);
    }
    return;
  }

  const caller = await resolveUserDisplayName(call.caller_id, call.conversation_id);
  if (watcherGeneration !== incomingCallWatcherGeneration ||
      window.FaceHUB?.runtime?.session?.user?.id !== uid) {
    handledIncomingCalls.delete(call.id);
    return;
  }
  const prompt = requestIncomingCallAnswer(call.id, caller, call.call_type);
  await startCallTone('incoming');
  const accept = await prompt;
  stopCallTone();
  if (accept === 'cancelled' || watcherGeneration !== incomingCallWatcherGeneration ||
      window.FaceHUB?.runtime?.session?.user?.id !== uid) {
    handledIncomingCalls.delete(call.id);
    return;
  }
  try {
    if (accept === 'answer') {
      if (watcherGeneration !== incomingCallWatcherGeneration ||
          window.FaceHUB?.runtime?.session?.user?.id !== uid) return;
      await answerCall(call.id, call.call_type);
    } else if (accept === 'missed' || accept === 'decline') {
      const updated = await declineIncomingCall(call, uid, watcherGeneration,
        accept === 'missed' ? 'missed' : 'declined');
      if (!updated && watcherGeneration === incomingCallWatcherGeneration) {
        handledIncomingCalls.delete(call.id);
      }
    }
  } catch (error) {
    handledIncomingCalls.delete(call.id);
    notify(error.message || 'Could not answer call.');
  }
}
export function watchIncomingCalls() {
  stopWatchingIncomingCalls();
  const uid = window.FaceHUB?.runtime?.session?.user?.id;
  if (!uid) return;
  const generation = incomingCallWatcherGeneration;
  const channel = supabase.channel('fh-incoming-calls-' + uid);
  incomingChannel = channel;
  channel
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'call_sessions' }, ({ new: call }) => {
      handleIncomingCall(call, uid, generation).catch(error => console.error('[FaceHUB] Incoming call handling failed:', error));
    }).subscribe(async status => {
      if (status !== 'SUBSCRIBED' || generation !== incomingCallWatcherGeneration || incomingChannel !== channel) return;
      // Recover calls that arrived while this app's WebView was reconnecting.
      const { data, error } = await supabase.from('call_sessions').select('*')
        .eq('callee_id', uid).eq('status', 'ringing').order('created_at', { ascending: true });
      if (generation !== incomingCallWatcherGeneration || incomingChannel !== channel ||
          window.FaceHUB?.runtime?.session?.user?.id !== uid) return;
      if (error) { console.error('[FaceHUB] Could not recover pending calls:', error); return; }
      for (const call of data || []) {
        if (generation !== incomingCallWatcherGeneration) return;
        await handleIncomingCall(call, uid, generation);
      }
    });
}
export function stopWatchingIncomingCalls() {
  incomingCallWatcherGeneration++;
  if (cancelIncomingCallPrompt) cancelIncomingCallPrompt();
  cancelIncomingCallPrompt = null;
  stopCallTone();
  const channel = incomingChannel;
  incomingChannel = null;
  if (channel) supabase.removeChannel(channel).catch(error => {
    console.warn('[FaceHUB] Could not close incoming-call channel:', error?.message || error);
  });
}
window.FaceHUB = window.FaceHUB || {};
window.FaceHUB.calls = { startCall, answerCall, finishCall, watchIncomingCalls, stopWatchingIncomingCalls };
