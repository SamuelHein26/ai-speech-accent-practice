import PracticeLink from "../../components/PracticeLink";

export default function ShadowingGuidePage() {
  return (
    <main className="page-container">
      <article className="mx-auto max-w-3xl space-y-10">
        <header className="space-y-4">
          <p className="page-eyebrow">How it works</p>
          <h1 className="page-title">Shadowing Mode</h1>
          <p className="text-lg leading-relaxed text-ui-muted">
            Practise rhythm, pacing, and articulation by shadowing a short 10-second English clip and comparing your recording against it.
          </p>
        </header>

        <ol className="space-y-8">
          <li className="space-y-2">
            <h2 className="font-semibold text-ui-text">1. Add a 10-second reference clip</h2>
            <p className="leading-relaxed text-ui-muted">
              Upload an audio clip or record one directly. ComfTalk transcribes the clip and measures its speaking pace so you can see and hear every word clearly.
            </p>
          </li>
          <li className="space-y-2">
            <h2 className="font-semibold text-ui-text">2. Shadow and preview until satisfied</h2>
            <p className="leading-relaxed text-ui-muted">
              Loop the reference clip or slow it down to 0.75x, record your shadowing take, and listen back. Re-record as many times as you want before submitting.
            </p>
          </li>
          <li className="space-y-2">
            <h2 className="font-semibold text-ui-text">3. Compare, review, and listen back</h2>
            <p className="leading-relaxed text-ui-muted">
              Get word-by-word comparison, accuracy and pacing match scores, and written coaching feedback. Your recording and feedback are saved to your Shadowing history so you can replay them anytime.
            </p>
          </li>
        </ol>

        <section className="space-y-3">
          <h2 className="text-xl font-semibold text-ui-text">Build natural rhythm</h2>
          <p className="leading-relaxed text-ui-muted">
            Shadowing short 5–10 second clips helps you focus on connected speech, cadence, and clarity without feeling overwhelmed.
          </p>
          <PracticeLink href="/shadowing" className="button-primary mt-2">
            Try Shadowing Mode
          </PracticeLink>
        </section>
      </article>
    </main>
  );
}
