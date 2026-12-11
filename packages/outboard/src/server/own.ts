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
