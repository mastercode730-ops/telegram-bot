import { Copy, ExternalLink, Mic, MicOff, Phone, PhoneCall, PhoneOff, Send, Shield, Video, VideoOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useToast } from './toast';
import { Badge, Button, cx, Modal } from './ui';

export interface ActiveCallSession {
  roomId: string;
  mode: 'audio' | 'video';
  shareUrl: string;
  peerTitle: string;
  peerUsername?: string | null;
  iceServers?: RTCIceServer[];
}

const FALLBACK_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export async function createSelfHostedCall(
  mode: 'audio' | 'video',
  peerTitle: string,
  peerUsername?: string | null,
): Promise<{ session: ActiveCallSession; inviteText: string; buttonInviteText: string }> {
  const res = await api<{
    roomId: string;
    mode: 'audio' | 'video';
    shareUrl: string;
    iceServers?: RTCIceServer[];
  }>('/calls', {
    method: 'POST',
    body: { mode, peerTitle },
  });
  const absoluteUrl = res.shareUrl.startsWith('http')
    ? res.shareUrl
    : `${window.location.origin}${res.shareUrl}`;
  const buttonInviteText =
    mode === 'audio'
      ? '📞 Incoming Voice Call\nTap the button below to answer live.'
      : '📹 Incoming Video Call\nTap the button below to answer live.';
  const inviteText =
    mode === 'audio'
      ? `📞 Incoming Voice Call\nTap here to answer live:\n${absoluteUrl}`
      : `📹 Incoming Video Call\nTap here to answer live:\n${absoluteUrl}`;

  return {
    session: {
      roomId: res.roomId,
      mode: res.mode,
      shareUrl: absoluteUrl,
      peerTitle,
      peerUsername,
      iceServers: res.iceServers,
    },
    inviteText,
    buttonInviteText,
  };
}

function formatTimer(secs: number) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function WebRtcCallView({
  roomId,
  role,
  mode,
  peerTitle,
  shareUrl,
  peerUsername,
  iceServers,
  onEnded,
}: {
  roomId: string;
  role: 'host' | 'guest';
  mode: 'audio' | 'video';
  peerTitle: string;
  shareUrl?: string;
  peerUsername?: string | null;
  iceServers?: RTCIceServer[];
  onEnded: () => void;
}) {
  const toast = useToast();
  const [status, setStatus] = useState<'starting' | 'waiting' | 'connecting' | 'connected' | 'ended' | 'error'>('starting');
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(mode === 'video');
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const endedRef = useRef(false);

  const cleanup = useCallback((notifyRemote: boolean) => {
    if (endedRef.current) return;
    endedRef.current = true;
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    if (localStreamRef.current) {
      for (const t of localStreamRef.current.getTracks()) t.stop();
      localStreamRef.current = null;
    }
    if (notifyRemote) {
      void api(`/calls/${roomId}/signal`, {
        method: 'POST',
        body: { role, type: 'end' },
      }).catch(() => {});
    }
  }, [roomId, role]);

  useEffect(() => {
    if (status !== 'connected') return;
    const t = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    endedRef.current = false;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setErrMsg('Your browser does not support live audio/video calls (HTTPS is required).');
        setStatus('error');
        return;
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: mode === 'video' ? { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        });
      } catch {
        if (mode === 'video') {
          try {
            // Fall back to audio-only if camera is unavailable
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            setCamOn(false);
          } catch {
            if (!cancelled) {
              setErrMsg('Microphone/camera permission denied. Please allow access and try again.');
              setStatus('error');
            }
            return;
          }
        } else {
          if (!cancelled) {
            setErrMsg('Microphone permission denied. Please allow microphone access and try again.');
            setStatus('error');
          }
          return;
        }
      }

      if (cancelled) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }

      localStreamRef.current = stream;
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }

      const rtcConfig: RTCConfiguration = {
        iceServers: iceServers?.length ? iceServers : FALLBACK_ICE_SERVERS,
        iceCandidatePoolSize: 4,
      };

      let lastOfferJoinSeq = 0;
      let answerApplied = false;
      let offerApplied = false;
      let iceCursor = 0;
      let queuedIce: RTCIceCandidateInit[] = [];

      const createPeerConnection = () => {
        if (pcRef.current) {
          pcRef.current.onicecandidate = null;
          pcRef.current.ontrack = null;
          pcRef.current.onconnectionstatechange = null;
          pcRef.current.close();
        }
        const pc = new RTCPeerConnection(rtcConfig);
        pcRef.current = pc;

        const remoteStream = new MediaStream();
        remoteStreamRef.current = remoteStream;
        setHasRemoteVideo(false);

        for (const track of stream.getTracks()) {
          pc.addTrack(track, stream);
        }

        pc.ontrack = (ev) => {
          for (const track of ev.streams[0]?.getTracks() ?? [ev.track]) {
            if (!remoteStream.getTracks().some((t) => t.id === track.id)) {
              remoteStream.addTrack(track);
            }
            if (track.kind === 'video') setHasRemoteVideo(true);
          }
          if (remoteVideoRef.current) {
            remoteVideoRef.current.srcObject = remoteStream;
            void remoteVideoRef.current.play().catch(() => {});
          }
          if (remoteAudioRef.current) {
            remoteAudioRef.current.srcObject = remoteStream;
            void remoteAudioRef.current.play().catch(() => {});
          }
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate && !endedRef.current) {
            void api(`/calls/${roomId}/signal`, {
              method: 'POST',
              body: { role, type: 'ice', payload: ev.candidate.toJSON() },
            }).catch(() => {});
          }
        };

        pc.onconnectionstatechange = () => {
          if (cancelled) return;
          const st = pc.connectionState;
          if (st === 'connected') setStatus('connected');
          else if (st === 'connecting') setStatus('connecting');
          else if (st === 'failed') {
            setErrMsg('Could not establish audio/video connection. Please tap End and try again.');
            setStatus('error');
          } else if (st === 'disconnected' || st === 'closed') {
            if (!endedRef.current) setStatus('ended');
          }
        };

        return pc;
      };

      let pc = createPeerConnection();

      const flushIce = async () => {
        while (queuedIce.length > 0) {
          const cand = queuedIce.shift()!;
          await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
        }
      };

      if (role === 'guest') {
        setStatus('connecting');
        await api(`/calls/${roomId}/signal`, {
          method: 'POST',
          body: { role: 'guest', type: 'join' },
        }).catch(() => {});
      } else {
        setStatus('waiting');
      }

      const pollOnce = async () => {
        if (cancelled || endedRef.current) return;
        try {
          const data = await api<{
            ended: boolean;
            guestJoined: boolean;
            joinSeq?: number;
            offer: RTCSessionDescriptionInit | null;
            answer: RTCSessionDescriptionInit | null;
            candidates: RTCIceCandidateInit[];
            nextIndex: number;
          }>(`/calls/${roomId}/poll?role=${role}&since=${iceCursor}`, { background: true });

          if (cancelled || endedRef.current) return;

          if (data.ended) {
            setStatus('ended');
            cleanup(false);
            return;
          }

          if (role === 'host') {
            const currentJoinSeq = data.joinSeq ?? (data.guestJoined ? 1 : 0);
            if (data.guestJoined && currentJoinSeq > lastOfferJoinSeq) {
              // If guest refreshed/rejoined, create a fresh RTCPeerConnection and reset ICE cursor
              if (lastOfferJoinSeq > 0) {
                pc = createPeerConnection();
                answerApplied = false;
                iceCursor = 0;
                queuedIce = [];
              }
              lastOfferJoinSeq = currentJoinSeq;
              setStatus('connecting');
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              await api(`/calls/${roomId}/signal`, {
                method: 'POST',
                body: { role: 'host', type: 'offer', payload: offer },
              });
            }
            if (data.answer && !answerApplied) {
              answerApplied = true;
              await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
              await flushIce();
            }
          } else {
            if (data.offer && !offerApplied) {
              offerApplied = true;
              await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
              await flushIce();
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              await api(`/calls/${roomId}/signal`, {
                method: 'POST',
                body: { role: 'guest', type: 'answer', payload: answer },
              });
            }
          }

          if (data.candidates?.length) {
            iceCursor = data.nextIndex;
            for (const c of data.candidates) {
              if (pc.remoteDescription) {
                await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
              } else {
                queuedIce.push(c);
              }
            }
          }
        } catch {
          // Transient poll hiccup — retry on next tick
        }
      };

      void pollOnce();
      pollTimerRef.current = window.setInterval(() => void pollOnce(), 750);
    }

    void start();

    return () => {
      cancelled = true;
      cleanup(true);
    };
  }, [roomId, role, mode, iceServers, cleanup]);

  const toggleMic = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !micOn;
    for (const t of stream.getAudioTracks()) t.enabled = next;
    setMicOn(next);
  };

  const toggleCam = () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const videoTracks = stream.getVideoTracks();
    if (!videoTracks.length) {
      toast.error('No camera available on this device');
      return;
    }
    const next = !camOn;
    for (const t of videoTracks) t.enabled = next;
    setCamOn(next);
  };

  const hangUp = () => {
    cleanup(true);
    onEnded();
  };

  const statusText =
    status === 'starting'
      ? 'Starting microphone & camera…'
      : status === 'waiting'
        ? `Calling ${peerTitle}… waiting for them to join`
        : status === 'connecting'
          ? 'Connecting live audio & video…'
          : status === 'connected'
            ? `Live · ${formatTimer(elapsed)}`
            : status === 'ended'
              ? 'Call ended'
              : errMsg ?? 'Call error';

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#11151E] text-white">
      {/* Hidden audio element guarantees remote voice always plays clearly */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Top Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#181D29] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cx(
              'grid size-9 shrink-0 place-items-center rounded-full',
              status === 'connected' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-blue-500/20 text-blue-400',
            )}
          >
            {mode === 'video' ? <Video className="size-4.5" /> : <Phone className="size-4.5" />}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={cx(
                  'inline-block size-2 rounded-full',
                  status === 'connected'
                    ? 'bg-emerald-400'
                    : status === 'error' || status === 'ended'
                      ? 'bg-rose-400'
                      : 'animate-pulse bg-amber-400',
                )}
              />
              <h2 className="truncate text-sm font-semibold">{peerTitle}</h2>
            </div>
            <p className="truncate text-xs text-slate-400">{statusText}</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {shareUrl && (
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(shareUrl).catch(() => {});
                toast.success('Call link copied');
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-white/18"
            >
              <Copy className="size-3.5" />
              <span className="hidden sm:inline">Copy link</span>
            </button>
          )}
          {peerUsername && (
            <a
              href={`https://t.me/${peerUsername}`}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#3390EC]/25 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-[#3390EC]/35"
            >
              <Send className="size-3.5" />
              <span className="hidden sm:inline">Open Telegram</span>
            </a>
          )}
        </div>
      </div>

      {/* Main Call Stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-linear-to-b from-[#131926] to-[#0B0E16]">
        {/* Remote Video */}
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className={cx('size-full object-cover', hasRemoteVideo && status === 'connected' ? 'block' : 'hidden')}
        />

        {/* Waiting / Audio-only / Ended Overlay */}
        {(!hasRemoteVideo || status !== 'connected') && (
          <div className="flex max-w-sm flex-col items-center gap-4 px-6 text-center">
            <div className="relative">
              {(status === 'waiting' || status === 'connecting') && (
                <span className="absolute -inset-3 animate-ping rounded-full bg-blue-500/20" />
              )}
              <div className="relative grid size-24 place-items-center rounded-full bg-linear-to-br from-[#37AEE2] to-[#6C61DF] text-2xl font-bold text-white shadow-2xl">
                {(peerTitle.trim().slice(0, 2) || 'TG').toUpperCase()}
              </div>
            </div>
            <div>
              <p className="text-lg font-semibold">{peerTitle}</p>
              <p className="mt-1 text-sm text-slate-400">{statusText}</p>
            </div>
            {status === 'ended' && (
              <button
                type="button"
                onClick={onEnded}
                className="rounded-xl bg-white/12 px-4 py-2 text-sm font-medium hover:bg-white/20"
              >
                Close
              </button>
            )}
          </div>
        )}

        {/* Local Self-View PiP (for Video Calls) */}
        {mode === 'video' && (
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            className={cx(
              'absolute right-4 bottom-4 h-36 w-28 rounded-2xl border-2 border-white/20 bg-black object-cover shadow-2xl sm:h-44 sm:w-32',
              !camOn && 'opacity-30',
            )}
          />
        )}
      </div>

      {/* Bottom Telegram-Style Call Controls */}
      <div className="flex items-center justify-center gap-4 border-t border-white/10 bg-[#181D29] px-4 py-4">
        <button
          type="button"
          onClick={toggleMic}
          title={micOn ? 'Mute microphone' : 'Unmute microphone'}
          aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
          className={cx(
            'grid size-12 place-items-center rounded-full transition-colors',
            micOn ? 'bg-white/12 text-white hover:bg-white/20' : 'bg-amber-500 text-slate-950 hover:bg-amber-400',
          )}
        >
          {micOn ? <Mic className="size-5" /> : <MicOff className="size-5" />}
        </button>

        {mode === 'video' && (
          <button
            type="button"
            onClick={toggleCam}
            title={camOn ? 'Turn camera off' : 'Turn camera on'}
            aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}
            className={cx(
              'grid size-12 place-items-center rounded-full transition-colors',
              camOn ? 'bg-white/12 text-white hover:bg-white/20' : 'bg-amber-500 text-slate-950 hover:bg-amber-400',
            )}
          >
            {camOn ? <Video className="size-5" /> : <VideoOff className="size-5" />}
          </button>
        )}

        <button
          type="button"
          onClick={hangUp}
          title="End call"
          aria-label="End call"
          className="grid size-14 place-items-center rounded-full bg-rose-600 text-white shadow-lg shadow-rose-600/35 transition-transform hover:scale-105 hover:bg-rose-500 active:scale-95"
        >
          <PhoneOff className="size-6" />
        </button>
      </div>
    </div>
  );
}

export function CallChooserModal({
  mode,
  peerTitle,
  peerUsername,
  source,
  starting,
  onClose,
  onStartPortalCall,
}: {
  mode: 'audio' | 'video' | null;
  peerTitle: string;
  peerUsername?: string | null;
  source: 'bot' | 'telegram';
  starting: boolean;
  onClose: () => void;
  onStartPortalCall: (mode: 'audio' | 'video') => void;
}) {
  if (!mode) return null;
  const isVideo = mode === 'video';
  const cleanUsername = peerUsername ? peerUsername.replace(/^@/, '') : '';

  return (
    <Modal
      open={Boolean(mode)}
      onClose={onClose}
      title={`${isVideo ? 'Video Call' : 'Voice Call'} · ${peerTitle}`}
    >
      <div className="space-y-3.5">
        <p className="text-xs text-muted">
          Choose how you want to call <b className="text-ink">{peerTitle}</b>:
        </p>

        {/* Option 1: Portal / Bot Live Call */}
        <div className="rounded-2xl border border-line bg-subtle/40 p-4 space-y-3">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              {isVideo ? <Video className="size-5" /> : <Phone className="size-5" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">
                  {source === 'bot' ? '1. Live Call via Bot (Inside Portal)' : '1. Live Call Inside Portal'}
                </h3>
                <Badge tone="green">
                  <Shield className="size-3" /> Private
                </Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                {source === 'bot' ? (
                  <>
                    Sends an <b className="text-ink">{isVideo ? 'Answer Video Call' : 'Answer Voice Call'}</b> button in
                    this bot chat. When the user taps it, the live call connects inside Telegram —{' '}
                    <b className="text-ink">your personal Telegram account stays hidden</b>. (Note: Telegram bots cannot
                    ring a phone natively.)
                  </>
                ) : (
                  <>
                    Sends a live call invite in this chat and opens the built-in {isVideo ? 'video' : 'voice'} call
                    directly inside this portal — no external app needed.
                  </>
                )}
              </p>
            </div>
          </div>
          <Button
            className="w-full"
            icon={isVideo ? Video : Phone}
            loading={starting}
            onClick={() => onStartPortalCall(mode)}
          >
            Start Live {isVideo ? 'Video' : 'Voice'} Call
          </Button>
        </div>

        {/* Option 2: Direct Telegram App Real Pick/Reject Ring */}
        <div className="rounded-2xl border border-line bg-subtle/40 p-4 space-y-3">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#3390EC]/15 text-[#3390EC]">
              <PhoneCall className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">2. Direct Telegram App Call (Real Ring)</h3>
                <Badge tone="blue">Pick / Reject Ring</Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Opens this user directly in your <b className="text-ink">Telegram App</b> so you can place a native
                Telegram {isVideo ? 'video' : 'voice'} call with a real <b className="text-ink">Pick / Reject</b> ring
                on their phone. Uses your personal Telegram account.
              </p>
            </div>
          </div>

          {cleanUsername ? (
            <div className="flex flex-wrap gap-2">
              <a
                href={`tg://resolve?domain=${encodeURIComponent(cleanUsername)}`}
                onClick={onClose}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#3390EC] px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-[#2780D8]"
              >
                <Send className="size-4" />
                <span>Open in Telegram App (@{cleanUsername})</span>
              </a>
              <a
                href={`https://t.me/${encodeURIComponent(cleanUsername)}`}
                target="_blank"
                rel="noreferrer noopener"
                onClick={onClose}
                title="Open via browser if Telegram Desktop does not launch"
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-line bg-surface px-3 py-2 text-xs font-medium text-ink hover:bg-subtle"
              >
                <ExternalLink className="size-3.5" />
                <span>t.me link</span>
              </a>
            </div>
          ) : (
            <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              This user does not have a visible Telegram <b>@username</b>, so Telegram App cannot open their profile
              directly. Use <b>Option 1 (Live Call Inside Portal)</b> above instead.
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

export function LiveCallModal({
  call,
  onEnd,
}: {
  call: ActiveCallSession | null;
  onEnd: () => void;
}) {
  if (!call) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:p-6">
      <div className="h-[78vh] min-h-[480px] w-full max-w-3xl overflow-hidden rounded-2xl border border-white/10 shadow-2xl">
        <WebRtcCallView
          roomId={call.roomId}
          role="host"
          mode={call.mode}
          peerTitle={call.peerTitle}
          shareUrl={call.shareUrl}
          peerUsername={call.peerUsername}
          iceServers={call.iceServers}
          onEnded={onEnd}
        />
      </div>
    </div>
  );
}
