// Outboard under /outboard: sign-in, the overlay's API, the agent queue.
import { outboard } from "@nocodesupplyco/outboard/next";

export const { GET, HEAD, POST, PUT, PATCH, DELETE } = outboard();
