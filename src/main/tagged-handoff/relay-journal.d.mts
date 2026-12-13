export function openJournal(file: string): {
  read(): { revision: number; state: unknown };
  append(revision: number, state: unknown): { revision: number; state: unknown };
  close(): void;
};
