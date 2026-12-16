export function openJournal(file: string): {
  read(): { revision: number; state: unknown };
  readAt(revision: number): { revision: number; state: unknown } | undefined;
  append(revision: number, state: unknown): { revision: number; state: unknown };
  close(): void;
};
