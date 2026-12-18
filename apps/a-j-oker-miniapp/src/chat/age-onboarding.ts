import type { AgeDeclaration, AgeStatus } from "@cfp/a-j-oker-contracts";

// Match the service's China-facing date, independently of the device's timezone.
export function todayInChina(now = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function declarationForBirthday(birthday: string, today = todayInChina()): AgeDeclaration | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthday) || birthday < "1900-01-01" || birthday > today) return;
  const date = new Date(`${birthday}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== birthday) return;
  const age = Number(today.slice(0, 4)) - Number(birthday.slice(0, 4)) - (today.slice(5) < birthday.slice(5) ? 1 : 0);
  return age < 14 ? "under14" : age < 18 ? "14to17" : "adult";
}

export function isValidChineseIdCard(value: string, today = todayInChina()): boolean {
  const idCard = value.trim().toUpperCase();
  if (!/^[1-9]\d{16}[\dX]$/.test(idCard)) return false;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const check = "10X98765432"[weights.reduce((sum, w, i) => sum + Number(idCard[i]) * w, 0) % 11];
  if (check !== idCard[17]) return false;
  const birthday = `${idCard.slice(6, 10)}-${idCard.slice(10, 12)}-${idCard.slice(12, 14)}`;
  return Boolean(declarationForBirthday(birthday, today));
}

export function ageGateStep(status?: AgeStatus, declaration?: AgeDeclaration) {
  if (!status) return "loading";
  if (!status.loggedIn) return "login";
  if (status.configuration.previewOnly && status.state === "adult") return "preview-ready";
  if (status.allowed) return "ready";
  if (status.review?.state === "approved") return "blocked";
  if (status.state === "pending") return "pending";
  if (status.state === "minor" || status.state === "needs_review" || ["under14", "14to17"].includes(declaration || status.declaration || "")) return "blocked";
  if (status.configuration.provider && !status.configuration.previewOnly) return "verify";
  const selected = declaration || status.declaration;
  return selected && selected !== "unknown" ? "verify" : "birthday";
}
