declare module "x11/lib/xserver" {
  import type { XServerLike } from "./shadow-claw-x11-window/utils/rootless-x11-presenter.js";

  export interface XServerConstructor {
    new (options?: { width?: number; height?: number }): XServerLike & {
      addClientStream(stream: unknown): unknown;
      compose?(): unknown;
    };
  }

  export const XServer: XServerConstructor;
  export function createStreamPair(): [any, any];
  const mod: {
    XServer: XServerConstructor;
    createStreamPair: typeof createStreamPair;
  };
  export default mod;
}

declare module "x11/browser/messageport-stream" {
  export class MessagePortStream {
    constructor(port: MessagePort);
    write(buf: Uint8Array): boolean;
    end(): void;
    destroy(): void;
  }
  const mod: {
    MessagePortStream: typeof MessagePortStream;
  };
  export default mod;
}

declare module "x11/browser/domkeys" {
  export function keyboardEventToKeysym(ev: KeyboardEvent): number;
  const mod: {
    keyboardEventToKeysym: typeof keyboardEventToKeysym;
  };
  export default mod;
}
