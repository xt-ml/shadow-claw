# Cryptography

> AES-256-GCM encryption for API keys and sensitive credentials using the Web Crypto API.

**Source:** `src/security/crypto.ts`

## Architecture

```mermaid
graph LR
  subgraph App ["Application"]
    Settings["Settings UI"]
    Orchestrator["Orchestrator"]
  end

  subgraph Crypto ["crypto.ts"]
    Encrypt["encryptValue(plaintext)"]
    Decrypt["decryptValue(encoded)"]
    GetKey["getOrCreateKey()"]
  end

  subgraph Storage ["Persistence"]
    AppDB["IndexedDB (shadowclaw)<br>Encrypted values"]
    KeyDB["IndexedDB (shadowclaw-keystore)<br>CryptoKey object"]
  end

  Settings -->|API key| Encrypt
  Encrypt --> AppDB
  AppDB --> Decrypt
  Decrypt --> Orchestrator
  Encrypt --> GetKey
  Decrypt --> GetKey
  GetKey --> KeyDB
```

## API

| Function       | Signature                               | Purpose                                   |
| -------------- | --------------------------------------- | ----------------------------------------- |
| `encryptValue` | `(plaintext: string) → Promise<string>` | Encrypt a value, return base64 string     |
| `decryptValue` | `(encoded: string) → Promise<string>`   | Decrypt a base64 string, return plaintext |

## How It Works

### Key management

1. On first use, `getOrCreateKey()` generates an AES-256-GCM key via Web Crypto API
2. The key is stored as a **non-extractable** `CryptoKey` object in a dedicated IndexedDB database: `shadowclaw-keystore`
3. IndexedDB can store `CryptoKey` objects natively via structured clone
4. The key material can **never be read** by JavaScript — only used for encrypt/decrypt operations

### Encryption

```text
plaintext
    ↓
Generate 12-byte random IV (crypto.getRandomValues)
    ↓
AES-256-GCM encrypt (Web Crypto API)
    ↓
Prepend IV to ciphertext: [IV (12 bytes) | ciphertext]
    ↓
Base64 encode → stored in IndexedDB
```

### Decryption

```text
base64 string from IndexedDB
    ↓
Base64 decode → Uint8Array
    ↓
Split: first 12 bytes = IV, rest = ciphertext
    ↓
AES-256-GCM decrypt (Web Crypto API)
    ↓
Decode UTF-8 → plaintext
```

## Security Properties

| Property            | Detail                                                 |
| ------------------- | ------------------------------------------------------ |
| Algorithm           | AES-GCM (authenticated encryption)                     |
| Key size            | 256 bits                                               |
| IV size             | 12 bytes (96 bits), random per encryption              |
| Key extractability  | `false` — can't be exported to raw bytes               |
| Key storage         | Separate IndexedDB database (`shadowclaw-keystore`)    |
| Tampering detection | GCM authentication tag detects ciphertext modification |

## What Gets Encrypted

| Config Key              | Content                                                  |
| ----------------------- | -------------------------------------------------------- |
| `CONFIG_KEYS.API_KEY`   | LLM provider API key                                     |
| `CONFIG_KEYS.GIT_TOKEN` | Git personal access token                                |
| Provider-specific keys  | Per-provider API keys via `getProviderApiKeyConfigKey()` |

## Design Decisions

- **Separate database** — The crypto key lives in `shadowclaw-keystore`, isolated from the main `shadowclaw` database. Defense-in-depth.
- **Non-extractable key** — Even if an attacker gains JavaScript execution context, they cannot extract the raw key material.
- **Per-encryption IV** — Every `encryptValue()` call generates a fresh random IV, ensuring identical plaintexts produce different ciphertexts.
- **No plaintext storage** — API keys are always encrypted before writing to IndexedDB. `crypto.ts` is the only path for reading/writing sensitive config values.

## Settings Backup & Restore

To facilitate configuration portability while preserving security, settings export/import logic is encapsulated in `src/config/settings-backup.ts`:

- **Backup Encryption**: When exporting settings, standard configuration values remain in plaintext, but any encrypted keys (API keys, git tokens, etc.) are decrypted via `crypto.ts` and re-encrypted using a user-provided password.
- **Restore Decryption**: When importing settings, the module prompts for the password to decrypt the sensitive values, which are then securely re-encrypted with the local environment's browser-specific `CryptoKey` and saved back into IndexedDB.

## Runtime Credential Protection & Environment Hardening

Beyond at-rest encryption in IndexedDB, ShadowClaw hardens sensitive credential handling in memory:

- **TC39 Private Fields**: The `Orchestrator` uses TC39 private fields (`#encryptedApiKey`) to store runtime secrets, ensuring keys cannot be extracted via global object inspection or the browser devtools console.
- **Transient Memory Cache (30s TTL)**: Plaintext API keys needed for provider requests are decrypted on demand and cached in memory with a strict 30-second time-to-live (`#apiKeyCache`). Secrets are never written to disk in plaintext.
- **Idempotent Default Trusted Types Policy**: An application-wide `"default"` Trusted Types policy (`src/security/default-trusted-types-policy.ts`) is registered early during bootstrap in `src/core/theme-init.ts`. It safely checks `trustedTypes.getPolicy("default")` before creation to prevent duplicate policy errors during hot reloads or multi-module execution.
- **Environment Hardening**: In production contexts, critical Web APIs (`window.crypto.subtle`) are safeguarded against unauthorized tampering.

## Room Pre-Shared Keys, PBKDF2 Passphrases & Media Frame E2EE

**Source:** `src/security/room-crypto.ts`

- **Room & 1-on-1 Master Key Derivation:** `deriveRoomKeyBytes()` and `derivePeerSessionKey()` derive a 256-bit (PQ-safe against Grover's) key from a random invite key `k`, an optional human passphrase stretched with `PBKDF2-SHA-256` (`600,000` iterations, domain-separated salt), or both combined via `HKDF-SHA-256`. Plaintext passphrases are **never** stored in `RoomMeta` or embedded in `?join=` URLs/QR codes.
- **Admission Control:** `computeRoomAdmissionProof()` / `verifyRoomAdmissionProof()` perform constant-time HMAC-SHA-256 challenge–response verification for both locked rooms (`room/challenge` → `room/join`) and 1-on-1 connections (`peer/identity-verify` `keyProof` bound to a non-secret `keyId`).
- **Layer-2 Payload Encryption:** `encryptRoomPayload()` / `decryptRoomPayload()` wrap room messages, A2UI updates, and synced `folder/*` notifications in `AES-256-GCM` envelopes bound to `roomId` as AAD (`room/encrypted`), and wrap 1-on-1 `SendMessage`, `sendA2UI`, `sendCallNotification`, and `sendFolderNotification` payloads in `peer/encrypted` (dropping unencrypted spoofed app RPCs while a session key is active).
- **Optional Media Frame E2EE:** `attachMediaFrameEncryption()` layers `AES-256-GCM` encoded-frame transforms on `RTCPeerConnection` senders/receivers when `RTCRtpSender.prototype.createEncodedStreams` is supported, degrading gracefully to standard WebRTC DTLS-SRTP otherwise.
- **Signaling Identity Binding:** `PeerJsChannel` enforces mandatory `peer/identity-hello` / `peer/identity-verify` challenge–response binding against `PeerTrustStore` on boot (pinning `?join=` `pubkey` fingerprints and WebTorrent/Nostr `fromFingerprint` signatures and rejecting mismatches before delivering application RPCs).

## Peer Identity & Post-Quantum Ready Key Exchange

Beyond local API-key encryption, ShadowClaw provides crypto-agile, post-quantum-ready primitives for PeerJS P2P collaboration:

- **Crypto-Agile Peer Identity (`src/security/peer-identity.ts`):** Generates and stores a non-extractable identity keypair inside the existing `shadowclaw-keystore` database (version `1`, object store `"keys"`, key `"peer-identity-v1"` — zero schema bump), falling back cleanly to an in-memory identity when IndexedDB is unavailable.
  - Supports WebCrypto-native **`ecdsa-p384`** (default, 192-bit classical margin) and **`ed25519`**.
  - Provides pluggable composite hybrid post-quantum registration (`registerHybridIdentityProvider`) for **`mldsa44-ed25519`** and **`mldsa65-p384`** where **both** classical and PQ signatures must verify.
  - Computes canonical `SHA-256` fingerprints over `[1, alg, publicKey, pqPublicKey]`, supports cross-signed **`identity/rotate`** migration proofs, exposes runtime `probePostQuantumSupport()` diagnostics, and layers a progressive trust store (`tofu` | `verified` | `pinned` | `blocked`) backwards-compatibly over `trustedPeerIds`.
- **Versioned Key Exchange (`src/security/peer-kex.ts`):**
  - **`psk-256`** (`pqSafe: true`): Derives an `AES-256-GCM` key via `HKDF-SHA-256` from a 32-byte (256-bit) `?join=` invite secret `k` (128-bit PQ security against Grover's algorithm).
  - **`mlkem768-x25519`** (`pqSafe: true`): Pluggable `HybridKemAdapter` (`HKDF-SHA-384` → `AES-256-GCM`).
  - **`ecdh-p384`** fallback: WebCrypto-native fallback setting `classicalFallbackWarning: true` when no hybrid PQ KEM provider is available.
