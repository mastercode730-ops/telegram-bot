import { randomInt } from 'node:crypto';
import bigInt from 'big-integer';
import { Api, type TelegramClient } from 'telegram';
import { Raw } from 'telegram/events/index.js';
import { ApiError } from '../routes/common.js';
import type { TelegramUserManager } from '../telegramUserClient.js';
import { CallKeyExchange } from './callKeyExchange.js';
import { SignalingChannel } from './signalingChannel.js';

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

export type NativeCallState = 'requesting' | 'waiting' | 'ringing' | 'active' | 'discarded';

interface NativeCallSession {
  callId: string;
  accessHash: bigInt.BigInteger;
  rawId: bigInt.BigInteger;
  adminId: number;
  peerId: string;
  isOutgoing: boolean;
  isVideo: boolean;
  state: NativeCallState;
  discardReason: string | null;
  emojis: string | null;
  connections: NativeCallConnection[];
  p2pAllowed: boolean;
  client: TelegramClient;
  keyExchange: CallKeyExchange;
  channel: SignalingChannel | null;
  incomingMessages: unknown[];
  bufferedSignalingPackets: Uint8Array[];
  createdAt: number;
  pendingSctpRequests: number;
}

const CALL_LIBRARY_VERSIONS = ['13.0.0'];
const MAX_PENDING_SCTP = 64;
const SESSION_TTL_MS = 2 * 60 * 60_000;

function buildProtocol() {
  return new Api.PhoneCallProtocol({
    udpP2p: true,
    udpReflector: true,
    minLayer: 65,
    maxLayer: 92,
    libraryVersions: CALL_LIBRARY_VERSIONS,
  });
}

function extractConnections(call: any): NativeCallConnection[] {
  const out: NativeCallConnection[] = [];
  const list: any[] = Array.isArray(call?.connections) ? call.connections : [];
  for (const c of list) {
    if (c?.className === 'PhoneConnectionWebrtc') {
      out.push({
        id: String(c.id ?? ''),
        ip: String(c.ip ?? ''),
        ipv6: String(c.ipv6 ?? ''),
        port: Number(c.port ?? 0),
        username: c.username ? String(c.username) : undefined,
        password: c.password ? String(c.password) : undefined,
        isStun: Boolean(c.stun),
        isTurn: Boolean(c.turn),
      });
    }
  }
  return out;
}

function parseDiscardReason(reason: any): string {
  const cls = reason?.className ?? '';
  if (cls === 'PhoneCallDiscardReasonBusy') return 'busy';
  if (cls === 'PhoneCallDiscardReasonMissed') return 'missed';
  if (cls === 'PhoneCallDiscardReasonDisconnect') return 'disconnect';
  return 'hangup';
}

function parseCustomParams(call: any): { shouldUseSctp: boolean } {
  try {
    const raw = call?.customParameters?.data;
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.use_tcp_signaling === 'boolean') {
        return { shouldUseSctp: !parsed.use_tcp_signaling };
      }
    }
  } catch {
    // Default to SCTP enabled for tgcalls 13.0.0
  }
  return { shouldUseSctp: true };
}

export function createNativeCallManager(tgUsers: TelegramUserManager) {
  const sessions = new Map<string, NativeCallSession>();
  const attachedClients = new WeakSet<TelegramClient>();

  function sweepOld() {
    const cutoff = Date.now() - SESSION_TTL_MS;
    for (const [id, s] of sessions.entries()) {
      if (s.createdAt < cutoff) {
        s.channel?.destroy();
        s.keyExchange.destroy();
        sessions.delete(id);
      }
    }
  }

  function activateSession(session: NativeCallSession, phoneCall: any) {
    if (session.channel) return;
    const key = session.keyExchange.getVerifiedKey();
    if (!key) return;

    session.connections = extractConnections(phoneCall);
    session.p2pAllowed = Boolean(phoneCall?.p2pAllowed);
    const { shouldUseSctp } = parseCustomParams(phoneCall);

    session.channel = new SignalingChannel({
      key,
      isOutgoing: session.isOutgoing,
      shouldUseSctp,
      setTimer: (cb, ms) => {
        const t = setTimeout(cb, ms);
        return () => clearTimeout(t);
      },
      onPacket: (packet) => {
        if (session.state === 'discarded') return;
        if (shouldUseSctp && session.pendingSctpRequests >= MAX_PENDING_SCTP) return;
        session.pendingSctpRequests++;
        session.client
          .invoke(
            new Api.phone.SendSignalingData({
              peer: new Api.InputPhoneCall({
                id: session.rawId,
                accessHash: session.accessHash,
              }),
              data: Buffer.from(packet),
            }),
          )
          .catch(() => {})
          .finally(() => {
            session.pendingSctpRequests = Math.max(0, session.pendingSctpRequests - 1);
          });
      },
    });

    session.state = 'active';

    // Flush any signaling packets that arrived slightly before activation
    const buffered = session.bufferedSignalingPackets.splice(0);
    for (const pkt of buffered) {
      const decoded = session.channel.receive(pkt);
      for (const m of decoded) session.incomingMessages.push(m);
    }
  }

  async function handlePhoneCallUpdate(update: any) {
    const call = update?.phoneCall;
    if (!call || call.id == null) return;
    const callId = String(call.id);
    const session = sessions.get(callId);
    if (!session) return;

    if (call.accessHash != null) {
      session.accessHash = bigInt(String(call.accessHash));
    }

    const cls = call.className;
    if (cls === 'PhoneCallWaiting') {
      session.state = call.receiveDate ? 'ringing' : 'waiting';
      return;
    }

    if (cls === 'PhoneCallDiscarded') {
      session.state = 'discarded';
      session.discardReason = parseDiscardReason(call.reason);
      session.channel?.destroy();
      session.channel = null;
      session.keyExchange.destroy();
      return;
    }

    if (cls === 'PhoneCallAccepted' && session.isOutgoing && session.state !== 'active') {
      try {
        const gB = Uint8Array.from(call.gB);
        const { gA, keyFingerprint, emojis } = session.keyExchange.confirmCall({ peerValue: gB });
        session.emojis = emojis;

        const res: any = await session.client.invoke(
          new Api.phone.ConfirmCall({
            peer: new Api.InputPhoneCall({
              id: session.rawId,
              accessHash: session.accessHash,
            }),
            gA: Buffer.from(gA),
            keyFingerprint: bigInt(keyFingerprint),
            protocol: buildProtocol(),
          }),
        );

        const confirmedCall = res?.phoneCall;
        if (confirmedCall?.className === 'PhoneCall') {
          session.keyExchange.verifyKeyFingerprint(String(confirmedCall.keyFingerprint));
          if (confirmedCall.video !== undefined) session.isVideo = Boolean(confirmedCall.video);
          activateSession(session, confirmedCall);
        }
      } catch (err) {
        console.error('[NativeTgCall] ConfirmCall failed:', err);
        session.state = 'discarded';
        session.discardReason = 'disconnect';
        session.channel?.destroy();
        session.keyExchange.destroy();
      }
      return;
    }

    if (cls === 'PhoneCall' && session.state !== 'active') {
      try {
        if (session.isOutgoing) {
          session.keyExchange.verifyKeyFingerprint(String(call.keyFingerprint));
        }
        if (call.video !== undefined) session.isVideo = Boolean(call.video);
        activateSession(session, call);
      } catch (err) {
        console.error('[NativeTgCall] Activate PhoneCall failed:', err);
        session.state = 'discarded';
        session.discardReason = 'disconnect';
      }
    }
  }

  function handleSignalingUpdate(update: any) {
    const callId = String(update?.phoneCallId ?? '');
    const session = sessions.get(callId);
    if (!session || session.state === 'discarded') return;
    const rawData: Buffer | Uint8Array | undefined = update?.data;
    if (!rawData || !rawData.length) return;
    const bytes = Uint8Array.from(rawData);
    if (!session.channel) {
      if (session.bufferedSignalingPackets.length < 32) {
        session.bufferedSignalingPackets.push(bytes);
      }
      return;
    }
    const decoded = session.channel.receive(bytes);
    for (const m of decoded) {
      session.incomingMessages.push(m);
    }
  }

  function ensureListener(client: TelegramClient) {
    if (attachedClients.has(client)) return;
    attachedClients.add(client);
    client.addEventHandler((update: any) => {
      if (!update) return;
      if (update.className === 'UpdatePhoneCall') {
        void handlePhoneCallUpdate(update);
      } else if (update.className === 'UpdatePhoneCallSignalingData') {
        handleSignalingUpdate(update);
      }
    }, new Raw({}));
  }

  return {
    async startCall(adminId: number, peerId: string, video: boolean) {
      sweepOld();
      const { client, entity } = await tgUsers.getClientForCall(adminId, peerId);
      if (!entity) throw new ApiError(404, 'Contact not found in Telegram');
      ensureListener(client);

      const inputUser = await client.getInputEntity(entity);
      const dhConfig: any = await client.invoke(
        new Api.messages.GetDhConfig({ version: 0, randomLength: 256 }),
      );
      if (!dhConfig?.p || dhConfig.g == null) {
        throw new ApiError(502, 'Could not fetch Telegram call encryption parameters');
      }

      const keyExchange = new CallKeyExchange(true);
      const gAHash = keyExchange.requestCall({
        p: Uint8Array.from(dhConfig.p),
        g: Number(dhConfig.g),
        random: Uint8Array.from(dhConfig.random ?? []),
      });

      let res: any;
      try {
        res = await client.invoke(
          new Api.phone.RequestCall({
            userId: inputUser,
            randomId: randomInt(1, 0x7fffffff),
            gAHash: Buffer.from(gAHash),
            protocol: buildProtocol(),
            video: Boolean(video),
          }),
        );
      } catch (err: any) {
        keyExchange.destroy();
        const msg = String(err?.errorMessage ?? err?.message ?? 'Call failed');
        if (msg.includes('USER_PRIVACY_RESTRICTED')) {
          throw new ApiError(403, 'This contact has restricted incoming Telegram calls in their privacy settings');
        }
        if (msg.includes('PARTICIPANT_VERSION_OUTDATED')) {
          throw new ApiError(400, 'Contact’s Telegram app needs to be updated to receive this call');
        }
        throw new ApiError(400, `Telegram call failed: ${msg}`);
      }

      const phoneCall = res?.phoneCall;
      if (!phoneCall || phoneCall.id == null) {
        keyExchange.destroy();
        throw new ApiError(502, 'Telegram did not return a valid call session');
      }

      const callId = String(phoneCall.id);
      const rawId = bigInt(callId);
      const accessHash = bigInt(String(phoneCall.accessHash ?? 0));

      const session: NativeCallSession = {
        callId,
        rawId,
        accessHash,
        adminId,
        peerId,
        isOutgoing: true,
        isVideo: Boolean(video),
        state: phoneCall.receiveDate ? 'ringing' : 'waiting',
        discardReason: null,
        emojis: null,
        connections: [],
        p2pAllowed: true,
        client,
        keyExchange,
        channel: null,
        incomingMessages: [],
        bufferedSignalingPackets: [],
        createdAt: Date.now(),
        pendingSctpRequests: 0,
      };
      sessions.set(callId, session);

      return {
        callId,
        state: session.state,
        isVideo: session.isVideo,
        isOutgoing: true,
      };
    },

    pollCall(adminId: number, callId: string, since = 0) {
      const session = sessions.get(callId);
      if (!session || session.adminId !== adminId) {
        throw new ApiError(404, 'Call session not found');
      }
      const messages = session.incomingMessages.slice(since);
      return {
        callId: session.callId,
        state: session.state,
        discardReason: session.discardReason,
        isVideo: session.isVideo,
        isOutgoing: session.isOutgoing,
        emojis: session.emojis,
        connections: session.connections,
        p2pAllowed: session.p2pAllowed,
        messages,
        nextIndex: session.incomingMessages.length,
      };
    },

    sendSignal(adminId: number, callId: string, message: unknown) {
      const session = sessions.get(callId);
      if (!session || session.adminId !== adminId) {
        throw new ApiError(404, 'Call session not found');
      }
      if (session.state === 'discarded' || !session.channel) {
        return { ok: false, state: session.state };
      }
      session.channel.send(message);
      return { ok: true };
    },

    async discardCall(adminId: number, callId: string, duration = 0) {
      const session = sessions.get(callId);
      if (!session || session.adminId !== adminId) {
        return { ok: true };
      }
      if (session.state !== 'discarded') {
        session.state = 'discarded';
        session.discardReason = 'hangup';
        session.channel?.destroy();
        session.channel = null;
        session.keyExchange.destroy();
        try {
          await session.client.invoke(
            new Api.phone.DiscardCall({
              peer: new Api.InputPhoneCall({
                id: session.rawId,
                accessHash: session.accessHash,
              }),
              duration: Math.max(0, Math.floor(duration)),
              reason: new Api.PhoneCallDiscardReasonHangup(),
              connectionId: bigInt(0),
              video: session.isVideo,
            }),
          );
        } catch {
          // Call may already be ended on Telegram's side
        }
      }
      return { ok: true };
    },
  };
}

export type NativeCallManager = ReturnType<typeof createNativeCallManager>;
