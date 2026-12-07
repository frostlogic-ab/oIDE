/**
 * Asks before a card goes (kanban-boards.md › Deleting cards): from the open card (CardPanel) and from
 * a tile's ⋯ menu (BoardView). The caller deletes on `onConfirm`; this only asks.
 */
import { Button, Dialog } from '@oide/ui';

export function DeleteCardDialog({ title, onCancel, onConfirm }: { title: string; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Dialog
      open
      onClose={onCancel}
      title={`Delete ${title}?`}
      width={420}
      description="The card, its description and comments go. Restore an older version from History to get it back."
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button size={32} variant="danger" onClick={onConfirm}>
            Delete card
          </Button>
        </>
      }
    />
  );
}
