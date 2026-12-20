import Link from "next/link";

export default function AboutPage() {
  return (
    <main className="page-container">
      <article className="mx-auto max-w-3xl space-y-12">
        <header className="space-y-4">
          <h1 className="page-title">About ComfTalk</h1>
          <p className="max-w-2xl text-lg leading-relaxed text-ui-muted">
            ComfTalk is a place to practise spoken English at your own pace, build confidence, and get useful feedback from each attempt.
          </p>
        </header>

        <section className="space-y-4">
          <h2 className="text-xl font-semibold text-ui-accent">Practice that fits your goal</h2>
          <p className="leading-relaxed text-ui-muted">
            Use Monologue Mode to speak freely and work on keeping a thought going. Choose Shadowing Mode to input a short 10-second reference clip, shadow it back until you have a take you like, and review detailed word, pacing, and coaching feedback.
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-3 pt-1 text-sm font-semibold">
            <Link href="/about/monologue" className="text-ui-sage hover:underline">How Monologue Mode works</Link>
            <Link href="/about/shadowing" className="text-ui-sage hover:underline">How Shadowing Mode works</Link>
          </div>
        </section>

        <section className="space-y-4">
          <h2 className="text-xl font-semibold text-ui-accent">A little practice goes a long way</h2>
          <p className="leading-relaxed text-ui-muted">
            ComfTalk is designed to make speaking practice easy to repeat. Start a session, listen to your own voice, and use each result to decide what you want to work on next.
          </p>
          <Link href="/" className="inline-flex pt-1 text-sm font-semibold text-ui-sage hover:underline">Choose a practice mode</Link>
        </section>
      </article>
    </main>
  );
}
