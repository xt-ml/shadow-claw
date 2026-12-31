# Local & Public-IP-Free P2P Deployment Guide

Connect ShadowClaw browser clients, mobile devices, and headless CLI local nodes worldwide **without** port forwarding, a static public IP, or mandatory centralized infrastructure.

PeerJS remains ShadowClaw's primary P2P transport. The recipes below layer progressively from zero-server GitHub Pages pairing to resilient local swarms.

## 1. Zero-Backend GitHub Pages (Multi-Rendezvous Race)

1. Open **Settings → PeerJS** on both devices.
2. Enable **Multi-Rendezvous Fallback (Opt-In)** and either click **Load Community Defaults** (or leave both lists blank to use built-in defaults automatically) or enter your own `wss://` WebTorrent trackers and/or Nostr relays.
3. Share your compact `?join=` link or QR code (`Copy Compact ?join= Link`). When sharing from a local/LAN host, ShadowClaw automatically prefers your configured public `branding.siteUrl` (e.g. GitHub Pages), embeds active `wt`/`nostr` endpoints and living swarm `peers`, and omits unreachable private/LAN signaling servers.
4. Recipients opening a `?join=` link with `wt`/`nostr` endpoints are prompted for explicit consent before enabling Multi-Rendezvous Fallback.
5. **Roaming after leaving your local network:** If a custom/local PeerJS server becomes unreachable across two consecutive reconnect failures, `PeerJsChannel` gracefully degrades in-memory to public PeerJS (`0.peerjs.com`) with the same Peer ID and re-dials known swarm peers. Re-sharing your QR code or `?join=` link on the new network keeps the swarm running without needing access to the local LAN.
6. **Optional passwords for 1-on-1 chats & rooms + identity binding:** Both 1-on-1 `?join=` invites (**Connection Password (optional)**) and multi-party rooms (**Room Password (optional)**) auto-generate a 256-bit PQ-safe key (`k`) for one-click pairing. Entering an optional password layers PBKDF2-SHA-256 (600k iterations) protection (`pw: true` in `?join=` — share the password out-of-band) and wraps traffic in layer-2 `AES-256-GCM` envelopes (`peer/encrypted` / `room/encrypted`). PeerJS and WebTorrent/Nostr signaling enforce cryptographic identity-fingerprint binding and reject mismatched keys or missing password proofs automatically.

All rendezvous traffic uses opaque 20-byte `SHA-256` topics (`deriveRendezvousInfoHash`) and end-to-end AES-256-GCM encrypted SDP envelopes (`psk-256` 256-bit secret `k`), so third-party trackers and relays never see plaintext SDPs, peer identities, or room names.

## 2. Built-In Local PeerServer + LAN mDNS

For reliable local Wi-Fi / LAN discovery across laptops, phones, and CLI agents:

```bash
npx shadow-claw server --peerjs --mdns
```

- `--peerjs` hosts a local PeerJS signaling endpoint.
- `--mdns` lazily loads `src/server/mdns-discovery.ts` and advertises `_shadowclaw._tcp.local` over UDP multicast.
- Point devices on your LAN at your local server in **Settings → PeerJS → Custom Signaling Server** (or share a `?join=` link; recipients must explicitly confirm before switching servers).

## 3. Outbound-Only Nostr Relay Mailbox (CGNAT Local Nodes)

When your ISP places you behind CGNAT with no inbound ports:

- Configure `wss://` Nostr relays in **Settings → PeerJS → Multi-Rendezvous Fallback**.
- Both browser clients and headless CLI agents only open outbound `wss://` WebSockets.
- Signaling envelopes are signed (`peer-identity.ts`) and encrypted via `peer-kex.ts` (`psk-256` or hybrid PQ `mlkem768-x25519` / `ecdh-p384` fallback).

## 4. Private Mesh Overlay (Tailscale / Headscale / WireGuard)

If all participating nodes are yours:

- Install Tailscale, Headscale, or WireGuard on your local server and devices.
- Bind `shadow-claw server --host <overlay-ip> --peerjs`.
- Traffic flows directly inside the encrypted overlay without exposing anything to the public internet.

## 5. Cloudflare Tunnel (`cloudflared`)

To expose a local server's PeerJS/HTTPS endpoint cleanly over TLS without opening router ports:

```bash
cloudflared tunnel --url http://localhost:8888
```

Use the generated `https://*.trycloudflare.com` (or named tunnel) host in **Settings → PeerJS → Custom Signaling Server** with **Use TLS** enabled.

## 6. Direct IPv6

When both endpoints have global IPv6 addresses, WebRTC ICE gathers IPv6 host candidates automatically. Ensure your router allows established outbound UDP flows and run `npx shadow-claw doctor` to verify reachability.

## 7. Strict NATs & TURN Relay Providers

Public STUN servers handle most Wi-Fi and consumer NATs automatically. ShadowClaw merges three free public STUN defaults into every PeerJS connection (`stun:stun.l.google.com:19302`, `stun:stun1.l.google.com:19302`, `stun:stun.cloudflare.com:3478`).

Unlike STUN, WebTorrent trackers, and Nostr relays (which only carry tiny handshake packets), **TURN servers relay every byte of media and data**. Because open unauthenticated TURN relays are quickly abused and shut down, ShadowClaw does not bundle public community TURN defaults.

For aggressive double symmetric NAT or strict corporate firewalls where **Peer-Assisted Mesh Relay** cannot reach a cone-NAT helper peer, configure a TURN provider in **Settings → PeerJS → Custom Signaling Server → Custom ICE / STUN / TURN Servers** (accepts newline/comma URLs or standard `RTCIceServer[]` JSON with `username` and `credential`):

- **Cloudflare Realtime / Calls TURN** — generous free tier (1 TB/month), global anycast, supports `turns:` over port `443` (passes most restrictive firewalls).
- **Metered.ca Open Relay** — free tier (~50 GB/month) with ready-to-paste `RTCIceServer[]` JSON output.
- **Self-hosted `coturn`** — lightweight open-source TURN server with time-limited credentials on a VPS or exposed node.

**Privacy & Sharing:**

- All WebRTC traffic through a TURN relay stays end-to-end encrypted via DTLS-SRTP (plus optional layer-2 `AES-256-GCM` room encryption and encoded media frame transforms). A TURN server sees peer IPs and timing, never decrypted chats, files, or media.
- Optionally enable **Include custom ICE / TURN servers in shared `?join=` links** (off by default; use short-lived or guest credentials) so joining peers automatically receive your TURN configuration behind an explicit consent dialog. Raw credentials are never displayed in the consent prompt.

## 8. Diagnostics & Optional Node-Only Backbone

Run the built-in diagnostic command to verify signaling, STUN/NAT, mDNS, and post-quantum crypto readiness:

```bash
npx shadow-claw doctor
```

For large local swarms, see the opt-in Node-only plugins `--dht` (`js-libp2p` Kademlia DHT + AutoNAT + DCUtR + Circuit Relay v2) and `--holepunch` (`hyperdht`/`hyperswarm` UDP hole-punching). Browser builds remain 100% PeerJS-first and never bundle Node-only plugins.
