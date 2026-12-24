// ISOLATED-world receiver for responses forwarded by the MAIN-world interceptor.

import type { InterceptedResponse, ObservedMutation, ReceiverReady } from "@/shared/messages";
import {
  isInterceptedResponse,
  isObservedMutation,
  RECEIVER_READY_MESSAGE_TYPE,
} from "@/shared/messages";

// Development-only diagnostic logging; stripped from production builds.
const DEBUG = import.meta.env.DEV;

/** Subscribes to forwarded GraphQL responses. Returns an unsubscribe function. */
export function listenInterceptedResponses(
  handler: (response: InterceptedResponse) => void,
): () => void {
  const onMessage = (event: MessageEvent<unknown>) => {
    if (event.source !== window || !isInterceptedResponse(event.data)) {
      return;
    }
    if (DEBUG) {
      console.info(`[XAP] received ${event.data.operation} status=${event.data.status}`);
    }
    try {
      handler(event.data);
    } catch (error) {
      console.warn("x-auto-playlist: failed to handle intercepted response", error);
    }
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

/**
 * Subscribes to post-action mutation URLs observed by the MAIN-world interceptor (F-4C: used to
 * learn query ids). Returns an unsubscribe function.
 */
export function listenObservedMutations(handler: (mutation: ObservedMutation) => void): () => void {
  const onMessage = (event: MessageEvent<unknown>) => {
    if (event.source !== window || !isObservedMutation(event.data)) {
      return;
    }
    try {
      handler(event.data);
    } catch (error) {
      console.warn("x-auto-playlist: failed to handle observed mutation", error);
    }
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

/**
 * Tells the MAIN-world interceptor that both listeners above are in place, so it hands over the
 * messages it has kept since the page started. Call it once, after subscribing.
 */
export function announceReceiverReady(): void {
  const message: ReceiverReady = { type: RECEIVER_READY_MESSAGE_TYPE };
  window.postMessage(message, location.origin);
}
