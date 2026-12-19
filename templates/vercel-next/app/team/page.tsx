// A page only the site's own team sees: gated by Outboard's sign-in
// and roles, so whoever can sign in to Outboard can open it, and the role
// decides what they see. Rendered on request, never as a static file.
import { redirect } from "next/navigation";
import { signInPath, whoIs } from "@nocodesupplyco/outboard/next";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team · Outboard starter", robots: { index: false } };

export default async function TeamPage() {
  const person = await whoIs();
  if (!person) redirect(signInPath("/team"));
  return (
    <main className="page">
      <h1>Team</h1>
      <p>
        Signed in as {person.name} ({person.role}).
      </p>
      {person.can.manage ? (
        <section>
          <h2>For admins</h2>
          <p>Numbers, reports or anything else only the people who run the site should see go here.</p>
        </section>
      ) : (
        <p>Ask an admin if you need more than this.</p>
      )}
    </main>
  );
}
