// A release's preview is for the team: on a deployment of a release's
// branch with OUTBOARD_URL set, every page asks the live Outboard who is
// signed in. Locally, and on the live site, it lets everything through.
export { proxy } from "@nocodesupplyco/outboard/next/gate";
