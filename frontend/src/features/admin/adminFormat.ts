/** Pure formatting helpers specific to the Admin Panel. */

export function chatCountLabel(count: number): string {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return "чат";
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "чата";
  return "чатов";
}

export function userInitials(name: string, email: string): string {
  const clean = name.trim();
  if (clean) {
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase();
  }
  return (email.trim().slice(0, 2) || "?").toUpperCase();
}
