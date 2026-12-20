# Content formatting

Outboard edits a site's content where it already lives, in the format it
is already in. It asks for no format of its own. A few ways of writing
content do make it harder to read, edit and hand to an agent, and
Outboard notices those and says so. This page is what it looks for, why,
and what to do about each.

Nothing here is a rule. A finding never stops a save or a publish, and
every one can be dismissed for good.

## The content check

Outboard reads the body of every Markdown entry: the folders named under
`collections` in `outboard/outboard.json`, and a corpus's Markdown
entries. It reads them with the content editor's own reader, so what it
reports is what the editor would show.

- **Where it shows.** Each kind of finding is one item in the Inbox,
  posted by the site's first agent, with the entries it is about. The
  item is updated in place as the content changes, and resolves itself
  once the finding is gone.
- **When it runs.** Once a week for the whole site, in General updates.
  And whenever someone opens a release to review it, for the entries that
  release changed, in the release's own inbox. A check that finds what
  the last one found writes nothing.
- **What you can do.** "Fix with Claude" asks the agent to fix it, on a
  draft you review like any other change. "Explain" asks the agent to say
  more first and change nothing. Dismiss (or "Keep as HTML") closes the
  item, and Outboard doesn't raise that kind again in that place.
- **From a terminal.** `npx @nocodesupplyco/outboard doctor` prints the
  same findings for the checkout it runs in. They don't change its exit
  code.
- **For an agent.** The MCP tool `check_formatting` returns the same
  findings as words, for the whole site or one release, and files nothing.

## What it looks for

### HTML that doesn't close

A tag that is opened and never closed, or closed and never opened:
`<div><p>Words</p>` with no `</div>`. Browsers guess what was meant, and
the guess can put the rest of the page inside the open element.

Fix it: close the tag, or take out the stray one. Elements HTML closes by
itself (`<p>`, `<li>`, table rows and cells) are not reported, and
neither is anything in an `.mdx` file, where the build already refuses it.

### Pictures with no description

An `<img>` with no `alt` text, or a Markdown picture with empty brackets:
`![](boat.jpg)`. A screen reader has nothing to say for it, and a search
engine can't tell what it shows.

Fix it: say what the picture shows in one plain sentence,
`![A boat tied up at the dock](boat.jpg)`. A picture that is only
decoration keeps `alt=""` and takes `role="presentation"`, which tells
Outboard it was left empty on purpose.

### Leftover markup

Classes and attributes another editor wrote for itself and nothing reads
any more. Outboard knows the marks of Webflow (`data-rt-*`, `data-w-id`,
`w-*` classes), WordPress (`wp-block-*` classes, `<!-- wp:… -->`
comments), Squarespace (`sqs-*`), Word (`Mso*` classes, `mso-` styles)
and Google Docs. They change nothing on the page, and they make a file
several times longer than its words.

Fix it: take them out, and any wrapper element that was only there to
carry them. Check first that the site's own styles don't use a class;
keep the ones they do.

### HTML in a Markdown file

A body written mostly in HTML, as a CMS export usually is:
`<h2>Heading</h2><p>Words.</p>` where Markdown would say `## Heading` and
`Words.`. Outboard edits these as they are and writes HTML back, so this
one is optional. Markdown is shorter, easier to review in a diff, and
easier for an agent to change without breaking.

Fix it, or don't: converting keeps every word, link and picture, and the
page reads the same. What Markdown can't say (an embed, a figure with a
caption, a table with merged cells) stays as HTML inside the Markdown.
"Keep as HTML" is a fine answer for a site whose templates style that
HTML.

### Blocks kept as written

The content editor shows most of a body as formatted text. What it can't
show that way it keeps exactly as written, as a card: HTML with its own
structure (a `<div>` holding several things), a quote that holds a list
or a heading, a list item that holds paragraphs or code. Nothing is
wrong with these, but nobody can edit their words in place. Tables,
pictures, embeds and a site's own blocks are kept as written by design
and are never reported.

Fix it, or don't: rewrite the block as plain Markdown where that keeps
every word and the page reads the same. Leave it where the structure is
the point.

## Writing content Outboard reads well

- Markdown for the words: headings, paragraphs, lists, quotes, links,
  bold and italic.
- Frontmatter for everything that isn't the body: title, date, tags.
  Declare the fields in `outboard.json` and the editor draws each as its
  type.
- A description on every picture.
- HTML only where Markdown has no way to say it, closed properly, with
  the site's own classes and nothing else.
