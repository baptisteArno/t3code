import * as Layer from "effect/Layer";

import * as SecretRequests from "./SecretRequests.ts";

const mockSecretRequests = Layer.mock(SecretRequests.SecretRequests);

/** SecretRequests answering only the given calls; any other call dies. */
export const secretRequestsLayer = (service: Parameters<typeof mockSecretRequests>[0] = {}) =>
  mockSecretRequests(service);
