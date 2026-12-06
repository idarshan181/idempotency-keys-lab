import { EventEmitter } from "node:events";

export type LabEventType =
  | "request_received"
  | "key_inserted"
  | "key_conflict"
  | "takeover"
  | "charge_created"
  | "response_stored"
  | "replayed"
  | "rejected"
  | "key_expired";

export type LabEvent = {
  type: LabEventType;
  requestId: string | null;
  key: string | null;
  at: string;
  detail: Record<string, unknown>;
};

export type EventSink = { emit(event: LabEvent): void };

// Fans events out to every open SSE stream.
export class EventBus implements EventSink {
  #emitter = new EventEmitter().setMaxListeners(0);
  emit(event: LabEvent) {
    this.#emitter.emit("event", event);
  }
  subscribe(listener: (event: LabEvent) => void): () => void {
    this.#emitter.on("event", listener);
    return () => this.#emitter.off("event", listener);
  }
}
