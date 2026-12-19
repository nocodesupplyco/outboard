// The Worker: your site, with Outboard answering /outboard. wrangler.jsonc's "main".
import { handle } from "@astrojs/cloudflare/handler";
import { outboard } from "@nocodesupplyco/outboard/astro/instance";
import { withOutboard } from "@nocodesupplyco/outboard/cloudflare";

export default withOutboard({ fetch: handle }, outboard);
// The built-in agent's runs. It must be exported from this file.
export { OutboardAgent } from "@nocodesupplyco/outboard/cloudflare/agent";
