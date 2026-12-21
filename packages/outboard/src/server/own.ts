// Which paths are Outboard's own records. Everything under its
// folder is — threads, people, releases, settings, mods — except the
// site's content, which lives inside it at `<root>/content/` and is what a
// release ships: it shows in a release's changes, an agent may change it,
// and a change to it builds a preview.

/** The site's content inside Outboard's folder. */
export const CONTENT_DIR = "content";

/** Whether `path` (repo-relative) is one of Outboard's own files under `root`. */
export function ownPath(root: string, path: string): boolean {
  // Compared without case: on a disk that ignores it (macOS, Windows) "Outboard/users.json" is the same file.
  const dir = root.replace(/^\/+|\/+$/g, "").toLowerCase();
  path = path.toLowerCase();
  if (path !== dir && !path.startsWith(`${dir}/`)) return false;
  const content = `${dir}/${CONTENT_DIR}`;
  return path !== content && !path.startsWith(`${content}/`);
}

/** The pages' settings inside Outboard's folder: a file per page that the page's own code reads. */
export const PAGES_DIR = "pages";

/** Whether `path` is a page's settings file (`<root>/pages/…json`): the site's, like its content. */
export function pageSettingsPath(root: string, path: string): boolean {
  const dir = `${root.replace(/^\/+|\/+$/g, "")}/${PAGES_DIR}/`.toLowerCase();
  path = path.toLowerCase();
  return path.startsWith(dir) && path.endsWith(".json");
}

/** One of Outboard's own files that a release doesn't ship and an agent doesn't write:
 *  `ownPath`, but for the pages' settings, which the site's build reads. */
export function keptPath(root: string, path: string): boolean {
  return ownPath(root, path) && !pageSettingsPath(root, path);
}
