// Helpers for attaching remote WebRTC tracks across streamful and streamless browser events.
export function addRemoteTracks(remoteStream, event) {
  if (!remoteStream || !event?.track) return [];
  const incomingTrack = event.track;
  const associatedTracks = event.streams?.flatMap(stream => stream.getTracks()) || [];
  if (!associatedTracks.some(track => track.id === incomingTrack.id)) associatedTracks.push(incomingTrack);
  const existingIds = new Set(remoteStream.getTracks().map(track => track.id));
  const added = [];
  for (const track of associatedTracks) {
    if (!track?.id || existingIds.has(track.id)) continue;
    remoteStream.addTrack(track);
    existingIds.add(track.id);
    added.push(track);
  }
  return added;
}

export function watchRemoteVideoUnmute(track, callback, signal) {
  if (!track || track.kind !== 'video' || typeof callback !== 'function') return false;
  track.addEventListener('unmute', callback, { signal });
  return true;
}
