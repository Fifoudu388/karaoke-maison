import mqtt, { type MqttClient } from 'mqtt';
import type { Command, KaraokeState } from './types';
import { uid } from './util';

export type ConnStatus = { connected: number; total: number; brokers: string[] };

type Handlers = {
  onState?: (s: KaraokeState) => void;
  onCmd?: (c: Command) => void;
  onPresence?: (online: boolean) => void;
  onStatus?: (st: ConnStatus) => void;
};

export function roomTopic(room: string, suffix: string): string {
  return `karaoke-maison/v1/${room.toUpperCase()}/${suffix}`;
}

/**
 * Liaison temps réel entre la TV et les téléphones via des brokers MQTT publics (WebSocket).
 * Chaque appareil se connecte à tous les brokers qui répondent : un seul suffit pour que tout le monde se parle.
 */
export class RoomLink {
  private clients: Map<string, MqttClient> = new Map();
  private connected = new Set<string>();
  private lastKey = '';
  private lastUpdatedAt = 0;
  private tvPresence = new Map<string, boolean>();
  private pendingState: KaraokeState | null = null;
  private stopped = false;
  private started = false;
  private cmdSeen = new Set<string>();
  readonly room: string;
  readonly role: 'tv' | 'remote';
  readonly deviceName: string;
  readonly brokers: string[];
  private handlers: Handlers;

  constructor(opts: { room: string; role: 'tv' | 'remote'; deviceName: string; brokers: string[]; handlers: Handlers }) {
    this.room = opts.room.toUpperCase();
    this.role = opts.role;
    this.deviceName = opts.deviceName;
    this.brokers = opts.brokers.length ? opts.brokers : [];
    this.handlers = opts.handlers;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    for (const url of this.brokers) this.connectOne(url);
  }

  stop(): void {
    this.stopped = true;
    for (const c of this.clients.values()) {
      try {
        c.end(true);
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    this.connected.clear();
  }

  private emitStatus(): void {
    this.handlers.onStatus?.({ connected: this.connected.size, total: this.brokers.length, brokers: [...this.connected] });
  }

  private connectOne(url: string): void {
    let client: MqttClient;
    const presenceTopic = roomTopic(this.room, 'presence/tv');
    try {
      client = mqtt.connect(url, {
        clientId: `km-${this.role}-${Math.random().toString(16).slice(2, 10)}`,
        clean: true,
        reconnectPeriod: 3000,
        connectTimeout: 8000,
        keepalive: 30,
        protocolVersion: 4,
        ...(this.role === 'tv'
          ? { will: { topic: presenceTopic, payload: 'offline', retain: true, qos: 0 } }
          : {}),
      });
    } catch {
      return;
    }
    this.clients.set(url, client);

    client.on('connect', () => {
      if (this.stopped) return;
      this.connected.add(url);
      this.emitStatus();
      const subs = this.role === 'tv' ? ['cmd'] : ['state', 'presence/tv'];
      client.subscribe(
        subs.map((s) => roomTopic(this.room, s)),
        { qos: 0 },
      );
      if (this.role === 'tv') {
        client.publish(presenceTopic, 'online', { retain: true, qos: 0 });
        if (this.pendingState) {
          client.publish(roomTopic(this.room, 'state'), JSON.stringify(this.pendingState), { retain: true, qos: 0 });
        }
      }
    });
    const drop = () => {
      if (this.connected.delete(url)) this.emitStatus();
    };
    client.on('reconnect', drop);
    client.on('close', drop);
    client.on('offline', drop);
    client.on('error', () => {
      /* mqtt.js retente tout seul */
    });
    client.on('message', (topic, payload) => {
      if (this.stopped) return;
      try {
        this.handleMessage(url, topic, payload.toString());
      } catch {
        /* message illisible : ignoré */
      }
    });
  }

  private handleMessage(url: string, topic: string, text: string): void {
    if (topic.endsWith('/state') && this.role === 'remote') {
      const s = JSON.parse(text) as KaraokeState;
      if (!s || s.v !== 1) return;
      // Déduplication entre serveurs : on ignore un message identique ou nettement plus ancien
      const key = `${s.rev}:${s.updatedAt}`;
      if (key === this.lastKey) return;
      if (this.lastKey && s.updatedAt < this.lastUpdatedAt - 3000) return;
      this.lastKey = key;
      this.lastUpdatedAt = s.updatedAt;
      this.handlers.onState?.(s);
      return;
    }
    if (topic.endsWith('/presence/tv') && this.role === 'remote') {
      this.tvPresence.set(url, text === 'online');
      this.handlers.onPresence?.([...this.tvPresence.values()].some(Boolean));
      return;
    }
    if (topic.endsWith('/cmd') && this.role === 'tv') {
      const c = JSON.parse(text) as Command;
      if (!c || !c.id || !c.type) return;
      if (this.cmdSeen.has(c.id)) return;
      this.cmdSeen.add(c.id);
      if (this.cmdSeen.size > 400) {
        const first = this.cmdSeen.values().next().value;
        if (first) this.cmdSeen.delete(first);
      }
      this.handlers.onCmd?.(c);
    }
  }

  send(type: string, payload?: unknown): string {
    const cmd: Command = { id: uid('c'), ts: Date.now(), from: this.deviceName, type, payload };
    const data = JSON.stringify(cmd);
    const topic = roomTopic(this.room, 'cmd');
    for (const c of this.clients.values()) {
      if (c.connected) c.publish(topic, data, { qos: 0 });
    }
    return cmd.id;
  }

  publishState(state: KaraokeState): void {
    if (this.role !== 'tv') return;
    this.pendingState = state;
    const data = JSON.stringify(state);
    const topic = roomTopic(this.room, 'state');
    for (const c of this.clients.values()) {
      if (c.connected) c.publish(topic, data, { retain: true, qos: 0 });
    }
  }

  /** Force la republication de l'état (après reconnexion). */
  republish(): void {
    if (this.role === 'tv' && this.pendingState) {
      const data = JSON.stringify(this.pendingState);
      const topic = roomTopic(this.room, 'state');
      for (const c of this.clients.values()) {
        if (c.connected) c.publish(topic, data, { retain: true, qos: 0 });
      }
    }
  }
}
