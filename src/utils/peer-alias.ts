export type PeerAliasMap = Record<string, string>;

export interface PeerRoomMemberLike {
  peerId: string;
  alias?: string | null;
}

export interface PeerMessageLike {
  isFromMe?: boolean;
  sender?: string;
  senderPeerId?: string;
  channel?: string;
  groupId?: string;
}

/**
 * Reverse-lookup the configured trusted alias for a Peer ID.
 * `peerAliases` maps alias -> peerId.
 */
export function findPeerAlias(
  peerId: string,
  peerAliases?: PeerAliasMap | null,
): string {
  const target = (peerId || "").trim();
  if (!target || !peerAliases) {
    return "";
  }

  for (const [rawAlias, rawId] of Object.entries(peerAliases)) {
    const alias = rawAlias.trim();
    const mappedId = typeof rawId === "string" ? rawId.trim() : "";
    if (alias && mappedId === target) {
      return alias;
    }
  }

  return "";
}

/**
 * Resolve the best human-readable display name for a Peer ID.
 *
 * Priority:
 * 1. Local trusted peer alias
 * 2. Fallback alias (e.g. senderAlias carried on a message/invite) if distinct from peerId
 * 3. Room member alias if distinct from peerId
 * 4. Remote AgentCard name if distinct from peerId
 * 5. Raw peerId
 */
export function resolvePeerDisplayName(
  peerId: string,
  options?: {
    peerAliases?: PeerAliasMap | null;
    fallbackAlias?: string | null;
    roomMembers?: ReadonlyArray<PeerRoomMemberLike> | null;
    peerCardName?: string | null;
  },
): string {
  const trustedAlias = findPeerAlias(peerId, options?.peerAliases);
  if (trustedAlias) {
    return trustedAlias;
  }

  const fallbackAlias = options?.fallbackAlias?.trim() || "";
  if (fallbackAlias && fallbackAlias !== peerId) {
    return fallbackAlias;
  }

  const memberAlias =
    options?.roomMembers?.find((m) => m.peerId === peerId)?.alias?.trim() || "";
  if (memberAlias && memberAlias !== peerId) {
    return memberAlias;
  }

  const cardName = options?.peerCardName?.trim() || "";
  if (cardName && cardName !== peerId) {
    return cardName;
  }

  return peerId;
}

/**
 * Resolve the sender label (and associated Peer ID, when applicable) for a chat message.
 */
export function resolveMessageSenderLabel(
  msg: PeerMessageLike,
  options: {
    assistantName: string;
    peerAliases?: PeerAliasMap | null;
    myPeerId?: string | null;
    myAlias?: string | null;
    roomMembers?: ReadonlyArray<PeerRoomMemberLike> | null;
    getPeerCardName?: (peerId: string) => string | undefined;
  },
): { label: string; peerId?: string } {
  if (msg.isFromMe) {
    return { label: options.assistantName };
  }

  const rawSender = (msg.sender || "").trim();
  const explicitPeerId = msg.senderPeerId?.trim() || "";
  const myPeerId = options.myPeerId?.trim() || "";
  const myAlias = options.myAlias?.trim() || "";

  if (msg.channel === "browser" && !explicitPeerId) {
    if (myPeerId && rawSender === myPeerId && myAlias) {
      return { label: myAlias, peerId: myPeerId };
    }

    return { label: rawSender || "You" };
  }

  const isPeerOrRoom =
    msg.channel === "peerjs" ||
    msg.channel === "room" ||
    !!msg.groupId?.startsWith("peer:") ||
    !!msg.groupId?.startsWith("room:") ||
    !!explicitPeerId;

  if (!isPeerOrRoom) {
    return { label: rawSender || "You" };
  }

  if (!explicitPeerId && rawSender === "You") {
    return { label: "You" };
  }

  let candidatePeerId = "";
  if (explicitPeerId) {
    candidatePeerId = explicitPeerId;
  } else if (
    msg.groupId?.startsWith("peer:") &&
    rawSender === msg.groupId.slice(5)
  ) {
    candidatePeerId = rawSender;
  } else if (rawSender && findPeerAlias(rawSender, options.peerAliases)) {
    candidatePeerId = rawSender;
  } else if (
    rawSender &&
    options.roomMembers?.some((m) => m.peerId === rawSender)
  ) {
    candidatePeerId = rawSender;
  } else if (msg.channel === "peerjs" && rawSender) {
    candidatePeerId = rawSender;
  } else if (rawSender && options.roomMembers) {
    const matches = options.roomMembers.filter(
      (m) => (m.alias?.trim() || "") === rawSender,
    );
    if (matches.length === 1) {
      candidatePeerId = matches[0].peerId;
    } else if (msg.channel === "room") {
      candidatePeerId = rawSender;
    }
  } else if (msg.channel === "room" && rawSender) {
    candidatePeerId = rawSender;
  }

  if (candidatePeerId) {
    if (myPeerId && candidatePeerId === myPeerId && myAlias) {
      return { label: myAlias, peerId: candidatePeerId };
    }

    const fallbackAlias =
      rawSender && rawSender !== candidatePeerId ? rawSender : undefined;
    const label = resolvePeerDisplayName(candidatePeerId, {
      peerAliases: options.peerAliases,
      fallbackAlias,
      roomMembers: options.roomMembers,
      peerCardName: options.getPeerCardName?.(candidatePeerId),
    });

    return { label, peerId: candidatePeerId };
  }

  return { label: rawSender || "You" };
}

/**
 * Determine whether a stored peer conversation name is auto-generated
 * (and therefore safe to update when peer aliases change).
 */
export function isAutoGeneratedPeerGroupName(
  name: string,
  remotePeerId: string,
  previousAliases?: PeerAliasMap | null,
): boolean {
  if (
    name === "Conversation" ||
    name === `Peer: ${remotePeerId.substring(0, 8)}` ||
    name === `Peer: ${remotePeerId}`
  ) {
    return true;
  }

  if (previousAliases) {
    for (const [rawAlias, rawId] of Object.entries(previousAliases)) {
      const alias = rawAlias.trim();
      const mappedId = typeof rawId === "string" ? rawId.trim() : "";
      if (alias && mappedId === remotePeerId && name === `Peer: ${alias}`) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Resolve the sidebar display name for a `peer:` conversation without
 * mutating custom user-renamed conversation titles.
 */
export function resolvePeerGroupDisplayName(
  groupId: string,
  storedName: string,
  peerAliases?: PeerAliasMap | null,
  peerCardName?: string | null,
): string {
  if (!groupId.startsWith("peer:")) {
    return storedName;
  }

  const remotePeerId = groupId.slice(5);
  if (isAutoGeneratedPeerGroupName(storedName, remotePeerId)) {
    const display = resolvePeerDisplayName(remotePeerId, {
      peerAliases,
      peerCardName,
    });
    return `Peer: ${display !== remotePeerId ? display : remotePeerId.substring(0, 8)}`;
  }

  return storedName;
}
