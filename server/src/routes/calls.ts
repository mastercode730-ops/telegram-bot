import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiError, type Deps } from './common.js';

interface CallRoom {
  id: string;
  mode: 'audio' | 'video';
  hostName: string;
  peerTitle: string;
  createdAt: number;
  ended: boolean;
  guestJoined: boolean;
  offer: unknown | null;
  answer: unknown | null;
  hostCandidates: unknown[];
  guestCandidates: unknown[];
}

const ROOM_TTL_MS = 2 * 60 * 60_000;
const MAX_CANDIDATES = 120;

export function callRoutes(app: FastifyInstance, { config }: Deps) {
  const rooms = new Map<string, CallRoom>();

  function sweepRooms() {
    const cutoff = Date.now() - ROOM_TTL_MS;
    for (const [id, r] of rooms.entries()) {
      if (r.createdAt < cutoff) rooms.delete(id);
    }
  }

  /** Authenticated portal user creates a private self-hosted WebRTC voice/video call room. */
  app.post('/calls', { config: { authenticated: true } }, async (req) => {
    sweepRooms();
    const { mode, peerTitle } = z
      .object({
        mode: z.enum(['audio', 'video']),
        peerTitle: z.string().trim().min(1).max(120).default('User'),
      })
      .parse(req.body);

    const roomId = randomBytes(12).toString('hex');
    const room: CallRoom = {
      id: roomId,
      mode,
      hostName: req.admin!.username,
      peerTitle,
      createdAt: Date.now(),
      ended: false,
      guestJoined: false,
      offer: null,
      answer: null,
      hostCandidates: [],
      guestCandidates: [],
    };
    rooms.set(roomId, room);

    const base = (config.PUBLIC_URL || '').replace(/\/+$/, '');
    const shareUrl = base ? `${base}/call/${roomId}` : `/call/${roomId}`;

    return {
      roomId,
      mode,
      hostName: room.hostName,
      peerTitle: room.peerTitle,
      shareUrl,
    };
  });

  /** Public (room-token-scoped): fetches call metadata for the guest join page. */
  app.get('/calls/:roomId', { config: { public: true } }, async (req) => {
    sweepRooms();
    const { roomId } = z.object({ roomId: z.string().regex(/^[a-f0-9]{16,48}$/) }).parse(req.params);
    const room = rooms.get(roomId);
    if (!room) throw new ApiError(404, 'This call link has expired or does not exist');
    return {
      roomId: room.id,
      mode: room.mode,
      hostName: room.hostName,
      peerTitle: room.peerTitle,
      ended: room.ended,
      guestJoined: room.guestJoined,
    };
  });

  /** Public (room-token-scoped): exchanges WebRTC SDP offer/answer & ICE candidates between host and guest. */
  app.post('/calls/:roomId/signal', { config: { public: true } }, async (req) => {
    const { roomId } = z.object({ roomId: z.string().regex(/^[a-f0-9]{16,48}$/) }).parse(req.params);
    const room = rooms.get(roomId);
    if (!room) throw new ApiError(404, 'Call not found or expired');

    const { role, type, payload } = z
      .object({
        role: z.enum(['host', 'guest']),
        type: z.enum(['join', 'offer', 'answer', 'ice', 'end']),
        payload: z.unknown().optional(),
      })
      .parse(req.body);

    if (type === 'end') {
      room.ended = true;
      return { ok: true, ended: true };
    }
    if (room.ended) return { ok: false, ended: true };

    if (type === 'join' && role === 'guest') {
      // Allow clean reconnect if guest refreshes their browser tab
      room.guestJoined = true;
      room.offer = null;
      room.answer = null;
      room.hostCandidates = [];
      room.guestCandidates = [];
    } else if (type === 'offer' && role === 'host') {
      room.offer = payload ?? null;
    } else if (type === 'answer' && role === 'guest') {
      room.answer = payload ?? null;
    } else if (type === 'ice' && payload) {
      const list = role === 'host' ? room.hostCandidates : room.guestCandidates;
      if (list.length < MAX_CANDIDATES) list.push(payload);
    }

    return { ok: true, ended: room.ended };
  });

  /** Public (room-token-scoped): polls for peer SDP & new ICE candidates. */
  app.get('/calls/:roomId/poll', { config: { public: true } }, async (req) => {
    const { roomId } = z.object({ roomId: z.string().regex(/^[a-f0-9]{16,48}$/) }).parse(req.params);
    const room = rooms.get(roomId);
    if (!room) throw new ApiError(404, 'Call not found or expired');

    const { role, since } = z
      .object({
        role: z.enum(['host', 'guest']),
        since: z.coerce.number().int().min(0).default(0),
      })
      .parse(req.query);

    const peerCandidates = role === 'host' ? room.guestCandidates : room.hostCandidates;
    const candidates = peerCandidates.slice(since);

    return {
      ended: room.ended,
      guestJoined: room.guestJoined,
      offer: role === 'guest' ? room.offer : null,
      answer: role === 'host' ? room.answer : null,
      candidates,
      nextIndex: peerCandidates.length,
    };
  });
}
