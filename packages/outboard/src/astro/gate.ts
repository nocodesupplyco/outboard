// A release's preview, locked to the team: the middleware the Astro
// integration adds to a build of a release's branch. Pages rendered on
// request ask the live Outboard who is signed in before they render; a page
// prerendered at build time is a file the host serves, and the host's to lock.

import type { MiddlewareHandler } from "astro";
import { outboard } from "./instance.js";

export const onRequest: MiddlewareHandler = async (context, next) => (await outboard().gate(context.request)) ?? next();
