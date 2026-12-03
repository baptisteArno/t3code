import * as Layer from "effect/Layer";

import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";

const mockPeerForwarding = Layer.mock(PeerForwarding.PeerForwarding);

/** A linked environment that answers only the given forwarded calls; any other call dies. */
export const linkedEnvironmentLayer = (forwarding: Parameters<typeof mockPeerForwarding>[0]) =>
  Layer.mergeAll(mockPeerForwarding(forwarding), Layer.mock(PeerLinks.PeerLinks)({}));
