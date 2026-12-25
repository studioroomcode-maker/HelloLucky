let pending: { id: string; generation: string; at: number } | undefined;
export function registerCapture(id: string, generation: string) {
  pending = { id, generation, at: Date.now() };
}
export function consumeCapture(id: string, generation: string) {
  if (!pending || pending.id !== id || pending.generation !== generation) return false;
  const age = Date.now() - pending.at;
  pending = undefined;
  return age >= 0 && age < 120000;
}
