// The summary of the innings that just ended, with 3 highlights.
export default function SummaryCard({ summary }) {
  if (!summary) return null;
  return (
    <section className="panel summary" aria-labelledby="summary-title">
      <h2 id="summary-title">
        Innings {summary.innings} summary · {summary.battingTeam}
      </h2>
      <p>{summary.text}</p>
      <ul>
        {summary.highlights.map((h, i) => <li key={i}>{h}</li>)}
      </ul>
    </section>
  );
}
