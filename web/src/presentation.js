export function headlineCounts(upcoming, t) {
  const soon = upcoming.filter((m) => m.rd - t <= 1200);
  return { count: soon.length, costly: soon.filter((m) => m.next && m.next.dep - m.rd >= 600).length };
}
