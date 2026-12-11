// Connect your AI's links: nothing here touches the page, so tests load it alone.

/** Claude's own "Add custom connector" box with this site's name and address filled in:
 *  one click, then Outboard's sign-in. Claude reaches only a public https address. */
export function addToClaude(url: string, site: string): string | null {
  if (!/^https:\/\//.test(url)) return null;
  return `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(`${site} (Outboard)`)}&connectorUrl=${encodeURIComponent(url)}`;
}
