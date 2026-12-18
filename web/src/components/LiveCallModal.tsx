import { Copy, ExternalLink, Phone, PhoneOff, Send, Video } from 'lucide-react';
import { useToast } from './toast';
import { Button } from './ui';

export interface ActiveCallSession {
  mode: 'audio' | 'video';
  room: string;
  shareUrl: string;
  embedUrl: string;
  peerTitle: string;
  peerUsername?: string | null;
}

export function buildLiveCallSession(
  mode: 'audio' | 'video',
  peerTitle: string,
  peerUsername?: string | null,
): { session: ActiveCallSession; inviteText: string } {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const room = `tg-live-${rand}`;
  const shareUrl = `https://meet.ffmuc.net/${room}`;
  const hash =
    mode === 'audio'
      ? '#config.prejoinPageEnabled=false&config.startWithVideoMuted=true&config.startAudioOnly=true'
      : '#config.prejoinPageEnabled=false&config.startWithVideoMuted=false';
  const embedUrl = `${shareUrl}${hash}`;
  const inviteText =
    mode === 'audio'
      ? `📞 Live Voice Call\nTap here to join the voice call now:\n${shareUrl}`
      : `📹 Live Video Call\nTap here to join the live video call now:\n${shareUrl}`;

  return {
    session: { mode, room, shareUrl, embedUrl, peerTitle, peerUsername },
    inviteText,
  };
}

export function LiveCallModal({
  call,
  onEnd,
}: {
  call: ActiveCallSession | null;
  onEnd: () => void;
}) {
  const toast = useToast();
  if (!call) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:p-6">
      <div className="flex w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#14171F] text-white shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#1B1F2A] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-emerald-500/20 text-emerald-400">
              {call.mode === 'video' ? <Video className="size-4.5" /> : <Phone className="size-4.5" />}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="inline-block size-2 animate-pulse rounded-full bg-emerald-400" />
                <h2 className="truncate text-sm font-semibold">
                  {call.mode === 'video' ? 'Live Video Call' : 'Live Voice Call'} · {call.peerTitle}
                </h2>
              </div>
              <p className="truncate text-[11px] text-slate-400">
                Call invite sent to Telegram — waiting for {call.peerTitle} to join
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(call.shareUrl).catch(() => {});
                toast.success('Call link copied');
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-white/18"
            >
              <Copy className="size-3.5" />
              <span className="hidden sm:inline">Copy link</span>
            </button>

            <a
              href={call.embedUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-white/18"
            >
              <ExternalLink className="size-3.5" />
              <span className="hidden sm:inline">New tab</span>
            </a>

            {call.peerUsername && (
              <a
                href={`https://t.me/${call.peerUsername}`}
                target="_blank"
                rel="noreferrer noopener"
                title="Open in Telegram app"
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#3390EC]/25 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-[#3390EC]/35"
              >
                <Send className="size-3.5" />
                <span className="hidden md:inline">Telegram App</span>
              </a>
            )}

            <Button variant="danger" size="sm" icon={PhoneOff} onClick={onEnd}>
              End call
            </Button>
          </div>
        </div>

        <div className="relative h-[68vh] min-h-[420px] w-full bg-black">
          <iframe
            src={call.embedUrl}
            title={call.mode === 'video' ? 'Live Video Call' : 'Live Voice Call'}
            allow="camera; microphone; fullscreen; display-capture; autoplay; clipboard-write"
            className="size-full border-0"
          />
        </div>
      </div>
    </div>
  );
}
