import { Mic, MicOff, Phone, PhoneOff, ShieldCheck, Video, VideoOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { P2pCall, type P2pCallState } from '../lib/tgCalls/p2p/p2pCall';
import { useToast } from './toast';
import { cx } from './ui';

export interface NativeCallConnection {
  id: string;
  ip: string;
  ipv6: string;
  port: number;
  username?: string;
  password?: string;
  isStun?: boolean;
  isTurn?: boolean;
}

export interface NativeTelegramCallSession {
  callId: string;
  adminId: number;
  peerTitle: string;
  isVideo: boolean;
}

function buildIceServersFromTelegram(connections: NativeCallConnection[]): RTCIceServer[] {
  const servers: RTCIceServer[] = [];
  for (const c of connections) {
    const hosts = [c.ip, c.ipv6 ? `[${c.ipv6}]` : ''].filter(Boolean);
    for (const host of hosts) {
      if (c.isStun) {
        servers.push({ urls: `stun:${host}:${c.port}` });
      }
      if (c.isTurn && c.username && c.password) {
        servers.push({
          urls: [`turn:${host}:${c.port}?transport=udp`, `turn:${host}:${c.port}?transport=tcp`],
          username: c.username,
          credential: c.password,
        });
      }
    }
  }
  if (!servers.length) {
    servers.push(
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    );
  }
  return servers;
}

function formatTimer(secs: number) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Plays a soft Telegram-style outgoing ringback tone while ringing. */
function startRingbackTone(): () => void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return () => {};
    const ctx = new AudioCtx();
    let stopped = false;

    const pulse = () => {
      if (stopped) return;
      const now = ctx.currentTime;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      osc1.frequency.value = 425;
      osc2.frequency.value = 450;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.06, now + 0.05);
      gain.gain.setValueAtTime(0.06, now + 0.95);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 1.1);
      osc2.stop(now + 1.1);
    };

    pulse();
    const timer = window.setInterval(pulse, 3200);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      void ctx.close().catch(() => {});
    };
  } catch {
    return () => {};
  }
}

export function NativeTelegramCallModal({
  call,
  onEnd,
}: {
  call: NativeTelegramCallSession | null;
  onEnd: () => void;
}) {
  const toast = useToast();
  const [phase, setPhase] = useState<'calling' | 'ringing' | 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'error'>('calling');
  const [detail, setDetail] = useState<string>('');
  const [emojis, setEmojis] = useState<string | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(Boolean(call?.isVideo));
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);

  const p2pRef = useRef<P2pCall | null>(null);
  const pollRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const discardedRef = useRef(false);

  useEffect(() => {
    elapsedRef.current = elapsed;
  }, [elapsed]);

  // Play subtle outgoing ringback tone while waiting/ringing
  useEffect(() => {
    if (!call || (phase !== 'calling' && phase !== 'ringing')) return;
    return startRingbackTone();
  }, [call, phase]);

  // Connected timer
  useEffect(() => {
    if (phase !== 'connected') return;
    const t = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [phase]);

  const cleanup = useCallback(
    (notifyServer: boolean) => {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
      if (p2pRef.current) {
        p2pRef.current.destroy();
        p2pRef.current = null;
      }
      if (notifyServer && call && !discardedRef.current) {
        discardedRef.current = true;
        void api(`/telegram-client/calls/${encodeURIComponent(call.callId)}/discard`, {
          method: 'POST',
          body: { adminId: call.adminId, duration: elapsedRef.current },
        }).catch(() => {});
      }
    },
    [call],
  );

  useEffect(() => {
    if (!call) return;
    let cancelled = false;
    discardedRef.current = false;
    setPhase('calling');
    setDetail('');
    setEmojis(null);
    setMicOn(true);
    setCamOn(call.isVideo);
    setHasRemoteVideo(false);
    setElapsed(0);

    let cursor = 0;
    let p2pStarted = false;

    const attachStreams = (p2p: P2pCall) => {
      const streams = p2p.getStreams();
      if (streams.remoteAudio && remoteAudioRef.current) {
        if (remoteAudioRef.current.srcObject !== streams.remoteAudio) {
          remoteAudioRef.current.srcObject = streams.remoteAudio;
          void remoteAudioRef.current.play().catch(() => {});
        }
      }
      if (streams.remoteVideo && remoteVideoRef.current) {
        if (remoteVideoRef.current.srcObject !== streams.remoteVideo) {
          remoteVideoRef.current.srcObject = streams.remoteVideo;
          void remoteVideoRef.current.play().catch(() => {});
        }
        setHasRemoteVideo(true);
      } else {
        setHasRemoteVideo(false);
      }
      if (streams.ownVideo && localVideoRef.current) {
        if (localVideoRef.current.srcObject !== streams.ownVideo) {
          localVideoRef.current.srcObject = streams.ownVideo;
          void localVideoRef.current.play().catch(() => {});
        }
      }
    };

    const startP2p = async (connections: NativeCallConnection[], p2pAllowed: boolean, isVideo: boolean) => {
      if (p2pStarted || cancelled) return;
      p2pStarted = true;
      setPhase('connecting');

      const p2p = new P2pCall({
        isOutgoing: true,
        isVideo,
        iceServers: buildIceServersFromTelegram(connections),
        iceTransportPolicy: p2pAllowed ? 'all' : 'relay',
        setTimer: (cb, ms) => {
          const id = window.setTimeout(cb, ms);
          return () => window.clearTimeout(id);
        },
        onMessage: (message) => {
          if (cancelled || discardedRef.current) return;
          void api(`/telegram-client/calls/${encodeURIComponent(call.callId)}/signal`, {
            method: 'POST',
            body: { adminId: call.adminId, message },
          }).catch(() => {});
        },
        onStateChange: (st: P2pCallState) => {
          if (cancelled) return;
          if (st.connection === 'connected') setPhase('connected');
          else if (st.connection === 'reconnecting') setPhase('reconnecting');
          else if (st.connection === 'failed') {
            setDetail('Connection lost. Please try calling again.');
            setPhase('error');
          } else {
            setPhase('connecting');
          }
          setMicOn(!st.local.isMuted);
          setCamOn(st.local.videoSource !== 'none');
          attachStreams(p2p);
        },
      });
      p2pRef.current = p2p;

      try {
        await p2p.start();
        if (!cancelled) attachStreams(p2p);
      } catch (err: any) {
        if (!cancelled) {
          setDetail(err?.message ?? 'Microphone/camera permission denied');
          setPhase('error');
        }
      }
    };

    const pollOnce = async () => {
      if (cancelled || discardedRef.current) return;
      try {
        const res = await api<{
          state: 'requesting' | 'waiting' | 'ringing' | 'active' | 'discarded';
          discardReason: string | null;
          isVideo: boolean;
          emojis: string | null;
          connections: NativeCallConnection[];
          p2pAllowed: boolean;
          messages: unknown[];
          nextIndex: number;
        }>(`/telegram-client/calls/${encodeURIComponent(call.callId)}/poll?adminId=${call.adminId}&since=${cursor}`, {
          background: true,
        });

        if (cancelled || discardedRef.current) return;

        if (res.emojis) setEmojis(res.emojis);

        if (res.state === 'discarded') {
          discardedRef.current = true;
          const reasonLabel =
            res.discardReason === 'busy'
              ? `${call.peerTitle} declined the call`
              : res.discardReason === 'missed'
                ? 'No answer'
                : 'Call ended';
          setDetail(reasonLabel);
          setPhase('ended');
          cleanup(false);
          return;
        }

        if (res.state === 'ringing' && !p2pStarted) {
          setPhase('ringing');
        } else if (res.state === 'waiting' && !p2pStarted) {
          setPhase('calling');
        } else if (res.state === 'active') {
          if (!p2pStarted) {
            await startP2p(res.connections, res.p2pAllowed, res.isVideo);
          }
          if (res.messages?.length) {
            cursor = res.nextIndex;
            for (const msg of res.messages) {
              p2pRef.current?.receiveMessage(msg);
            }
          }
        }
      } catch {
        // Retry on next poll tick
      }
    };

    void pollOnce();
    pollRef.current = window.setInterval(() => void pollOnce(), 350);

    return () => {
      cancelled = true;
      cleanup(true);
    };
  }, [call, cleanup]);

  if (!call) return null;

  const toggleMic = () => {
    const p2p = p2pRef.current;
    if (!p2p) return;
    const nextMuted = micOn;
    p2p.setMuted(nextMuted);
    setMicOn(!nextMuted);
  };

  const toggleCam = async () => {
    const p2p = p2pRef.current;
    if (!p2p) return;
    try {
      await p2p.setVideoSource(camOn ? 'none' : 'camera');
      setCamOn(!camOn);
    } catch {
      toast.error('Camera is unavailable or permission was denied');
    }
  };

  const hangUp = () => {
    cleanup(true);
    onEnd();
  };

  const statusText =
    phase === 'calling'
      ? 'Calling on Telegram…'
      : phase === 'ringing'
        ? 'Ringing…'
        : phase === 'connecting'
          ? 'Exchanging encryption keys…'
          : phase === 'reconnecting'
            ? 'Reconnecting…'
            : phase === 'connected'
              ? formatTimer(elapsed)
              : detail || (phase === 'ended' ? 'Call ended' : 'Call failed');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-2 backdrop-blur-sm sm:p-6">
      <div className="flex h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#11151E] text-white shadow-2xl sm:h-[80dvh] sm:min-h-[480px]">
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/10 bg-[#181D29] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className={cx(
                'grid size-9 shrink-0 place-items-center rounded-full',
                phase === 'connected' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-[#3390EC]/20 text-[#3390EC]',
              )}
            >
              {call.isVideo ? <Video className="size-4.5" /> : <Phone className="size-4.5" />}
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold">{call.peerTitle}</h2>
              <p className="truncate text-xs text-slate-400">{statusText}</p>
            </div>
          </div>

          {emojis && (
            <div
              title="End-to-end encryption verification emojis"
              className="flex items-center gap-1.5 rounded-xl bg-white/8 px-3 py-1.5 text-sm"
            >
              <ShieldCheck className="size-3.5 text-emerald-400" />
              <span className="tracking-widest">{emojis}</span>
            </div>
          )}
        </div>

        {/* Stage */}
        <div className="relative flex min-h-0 flex-1 items-center justify-center bg-linear-to-b from-[#162033] to-[#0B0E16]">
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className={cx('size-full object-cover', hasRemoteVideo && phase === 'connected' ? 'block' : 'hidden')}
          />

          {(!hasRemoteVideo || phase !== 'connected') && (
            <div className="flex max-w-sm flex-col items-center gap-4 px-6 text-center">
              <div className="relative">
                {(phase === 'calling' || phase === 'ringing' || phase === 'connecting') && (
                  <span className="absolute -inset-4 animate-ping rounded-full bg-[#3390EC]/25" />
                )}
                <div className="relative grid size-24 place-items-center rounded-full bg-linear-to-br from-[#37AEE2] to-[#6C61DF] text-2xl font-bold text-white shadow-2xl">
                  {(call.peerTitle.trim().slice(0, 2) || 'TG').toUpperCase()}
                </div>
              </div>
              <div>
                <p className="text-xl font-semibold">{call.peerTitle}</p>
                <p className="mt-1 text-sm text-slate-300">{statusText}</p>
                {phase === 'ringing' && (
                  <p className="mt-2 text-xs text-slate-400">Telegram is ringing on their device…</p>
                )}
              </div>
              {(phase === 'ended' || phase === 'error') && (
                <button
                  type="button"
                  onClick={onEnd}
                  className="mt-1 rounded-xl bg-white/12 px-5 py-2 text-sm font-medium hover:bg-white/20"
                >
                  Close
                </button>
              )}
            </div>
          )}

          {/* Local self-view PiP */}
          {camOn && (
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className="absolute right-4 bottom-4 h-36 w-28 rounded-2xl border-2 border-white/20 bg-black object-cover shadow-2xl sm:h-44 sm:w-32"
            />
          )}
        </div>

        {/* Bottom Controls */}
        <div className="flex items-center justify-center gap-5 border-t border-white/10 bg-[#181D29] px-4 py-4">
          <button
            type="button"
            disabled={!p2pRef.current}
            onClick={toggleMic}
            title={micOn ? 'Mute microphone' : 'Unmute microphone'}
            aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
            className={cx(
              'grid size-12 place-items-center rounded-full transition-colors disabled:opacity-40',
              micOn ? 'bg-white/12 text-white hover:bg-white/20' : 'bg-amber-500 text-slate-950 hover:bg-amber-400',
            )}
          >
            {micOn ? <Mic className="size-5" /> : <MicOff className="size-5" />}
          </button>

          <button
            type="button"
            disabled={!p2pRef.current}
            onClick={() => void toggleCam()}
            title={camOn ? 'Turn camera off' : 'Turn camera on'}
            aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}
            className={cx(
              'grid size-12 place-items-center rounded-full transition-colors disabled:opacity-40',
              camOn ? 'bg-white/12 text-white hover:bg-white/20' : 'bg-white/8 text-slate-400 hover:bg-white/15',
            )}
          >
            {camOn ? <Video className="size-5" /> : <VideoOff className="size-5" />}
          </button>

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
    </div>
  );
}
