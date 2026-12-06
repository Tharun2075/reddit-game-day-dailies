/** Pure logic for the "approve next constellation" confirm form (kept free of Devvit imports so it is unit-testable). */
export type PendingRef = { day: string; entry: { name: string; author: string } };

export const approveForm = (first: PendingRef) => ({
  name: 'approveReview',
  form: {
    title: 'Approve next constellation',
    description: `Promote "${first.entry.name}" by u/${first.entry.author} as the next puzzle?`,
    acceptLabel: 'Approve',
    fields: [
      {
        name: 'day', label: 'Entry', type: 'select' as const, required: true,
        options: [{ label: `${first.entry.name} — u/${first.entry.author}`, value: first.day }],
      },
      { name: 'confirm', label: 'Yes, promote this entry', type: 'boolean' as const },
    ],
  },
});

/** The day to approve, or null unless the mod ticked confirm. */
export const parseApprove = (body: { day?: string | string[]; confirm?: boolean }): string | null => {
  const day = Array.isArray(body.day) ? body.day[0] : body.day;
  return body.confirm === true && day ? day : null;
};
