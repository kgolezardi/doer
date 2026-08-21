import type { DragEvent } from 'react';

export function setRowDragPreview(
  event: DragEvent<HTMLElement>,
  rowSelector: string,
  dataType: string,
  id: string,
): void {
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(dataType, id);

  if (typeof event.dataTransfer.setDragImage !== 'function') return;
  const row = event.currentTarget.closest<HTMLElement>(rowSelector);
  if (!row) return;

  const bounds = row.getBoundingClientRect();
  const preview = row.cloneNode(true) as HTMLElement;
  preview.classList.remove('drop-before', 'drop-after');
  preview.classList.add('row-drag-preview');
  preview.style.width = `${bounds.width}px`;
  preview.style.height = `${bounds.height}px`;
  preview.querySelectorAll<HTMLElement>('[contenteditable]').forEach((element) => element.removeAttribute('contenteditable'));
  document.body.append(preview);

  const x = Math.min(bounds.width, Math.max(0, event.clientX - bounds.left));
  const y = Math.min(bounds.height, Math.max(0, event.clientY - bounds.top));
  event.dataTransfer.setDragImage(preview, x, y);
  window.requestAnimationFrame(() => preview.remove());
}
