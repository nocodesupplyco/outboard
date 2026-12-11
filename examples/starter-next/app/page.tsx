// The welcome page: it says Outboard is running, and is the first thing to edit.
export default function Home() {
  return (
    <main>
      <section className="hero">
        <p className="eyebrow">It's running</p>
        <h1>This page is yours to edit.</h1>
        <p className="lede">Outboard is bolted onto this site. Sign in, and you can change these words, leave a comment on anything you see, or ask an agent to do it, without leaving the page.</p>
        <p className="actions">
          <a className="button" href="/outboard">Sign in</a>
          <a className="button quiet" href="#try">See what to try</a>
        </p>
        <p className="note">The first person is the one <code>init</code> was given. With no email service set up, the sign-in link shows on the page.</p>
      </section>

      <section id="try" aria-labelledby="try-title">
        <p className="eyebrow">Five things to try</p>
        <h2 id="try-title">Start on this page</h2>
        <ol className="steps">
          <li>
            <h3>Find the dock</h3>
            <p>Once you're signed in, the dock sits at the bottom of every page. It holds comments, content, your inbox and settings. On a phone it's the same dock, under your thumb.</p>
          </li>
          <li>
            <h3>Change these words</h3>
            <p>Switch the dock from Comment to Edit and click this sentence. Type something better. It saves to your repository as a commit with your name on it.</p>
          </li>
          <li>
            <h3>Leave a comment</h3>
            <p>Back in Comment, click anything on the page and say what should change. Mention a teammate with @ and it lands in their inbox.</p>
          </li>
          <li>
            <h3>Ask an agent</h3>
            <p>Mention @Claude in a comment, something like “make the headline shorter”. The change shows on the page and the reply arrives in the thread. This needs a model key, or your own agent connected over MCP.</p>
          </li>
          <li>
            <h3>Publish a release</h3>
            <p>Start a release to gather changes as a draft. Share its preview, then publish when it reads right. Nothing reaches the live site before that.</p>
          </li>
        </ol>
      </section>

      <section aria-labelledby="next-title">
        <p className="eyebrow">Then</p>
        <h2 id="next-title">Make it your site</h2>
        <dl className="next">
          <div>
            <dt>Replace this page</dt>
            <dd>It's one file, <code>app/page.tsx</code>, with <code>app/globals.css</code> beside it. Write your own, or ask the agent to.</dd>
          </div>
          <div>
            <dt>Invite your team</dt>
            <dd>Settings › People adds someone and gives you a link to send them. Roles decide who edits and who publishes.</dd>
          </div>
          <div>
            <dt>Add a mod</dt>
            <dd>A tab, a settings page or a command of your own lives in <code>outboard/mods/</code>, in your repository.</dd>
          </div>
          <div>
            <dt>Put it online</dt>
            <dd>Outboard needs a repository and a host, and nothing else. Everything it stores is a file in <code>outboard/</code>.</dd>
          </div>
        </dl>
      </section>
    </main>
  );
}
