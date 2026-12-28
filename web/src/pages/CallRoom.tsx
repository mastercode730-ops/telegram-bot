import { LoaderCircle, Phone, Video } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { WebRtcCallView } from '../components/LiveCallModal';
import { api } from '../lib/api';

interface RoomInfo {
  roomId: string;
  mode: 'audio' | 'video';
  hostName: string;
  peerTitle: string;
  ended: boolean;
  iceServers?: RTCIceServer[];
}

export default function CallRoom() {
  const { roomId } = useParams<{ roomId: string }>();
  const [info, setInfo] = useState<RoomInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    // Expand Telegram Mini App sheet to full screen if opened inside Telegram
    const tgWebApp = (window as unknown as { Telegram?: { WebApp?: { ready?: () => void; expand?: () => void } } })
      .Telegram?.WebApp;
    tgWebApp?.ready?.();
    tgWebApp?.expand?.();
  }, []);

  useEffect(() => {
    if (!roomId) return;
    api<RoomInfo>(`/calls/${encodeURIComponent(roomId)}`)
      .then((data) => setInfo(data))
      .catch((err: any) => setError(err?.message ?? 'Call link expired or invalid'));
  }, [roomId]);

  if (error) {
    return (
      <div className="grid min-h-dvh place-items-center bg-[#0F131C] p-6 text-center text-white">
        <div className="max-w-sm space-y-3 rounded-2xl border border-white/10 bg-[#181D29] p-6 shadow-2xl">
          <p className="text-lg font-semibold">Call Unavailable</p>
          <p className="text-sm text-slate-400">{error}</p>
        </div>
      </div>
    );
  }

  if (!info) {
    return (
      <div className="grid min-h-dvh place-items-center bg-[#0F131C] text-white">
        <LoaderCircle className="size-8 animate-spin text-blue-400" />
      </div>
    );
  }

  if (closed || info.ended) {
    return (
      <div className="grid min-h-dvh place-items-center bg-[#0F131C] p-6 text-center text-white">
        <div className="max-w-sm space-y-3 rounded-2xl border border-white/10 bg-[#181D29] p-6 shadow-2xl">
          <p className="text-lg font-semibold">Call Ended</p>
          <p className="text-sm text-slate-400">You can close this window and return to Telegram.</p>
        </div>
      </div>
    );
  }

  if (joined) {
    return (
      <div className="h-dvh w-screen overflow-hidden bg-[#0F131C]">
        <WebRtcCallView
          roomId={info.roomId}
          role="guest"
          mode={info.mode}
          peerTitle={info.hostName}
          iceServers={info.iceServers}
          onEnded={() => setClosed(true)}
        />
      </div>
    );
  }

  return (
    <div className="grid min-h-dvh place-items-center bg-linear-to-b from-[#131926] to-[#0A0D14] p-6 text-center text-white">
      <div className="w-full max-w-sm space-y-6 rounded-3xl border border-white/10 bg-[#181D29] p-8 shadow-2xl">
        <div className="mx-auto grid size-20 place-items-center rounded-full bg-linear-to-br from-[#37AEE2] to-[#6C61DF] text-white shadow-xl">
          {info.mode === 'video' ? <Video className="size-9" /> : <Phone className="size-9" />}
        </div>
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-wider text-emerald-400 uppercase">
            {info.mode === 'video' ? 'Incoming Live Video Call' : 'Incoming Voice Call'}
          </p>
          <h1 className="text-xl font-bold">{info.hostName}</h1>
          <p className="text-xs text-slate-400">Tap below to allow mic{info.mode === 'video' ? ' & camera' : ''} and join live</p>
        </div>
        <button
          type="button"
          onClick={() => setJoined(true)}
          className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-500 px-6 py-3.5 text-base font-semibold text-slate-950 shadow-lg shadow-emerald-500/30 transition-transform hover:scale-[1.02] hover:bg-emerald-400 active:scale-[0.98]"
        >
          {info.mode === 'video' ? <Video className="size-5" /> : <Phone className="size-5" />}
          <span>Join {info.mode === 'video' ? 'Video' : 'Voice'} Call</span>
        </button>
      </div>
    </div>
  );
}
