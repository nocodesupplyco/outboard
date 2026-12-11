// The route the Astro integration injects at `<base>/[...path]`: it adapts
// Astro's APIContext to the Web-standard handler.

import type { APIRoute } from "astro";
import { hostWaitUntil, type HandleContext } from "../server/index.js";
import { outboard } from "./instance.js";

export const prerender = false;

export const ALL: APIRoute = async (context) => {
  let clientAddress: string | undefined;
  try {
    clientAddress = context.clientAddress;
  } catch {
    /* the adapter does not know it */
  }
  const ctx: HandleContext = {};
  if (clientAddress) ctx.clientAddress = clientAddress;
  // On a host that stops work once a request is answered, the agent keeps going.
  const waitUntil = hostWaitUntil(context.locals);
  if (waitUntil) ctx.waitUntil = waitUntil;
  const response = await outboard().handle(context.request, ctx);
  return response ?? new Response("Not found", { status: 404 });
};
